// desktop/jax-tools.js
// Native MIT @jax-js/jax@0.1.28 WebGPU/WASM compute tools mounted directly onto
// desktop.html's Three.js stage:
//   1. initJaxInsolation : 365x12 / 365x24 annual solar insolation vertex heatmap
//   2. initJaxPca        : GPU/WASM point-cloud PCA axes, OBB & 1-click auto-level
//   3. initJaxGeodesics  : Crane et al. (2013) Sparse-CG Geodesics in Heat
//   4. initJaxOptimize   : Differentiable Gielis superformula solar optimization

import * as THREE from 'three';

let jaxRuntimePromise = null;

export async function ensureJaxRuntime() {
  if (!jaxRuntimePromise) {
    jaxRuntimePromise = (async () => {
      const jax = await import('@jax-js/jax');
      const devices = await jax.init('webgpu', 'wasm');
      const device = devices.includes('webgpu')
        ? 'webgpu'
        : (devices.includes('wasm') ? 'wasm' : (devices[0] || 'cpu'));
      jax.defaultDevice(device);
      return {
        jax,
        np: jax.numpy,
        nn: jax.nn,
        jit: jax.jit,
        tree: jax.tree,
        valueAndGrad: jax.valueAndGrad,
        blockUntilReady: jax.blockUntilReady,
        device,
        devices
      };
    })();
  }
  return jaxRuntimePromise;
}

function sampleColormap(t, scheme = 'solar') {
  const x = Math.max(0, Math.min(1, t));
  let stops;
  if (scheme === 'viridis') {
    stops = [
      [0.0, [0.267, 0.005, 0.329]],
      [0.25, [0.230, 0.322, 0.545]],
      [0.5, [0.129, 0.567, 0.551]],
      [0.75, [0.369, 0.788, 0.384]],
      [1.0, [0.993, 0.906, 0.144]]
    ];
  } else if (scheme === 'inferno') {
    stops = [
      [0.0, [0.02, 0.02, 0.09]],
      [0.25, [0.34, 0.06, 0.43]],
      [0.5, [0.73, 0.21, 0.33]],
      [0.75, [0.98, 0.55, 0.04]],
      [1.0, [0.99, 0.99, 0.64]]
    ];
  } else {
    // Solar irradiance thermal ramp
    stops = [
      [0.0, [0.09, 0.15, 0.32]],
      [0.25, [0.11, 0.52, 0.72]],
      [0.5, [0.26, 0.80, 0.50]],
      [0.75, [0.98, 0.75, 0.12]],
      [1.0, [0.99, 0.24, 0.14]]
    ];
  }
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (x <= t1) {
      const f = (x - t0) / Math.max(1e-6, t1 - t0);
      return [
        c0[0] + (c1[0] - c0[0]) * f,
        c0[1] + (c1[1] - c0[1]) * f,
        c0[2] + (c1[2] - c0[2]) * f
      ];
    }
  }
  return stops[stops.length - 1][1];
}

function getTargetRoot(ctx) {
  if (ctx.stageGroup?.children?.length) return ctx.stageGroup;
  if (ctx.superGroup?.children?.length) return ctx.superGroup;
  return ctx.stageGroup;
}

function createMaterialBackupManager() {
  const backups = new Map();
  const created = new Set();

  function backup(root) {
    if (!root || backups.size > 0) return;
    root.traverse((obj) => {
      if ((obj.isMesh || obj.isPoints) && obj.material) {
        backups.set(obj, {
          material: obj.material,
          hadColor: Boolean(obj.geometry?.getAttribute?.('color')),
          origColor: obj.geometry?.getAttribute?.('color')?.clone?.() || null
        });
      }
    });
  }

  function trackMaterial(mat) {
    if (mat) created.add(mat);
    return mat;
  }

  function restore(ctx) {
    for (const [obj, info] of backups.entries()) {
      obj.material = info.material;
      if (obj.geometry) {
        if (info.origColor) obj.geometry.setAttribute('color', info.origColor);
        else obj.geometry.deleteAttribute('color');
      }
    }
    backups.clear();
    for (const mat of created) mat.dispose?.();
    created.clear();
    if (ctx?.renderer) ctx.renderer.shadowMap.needsUpdate = true;
    ctx?.requestRender?.();
  }

  return { backup, trackMaterial, restore };
}

function collectSolarDirs(ctx, mode = 'monthly24') {
  const site = ctx.DesktopState.get();
  const dirs = [];
  let doys;
  let stepH = 1;
  let weight = 1;

  if (mode === 'annual24' || mode === 24) {
    stepH = 1;
    weight = 1;
    doys = Array.from({ length: 365 }, (_, i) => i + 1);
  } else if (mode === 'annual12' || mode === 12) {
    stepH = 2;
    weight = 2;
    doys = Array.from({ length: 365 }, (_, i) => i + 1);
  } else {
    // 12 representative mid-month days × 24 hourly steps, scaled to annual equivalent
    stepH = 1;
    weight = 365 / 12;
    doys = [15, 45, 75, 105, 135, 165, 195, 225, 255, 285, 315, 345];
  }

  for (const doy of doys) {
    for (let h = 0; h < 24; h += stepH) {
      const pos = ctx.computeSolar(site.lat, site.lon, doy, h, site.tz);
      if (pos.altitude > 0.02) {
        const v = ctx.sunXYZ(pos.altitude, pos.azimuth, 1.0);
        dirs.push(v.x, v.y, v.z);
      }
    }
  }
  if (!dirs.length) {
    dirs.push(0, 1, 0);
  }
  const H = dirs.length / 3;
  // Transpose into [3, H] Float32Array for direct matmul(N[M,3], SunT[3,H])
  const sunT = new Float32Array(3 * H);
  for (let i = 0; i < H; i++) {
    sunT[i] = dirs[i * 3];
    sunT[H + i] = dirs[i * 3 + 1];
    sunT[2 * H + i] = dirs[i * 3 + 2];
  }
  return { sunT, hoursCount: Math.round(H * weight), weight, site };
}

function extractWorldPositions(root, maxPoints = 50000) {
  const raw = [];
  const v = new THREE.Vector3();
  let total = 0;
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    if ((obj.isMesh || obj.isPoints) && obj.geometry?.attributes?.position) {
      total += obj.geometry.attributes.position.count;
    }
  });
  const stride = Math.max(1, Math.ceil(total / maxPoints));
  root.traverse((obj) => {
    const pos = obj.geometry?.attributes?.position;
    if (!pos || (!obj.isMesh && !obj.isPoints)) return;
    for (let i = 0; i < pos.count; i += stride) {
      v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      raw.push(v.x, v.y, v.z);
    }
  });
  return new Float32Array(raw);
}

// ═══════════════════════════════════════════════════════════════════════════
// Tool 1: GPU Solar Insolation Heatmap
// ═══════════════════════════════════════════════════════════════════════════
export function initJaxInsolation(container, ctx) {
  container.innerHTML = `
    <div class="np-section">Annual Solar Exposure (jax-js)</div>
    <div class="np-row">
      <label>Colormap</label>
      <select id="jax-ins-cmap" class="np-select">
        <option value="solar" selected>Solar Thermal</option>
        <option value="inferno">Inferno</option>
        <option value="viridis">Viridis</option>
      </select>
    </div>
    <div class="np-row">
      <label>Temporal Sampling</label>
      <select id="jax-ins-sample" class="np-select">
        <option value="monthly24" selected>12 &times; 24h Monthly (fast, 365d weighted)</option>
        <option value="annual12">365 &times; 12 steps (4,380 hr/yr)</option>
        <option value="annual24">365 &times; 24 steps (8,760 hr/yr)</option>
      </select>
    </div>
    <div class="np-presets" style="margin-bottom:8px;">
      <button type="button" class="np-preset-btn" id="jax-ins-run">Compute Insolation</button>
      <button type="button" class="np-preset-btn" id="jax-ins-restore">Restore Material</button>
      <button type="button" class="np-preset-btn" id="jax-ins-export">Export .GLB</button>
    </div>
    <div class="np-info" id="jax-ins-info">Initializing @jax-js/jax runtime…</div>
  `;

  const infoEl = container.querySelector('#jax-ins-info');
  const cmapEl = container.querySelector('#jax-ins-cmap');
  const sampleEl = container.querySelector('#jax-ins-sample');
  const mgr = createMaterialBackupManager();
  let disposed = false;
  let running = false;

  async function runInsolation() {
    if (running || disposed) return;
    const root = getTargetRoot(ctx);
    if (!root || !root.children.length) {
      infoEl.textContent = 'No model loaded on stage.';
      return;
    }

    running = true;
    infoEl.textContent = 'Computing annual irradiance via @jax-js/jax…';
    try {
      const rt = await ensureJaxRuntime();
      if (disposed) return;

      mgr.backup(root);
      root.updateMatrixWorld(true);

      const mode = sampleEl.value || 'monthly24';
      const cmap = cmapEl.value || 'solar';
      const { sunT, hoursCount, weight, site } = collectSolarDirs(ctx, mode);
      const sunH = sunT.length / 3;
      const sunArr = rt.np.array(sunT, { shape: [3, sunH], dtype: rt.np.float32 });

      try {
        await new Promise((r) => setTimeout(r, 0));
        if (disposed) return;

        const targets = [];
        root.traverse((obj) => {
          if ((obj.isMesh || obj.isPoints) && obj.geometry?.attributes?.position) {
            targets.push(obj);
          }
        });

        const t0 = performance.now();
        const boxCenter = new THREE.Box3().setFromObject(root).getCenter(new THREE.Vector3());
        const vTmp = new THREE.Vector3();
        const nMat = new THREE.Matrix3();
        let totalVerts = 0;
        let maxVal = 0;
        let sumVal = 0;
        const results = [];

        for (const obj of targets) {
          if (disposed) break;
          const geo = obj.geometry;
          const pos = geo.attributes.position;
          const count = pos.count;
          totalVerts += count;

          let normAttr = geo.attributes.normal;
          if (obj.isMesh && !normAttr) {
            geo.computeVertexNormals();
            normAttr = geo.attributes.normal;
          }
          nMat.getNormalMatrix(obj.matrixWorld);

          const worldNormals = new Float32Array(count * 3);
          for (let i = 0; i < count; i++) {
            if (normAttr) {
              vTmp.fromBufferAttribute(normAttr, i).applyMatrix3(nMat).normalize();
            } else {
              vTmp.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld).sub(boxCenter);
              vTmp.y = Math.max(vTmp.y, 0.25);
              vTmp.normalize();
            }
            worldNormals[i * 3] = vTmp.x;
            worldNormals[i * 3 + 1] = vTmp.y;
            worldNormals[i * 3 + 2] = vTmp.z;
          }

          const irr = new Float32Array(count);
          const CHUNK = 4096;
          for (let start = 0; start < count; start += CHUNK) {
            if (disposed) break;
            const len = Math.min(CHUNK, count - start);
            const sliceNormals = worldNormals.subarray(start * 3, (start + len) * 3);
            const nArr = rt.np.array(new Float32Array(sliceNormals), { shape: [len, 3], dtype: rt.np.float32 });
            const dots = rt.np.matmul(nArr, sunArr.ref);
            const positive = rt.nn.relu(dots);
            const summed = positive.sum(1);
            const vals = await summed.data();
            for (let j = 0; j < len; j++) {
              const val = vals[j] * weight;
              irr[start + j] = val;
              if (val > maxVal) maxVal = val;
              sumVal += val;
            }
            if (start + CHUNK < count) {
              await new Promise((r) => setTimeout(r, 0));
            }
          }
          results.push({ obj, irr });
        }
        if (disposed) return;

        const normDenom = maxVal > 1e-6 ? maxVal : 1;
        for (const { obj, irr } of results) {
          const count = irr.length;
          const colors = new Float32Array(count * 3);
          for (let i = 0; i < count; i++) {
            const [r, g, b] = sampleColormap(irr[i] / normDenom, cmap);
            colors[i * 3] = r;
            colors[i * 3 + 1] = g;
            colors[i * 3 + 2] = b;
          }
          obj.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
          if (obj.isMesh) {
            obj.material = mgr.trackMaterial(
              new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, metalness: 0.05 })
            );
          } else if (obj.isPoints) {
            obj.material = mgr.trackMaterial(
              new THREE.PointsMaterial({ vertexColors: true, size: 0.032 })
            );
          }
        }

        const elapsedMs = performance.now() - t0;
        const meanVal = totalVerts ? sumVal / totalVerts : 0;
        ctx.renderer.shadowMap.needsUpdate = true;
        ctx.requestRender();

        infoEl.textContent =
          `Device: ${rt.device} · ${totalVerts.toLocaleString('en-US')} verts\n` +
          `Lat ${site.lat.toFixed(1)}° · Daylight ~${hoursCount} hr/yr\n` +
          `Peak: ${maxVal.toFixed(0)} · Mean: ${meanVal.toFixed(0)} (${elapsedMs.toFixed(1)} ms)`;
      } finally {
        sunArr.dispose();
      }
    } catch (err) {
      if (!disposed) infoEl.textContent = `Insolation error: ${err.message}`;
    } finally {
      running = false;
    }
  }

  container.querySelector('#jax-ins-run').addEventListener('click', runInsolation);
  cmapEl.addEventListener('change', runInsolation);
  container.querySelector('#jax-ins-restore').addEventListener('click', () => {
    mgr.restore(ctx);
    infoEl.textContent = 'Restored original stage materials.';
  });
  container.querySelector('#jax-ins-export').addEventListener('click', () => {
    const root = getTargetRoot(ctx);
    ctx.exportObjectAsGlb?.(root, 'stage_solar_insolation.glb');
  });

  setTimeout(() => runInsolation(), 0);

  return {
    cleanup() {
      disposed = true;
      mgr.restore(ctx);
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Tool 2: GPU/WASM Point-Cloud PCA & Auto-Level
// ═══════════════════════════════════════════════════════════════════════════
export function initJaxPca(container, ctx) {
  container.innerHTML = `
    <div class="np-section">Principal Component Analysis (jax-js)</div>
    <div class="np-row">
      <label>Vertex Sample Limit</label>
      <select id="jax-pca-limit" class="np-select">
        <option value="10000" selected>10,000 pts (fast)</option>
        <option value="50000">50,000 pts (dense)</option>
      </select>
    </div>
    <div class="np-row np-check-row">
      <label><input type="checkbox" id="jax-pca-axes" checked> Show OBB &amp; PC Axes</label>
    </div>
    <div class="np-presets" style="margin-bottom:8px;">
      <button type="button" class="np-preset-btn" id="jax-pca-run">Compute PCA</button>
      <button type="button" class="np-preset-btn" id="jax-pca-level">Auto-Level (PC3→+Y)</button>
      <button type="button" class="np-preset-btn" id="jax-pca-reset">Reset Pose</button>
    </div>
    <div class="np-info" id="jax-pca-info">Initializing @jax-js/jax PCA…</div>
  `;

  const infoEl = container.querySelector('#jax-pca-info');
  const limitEl = container.querySelector('#jax-pca-limit');
  const axesChk = container.querySelector('#jax-pca-axes');

  const pcaGroup = new THREE.Group();
  ctx.scene.add(pcaGroup);

  const origPoses = new WeakMap();
  let lastPca = null;
  let disposed = false;
  let running = false;

  function clearPcaGroup() {
    while (pcaGroup.children.length) {
      const c = pcaGroup.children[0];
      pcaGroup.remove(c);
      c.traverse((o) => {
        o.geometry?.dispose?.();
        if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose?.());
        else o.material?.dispose?.();
      });
    }
  }

  function renderPcaOverlay(sampleData, mean, pcs) {
    clearPcaGroup();
    if (!axesChk.checked) {
      ctx.requestRender();
      return;
    }

    const mVec = new THREE.Vector3(mean[0], mean[1], mean[2]);
    const basis = pcs.map((c) => new THREE.Vector3(c[0], c[1], c[2]).normalize());
    const minE = [Infinity, Infinity, Infinity];
    const maxE = [-Infinity, -Infinity, -Infinity];
    const tmp = new THREE.Vector3();

    for (let i = 0; i < sampleData.length; i += 3) {
      tmp.set(sampleData[i] - mVec.x, sampleData[i + 1] - mVec.y, sampleData[i + 2] - mVec.z);
      for (let k = 0; k < 3; k++) {
        const proj = tmp.dot(basis[k]);
        if (proj < minE[k]) minE[k] = proj;
        if (proj > maxE[k]) maxE[k] = proj;
      }
    }

    // Draw PC1 (red), PC2 (teal), PC3 (violet) axes
    const colors = [0xef4444, 0x14b8a6, 0x8b5cf6];
    for (let k = 0; k < 3; k++) {
      const len = Math.max(0.45, (maxE[k] - minE[k]) * 0.55);
      pcaGroup.add(new THREE.ArrowHelper(basis[k], mVec, len, colors[k], 0.16, 0.08));
    }

    // Oriented Bounding Box wireframe in PC basis
    const corners = [];
    for (let sx = 0; sx < 2; sx++) {
      for (let sy = 0; sy < 2; sy++) {
        for (let sz = 0; sz < 2; sz++) {
          const p = mVec.clone()
            .addScaledVector(basis[0], sx ? maxE[0] : minE[0])
            .addScaledVector(basis[1], sy ? maxE[1] : minE[1])
            .addScaledVector(basis[2], sz ? maxE[2] : minE[2]);
          corners.push(p);
        }
      }
    }
    const edgePairs = [
      [0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3],
      [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]
    ];
    const linePts = [];
    for (const [a, b] of edgePairs) {
      linePts.push(corners[a].x, corners[a].y, corners[a].z, corners[b].x, corners[b].y, corners[b].z);
    }
    const obbGeo = new THREE.BufferGeometry();
    obbGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePts, 3));
    const obbLines = new THREE.LineSegments(obbGeo, new THREE.LineBasicMaterial({ color: 0x38bdf8 }));
    pcaGroup.add(obbLines);
    ctx.requestRender();

    return [maxE[0] - minE[0], maxE[1] - minE[1], maxE[2] - minE[2]];
  }

  async function computePca() {
    if (running || disposed) return;
    const root = getTargetRoot(ctx);
    const child = root?.children?.[0];
    if (!child) {
      infoEl.textContent = 'No model loaded on stage.';
      return;
    }
    if (!origPoses.has(child)) {
      origPoses.set(child, {
        position: child.position.clone(),
        quaternion: child.quaternion.clone()
      });
    }

    running = true;
    infoEl.textContent = 'Running np.linalg.eigh in @jax-js/jax…';
    try {
      const rt = await ensureJaxRuntime();
      if (disposed) return;

      const limit = parseInt(limitEl.value, 10) || 10000;
      const data = extractWorldPositions(root, limit);
      const count = Math.floor(data.length / 3);
      if (count < 3) {
        infoEl.textContent = 'Stage asset has too few vertices for PCA.';
        return;
      }

      const t0 = performance.now();
      const x = rt.np.array(data, { shape: [count, 3], dtype: rt.np.float32 });
      const mean = rt.np.mean(x.ref, 0);
      const centered = x.ref.sub(mean.ref.reshape([1, 3]));
      const cov = rt.np.matmul(rt.np.matrixTranspose(centered.ref), centered.ref).div(count - 1);
      const [valuesAsc, vectorsAsc] = rt.np.linalg.eigh(cov, { symmetrizeInput: false });
      await rt.blockUntilReady([valuesAsc, vectorsAsc]);
      const elapsedMs = performance.now() - t0;

      const valsRaw = await valuesAsc.ref.jsAsync();
      const vecsRaw = await vectorsAsc.ref.jsAsync();
      const meanRaw = await mean.ref.jsAsync();

      x.dispose();
      mean.dispose();
      centered.dispose();
      valuesAsc.dispose();
      vectorsAsc.dispose();
      if (disposed) return;

      const order = [2, 1, 0];
      const values = order.map((idx) => Math.max(0, valsRaw[idx] || 0));
      const pcs = order.map((idx) => {
        const vx = vecsRaw[0][idx];
        const vy = vecsRaw[1][idx];
        const vz = vecsRaw[2][idx];
        const len = Math.hypot(vx, vy, vz) || 1;
        return [vx / len, vy / len, vz / len];
      });
      // Orient minor axis PC3 upward (+Y)
      if (pcs[2][1] < 0) pcs[2] = [-pcs[2][0], -pcs[2][1], -pcs[2][2]];
      // Ensure right-handed orthonormal triad: PC1 x PC2 aligns with PC3
      const v0 = new THREE.Vector3(...pcs[0]);
      const v2 = new THREE.Vector3(...pcs[2]);
      const v1 = new THREE.Vector3().crossVectors(v2, v0).normalize();
      pcs[1] = [v1.x, v1.y, v1.z];

      lastPca = { data, mean: meanRaw, pcs, values, elapsedMs, count, device: rt.device };
      const extents = renderPcaOverlay(data, meanRaw, pcs) || [0, 0, 0];
      const totalVar = Math.max(1e-8, values[0] + values[1] + values[2]);
      infoEl.textContent =
        `Device: ${rt.device} · ${count.toLocaleString('en-US')} pts (${elapsedMs.toFixed(1)} ms)\n` +
        `PC1: ${((values[0] / totalVar) * 100).toFixed(1)}% · PC2: ${((values[1] / totalVar) * 100).toFixed(1)}% · PC3: ${((values[2] / totalVar) * 100).toFixed(1)}%\n` +
        `OBB: ${extents[0].toFixed(2)} × ${extents[1].toFixed(2)} × ${extents[2].toFixed(2)} m`;
    } catch (err) {
      if (!disposed) infoEl.textContent = `PCA error: ${err.message}`;
    } finally {
      running = false;
    }
  }

  async function autoLevel() {
    if (!lastPca) await computePca();
    const root = getTargetRoot(ctx);
    const child = root?.children?.[0];
    if (!lastPca || !child) return;

    const e1 = new THREE.Vector3(...lastPca.pcs[0]).normalize();
    const e2 = new THREE.Vector3(...lastPca.pcs[2]).normalize(); // PC3 -> world +Y
    if (e2.y < 0) e2.negate();
    const e3 = new THREE.Vector3().crossVectors(e1, e2).normalize();
    e1.crossVectors(e2, e3).normalize();

    const basisMat = new THREE.Matrix4().makeBasis(e1, e2, e3);
    const rotAlign = new THREE.Quaternion().setFromRotationMatrix(basisMat).invert();

    child.quaternion.premultiply(rotAlign);
    child.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(child);
    const center = new THREE.Vector3();
    box.getCenter(center);
    child.position.x -= center.x;
    child.position.z -= center.z;
    child.position.y += -box.min.y + 0.02;
    ctx.renderer.shadowMap.needsUpdate = true;
    ctx.requestRender();
    await computePca();
  }

  async function resetPose() {
    const root = getTargetRoot(ctx);
    const child = root?.children?.[0];
    if (!child || !origPoses.has(child)) return;
    const orig = origPoses.get(child);
    child.position.copy(orig.position);
    child.quaternion.copy(orig.quaternion);
    ctx.renderer.shadowMap.needsUpdate = true;
    ctx.requestRender();
    await computePca();
  }

  container.querySelector('#jax-pca-run').addEventListener('click', computePca);
  container.querySelector('#jax-pca-level').addEventListener('click', autoLevel);
  container.querySelector('#jax-pca-reset').addEventListener('click', resetPose);
  axesChk.addEventListener('change', () => {
    if (lastPca) renderPcaOverlay(lastPca.data, lastPca.mean, lastPca.pcs);
  });

  setTimeout(() => computePca(), 0);

  return {
    cleanup() {
      disposed = true;
      clearPcaGroup();
      ctx.scene.remove(pcaGroup);
      ctx.requestRender();
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Tool 3: Geodesics in Heat (Sparse Conjugate Gradient via jax-js)
// ═══════════════════════════════════════════════════════════════════════════
function weldBufferGeometries(root) {
  const positions = [];
  const faces = [];
  const welded = new Map();
  const tmp = new THREE.Vector3();
  root.updateMatrixWorld(true);

  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
    const pos = obj.geometry.attributes.position;
    const idx = obj.geometry.getIndex();
    const count = idx ? idx.count : pos.count;
    const addVert = (vi) => {
      tmp.fromBufferAttribute(pos, vi).applyMatrix4(obj.matrixWorld);
      const key = `${tmp.x.toFixed(4)},${tmp.y.toFixed(4)},${tmp.z.toFixed(4)}`;
      if (welded.has(key)) return welded.get(key);
      const id = positions.length / 3;
      positions.push(tmp.x, tmp.y, tmp.z);
      welded.set(key, id);
      return id;
    };
    for (let i = 0; i <= count - 3; i += 3) {
      const a = addVert(idx ? idx.getX(i) : i);
      const b = addVert(idx ? idx.getX(i + 1) : i + 1);
      const c = addVert(idx ? idx.getX(i + 2) : i + 2);
      if (a !== b && b !== c && c !== a) faces.push(a, b, c);
    }
  });
  return { positions: new Float32Array(positions), faces: new Int32Array(faces) };
}

function makeProceduralTorusRaw() {
  const segU = 36;
  const segV = 24;
  const R = 1.35;
  const r = 0.52;
  const positions = [];
  const faces = [];
  for (let iu = 0; iu < segU; iu++) {
    const u = (iu / segU) * Math.PI * 2;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    for (let iv = 0; iv < segV; iv++) {
      const v = (iv / segV) * Math.PI * 2;
      const rad = R + r * Math.cos(v);
      positions.push(rad * cu, 1.35 + r * Math.sin(v), rad * su);
    }
  }
  for (let iu = 0; iu < segU; iu++) {
    const nu = (iu + 1) % segU;
    for (let iv = 0; iv < segV; iv++) {
      const nv = (iv + 1) % segV;
      const a = iu * segV + iv;
      const b = nu * segV + iv;
      const c = nu * segV + nv;
      const d = iu * segV + nv;
      faces.push(a, c, b, a, d, c);
    }
  }
  return { positions: new Float32Array(positions), faces: new Int32Array(faces) };
}

function makeProceduralSphereRaw() {
  const geo = new THREE.SphereGeometry(1.4, 36, 24);
  const g = new THREE.Group();
  const m = new THREE.Mesh(geo);
  m.position.set(0, 1.5, 0);
  g.add(m);
  const raw = weldBufferGeometries(g);
  geo.dispose();
  return raw;
}

function buildCotanMeshData(rawPositions, rawFaces) {
  const vertexCount = rawPositions.length / 3;
  const EPS = 1e-8;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => Math.hypot(a[0], a[1], a[2]);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const vert = (i) => [rawPositions[i * 3], rawPositions[i * 3 + 1], rawPositions[i * 3 + 2]];

  const validFaces = [];
  for (let i = 0; i < rawFaces.length; i += 3) {
    const a = rawFaces[i], b = rawFaces[i + 1], c = rawFaces[i + 2];
    if (a === b || b === c || c === a) continue;
    if (norm(cross(sub(vert(b), vert(a)), sub(vert(c), vert(a)))) > EPS) {
      validFaces.push(a, b, c);
    }
  }
  const faces = new Int32Array(validFaces);
  const faceCount = faces.length / 3;
  const gradBasis = new Float32Array(faceCount * 9);
  const mass = new Float32Array(vertexCount);
  const adj = Array.from({ length: vertexCount }, () => new Map());
  const inc = Array.from({ length: vertexCount }, () => []);

  let edgeSum = 0;
  let edgeCnt = 0;

  for (let f = 0; f < faceCount; f++) {
    const i0 = faces[f * 3], i1 = faces[f * 3 + 1], i2 = faces[f * 3 + 2];
    const p0 = vert(i0), p1 = vert(i1), p2 = vert(i2);
    const n = cross(sub(p1, p0), sub(p2, p0));
    const area2 = Math.max(norm(n), EPS);
    const area = 0.5 * area2;
    const invN2 = 1 / (area2 * area2);
    const grads = [
      scale(cross(n, sub(p2, p1)), invN2),
      scale(cross(n, sub(p0, p2)), invN2),
      scale(cross(n, sub(p1, p0)), invN2)
    ];
    for (let k = 0; k < 3; k++) {
      gradBasis[f * 9 + k * 3] = grads[k][0];
      gradBasis[f * 9 + k * 3 + 1] = grads[k][1];
      gradBasis[f * 9 + k * 3 + 2] = grads[k][2];
    }
    [i0, i1, i2].forEach((vx, k) => {
      mass[vx] += area / 3;
      inc[vx].push({ face: f, area, grad: grads[k] });
    });

    const cot0 = dot(sub(p1, p0), sub(p2, p0)) / area2;
    const cot1 = dot(sub(p0, p1), sub(p2, p1)) / area2;
    const cot2 = dot(sub(p0, p2), sub(p1, p2)) / area2;
    for (const [a, b, rawW] of [[i1, i2, cot0 * 0.5], [i0, i2, cot1 * 0.5], [i0, i1, cot2 * 0.5]]) {
      const w = Number.isFinite(rawW) ? Math.max(0, rawW) : 0;
      adj[a].set(b, (adj[a].get(b) || 0) + w);
      adj[b].set(a, (adj[b].get(a) || 0) + w);
      edgeSum += norm(sub(vert(a), vert(b)));
      edgeCnt++;
    }
  }

  for (let v = 0; v < vertexCount; v++) {
    if (mass[v] <= 1e-10) mass[v] = 1e-6;
  }

  const maxDegree = Math.max(1, ...adj.map((m) => m.size));
  const neighbors = new Int32Array(vertexCount * maxDegree);
  const weights = new Float32Array(vertexCount * maxDegree);
  for (let v = 0; v < vertexCount; v++) {
    neighbors.fill(v, v * maxDegree, (v + 1) * maxDegree);
    let k = 0;
    for (const [nb, w] of adj[v]) {
      neighbors[v * maxDegree + k] = nb;
      weights[v * maxDegree + k] = w;
      k++;
    }
  }

  const maxIncident = Math.max(1, ...inc.map((r) => r.length));
  const incidentFaces = new Int32Array(vertexCount * maxIncident);
  const incidentAreas = new Float32Array(vertexCount * maxIncident);
  const incidentGrad = new Float32Array(vertexCount * maxIncident * 3);
  for (let v = 0; v < vertexCount; v++) {
    for (let k = 0; k < inc[v].length; k++) {
      const it = inc[v][k];
      incidentFaces[v * maxIncident + k] = it.face;
      incidentAreas[v * maxIncident + k] = it.area;
      incidentGrad[(v * maxIncident + k) * 3] = it.grad[0];
      incidentGrad[(v * maxIncident + k) * 3 + 1] = it.grad[1];
      incidentGrad[(v * maxIncident + k) * 3 + 2] = it.grad[2];
    }
  }

  return {
    vertexCount,
    faceCount,
    maxDegree,
    maxIncident,
    positions: rawPositions,
    faces,
    neighbors,
    weights,
    mass,
    gradBasis,
    incidentFaces,
    incidentAreas,
    incidentGrad,
    meanEdgeLength: edgeCnt ? edgeSum / edgeCnt : 0.1
  };
}

function makeSparseCgSolver(rt, data) {
  const { np, jit } = rt;
  const V = data.vertexCount;
  const EPS = 1e-8;
  const neighbors = np.array(data.neighbors, { shape: [V, data.maxDegree], dtype: np.int32 });
  const weights = np.array(data.weights, { shape: [V, data.maxDegree], dtype: np.float32 });
  const mass = np.array(data.mass, { shape: [V], dtype: np.float32 });
  const faceIndices = np.array(data.faces, { shape: [data.faceCount, 3], dtype: np.int32 });
  const gradBasis = np.array(data.gradBasis, { shape: [data.faceCount, 3, 3], dtype: np.float32 });
  const incidentFaces = np.array(data.incidentFaces, { shape: [V, data.maxIncident], dtype: np.int32 });
  const incidentAreas = np.array(data.incidentAreas, { shape: [V, data.maxIncident], dtype: np.float32 });
  const incidentGrad = np.array(data.incidentGrad, { shape: [V, data.maxIncident, 3], dtype: np.float32 });
  const vertexIds = np.arange(V, undefined, undefined, { dtype: np.int32 });

  function laplace(x) {
    const nb = np.take(x.ref, neighbors.ref);
    const center = x.reshape([V, 1]);
    return weights.ref.mul(center.sub(nb)).sum(1);
  }
  function heatMatvec(x, time) {
    return mass.ref.mul(x.ref).add(laplace(x).mul(time));
  }
  function poissonMatvec(x, reg) {
    return laplace(x.ref).add(mass.ref.mul(x).mul(reg));
  }
  function makeCgStep(matvec) {
    return (x, r, p, rsold, param) => {
      const ap = matvec(p.ref, param);
      const denom = np.dot(p.ref, ap.ref).add(1e-12);
      const alpha = rsold.ref.div(denom);
      const nextX = x.add(p.ref.mul(alpha.ref));
      const nextR = r.sub(ap.mul(alpha));
      const rsnew = np.dot(nextR.ref, nextR.ref);
      const beta = rsnew.ref.div(rsold);
      const nextP = nextR.ref.add(p.mul(beta));
      return [nextX, nextR, nextP, rsnew];
    };
  }
  const heatStep = makeCgStep(heatMatvec);
  const poissonStep = makeCgStep(poissonMatvec);

  const computeDivergence = jit((u) => {
    const faceU = np.take(u, faceIndices.ref);
    const gradU = faceU.slice([], [], null).mul(gradBasis.ref).sum(1);
    const len = np.sqrt(gradU.ref.mul(gradU.ref).sum(1, { keepdims: true }).add(EPS)).add(EPS);
    const field = gradU.mul(-1).div(len);
    const incField = np.take(field, incidentFaces.ref, 0);
    return incField.mul(incidentGrad.ref).sum(2).mul(incidentAreas.ref).sum(1).mul(-1);
  });
  const centerVector = jit((x) => x.sub(x.ref.mean()));
  const sourceVector = jit((idx) => vertexIds.ref.equal(idx).astype(np.float32));

  const heatRunners = new Map();
  const poissonRunners = new Map();

  function getRunner(cache, iters, stepFn) {
    let r = cache.get(iters);
    if (!r) {
      r = jit((b, param) => {
        let x = np.zeros([V], { dtype: np.float32 });
        let rem = b;
        let p = rem.ref;
        let rs = np.dot(rem.ref, rem.ref);
        for (let i = 0; i < iters; i++) {
          [x, rem, p, rs] = stepFn(x, rem, p, rs, param.ref);
        }
        rem.dispose();
        p.dispose();
        rs.dispose();
        param.dispose();
        return x;
      });
      cache.set(iters, r);
    }
    return r;
  }

  return {
    async solve(seedIdx, heatScale, iterations) {
      const heatTime = np.array(data.meanEdgeLength ** 2 * heatScale, { dtype: np.float32 });
      const reg = np.array(1e-5, { dtype: np.float32 });
      const src = np.array(seedIdx, { dtype: np.int32 });
      const heat = getRunner(heatRunners, iterations, heatStep)(sourceVector(src), heatTime);
      const div = centerVector(computeDivergence(heat));
      const phi = getRunner(poissonRunners, iterations, poissonStep)(div, reg);
      const raw = await phi.data();
      let minPhi = Infinity;
      let maxPhi = -Infinity;
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] < minPhi) minPhi = raw[i];
        if (raw[i] > maxPhi) maxPhi = raw[i];
      }
      const out = new Float32Array(raw.length);
      for (let i = 0; i < raw.length; i++) out[i] = raw[i] - minPhi;
      return { values: out, span: Math.max(1e-6, maxPhi - minPhi) };
    },
    dispose() {
      neighbors.dispose();
      weights.dispose();
      mass.dispose();
      faceIndices.dispose();
      gradBasis.dispose();
      incidentFaces.dispose();
      incidentAreas.dispose();
      incidentGrad.dispose();
      vertexIds.dispose();
      sourceVector.dispose();
      computeDivergence.dispose();
      centerVector.dispose();
      for (const fn of heatRunners.values()) fn.dispose();
      for (const fn of poissonRunners.values()) fn.dispose();
    }
  };
}

export function initJaxGeodesics(container, ctx) {
  container.innerHTML = `
    <div class="np-section">Geodesics in Heat (Sparse CG)</div>
    <div class="np-row">
      <label>Target Mesh</label>
      <select id="jax-geo-source" class="np-select">
        <option value="auto" selected>Auto (Stage &le;12k verts else Torus)</option>
        <option value="torus">Built-in Torus (864v)</option>
        <option value="sphere">Built-in Sphere (842v)</option>
        <option value="stage">Force Active Stage Mesh</option>
      </select>
    </div>
    <div class="np-row"><label>Heat Scale <span class="np-val" id="jax-geo-scale-val">1.2</span></label>
      <input type="range" id="jax-geo-scale" min="0.5" max="3.0" step="0.1" value="1.2"></div>
    <div class="np-row"><label>CG Iterations <span class="np-val" id="jax-geo-iter-val">32</span></label>
      <input type="range" id="jax-geo-iter" min="16" max="64" step="8" value="32"></div>
    <div class="np-row"><label>Contour Bands <span class="np-val" id="jax-geo-bands-val">14</span></label>
      <input type="range" id="jax-geo-bands" min="6" max="24" step="2" value="14"></div>
    <div class="np-presets" style="margin-bottom:8px;">
      <button type="button" class="np-preset-btn" id="jax-geo-rand">Random Seed</button>
      <button type="button" class="np-preset-btn" id="jax-geo-restore">Restore Stage</button>
    </div>
    <div class="np-info" id="jax-geo-info">Preparing geodesic mesh…</div>
  `;

  const infoEl = container.querySelector('#jax-geo-info');
  const sourceEl = container.querySelector('#jax-geo-source');
  const scaleEl = container.querySelector('#jax-geo-scale');
  const iterEl = container.querySelector('#jax-geo-iter');
  const bandsEl = container.querySelector('#jax-geo-bands');

  const geoGroup = new THREE.Group();
  ctx.scene.add(geoGroup);

  let meshData = null;
  let solver = null;
  let displayMesh = null;
  let seedMarker = null;
  let seedIdx = 0;
  let activeLabel = '';
  let lastSolved = null;
  let disposed = false;
  let solving = false;

  function clearGeoGroup() {
    while (geoGroup.children.length) {
      const c = geoGroup.children[0];
      geoGroup.remove(c);
      c.geometry?.dispose?.();
      c.material?.dispose?.();
    }
    displayMesh = null;
    seedMarker = null;
  }

  function paintGeodesicColors() {
    if (!displayMesh || !lastSolved) return;
    const { values, span } = lastSolved;
    const bands = parseInt(bandsEl.value, 10) || 14;
    const colors = new Float32Array(values.length * 3);
    for (let i = 0; i < values.length; i++) {
      const t = Math.max(0, Math.min(1, values[i] / span));
      const [r, g, b] = sampleColormap(1 - t, 'inferno');
      const stripe = Math.abs(Math.sin(t * bands * Math.PI)) < 0.085 ? 0.28 : 1.0;
      colors[i * 3] = r * stripe;
      colors[i * 3 + 1] = g * stripe;
      colors[i * 3 + 2] = b * stripe;
    }
    displayMesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    if (seedMarker) {
      seedMarker.position.set(
        meshData.positions[seedIdx * 3],
        meshData.positions[seedIdx * 3 + 1],
        meshData.positions[seedIdx * 3 + 2]
      );
      seedMarker.visible = true;
    }
    ctx.renderer.shadowMap.needsUpdate = true;
    ctx.requestRender();
  }

  async function rebuildSolverAndSolve() {
    if (solving || disposed) return;
    solving = true;
    try {
      const rt = await ensureJaxRuntime();
      if (disposed) return;

      const mode = sourceEl.value;
      const root = getTargetRoot(ctx);
      let raw = null;
      if (mode === 'stage') {
        const stageRaw = root ? weldBufferGeometries(root) : null;
        if (stageRaw && stageRaw.faces.length >= 3) {
          raw = stageRaw;
          activeLabel = 'Stage Mesh';
        }
      } else if (mode === 'auto' && root) {
        const stageRaw = weldBufferGeometries(root);
        if (stageRaw.faces.length >= 3 && stageRaw.positions.length / 3 <= 12000) {
          raw = stageRaw;
          activeLabel = 'Stage Mesh';
        }
      }
      if (!raw) {
        if (mode === 'sphere') {
          raw = makeProceduralSphereRaw();
          activeLabel = 'Sphere';
        } else {
          raw = makeProceduralTorusRaw();
          activeLabel = 'Torus';
        }
      }

      solver?.dispose?.();
      clearGeoGroup();

      meshData = buildCotanMeshData(raw.positions, raw.faces);
      solver = makeSparseCgSolver(rt, meshData);

      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(meshData.positions, 3));
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(meshData.faces), 1));
      g.computeVertexNormals();
      displayMesh = new THREE.Mesh(
        g,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05 })
      );
      displayMesh.castShadow = true;
      displayMesh.receiveShadow = true;
      geoGroup.add(displayMesh);

      seedMarker = new THREE.Mesh(
        new THREE.SphereGeometry(0.055, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0xfef08a })
      );
      geoGroup.add(seedMarker);

      if (ctx.stageGroup) ctx.stageGroup.visible = false;
      seedIdx = seedIdx % meshData.vertexCount;
      await solveCurrentSeed();
    } catch (err) {
      if (!disposed) infoEl.textContent = `Geodesic error: ${err.message}`;
    } finally {
      solving = false;
    }
  }

  async function solveCurrentSeed() {
    if (!solver || !meshData || disposed) return;
    const rt = await ensureJaxRuntime();
    const heatScale = parseFloat(scaleEl.value);
    const iters = parseInt(iterEl.value, 10);
    container.querySelector('#jax-geo-scale-val').textContent = heatScale.toFixed(1);
    container.querySelector('#jax-geo-iter-val').textContent = iters;
    container.querySelector('#jax-geo-bands-val').textContent = bandsEl.value;

    const t0 = performance.now();
    lastSolved = await solver.solve(seedIdx, heatScale, iters);
    const elapsedMs = performance.now() - t0;
    if (disposed) return;

    paintGeodesicColors();
    infoEl.textContent =
      `Device: ${rt.device} · CG ${iters} iters\n` +
      `Mesh: ${activeLabel} (${meshData.vertexCount.toLocaleString('en-US')}v / ${meshData.faceCount.toLocaleString('en-US')}f)\n` +
      `Seed #${seedIdx} · Span ${lastSolved.span.toFixed(2)} (${elapsedMs.toFixed(1)} ms)\nClick mesh surface to move seed`;
  }

  // Click mesh to place geodesic source seed (ignoring OrbitControls drags > 5px)
  const raycaster = new THREE.Raycaster();
  let downX = 0;
  let downY = 0;
  const onPointerDown = (e) => { downX = e.clientX; downY = e.clientY; };
  const onPointerUp = (e) => {
    if (!displayMesh || !meshData) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
    const rect = ctx.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, ctx.camera);
    const hits = raycaster.intersectObject(displayMesh, false);
    if (!hits.length) return;
    const hit = hits[0];
    const f = hit.face;
    if (!f) return;
    const cand = [f.a, f.b, f.c];
    let bestV = cand[0];
    let bestD = Infinity;
    const pv = new THREE.Vector3();
    for (const vi of cand) {
      pv.set(meshData.positions[vi * 3], meshData.positions[vi * 3 + 1], meshData.positions[vi * 3 + 2]);
      const d = pv.distanceToSquared(hit.point);
      if (d < bestD) { bestD = d; bestV = vi; }
    }
    seedIdx = bestV;
    solveCurrentSeed();
  };
  ctx.renderer.domElement.addEventListener('pointerdown', onPointerDown);
  ctx.renderer.domElement.addEventListener('pointerup', onPointerUp);

  sourceEl.addEventListener('change', rebuildSolverAndSolve);
  scaleEl.addEventListener('input', solveCurrentSeed);
  iterEl.addEventListener('input', solveCurrentSeed);
  bandsEl.addEventListener('input', () => {
    container.querySelector('#jax-geo-bands-val').textContent = bandsEl.value;
    paintGeodesicColors();
  });
  container.querySelector('#jax-geo-rand').addEventListener('click', () => {
    if (!meshData) return;
    seedIdx = Math.floor(Math.random() * meshData.vertexCount);
    solveCurrentSeed();
  });
  container.querySelector('#jax-geo-restore').addEventListener('click', () => {
    clearGeoGroup();
    if (ctx.stageGroup) ctx.stageGroup.visible = true;
    ctx.renderer.shadowMap.needsUpdate = true;
    ctx.requestRender();
    infoEl.textContent = 'Restored original stage visibility.';
  });

  setTimeout(() => rebuildSolverAndSolve(), 0);

  return {
    cleanup() {
      disposed = true;
      ctx.renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      ctx.renderer.domElement.removeEventListener('pointerup', onPointerUp);
      solver?.dispose?.();
      clearGeoGroup();
      ctx.scene.remove(geoGroup);
      if (ctx.stageGroup) ctx.stageGroup.visible = true;
      ctx.renderer.shadowMap.needsUpdate = true;
      ctx.requestRender();
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Tool 4: Differentiable Gielis Superformula Solar Optimizer
// ═══════════════════════════════════════════════════════════════════════════
export function initJaxOptimize(container, ctx) {
  container.innerHTML = `
    <div class="np-section">Solar Form Optimizer (valueAndGrad)</div>
    <div class="np-row">
      <label>Objective</label>
      <select id="jax-opt-obj" class="np-select">
        <option value="max" selected>Maximize Solar Exposure</option>
        <option value="min">Minimize / Self-Shade</option>
      </select>
    </div>
    <div class="np-row"><label>Symmetry m <span class="np-val" id="jax-opt-m-val">5</span></label>
      <input type="range" id="jax-opt-m" min="3" max="10" step="1" value="5"></div>
    <div class="np-row"><label>Learning Rate <span class="np-val" id="jax-opt-lr-val">0.15</span></label>
      <input type="range" id="jax-opt-lr" min="0.05" max="0.35" step="0.05" value="0.15"></div>
    <div class="np-presets" style="margin-bottom:8px;">
      <button type="button" class="np-preset-btn" id="jax-opt-step">Step ×1</button>
      <button type="button" class="np-preset-btn" id="jax-opt-run">Run 15 Steps</button>
      <button type="button" class="np-preset-btn" id="jax-opt-pin">Pin to Stage</button>
      <button type="button" class="np-preset-btn" id="jax-opt-export">Export .GLB</button>
    </div>
    <div class="np-info" id="jax-opt-info">Click Step or Run 15 Steps to differentiate Gielis parameters.</div>
  `;

  const infoEl = container.querySelector('#jax-opt-info');
  const objEl = container.querySelector('#jax-opt-obj');
  const mEl = container.querySelector('#jax-opt-m');
  const lrEl = container.querySelector('#jax-opt-lr');

  let previewMesh = null;
  let stepNum = 0;
  let disposed = false;
  let running = false;

  // Unconstrained logits mapped via 0.4 + softplus(u) to [0.4, ...]
  let u = [0.6, 1.4, 1.4];
  let mAdam = [0, 0, 0];
  let vAdam = [0, 0, 0];
  const softplusJs = (x) => (x > 20 ? x : Math.log1p(Math.exp(x)));
  const getCurrentParams = () => u.map((val) => 0.4 + softplusJs(val));

  function updatePreviewMesh() {
    const m = parseFloat(mEl.value);
    const [n1, n2, n3] = getCurrentParams();
    const geo = ctx.buildSuperMesh(m, 1, 1, n1, n2, n3, m, 1, 1, n1, n2, n3, 40);
    if (previewMesh) {
      ctx.superGroup.remove(previewMesh);
      previewMesh.geometry?.dispose?.();
      previewMesh.material?.dispose?.();
    }
    previewMesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color: objEl.value === 'max' ? 0xf59e0b : 0x38bdf8,
        metalness: 0.25,
        roughness: 0.42
      })
    );
    previewMesh.castShadow = true;
    previewMesh.receiveShadow = true;
    previewMesh.scale.setScalar(1.35);
    const soloPos = ctx.stageGroup?.children?.length ? -3.4 : 0;
    previewMesh.position.set(soloPos, 1.65, soloPos ? -1.2 : 0);
    ctx.superGroup.add(previewMesh);
    ctx.renderer.shadowMap.needsUpdate = true;
    ctx.requestRender();
  }

  async function takeSteps(numSteps) {
    if (running || disposed) return;
    running = true;
    try {
      const rt = await ensureJaxRuntime();
      if (disposed) return;

      const { np, nn, tree, valueAndGrad } = rt;
      const V = 12;
      const U = 24;
      const m = parseFloat(mEl.value);
      const lr = parseFloat(lrEl.value);
      const isMax = objEl.value === 'max';

      const site = ctx.DesktopState.get();
      const sunRaw = [];
      for (let h = 6; h <= 18; h += 2) {
        const pos = ctx.computeSolar(site.lat, site.lon, site.doy, h, site.tz);
        if (pos.altitude > 0.05) {
          const v = ctx.sunXYZ(pos.altitude, pos.azimuth, 1.0);
          sunRaw.push(v.x, v.y, v.z);
        }
      }
      if (!sunRaw.length) sunRaw.push(0, 1, 0);
      const S = sunRaw.length / 3;
      const sunT = new Float32Array(3 * S);
      for (let i = 0; i < S; i++) {
        sunT[i] = sunRaw[i * 3];
        sunT[S + i] = sunRaw[i * 3 + 1];
        sunT[2 * S + i] = sunRaw[i * 3 + 2];
      }

      const cPhiArr = new Float32Array(V * U);
      const sPhiArr = new Float32Array(V * U);
      const cThetaArr = new Float32Array(V * U);
      const sThetaArr = new Float32Array(V * U);
      const cosPArr = new Float32Array(V * U);
      const sinPArr = new Float32Array(V * U);
      const cosTArr = new Float32Array(V * U);
      const sinTArr = new Float32Array(V * U);

      for (let iv = 0; iv < V; iv++) {
        const theta = -Math.PI / 2 + (Math.PI * iv) / (V - 1);
        const c2 = Math.max(Math.abs(Math.cos((m * theta) / 4)), 1e-4);
        const s2 = Math.max(Math.abs(Math.sin((m * theta) / 4)), 1e-4);
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        for (let iu = 0; iu < U; iu++) {
          const phi = -Math.PI + (2 * Math.PI * iu) / (U - 1);
          const idx = iv * U + iu;
          cPhiArr[idx] = Math.max(Math.abs(Math.cos((m * phi) / 4)), 1e-4);
          sPhiArr[idx] = Math.max(Math.abs(Math.sin((m * phi) / 4)), 1e-4);
          cThetaArr[idx] = c2;
          sThetaArr[idx] = s2;
          cosPArr[idx] = Math.cos(phi);
          sinPArr[idx] = Math.sin(phi);
          cosTArr[idx] = ct;
          sinTArr[idx] = st;
        }
      }

      const logC1 = np.log(np.array(cPhiArr, { shape: [V, U], dtype: np.float32 }));
      const logS1 = np.log(np.array(sPhiArr, { shape: [V, U], dtype: np.float32 }));
      const logC2 = np.log(np.array(cThetaArr, { shape: [V, U], dtype: np.float32 }));
      const logS2 = np.log(np.array(sThetaArr, { shape: [V, U], dtype: np.float32 }));
      const cosP = np.array(cosPArr, { shape: [V, U], dtype: np.float32 });
      const sinP = np.array(sinPArr, { shape: [V, U], dtype: np.float32 });
      const cosT = np.array(cosTArr, { shape: [V, U], dtype: np.float32 });
      const sinT = np.array(sinTArr, { shape: [V, U], dtype: np.float32 });
      const sunDirsT = np.array(sunT, { shape: [3, S], dtype: np.float32 });

      const lossFn = (params) => {
        const n1 = nn.softplus(params.u1).add(0.4);
        const n2 = nn.softplus(params.u2).add(0.4);
        const n3 = nn.softplus(params.u3).add(0.4);
        const invN1 = np.reciprocal(n1.ref).mul(-1);

        const t1 = np.exp(logC1.ref.mul(n2.ref)).add(np.exp(logS1.ref.mul(n3.ref)));
        const r1 = np.exp(np.log(t1.add(1e-5)).mul(invN1.ref));
        const t2 = np.exp(logC2.ref.mul(n2.ref)).add(np.exp(logS2.ref.mul(n3.ref)));
        const r2 = np.exp(np.log(t2.add(1e-5)).mul(invN1));

        const r12ct = r1.mul(r2.ref).mul(cosT.ref);
        const px = r12ct.ref.mul(cosP.ref);
        const py = r2.mul(sinT.ref);
        const pz = r12ct.mul(sinP.ref);
        const P = np.stack([px, py, pz], -1); // [V, U, 3]

        const dU = P.ref.slice([0, V - 1], [1, U]).sub(P.ref.slice([0, V - 1], [0, U - 1]));
        const dV = P.ref.slice([1, V], [0, U - 1]).sub(P.slice([0, V - 1], [0, U - 1]));

        const dx1 = dU.ref.slice([], [], 0), dy1 = dU.ref.slice([], [], 1), dz1 = dU.slice([], [], 2);
        const dx2 = dV.ref.slice([], [], 0), dy2 = dV.ref.slice([], [], 1), dz2 = dV.slice([], [], 2);
        const nx = dy1.ref.mul(dz2.ref).sub(dz1.ref.mul(dy2.ref));
        const ny = dz1.mul(dx2.ref).sub(dx1.ref.mul(dz2));
        const nz = dx1.mul(dy2).sub(dy1.mul(dx2));
        const N = np.stack([nx, ny, nz], -1); // [V-1, U-1, 3]
        const normLen = np.sqrt(N.ref.mul(N.ref).sum(-1, { keepdims: true }).add(1e-6));
        const Nhat = N.div(normLen).reshape([(V - 1) * (U - 1), 3]);

        const dots = nn.relu(np.matmul(Nhat, sunDirsT.ref));
        const solarScore = dots.mean();
        // Keep superformula well-shaped inside [0.4, 8]
        const dn1 = n1.sub(2.0), dn2 = n2.sub(2.5), dn3 = n3.sub(2.5);
        const regPenalty = dn1.ref.mul(dn1).add(dn2.ref.mul(dn2)).add(dn3.ref.mul(dn3)).mul(0.008);
        return (isMax ? solarScore.mul(-1) : solarScore).add(regPenalty);
      };

      const vg = valueAndGrad(lossFn);
      let lastLoss = 0;

      for (let s = 0; s < numSteps; s++) {
        if (disposed) break;
        const pTree = {
          u1: np.array(u[0], { dtype: np.float32 }),
          u2: np.array(u[1], { dtype: np.float32 }),
          u3: np.array(u[2], { dtype: np.float32 })
        };
        const [valArr, gradTree] = vg(pTree);
        const lossNum = await valArr.jsAsync();
        const g1 = await gradTree.u1.jsAsync();
        const g2 = await gradTree.u2.jsAsync();
        const g3 = await gradTree.u3.jsAsync();
        const grads = [g1, g2, g3];

        stepNum++;
        lastLoss = Number.isFinite(lossNum) ? lossNum : lastLoss;
        const beta1 = 0.9, beta2 = 0.999, eps = 1e-8;
        for (let k = 0; k < 3; k++) {
          const gk = Number.isFinite(grads[k]) ? Math.max(-5, Math.min(5, grads[k])) : 0;
          mAdam[k] = beta1 * mAdam[k] + (1 - beta1) * gk;
          vAdam[k] = beta2 * vAdam[k] + (1 - beta2) * gk * gk;
          const mHat = mAdam[k] / (1 - Math.pow(beta1, stepNum));
          const vHat = vAdam[k] / (1 - Math.pow(beta2, stepNum));
          u[k] = Math.max(-2.5, Math.min(6.0, u[k] - (lr * mHat) / (Math.sqrt(vHat) + eps)));
        }
        if (s === numSteps - 1 || s % 5 === 4) updatePreviewMesh();
      }

      [logC1, logS1, logC2, logS2, cosP, sinP, cosT, sinT, sunDirsT].forEach((a) => a.dispose());
      if (disposed) return;

      const [n1, n2, n3] = getCurrentParams();
      infoEl.textContent =
        `Device: ${rt.device} · Step ${stepNum}\n` +
        `Loss: ${lastLoss.toFixed(4)} (${isMax ? 'Max Sun' : 'Self-Shade'})\n` +
        `n1=${n1.toFixed(2)}, n2=${n2.toFixed(2)}, n3=${n3.toFixed(2)}`;
    } catch (err) {
      if (!disposed) infoEl.textContent = `Optimize error: ${err.message}`;
    } finally {
      running = false;
    }
  }

  mEl.addEventListener('input', () => {
    container.querySelector('#jax-opt-m-val').textContent = mEl.value;
    updatePreviewMesh();
  });
  lrEl.addEventListener('input', () => {
    container.querySelector('#jax-opt-lr-val').textContent = parseFloat(lrEl.value).toFixed(2);
  });
  objEl.addEventListener('change', () => updatePreviewMesh());
  container.querySelector('#jax-opt-step').addEventListener('click', () => takeSteps(1));
  container.querySelector('#jax-opt-run').addEventListener('click', () => takeSteps(15));
  container.querySelector('#jax-opt-pin').addEventListener('click', () => {
    if (previewMesh) ctx.pinObjectToStage?.(previewMesh, `Supershape Opt Step ${stepNum}`);
  });
  container.querySelector('#jax-opt-export').addEventListener('click', () => {
    if (previewMesh) ctx.exportObjectAsGlb?.(previewMesh, `supershape_opt_step${stepNum}.glb`);
  });

  updatePreviewMesh();

  return {
    cleanup() {
      disposed = true;
      if (previewMesh) {
        ctx.superGroup.remove(previewMesh);
        previewMesh.geometry?.dispose?.();
        previewMesh.material?.dispose?.();
        previewMesh = null;
      }
      ctx.renderer.shadowMap.needsUpdate = true;
      ctx.requestRender();
    }
  };
}
