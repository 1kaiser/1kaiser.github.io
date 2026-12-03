// cv/gem15-glb-worker.js
// Dedicated ES-module WebWorker for Google GEM-15 (15m UTM COGs on GCS):
//   1. Streams windowed DEFLATE float32 GeoTIFF ranges via geotiff.js
//   2. Mosaics crossing 1x1 deg tiles onto an aligned Auto-UTM grid (incl. CHM = DSM - DTM)
//   3. Optionally applies 2-stage optical stereo void-filling (DSM offset + BFS/3x3 smooth)
//   4. Optionally stitches CORS-enabled satellite tiles in exact Web Mercator -> UTM mapping
//   5. Packs a spec-compliant glTF 2.0 binary (.glb) buffer off-thread

import { fromUrl } from 'https://cdn.jsdelivr.net/npm/geotiff@2.1.3/+esm';
import proj4 from 'https://cdn.jsdelivr.net/npm/proj4@2.11.0/+esm';

const GEM15_COPYRIGHT =
  'This dataset is produced by Google. (Google GEM-15 v1, CC-BY-4.0, doi:10.31223/X55N75)';
const WGS84_PROJ = '+proj=longlat +datum=WGS84 +no_defs';

const BAND_SPECS = {
  dtm:     { tileLayer: 'dtm', bandIdx: 0, label: 'Bare-Earth DTM' },
  dsm:     { tileLayer: 'dsm', bandIdx: 0, label: 'Surface Model DSM' },
  dsm_p5:  { tileLayer: 'dsm', bandIdx: 1, label: 'DSM 5th Percentile' },
  dsm_p50: { tileLayer: 'dsm', bandIdx: 2, label: 'DSM 50th Percentile' },
  dsm_p95: { tileLayer: 'dsm', bandIdx: 3, label: 'DSM 95th Percentile' },
  dsm_std: { tileLayer: 'dsm', bandIdx: 4, label: 'DSM Roughness (Std)' },
  chm:     { tileLayer: 'chm', bandIdx: 0, label: 'Canopy/Structure Height (DSM - DTM)' },
};

const googleSatUrl = (z, x, y) =>
  `https://mt${(x + y) & 3}.google.com/vt/lyrs=s&x=${x}&y=${y}&z=${z}`;

const SAT_URLS = {
  esri: (z, x, y) =>
    `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
  google: googleSatUrl,
  'google-max': googleSatUrl,
  'eox-s2': (z, x, y) =>
    `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2021_3857/default/g/${z}/${y}/${x}.jpg`,
};

const SAT_PROVIDER_MAX_ZOOM = {
  esri: 19,
  google: 21,
  'google-max': 21,
  'eox-s2': 18,
};

const SAT_RES_PROFILES = {
  auto:  { maxTiles: 64,  maxZoom: 16, maxTexDim: 1536, jpegQuality: 0.88, preserveNativeTex: false },
  high:  { maxTiles: 196, maxZoom: 18, maxTexDim: 2048, jpegQuality: 0.90, preserveNativeTex: true },
  ultra: { maxTiles: 400, maxZoom: 19, maxTexDim: 4096, jpegQuality: 0.92, preserveNativeTex: true },
  max:   { maxTiles: 625, maxZoom: 21, maxTexDim: 4096, jpegQuality: 0.92, preserveNativeTex: true },
};

function resolveSatProfile(provider, satResMode) {
  const mode = satResMode || (provider === 'google-max' ? 'max' : 'auto');
  if (SAT_RES_PROFILES[mode]) return SAT_RES_PROFILES[mode];
  const m = String(mode).match(/^z(\d{1,2})$/);
  if (m) {
    const z = Math.max(2, Math.min(21, parseInt(m[1], 10)));
    return {
      maxTiles: 625,
      maxZoom: z,
      maxTexDim: z >= 18 ? 4096 : (z >= 17 ? 2048 : 1536),
      jpegQuality: z >= 18 ? 0.92 : 0.88,
      preserveNativeTex: z >= 17,
    };
  }
  return SAT_RES_PROFILES.auto;
}

let aborted = false;

function progress(pct, text) {
  self.postMessage({ type: 'progress', pct: Math.max(0, Math.min(100, Math.round(pct))), text });
}

function gem15TileUrl(lonW, latS, tileLayer) {
  const lyr = tileLayer === 'dtm' ? 'dtm' : 'dsm';
  const ld = Math.floor(latS / 10) * 10;
  const xd = Math.floor(lonW / 10) * 10;
  const dec = `${ld >= 0 ? 'p' : 'm'}${Math.abs(ld)}_${xd >= 0 ? 'p' : 'm'}${Math.abs(xd)}`;
  const w = lonW < 0 ? `m${Math.abs(lonW)}` : String(lonW);
  const s = latS < 0 ? `m${Math.abs(latS)}` : String(latS);
  return `https://storage.googleapis.com/climate-and-sustainability/gem-15/${dec}/w${w}s${s}/${lyr}/zall/mosaic.tif`;
}

function resolveAutoUtmEpsg(minLon, minLat, maxLon, maxLat) {
  const meanLon = 0.5 * (minLon + maxLon);
  const meanLat = 0.5 * (minLat + maxLat);
  const zone = Math.max(1, Math.min(60, Math.floor((meanLon + 180) / 6) + 1));
  return (meanLat >= 0 ? 32600 : 32700) + zone;
}

function utmProjString(epsg) {
  const south = epsg >= 32700;
  const zone = epsg - (south ? 32700 : 32600);
  return `+proj=utm +zone=${zone}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
}

function transformBbox(bbox, srcProj, dstProj) {
  const [minX, minY, maxX, maxY] = bbox;
  const mx = 0.5 * (minX + maxX);
  const my = 0.5 * (minY + maxY);
  const pts = [
    [minX, minY], [mx, minY], [maxX, minY],
    [minX, my], [maxX, my],
    [minX, maxY], [mx, maxY], [maxX, maxY],
  ];
  let outMinX = Infinity, outMinY = Infinity, outMaxX = -Infinity, outMaxY = -Infinity;
  for (const pt of pts) {
    const [tx, ty] = proj4(srcProj, dstProj, pt);
    if (tx < outMinX) outMinX = tx;
    if (tx > outMaxX) outMaxX = tx;
    if (ty < outMinY) outMinY = ty;
    if (ty > outMaxY) outMaxY = ty;
  }
  return [outMinX, outMinY, outMaxX, outMaxY];
}

function listIntersectingTiles(bbox) {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const eps = 1e-7;
  const lw0 = Math.floor(minLon);
  const lw1 = Math.floor(maxLon - eps);
  const ls0 = Math.floor(minLat);
  const ls1 = Math.floor(maxLat - eps);
  const coords = [];
  for (let lw = lw0; lw <= lw1; lw++) {
    for (let ls = ls0; ls <= ls1; ls++) {
      coords.push([lw, ls]);
    }
  }
  return coords;
}

async function fetchLayerGrid({
  coords,
  bbox,
  tileLayer,
  bandIdx,
  dstW,
  dstH,
  dstBounds,
  dstEpsg,
  dstProj,
  pctStart,
  pctEnd,
  label,
}) {
  const [ux0, uy0, ux1, uy1] = dstBounds;
  const pxX = (ux1 - ux0) / Math.max(1, dstW - 1);
  const pxY = (uy1 - uy0) / Math.max(1, dstH - 1);
  const targetRes = Math.min(pxX, pxY);

  const acc = new Float64Array(dstW * dstH);
  const cnt = new Uint16Array(dstW * dstH);
  const loadedTiles = [];

  for (let ti = 0; ti < coords.length; ti++) {
    if (aborted) throw new Error('Operation cancelled.');
    const [lw, ls] = coords[ti];
    const url = gem15TileUrl(lw, ls, tileLayer);
    const tileId = `w${lw < 0 ? 'm' + Math.abs(lw) : lw}s${ls < 0 ? 'm' + Math.abs(ls) : ls}`;
    progress(pctStart + ((ti + 0.1) / coords.length) * (pctEnd - pctStart), `Streaming ${label} (${tileId})…`);

    let tiff;
    try {
      tiff = await fromUrl(url, { allowFullFile: false });
    } catch {
      continue;
    }

    const imgCount = await tiff.getImageCount();
    const img0 = await tiff.getImage(0);
    const w0 = img0.getWidth();
    const h0 = img0.getHeight();
    const origin = img0.getOrigin();
    const res0 = img0.getResolution();
    const rawRx0 = res0[0];
    const rawRy0 = res0[1];
    const samplesPerPx = img0.getSamplesPerPixel();
    if (bandIdx >= samplesPerPx) continue;
    const rawNd = typeof img0.getGDALNoData === 'function' ? img0.getGDALNoData() : null;
    const gdalNd = rawNd !== null && Number.isFinite(rawNd) ? rawNd : null;
    const isValid = (v) => Number.isFinite(v) && (gdalNd === null || Math.abs(v - gdalNd) > 1e-5) && v > -9000;

    // Pick coarsest overview whose pixel resolution <= 0.85 * targetRes
    let chosenIdx = 0;
    let chosenImg = img0;
    for (let k = 1; k < imgCount; k++) {
      const ovImg = await tiff.getImage(k);
      const ovResX = Math.abs(rawRx0) * (w0 / ovImg.getWidth());
      if (ovResX <= targetRes * 0.85) {
        chosenIdx = k;
        chosenImg = ovImg;
      }
    }

    const wK = chosenImg.getWidth();
    const hK = chosenImg.getHeight();
    const rxK = rawRx0 * (w0 / wK);
    const ryK = rawRy0 * (h0 / hK);
    const ox = origin[0];
    const oy = origin[1];

    const rawEpsg = img0.geoKeys?.ProjectedCSTypeGeoKey;
    const tileEpsg =
      Number.isInteger(rawEpsg) && rawEpsg >= 32601 && rawEpsg <= 32760
        ? rawEpsg
        : resolveAutoUtmEpsg(lw, ls, lw + 1, ls + 1);
    const tileProj = utmProjString(tileEpsg);

    const tileLeft = Math.min(ox, ox + wK * rxK);
    const tileRight = Math.max(ox, ox + wK * rxK);
    const tileBottom = Math.min(oy, oy + hK * ryK);
    const tileTop = Math.max(oy, oy + hK * ryK);

    const reqInTile = tileEpsg === dstEpsg ? dstBounds : transformBbox(bbox, WGS84_PROJ, tileProj);
    const ix0 = Math.max(reqInTile[0], tileLeft);
    const iy0 = Math.max(reqInTile[1], tileBottom);
    const ix1 = Math.min(reqInTile[2], tileRight);
    const iy1 = Math.min(reqInTile[3], tileTop);
    if (ix0 >= ix1 || iy0 >= iy1) continue;

    const cA = (ix0 - ox) / rxK;
    const cB = (ix1 - ox) / rxK;
    const rA = (iy1 - oy) / ryK;
    const rB = (iy0 - oy) / ryK;
    const winX0 = Math.max(0, Math.min(wK - 1, Math.floor(Math.min(cA, cB)) - 2));
    const winX1 = Math.max(0, Math.min(wK, Math.ceil(Math.max(cA, cB)) + 2));
    const winY0 = Math.max(0, Math.min(hK - 1, Math.floor(Math.min(rA, rB)) - 2));
    const winY1 = Math.max(0, Math.min(hK, Math.ceil(Math.max(rA, rB)) + 2));
    const winW = winX1 - winX0;
    const winH = winY1 - winY0;
    if (winW < 1 || winH < 1) continue;

    const rasters = await chosenImg.readRasters({
      window: [winX0, winY0, winX1, winY1],
      samples: [bandIdx],
    });
    const bandArr = rasters[0];
    if (!bandArr || !bandArr.length) continue;

    const sameCrs = tileEpsg === dstEpsg;
    let contrib = 0;

    for (let r = 0; r < dstH; r++) {
      const uy = uy1 - r * pxY;
      for (let c = 0; c < dstW; c++) {
        const ux = ux0 + c * pxX;
        let tx = ux;
        let ty = uy;
        if (!sameCrs) {
          [tx, ty] = proj4(dstProj, tileProj, [ux, uy]);
        }
        const fx = (tx - ox) / rxK - 0.5 - winX0;
        const fy = (ty - oy) / ryK - 0.5 - winY0;
        if (fx < -0.5 || fx > winW - 0.5 || fy < -0.5 || fy > winH - 0.5) continue;

        const ix = Math.max(0, Math.min(winW - 1, Math.floor(fx)));
        const iy = Math.max(0, Math.min(winH - 1, Math.floor(fy)));
        const ix2 = Math.min(winW - 1, ix + 1);
        const iy2 = Math.min(winH - 1, iy + 1);
        const dx = Math.max(0, Math.min(1, fx - ix));
        const dy = Math.max(0, Math.min(1, fy - iy));

        const v00 = bandArr[iy * winW + ix];
        const v10 = bandArr[iy * winW + ix2];
        const v01 = bandArr[iy2 * winW + ix];
        const v11 = bandArr[iy2 * winW + ix2];

        const w00 = isValid(v00) ? (1 - dx) * (1 - dy) : 0;
        const w10 = isValid(v10) ? dx * (1 - dy) : 0;
        const w01 = isValid(v01) ? (1 - dx) * dy : 0;
        const w11 = isValid(v11) ? dx * dy : 0;
        const wSum = w00 + w10 + w01 + w11;
        if (wSum <= 0) continue;

        const val =
          ((w00 ? w00 * v00 : 0) +
            (w10 ? w10 * v10 : 0) +
            (w01 ? w01 * v01 : 0) +
            (w11 ? w11 * v11 : 0)) /
          wSum;
        const outIdx = r * dstW + c;
        acc[outIdx] += val;
        cnt[outIdx] += 1;
        contrib++;
      }
    }

    if (contrib > 0) loadedTiles.push(`${tileId}(ovr${chosenIdx})`);
  }

  const out = new Float32Array(dstW * dstH);
  for (let i = 0; i < out.length; i++) {
    out[i] = cnt[i] > 0 ? acc[i] / cnt[i] : NaN;
  }
  if (!loadedTiles.length) {
    throw new Error(`No GEM-15 GeoTIFF tiles available for ${label} at bbox [${bbox.map((v) => v.toFixed(3)).join(', ')}].`);
  }
  return { data: out, loadedTiles };
}

function medianOf(arr) {
  if (!arr.length) return 0;
  const copy = Float32Array.from(arr);
  copy.sort();
  const mid = Math.floor(copy.length / 2);
  return copy.length % 2 === 0 ? 0.5 * (copy[mid - 1] + copy[mid]) : copy[mid];
}

function fillVoidsInPlace(arr, W, H, alignedDsm) {
  const N = W * H;
  let rawNan = 0;
  for (let i = 0; i < N; i++) {
    if (!Number.isFinite(arr[i])) rawNan++;
  }
  if (rawNan === 0) return { rawNanPct: 0, filledPct: 0 };

  let dsmFilled = 0;
  if (alignedDsm) {
    const diffs = [];
    for (let i = 0; i < N; i++) {
      if (Number.isFinite(arr[i]) && Number.isFinite(alignedDsm[i])) {
        diffs.push(alignedDsm[i] - arr[i]);
      }
    }
    const offset = Math.max(0, medianOf(diffs));
    for (let i = 0; i < N; i++) {
      if (!Number.isFinite(arr[i]) && Number.isFinite(alignedDsm[i])) {
        arr[i] = alignedDsm[i] - offset;
        dsmFilled++;
      }
    }
  }

  // Stage B: Multi-source BFS nearest valid pixel + 3x3 smoothing strictly on Stage-B void mask
  const isStageBVoid = new Uint8Array(N);
  const visited = new Uint8Array(N);
  const queue = new Int32Array(N);
  let head = 0;
  let tail = 0;
  let remVoids = 0;

  for (let i = 0; i < N; i++) {
    if (Number.isFinite(arr[i])) {
      visited[i] = 1;
      queue[tail++] = i;
    } else {
      isStageBVoid[i] = 1;
      remVoids++;
    }
  }

  if (tail > 0 && remVoids > 0) {
    const dx = [-1, 1, 0, 0];
    const dy = [0, 0, -1, 1];
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % W;
      const cy = (cur - cx) / W;
      const val = arr[cur];
      for (let d = 0; d < 4; d++) {
        const nx = cx + dx[d];
        const ny = cy + dy[d];
        if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
        const ni = ny * W + nx;
        if (!visited[ni]) {
          visited[ni] = 1;
          arr[ni] = val;
          queue[tail++] = ni;
        }
      }
    }

    const copy = Float32Array.from(arr);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (!isStageBVoid[i]) continue;
        let sum = 0;
        let k = 0;
        for (let oy = -1; oy <= 1; oy++) {
          const yy = Math.max(0, Math.min(H - 1, y + oy));
          for (let ox = -1; ox <= 1; ox++) {
            const xx = Math.max(0, Math.min(W - 1, x + ox));
            const v = copy[yy * W + xx];
            if (Number.isFinite(v)) {
              sum += v;
              k++;
            }
          }
        }
        if (k > 0) arr[i] = sum / k;
      }
    }
  }

  return {
    rawNanPct: +(100 * (rawNan / N)).toFixed(3),
    filledPct: +(100 * ((dsmFilled + remVoids) / N)).toFixed(3),
  };
}

function lonToMercX(lon) {
  return (lon + 180) / 360;
}

function latToMercY(lat) {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const rad = (clamped * Math.PI) / 180;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
}

async function fetchSatelliteJpeg({
  provider,
  satResMode,
  bbox,
  dstBounds,
  dstProj,
  targetW,
  targetH,
  pctStart,
  pctEnd,
}) {
  const urlBuilder = SAT_URLS[provider];
  if (!urlBuilder) return null;
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('OffscreenCanvas unavailable in Worker.');
  }

  const profile = resolveSatProfile(provider, satResMode);
  const zCeil = Math.min(SAT_PROVIDER_MAX_ZOOM[provider] || 18, profile.maxZoom);

  const [west, south, east, north] = bbox;
  const mx0 = lonToMercX(west);
  const mx1 = lonToMercX(east);
  const my0 = latToMercY(north);
  const my1 = latToMercY(south);

  // Pick highest zoom within both tile-count cap and 8192px stitch-canvas guard
  let zoom = 2;
  let minTx = 0, maxTx = 0, minTy = 0, maxTy = 0;
  for (let z = zCeil; z >= 2; z--) {
    const n = Math.pow(2, z);
    const xA = Math.floor(mx0 * n);
    const xB = Math.floor(Math.min(n - 1, Math.max(xA, mx1 * n - 1e-9)));
    const yA = Math.floor(my0 * n);
    const yB = Math.floor(Math.min(n - 1, Math.max(yA, my1 * n - 1e-9)));
    const nx = xB - xA + 1;
    const ny = yB - yA + 1;
    if ((nx * ny <= profile.maxTiles && nx * 256 <= 8192 && ny * 256 <= 8192) || z === 2) {
      zoom = z;
      minTx = xA;
      maxTx = xB;
      minTy = yA;
      maxTy = yB;
      break;
    }
  }

  const tileTasks = [];
  for (let x = minTx; x <= maxTx; x++) {
    for (let y = minTy; y <= maxTy; y++) {
      tileTasks.push([x, y]);
    }
  }

  const stitchW = (maxTx - minTx + 1) * 256;
  const stitchH = (maxTy - minTy + 1) * 256;
  const stitchCanvas = new OffscreenCanvas(stitchW, stitchH);
  const sCtx = stitchCanvas.getContext('2d');

  let done = 0;
  const CONC = profile.maxTiles > 64 ? 12 : 8;
  let nextIdx = 0;
  async function workerPull() {
    while (nextIdx < tileTasks.length) {
      if (aborted) throw new Error('Operation cancelled.');
      const [tx, ty] = tileTasks[nextIdx++];
      const url = urlBuilder(zoom, tx, ty);
      try {
        const resp = await fetch(url, { mode: 'cors' });
        if (resp.ok) {
          const bmp = await createImageBitmap(await resp.blob());
          sCtx.drawImage(bmp, (tx - minTx) * 256, (ty - minTy) * 256);
          bmp.close();
        }
      } catch {
        // Ignore missing outer tile
      }
      done++;
      progress(
        pctStart + (done / tileTasks.length) * (pctEnd - pctStart),
        `Downloading ${provider} tiles (${done}/${tileTasks.length} at z${zoom})…`
      );
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONC, tileTasks.length) }, workerPull));

  const srcData = sCtx.getImageData(0, 0, stitchW, stitchH).data;
  let outW, outH;
  if (profile.preserveNativeTex) {
    const widthM = Math.max(1e-3, dstBounds[2] - dstBounds[0]);
    const heightM = Math.max(1e-3, dstBounds[3] - dstBounds[1]);
    const worldPxZ = Math.pow(2, zoom) * 256;
    const cropW = Math.max(256, (mx1 - mx0) * worldPxZ);
    const cropH = Math.max(256, (my1 - my0) * worldPxZ);
    const desiredMax = Math.max(targetW, targetH, Math.min(profile.maxTexDim, Math.ceil(Math.max(cropW, cropH))));
    if (widthM >= heightM) {
      outW = Math.min(profile.maxTexDim, Math.max(256, desiredMax));
      outH = Math.min(profile.maxTexDim, Math.max(256, Math.round(outW * (heightM / widthM))));
    } else {
      outH = Math.min(profile.maxTexDim, Math.max(256, desiredMax));
      outW = Math.min(profile.maxTexDim, Math.max(256, Math.round(outH * (widthM / heightM))));
    }
  } else {
    outW = Math.min(profile.maxTexDim, Math.max(256, Math.round(targetW)));
    outH = Math.min(profile.maxTexDim, Math.max(256, Math.round(targetH)));
  }
  const outCanvas = new OffscreenCanvas(outW, outH);
  const oCtx = outCanvas.getContext('2d');
  const outImg = oCtx.createImageData(outW, outH);
  const dstPixels = outImg.data;

  // Coarsely sample UTM -> WGS84 (33x33 grid) then bilinearly map WebMercator -> UTM
  const [ux0, uy0, ux1, uy1] = dstBounds;
  const G = 32;
  const gLon = new Float64Array((G + 1) * (G + 1));
  const gLat = new Float64Array((G + 1) * (G + 1));
  for (let gr = 0; gr <= G; gr++) {
    const uy = uy1 - (gr / G) * (uy1 - uy0);
    for (let gc = 0; gc <= G; gc++) {
      const ux = ux0 + (gc / G) * (ux1 - ux0);
      const [lon, lat] = proj4(dstProj, WGS84_PROJ, [ux, uy]);
      const gi = gr * (G + 1) + gc;
      gLon[gi] = lon;
      gLat[gi] = lat;
    }
  }

  const worldPx = Math.pow(2, zoom) * 256;
  const basePxX = minTx * 256;
  const basePxY = minTy * 256;

  for (let r = 0; r < outH; r++) {
    const vf = (r / Math.max(1, outH - 1)) * G;
    const gr = Math.min(G - 1, Math.floor(vf));
    const tv = vf - gr;
    for (let c = 0; c < outW; c++) {
      const uf = (c / Math.max(1, outW - 1)) * G;
      const gc = Math.min(G - 1, Math.floor(uf));
      const tu = uf - gc;

      const i00 = gr * (G + 1) + gc;
      const i10 = i00 + 1;
      const i01 = i00 + (G + 1);
      const i11 = i01 + 1;
      const lon =
        (1 - tu) * (1 - tv) * gLon[i00] +
        tu * (1 - tv) * gLon[i10] +
        (1 - tu) * tv * gLon[i01] +
        tu * tv * gLon[i11];
      const lat =
        (1 - tu) * (1 - tv) * gLat[i00] +
        tu * (1 - tv) * gLat[i10] +
        (1 - tu) * tv * gLat[i01] +
        tu * tv * gLat[i11];

      const px = Math.max(0, Math.min(stitchW - 1.001, lonToMercX(lon) * worldPx - basePxX));
      const py = Math.max(0, Math.min(stitchH - 1.001, latToMercY(lat) * worldPx - basePxY));
      const x0 = Math.floor(px);
      const y0 = Math.floor(py);
      const dx = px - x0;
      const dy = py - y0;

      const p00 = (y0 * stitchW + x0) * 4;
      const p10 = p00 + 4;
      const p01 = p00 + stitchW * 4;
      const p11 = p01 + 4;
      const o = (r * outW + c) * 4;

      const w00 = (1 - dx) * (1 - dy);
      const w10 = dx * (1 - dy);
      const w01 = (1 - dx) * dy;
      const w11 = dx * dy;
      dstPixels[o]     = w00 * srcData[p00]     + w10 * srcData[p10]     + w01 * srcData[p01]     + w11 * srcData[p11];
      dstPixels[o + 1] = w00 * srcData[p00 + 1] + w10 * srcData[p10 + 1] + w01 * srcData[p01 + 1] + w11 * srcData[p11 + 1];
      dstPixels[o + 2] = w00 * srcData[p00 + 2] + w10 * srcData[p10 + 2] + w01 * srcData[p01 + 2] + w11 * srcData[p11 + 2];
      dstPixels[o + 3] = 255;
    }
  }

  oCtx.putImageData(outImg, 0, 0);
  const blob = await outCanvas.convertToBlob({ type: 'image/jpeg', quality: profile.jpegQuality });
  return {
    jpegBytes: new Uint8Array(await blob.arrayBuffer()),
    texW: outW,
    texH: outH,
    zoom,
    tileCount: tileTasks.length,
  };
}

function sampleElevationRamp(t, isHeightLayer) {
  const x = Math.max(0, Math.min(1, t));
  const stops = isHeightLayer
    ? [
        [0.0,  [0.97, 0.99, 0.88]],
        [0.25, [0.68, 0.87, 0.56]],
        [0.55, [0.25, 0.67, 0.36]],
        [0.80, [0.10, 0.45, 0.23]],
        [1.0,  [0.03, 0.25, 0.12]],
      ]
    : [
        [0.0,  [0.14, 0.36, 0.26]],
        [0.25, [0.34, 0.58, 0.32]],
        [0.50, [0.75, 0.72, 0.44]],
        [0.75, [0.62, 0.45, 0.33]],
        [0.92, [0.78, 0.74, 0.72]],
        [1.0,  [0.96, 0.97, 0.98]],
      ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (x <= t1) {
      const f = (x - t0) / Math.max(1e-6, t1 - t0);
      return [
        c0[0] + (c1[0] - c0[0]) * f,
        c0[1] + (c1[1] - c0[1]) * f,
        c0[2] + (c1[2] - c0[2]) * f,
      ];
    }
  }
  return stops[stops.length - 1][1];
}

function align4(n) {
  return (n + 3) & ~3;
}

function packTerrainGlb({
  elevData,
  W,
  H,
  widthM,
  heightM,
  zeroBase,
  vertExag,
  removeNoData,
  overlayMode,
  isHeightLayer,
  satJpegBytes,
}) {
  const N = W * H;
  let minElev = Infinity;
  let maxElev = -Infinity;
  let validVerts = 0;
  for (let i = 0; i < N; i++) {
    const v = elevData[i];
    if (Number.isFinite(v)) {
      if (v < minElev) minElev = v;
      if (v > maxElev) maxElev = v;
      validVerts++;
    }
  }
  if (!validVerts) {
    throw new Error('No finite elevation pixels returned for this bounding box (likely ocean or out of GEM-15 coverage).');
  }
  const baseElev = zeroBase ? minElev : 0;

  const positions = new Float32Array(N * 3);
  const normals = new Float32Array(N * 3);
  const hasTex = Boolean(satJpegBytes && satJpegBytes.length);
  const hasColors = !hasTex && overlayMode === 'none-hypsometric';
  const uvs = hasTex ? new Float32Array(N * 2) : null;
  const colors = hasColors ? new Float32Array(N * 3) : null;

  const elevSpan = Math.max(1e-4, maxElev - minElev);
  for (let r = 0; r < H; r++) {
    const vFrac = r / Math.max(1, H - 1);
    const z = (vFrac - 0.5) * heightM;
    for (let c = 0; c < W; c++) {
      const uFrac = c / Math.max(1, W - 1);
      const x = (uFrac - 0.5) * widthM;
      const idx = r * W + c;
      const e = elevData[idx];
      const y = Number.isFinite(e) ? (e - baseElev) * vertExag : 0;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = z;

      if (uvs) {
        uvs[idx * 2] = uFrac;
        uvs[idx * 2 + 1] = vFrac;
      }
      if (colors) {
        const t = Number.isFinite(e) ? (e - minElev) / elevSpan : 0;
        const [cr, cg, cb] = sampleElevationRamp(t, isHeightLayer);
        colors[idx * 3] = cr;
        colors[idx * 3 + 1] = cg;
        colors[idx * 3 + 2] = cb;
      }
    }
  }

  // Build outward-upward CCW triangle indices: (a, cIdx, b) and (b, cIdx, d)
  const rawIndices = new Uint32Array((W - 1) * (H - 1) * 6);
  let triPtr = 0;
  for (let r = 0; r < H - 1; r++) {
    for (let c = 0; c < W - 1; c++) {
      const a = r * W + c;
      const b = a + 1;
      const cIdx = a + W;
      const d = cIdx + 1;
      if (removeNoData) {
        const fa = Number.isFinite(elevData[a]);
        const fb = Number.isFinite(elevData[b]);
        const fc = Number.isFinite(elevData[cIdx]);
        const fd = Number.isFinite(elevData[d]);
        if (fa && fc && fb) {
          rawIndices[triPtr++] = a;
          rawIndices[triPtr++] = cIdx;
          rawIndices[triPtr++] = b;
        }
        if (fb && fc && fd) {
          rawIndices[triPtr++] = b;
          rawIndices[triPtr++] = cIdx;
          rawIndices[triPtr++] = d;
        }
      } else {
        rawIndices[triPtr++] = a;
        rawIndices[triPtr++] = cIdx;
        rawIndices[triPtr++] = b;
        rawIndices[triPtr++] = b;
        rawIndices[triPtr++] = cIdx;
        rawIndices[triPtr++] = d;
      }
    }
  }
  const indices = triPtr === rawIndices.length ? rawIndices : rawIndices.slice(0, triPtr);
  if (!indices.length) {
    throw new Error('Zero valid terrain triangles remain after NoData filtering.');
  }

  // Accumulate area-weighted smooth normals & compute exact POSITION min/max bounds
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < N; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;
    const ax = positions[i1] - positions[i0];
    const ay = positions[i1 + 1] - positions[i0 + 1];
    const az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0];
    const by = positions[i2 + 1] - positions[i0 + 1];
    const bz = positions[i2 + 2] - positions[i0 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
    normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
    normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
  }
  for (let i = 0; i < N; i++) {
    const nx = normals[i * 3];
    const ny = normals[i * 3 + 1];
    const nz = normals[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      normals[i * 3] = nx / len;
      normals[i * 3 + 1] = ny / len;
      normals[i * 3 + 2] = nz / len;
    } else {
      normals[i * 3] = 0;
      normals[i * 3 + 1] = 1;
      normals[i * 3 + 2] = 0;
    }
  }

  // Assemble binary chunks sequentially (all 4-byte aligned)
  const parts = [];
  const bufferViews = [];
  const accessors = [];
  let byteOffset = 0;

  function appendPart(typedOrBytes, target) {
    const raw = new Uint8Array(typedOrBytes.buffer, typedOrBytes.byteOffset, typedOrBytes.byteLength);
    const alignedLen = align4(raw.byteLength);
    const bvIdx = bufferViews.length;
    const bv = { buffer: 0, byteOffset, byteLength: raw.byteLength };
    if (target) bv.target = target;
    bufferViews.push(bv);
    parts.push({ raw, alignedLen });
    byteOffset += alignedLen;
    return bvIdx;
  }

  const posBv = appendPart(positions, 34962);
  accessors.push({
    bufferView: posBv,
    componentType: 5126,
    count: N,
    type: 'VEC3',
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  });

  const normBv = appendPart(normals, 34962);
  accessors.push({
    bufferView: normBv,
    componentType: 5126,
    count: N,
    type: 'VEC3',
  });

  const attributes = { POSITION: 0, NORMAL: 1 };

  if (uvs) {
    const uvBv = appendPart(uvs, 34962);
    attributes.TEXCOORD_0 = accessors.length;
    accessors.push({
      bufferView: uvBv,
      componentType: 5126,
      count: N,
      type: 'VEC2',
    });
  } else if (colors) {
    const colBv = appendPart(colors, 34962);
    attributes.COLOR_0 = accessors.length;
    accessors.push({
      bufferView: colBv,
      componentType: 5126,
      count: N,
      type: 'VEC3',
    });
  }

  const idxAccessorId = accessors.length;
  const idxBv = appendPart(indices, 34963);
  accessors.push({
    bufferView: idxBv,
    componentType: 5125,
    count: indices.length,
    type: 'SCALAR',
  });

  const gltf = {
    asset: {
      version: '2.0',
      generator: '1kaiser.github.io/cv/MapImagery_3d_GLB (GEM-15 WebWorker)',
      copyright: GEM15_COPYRIGHT,
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'GEM15_Terrain' }],
    meshes: [
      {
        name: 'GEM15_Terrain',
        primitives: [
          {
            attributes,
            indices: idxAccessorId,
            material: 0,
            mode: 4,
          },
        ],
      },
    ],
    materials: [
      hasTex
        ? {
            name: 'SatelliteOverlay',
            doubleSided: true,
            pbrMetallicRoughness: {
              baseColorTexture: { index: 0 },
              metallicFactor: 0.0,
              roughnessFactor: 0.9,
            },
          }
        : hasColors
        ? {
            name: 'HypsometricRamp',
            doubleSided: true,
            pbrMetallicRoughness: {
              baseColorFactor: [1, 1, 1, 1],
              metallicFactor: 0.0,
              roughnessFactor: 0.85,
            },
          }
        : {
            name: 'MatteTerrain',
            doubleSided: true,
            pbrMetallicRoughness: {
              baseColorFactor: [0.64, 0.56, 0.46, 1.0],
              metallicFactor: 0.0,
              roughnessFactor: 0.88,
            },
          },
    ],
    buffers: [{ byteLength: 0 }],
    bufferViews,
    accessors,
  };

  if (hasTex) {
    const imgBv = appendPart(satJpegBytes, null);
    gltf.images = [{ bufferView: imgBv, mimeType: 'image/jpeg' }];
    gltf.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
    gltf.textures = [{ sampler: 0, source: 0 }];
  }

  const binTotalLen = byteOffset;
  gltf.buffers[0].byteLength = binTotalLen;

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPadLen = align4(jsonBytes.length);
  const totalLen = 12 + 8 + jsonPadLen + 8 + binTotalLen;

  const outBuf = new ArrayBuffer(totalLen);
  const outU8 = new Uint8Array(outBuf);
  const dv = new DataView(outBuf);

  // Header
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);

  // JSON chunk
  dv.setUint32(12, jsonPadLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  outU8.set(jsonBytes, 20);
  for (let p = 20 + jsonBytes.length; p < 20 + jsonPadLen; p++) outU8[p] = 0x20;

  // BIN chunk
  const binHdr = 20 + jsonPadLen;
  dv.setUint32(binHdr, binTotalLen, true);
  dv.setUint32(binHdr + 4, 0x004e4942, true);
  let writePtr = binHdr + 8;
  for (const part of parts) {
    outU8.set(part.raw, writePtr);
    writePtr += part.alignedLen;
  }

  return {
    glbBuffer: outBuf,
    minElev,
    maxElev,
    validVerts,
    triangles: Math.floor(indices.length / 3),
  };
}

async function runPipeline(cfg) {
  aborted = false;
  const t0 = performance.now();
  const [rawW, rawS, rawE, rawN] = cfg.bbox.map(Number);
  const bbox = [
    Math.max(-180, Math.min(rawW, rawE)),
    Math.max(-85, Math.min(rawS, rawN)),
    Math.min(180, Math.max(rawW, rawE)),
    Math.min(85, Math.max(rawS, rawN)),
  ];
  const lonSpan = bbox[2] - bbox[0];
  const latSpan = bbox[3] - bbox[1];
  if (!(lonSpan > 1e-4 && latSpan > 1e-4)) {
    throw new Error('Bounding box is empty or inverted.');
  }
  if (lonSpan > 1.5 || latSpan > 1.5) {
    throw new Error(`Bounding box (${lonSpan.toFixed(2)}° × ${latSpan.toFixed(2)}°) exceeds the 1.5° interactive browser limit.`);
  }

  const coords = listIntersectingTiles(bbox);
  if (coords.length > 9) {
    throw new Error(`Bounding box spans ${coords.length} GEM-15 1°×1° tiles (max 9). Please shrink the selection.`);
  }

  const spec = BAND_SPECS[cfg.layer] || BAND_SPECS.dtm;
  const dstEpsg = resolveAutoUtmEpsg(...bbox);
  const dstProj = utmProjString(dstEpsg);
  const dstBounds = transformBbox(bbox, WGS84_PROJ, dstProj);
  const widthM = Math.max(15, dstBounds[2] - dstBounds[0]);
  const heightM = Math.max(15, dstBounds[3] - dstBounds[1]);

  let dstW, dstH;
  if (cfg.gridSize === 'native') {
    dstW = Math.max(16, Math.min(2048, Math.ceil(widthM / 15)));
    dstH = Math.max(16, Math.min(2048, Math.ceil(heightM / 15)));
  } else {
    const maxSide = Math.max(32, Math.min(2048, parseInt(cfg.gridSize, 10) || 512));
    if (widthM >= heightM) {
      dstW = maxSide;
      dstH = Math.max(32, Math.round(maxSide * (heightM / widthM)));
    } else {
      dstH = maxSide;
      dstW = Math.max(32, Math.round(maxSide * (widthM / heightM)));
    }
  }

  let elevData;
  let loadedTiles = [];
  let voidStats = { rawNanPct: 0, filledPct: 0 };

  if (spec.tileLayer === 'chm') {
    const dsmRes = await fetchLayerGrid({
      coords,
      bbox,
      tileLayer: 'dsm',
      bandIdx: 0,
      dstW,
      dstH,
      dstBounds,
      dstEpsg,
      dstProj,
      pctStart: 4,
      pctEnd: 32,
      label: 'DSM',
    });
    const dtmRes = await fetchLayerGrid({
      coords,
      bbox,
      tileLayer: 'dtm',
      bandIdx: 0,
      dstW,
      dstH,
      dstBounds,
      dstEpsg,
      dstProj,
      pctStart: 32,
      pctEnd: 60,
      label: 'DTM',
    });
    const dsmFill = cfg.fillVoids ? fillVoidsInPlace(dsmRes.data, dstW, dstH, null) : { rawNanPct: 0, filledPct: 0 };
    const dtmFill = cfg.fillVoids ? fillVoidsInPlace(dtmRes.data, dstW, dstH, dsmRes.data) : { rawNanPct: 0, filledPct: 0 };
    voidStats = {
      rawNanPct: Math.max(dsmFill.rawNanPct, dtmFill.rawNanPct),
      filledPct: Math.max(dsmFill.filledPct, dtmFill.filledPct),
    };
    elevData = new Float32Array(dstW * dstH);
    for (let i = 0; i < elevData.length; i++) {
      const a = dsmRes.data[i];
      const b = dtmRes.data[i];
      elevData[i] = Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, a - b) : NaN;
    }
    loadedTiles = Array.from(new Set([...dsmRes.loadedTiles, ...dtmRes.loadedTiles]));
  } else {
    const res = await fetchLayerGrid({
      coords,
      bbox,
      tileLayer: spec.tileLayer,
      bandIdx: spec.bandIdx,
      dstW,
      dstH,
      dstBounds,
      dstEpsg,
      dstProj,
      pctStart: 5,
      pctEnd: 52,
      label: spec.label,
    });
    elevData = res.data;
    loadedTiles = res.loadedTiles;

    let hasNaN = false;
    for (let i = 0; i < elevData.length; i++) {
      if (!Number.isFinite(elevData[i])) {
        hasNaN = true;
        break;
      }
    }
    if (cfg.fillVoids && hasNaN) {
      let alignedDsm = null;
      if (cfg.layer === 'dtm') {
        const dsmHelp = await fetchLayerGrid({
          coords,
          bbox,
          tileLayer: 'dsm',
          bandIdx: 0,
          dstW,
          dstH,
          dstBounds,
          dstEpsg,
          dstProj,
          pctStart: 52,
          pctEnd: 64,
          label: 'DSM (void fill)',
        });
        alignedDsm = dsmHelp.data;
      }
      voidStats = fillVoidsInPlace(elevData, dstW, dstH, alignedDsm);
    }
  }

  let satRes = null;
  if (SAT_URLS[cfg.overlayMode]) {
    satRes = await fetchSatelliteJpeg({
      provider: cfg.overlayMode,
      satResMode: cfg.satResMode,
      bbox,
      dstBounds,
      dstProj,
      targetW: dstW * 2,
      targetH: dstH * 2,
      pctStart: 65,
      pctEnd: 90,
    });
  }

  if (aborted) throw new Error('Operation cancelled.');
  progress(92, 'Packing binary glTF 2.0 (.glb) in Worker…');

  const packed = packTerrainGlb({
    elevData,
    W: dstW,
    H: dstH,
    widthM,
    heightM,
    zeroBase: Boolean(cfg.zeroBase),
    vertExag: Math.max(0.1, Number(cfg.vertExag) || 1.0),
    removeNoData: Boolean(cfg.removeNoData),
    overlayMode: cfg.overlayMode,
    isHeightLayer: cfg.layer === 'chm' || cfg.layer === 'dsm_std',
    satJpegBytes: satRes ? satRes.jpegBytes : null,
  });

  const elapsedMs = performance.now() - t0;
  progress(100, 'Done!');

  const transfer = [packed.glbBuffer];
  let previewBuffer = null;
  if (satRes?.jpegBytes) {
    previewBuffer = satRes.jpegBytes.buffer.slice(0);
    transfer.push(previewBuffer);
  }

  self.postMessage(
    {
      type: 'result',
      glbBuffer: packed.glbBuffer,
      previewBuffer,
      stats: {
        layer: cfg.layer,
        layerLabel: spec.label,
        overlayMode: cfg.overlayMode,
        epsg: dstEpsg,
        tilesLoaded: loadedTiles,
        gridW: dstW,
        gridH: dstH,
        widthM: Math.round(widthM),
        heightM: Math.round(heightM),
        minElev: +packed.minElev.toFixed(2),
        maxElev: +packed.maxElev.toFixed(2),
        validVerts: packed.validVerts,
        triangles: packed.triangles,
        rawNanPct: voidStats.rawNanPct,
        filledPct: voidStats.filledPct,
        satZoom: satRes ? satRes.zoom : null,
        satTiles: satRes ? satRes.tileCount : 0,
        satTexW: satRes ? satRes.texW : null,
        satTexH: satRes ? satRes.texH : null,
        elapsedMs: Math.round(elapsedMs),
      },
    },
    transfer
  );
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  if (msg.type === 'cancel') {
    aborted = true;
    return;
  }
  if (msg.type === 'run') {
    try {
      await runPipeline(msg.config);
    } catch (err) {
      self.postMessage({
        type: 'error',
        message: err?.message || String(err),
      });
    }
  }
};
