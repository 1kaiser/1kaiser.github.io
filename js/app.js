// Content from js/main.js
// Draco Decoder Support
// Configure Draco decoder before model-viewer loads.
//
// The unpkg.com/three@0.152.0/examples/js/libs/draco/ path this used to
// point at genuinely 404s (three.js restructured its examples directory
// in a later version; confirmed with a direct HEAD request outside the
// browser, not a CORS/CSP artifact) -- every Draco-compressed model on
// the site (most of the mesh-based gallery items; the Pi3X point clouds
// aren't affected, Draco only compresses indexed meshes) silently never
// finished loading as a result. Switched to Google's own canonical Draco
// CDN, which model-viewer's docs recommend directly; also needs
// https://www.gstatic.com added to the CSP's connect-src (see index.html).
window.ModelViewerElement = window.ModelViewerElement || {};
window.ModelViewerElement.dracoDecoderLocation = 'https://www.gstatic.com/draco/versioned/decoders/1.5.6/';

// Enhanced error handling for model-viewer (from main.js)
// Note:DOMContentLoaded listener for Draco errors
window.addEventListener('DOMContentLoaded', () => {
  // Global error handler for model loading
  window.addEventListener('unhandledrejection', (event) => {
    if (event.reason && event.reason.message && event.reason.message.includes('draco')) {
      console.warn('🔧 Draco decoder issue detected, attempting fallback...');
      event.preventDefault(); // Prevent console spam

      document.querySelectorAll('model-viewer').forEach(mv => {
        if (mv.src && !mv.dataset.dracoRetried) {
          mv.dataset.dracoRetried = 'true';
          const originalSrc = mv.src;
          setTimeout(() => {
            mv.src = '';
            setTimeout(() => {
              mv.src = originalSrc;
            }, 100);
          }, 500);
        }
      });
    }
  });
});

// Minimal initialization script (from main.js)
// Note:DOMContentLoaded listener for gallery init and server status
document.addEventListener('DOMContentLoaded', function() {
  // Check if models configuration was loaded
  if (!window.modelsConfig || !window.initializeGallery) {
    console.error('Models configuration not loaded. Please ensure models/models.js is accessible.');
    const galleryErrorEl = document.getElementById('modelGallery');
    if (galleryErrorEl) {
      galleryErrorEl.innerHTML = `
        <div style="text-align: center; padding: 50px; color: #666;">
          <h2>Error Loading Models</h2>
          <p>Could not load models configuration from models/models.js</p>
          <p>Please check that the file exists and is accessible.</p>
        </div>`;
    }
    return;
  }

  if (window.modelsConfig && typeof window.initializeGallery === 'function') {
    console.log('Calling initializeGallery from app.js'); // Updated log message
    window.initializeGallery();
  } else {
    console.error('initializeGallery function not found, though modelsConfig might exist. Gallery cannot be initialized by app.js.');
  }

  initializeServerStatus();
  initializeDraggableWindow();

  // AR mode selector integration (moved from gallery.js DOMContentLoaded)
  const arModeSelector = document.getElementById('arModeSelector');
  if (arModeSelector) {
    arModeSelector.addEventListener('change', (e) => {
      if (window.mobileDeployment) {
        window.mobileDeployment.toggleArMode(e.target.checked);
      }
    });
  }
});

// Server status monitoring (from main.js) - Adapted for new draggable window
function initializeServerStatus() {
  const statusWindow = document.getElementById('serverStatusWindow');
  const statusText = document.getElementById('serverStatusText');

  if (!statusWindow || !statusText) return;

  statusWindow.style.display = 'block'; // Make the window visible
  statusWindow.className = 'draggable-window testing'; // Set initial class for styling
  statusText.textContent = 'Initializing...';

  // Since we removed server testing, we just show the hardcoded server.
  // The logic to check for mobileDeployment is still relevant if qr-deploy.js needs to load.
  // A cleaner way might be for qr-deploy.js to call a status update function itself.
  // For now, this polling is a simple way to wait for it.

  const checkDeploymentStatus = () => {
    if (window.mobileDeployment) {
        const currentPipingDomain = PipingUtils.getCurrentDomain();
        statusWindow.className = 'draggable-window connected';
        statusText.textContent = `Using: ${currentPipingDomain.replace('https://', '').replace('/', '')}`;

        // Also update the info in the QR modal if it exists
        const serverInfo = document.getElementById('serverInfo');
        if (serverInfo) {
          serverInfo.textContent = `Using: ${currentPipingDomain}`;
        }
    } else {
        // If qr-deploy.js hasn't loaded window.mobileDeployment yet, check again.
        setTimeout(checkDeploymentStatus, 500);
    }
  };

  checkDeploymentStatus();
}

// Content from js/gallery.js
// Get gallery container and modal elements
const galleryDisplay = document.getElementById('modelGallery'); // Renamed to avoid conflict with main.js's gallery var in DOMContentLoaded
const overlay = document.getElementById('modelOverlay');
const modalViewer = document.getElementById('modalModelViewer');
const closeButton = document.getElementById('closeButton');
const modalDownloadBtn = document.getElementById('modalDownloadBtn');

// Current model data - making it global so it can be accessed by QR code functionality
window.currentModelSrc = '';
window.currentModelTitle = '';

// AR mode selector integration was moved into the DOMContentLoaded listener from main.js
// to consolidate DOMContentLoaded logic.

// Event delegation for dynamically generated model cards (legacy path --
// the gallery has been Vue-driven for a while now and no longer creates a
// #modelGallery element or .expand-btn buttons, so this branch is inert on
// the current markup; left in place in case something upstream still
// targets it, rather than deleting behavior that isn't actually broken).
if (galleryDisplay) {
  // Handles clicks on the expand button to open the modal
  galleryDisplay.addEventListener('click', (event) => {
    if (event.target.classList.contains('expand-btn')) {
      const modelCard = event.target.closest('.model-card');
      if (modelCard) {
        const modelUrl = modelCard.dataset.modelUrl;
        const modelTitle = modelCard.dataset.title;
        openModalWithModel(modelUrl, modelTitle);
      }
    }
  });
} else {
  console.warn("Gallery display element ('modelGallery') not found. Click events for model cards will not work.");
}

// Moved out of the dead `if (galleryDisplay)` branch above and exposed on
// `window` so the Vue-based gallery (js/gallery-vue.js) can trigger this
// same modal -- previously only reachable via the now-inert .expand-btn
// delegation, which meant this whole modal (camera-controls, AR, the
// built-in download button, blob caching) was unreachable from the
// current gallery despite being fully built and wired.
const modalLoadingBadge = document.getElementById('modalLoadingBadge');
const modalDesktopBtn = document.getElementById('modalDesktopBtn');
const modalPotreeBtn = document.getElementById('modalPotreeBtn');
const modalViewerStage = document.getElementById('modalViewerStage');
const modalSecondaryPane = document.getElementById('modalSecondaryPane');
const modalSecondaryViewer = document.getElementById('modalSecondaryViewer');
const modalWipeHandle = document.getElementById('modalWipeHandle');
const modalWipePct = document.getElementById('modalWipePct');
const modalPrimaryLabel = document.getElementById('modalPrimaryLabel');
const modalSecondaryLabel = document.getElementById('modalSecondaryLabel');
const modalSecondaryLoadingBadge = document.getElementById('modalSecondaryLoadingBadge');
const modalThermalLegend = document.getElementById('modalThermalLegend');
const modalThermalMin = document.getElementById('modalThermalMin');
const modalThermalMid = document.getElementById('modalThermalMid');
const modalThermalMax = document.getElementById('modalThermalMax');
const modalThermalNote = document.getElementById('modalThermalNote');

let modalLoadSeq = 0;
let modalSecondaryLoadSeq = 0;
let isPairedModal = false;
let splitPct = 50;
let isSyncingCamera = false;
let currentModalOpts = {};
const mvInternalSyms = new WeakMap();
const hookedRenderScenes = new WeakSet();

function getMvInternals(mv) {
  if (!mv) return null;
  let syms = mvInternalSyms.get(mv);
  if (!syms) {
    const all = Object.getOwnPropertySymbols(mv);
    syms = {
      scene: all.find(s => s.description === 'scene') || null,
      controls: all.find(s => s.description === 'controls') || null,
      lastSpherical: all.find(s => s.description === 'lastSpherical') || null
    };
    mvInternalSyms.set(mv, syms);
  }
  const sc = syms.scene ? mv[syms.scene] : null;
  const ctrl = syms.controls ? mv[syms.controls] : null;
  if (!sc || !ctrl) return null;
  return { sc, ctrl, lastSpherical: syms.lastSpherical };
}

function syncInternalCamera(fromMv, toMv) {
  if (!isPairedModal || !fromMv || !toMv || fromMv === toMv) return false;
  if (!fromMv.loaded || !toMv.loaded) return false;
  const src = getMvInternals(fromMv);
  const dst = getMvInternals(toMv);
  if (!src || !dst) return false;

  const { sc: scA, ctrl: ctrlA } = src;
  const { sc: scB, ctrl: ctrlB } = dst;

  if (ctrlA.spherical && ctrlB.spherical) {
    ctrlB.spherical.copy(ctrlA.spherical);
    if (ctrlB.goalSpherical) ctrlB.goalSpherical.copy(ctrlA.spherical);
    if (dst.lastSpherical && toMv[dst.lastSpherical]?.copy) {
      toMv[dst.lastSpherical].copy(
        (src.lastSpherical && fromMv[src.lastSpherical]) ? fromMv[src.lastSpherical] : ctrlA.spherical
      );
    }
  }
  if (Number.isFinite(ctrlA.logFov)) {
    ctrlB.logFov = ctrlA.logFov;
    ctrlB.goalLogFov = ctrlA.logFov;
  }
  if (ctrlB.thetaDamper) ctrlB.thetaDamper.velocity = 0;
  if (ctrlB.phiDamper) ctrlB.phiDamper.velocity = 0;
  if (ctrlB.radiusDamper) ctrlB.radiusDamper.velocity = 0;
  if (ctrlB.fovDamper) ctrlB.fovDamper.velocity = 0;
  if (typeof ctrlB.moveCamera === 'function') ctrlB.moveCamera();

  if (scA.target && scB.target) {
    scB.target.position.copy(scA.target.position);
    if (scB.goalTarget) scB.goalTarget.copy(scA.target.position);
    if (scB.targetDamperX) scB.targetDamperX.velocity = 0;
    if (scB.targetDamperY) scB.targetDamperY.velocity = 0;
    if (scB.targetDamperZ) scB.targetDamperZ.velocity = 0;
    scB.target.updateMatrixWorld(true);
  }

  if (scA.camera && scB.camera) {
    scB.camera.position.copy(scA.camera.position);
    scB.camera.quaternion.copy(scA.camera.quaternion);
    const projDirty =
      scB.camera.fov !== scA.camera.fov ||
      scB.camera.near !== scA.camera.near ||
      scB.camera.far !== scA.camera.far ||
      scB.camera.zoom !== scA.camera.zoom;
    scB.camera.fov = scA.camera.fov;
    scB.camera.near = scA.camera.near;
    scB.camera.far = scA.camera.far;
    scB.camera.zoom = scA.camera.zoom;
    if (projDirty) scB.camera.updateProjectionMatrix();
    scB.camera.updateMatrixWorld(true);
  }

  if (typeof scB.queueRender === 'function') scB.queueRender();
  else scB.isDirty = true;
  return true;
}

function ensureRenderSyncHooks() {
  if (!modalViewer || !modalSecondaryViewer) return;
  const src = getMvInternals(modalViewer);
  const dst = getMvInternals(modalSecondaryViewer);
  [src?.sc, dst?.sc].forEach((sc) => {
    if (!sc || hookedRenderScenes.has(sc)) return;
    hookedRenderScenes.add(sc);
    const orig = sc.onBeforeRender;
    sc.onBeforeRender = function (...args) {
      if (isPairedModal && modalViewer.loaded && modalSecondaryViewer.loaded) {
        syncInternalCamera(modalViewer, modalSecondaryViewer);
      }
      if (typeof orig === 'function') return orig.apply(this, args);
    };
  });
}

function resolveModalAssetUrl(assetPath) {
  if (!assetPath) return '';
  if (/^(https?:|blob:|data:)/i.test(assetPath)) return assetPath;
  return assetPath.startsWith('./') ? assetPath.slice(2) : assetPath;
}

function fetchBlobUrlCached(url) {
  return window.ModelCache
    ? window.ModelCache.getBlobUrl(url, true)
    : caches.open('models-cache').then(cache =>
        cache.match(url).then(cached =>
          cached ? cached.blob() : fetch(url).then(r => cache.put(url, r.clone()).then(() => r.blob()))
        ).then(blob => URL.createObjectURL(blob))
      ).catch(() => url);
}

function setSplitPct(pct) {
  const num = Number(pct);
  const clamped = Number.isFinite(num) ? Math.max(0, Math.min(100, num)) : 50;
  splitPct = clamped;
  if (modalViewerStage) {
    modalViewerStage.style.setProperty('--split-pct', `${clamped.toFixed(2)}%`);
  }
  if (modalWipeHandle) {
    modalWipeHandle.setAttribute('aria-valuenow', String(Math.round(clamped)));
  }
  if (modalWipePct) {
    modalWipePct.textContent = `${Math.round(clamped)}%`;
  }
}

function updateThermalLegend(legend) {
  if (!modalThermalLegend) return;
  const shouldShow = !!(isPairedModal && legend);
  modalThermalLegend.hidden = !shouldShow;
  if (!shouldShow) return;
  if (modalThermalMin) modalThermalMin.textContent = legend.min || '32.6 °C';
  if (modalThermalMid) modalThermalMid.textContent = legend.mid || '39.2 °C';
  if (modalThermalMax) modalThermalMax.textContent = legend.max || '45.9 °C';
  if (modalThermalNote) modalThermalNote.textContent = legend.note || '';
}

function syncCamera(fromMv, toMv) {
  if (!isPairedModal || isSyncingCamera) return;
  if (!fromMv || !toMv || fromMv === toMv) return;
  if (!fromMv.loaded || !toMv.loaded) return;

  isSyncingCamera = true;
  try {
    if (syncInternalCamera(fromMv, toMv)) return;
    if (typeof fromMv.getCameraOrbit !== 'function' || typeof toMv.jumpCameraToGoal !== 'function') return;

    const orbit = fromMv.getCameraOrbit();
    const target = typeof fromMv.getCameraTarget === 'function' ? fromMv.getCameraTarget() : null;
    const fov = typeof fromMv.getFieldOfView === 'function' ? fromMv.getFieldOfView() : null;
    if (!orbit || !Number.isFinite(orbit.theta) || !Number.isFinite(orbit.phi) || !Number.isFinite(orbit.radius)) {
      return;
    }

    toMv.interpolationDecay = 0;
    toMv.cameraOrbit = `${orbit.theta}rad ${orbit.phi}rad ${orbit.radius}m`;
    if (target && Number.isFinite(target.x) && Number.isFinite(target.y) && Number.isFinite(target.z)) {
      toMv.cameraTarget = `${target.x}m ${target.y}m ${target.z}m`;
    }
    if (fov !== null && Number.isFinite(fov)) {
      toMv.fieldOfView = `${fov}deg`;
    }
    toMv.jumpCameraToGoal();
  } finally {
    isSyncingCamera = false;
  }
}

function updatePairedOverlayUi(paired, opts = {}) {
  if (modalViewerStage) modalViewerStage.classList.toggle('is-overlay', paired);
  if (modalSecondaryPane) modalSecondaryPane.hidden = !paired;
  if (modalWipeHandle) modalWipeHandle.hidden = !paired;
  if (modalPrimaryLabel) {
    modalPrimaryLabel.textContent = opts.primaryLabel || window.currentModelTitle || 'Primary View';
    modalPrimaryLabel.hidden = !paired;
  }
  if (modalSecondaryLabel) {
    modalSecondaryLabel.textContent = opts.secondaryLabel || 'Comparison View';
    modalSecondaryLabel.hidden = !paired;
  }
  updateThermalLegend(paired ? opts.thermalLegend : null);
}

if (modalViewer) {
  modalViewer.addEventListener('camera-change', () => {
    if (isPairedModal && modalSecondaryViewer) {
      syncCamera(modalViewer, modalSecondaryViewer);
    }
  });
  modalViewer.addEventListener('load', () => {
    if (modalLoadingBadge) modalLoadingBadge.hidden = true;
    ensureRenderSyncHooks();
    if (currentModalOpts.cameraOrbit || currentModalOpts.cameraTarget) {
      if (typeof modalViewer.jumpCameraToGoal === 'function') modalViewer.jumpCameraToGoal();
    }
    if (isPairedModal && modalSecondaryViewer && modalSecondaryViewer.loaded) {
      syncCamera(modalViewer, modalSecondaryViewer);
    }
  });
  modalViewer.addEventListener('error', () => {
    if (modalLoadingBadge) modalLoadingBadge.hidden = true;
  });
}

if (modalSecondaryViewer) {
  modalSecondaryViewer.addEventListener('load', () => {
    if (modalSecondaryLoadingBadge) modalSecondaryLoadingBadge.hidden = true;
    ensureRenderSyncHooks();
    if (typeof modalSecondaryViewer.jumpCameraToGoal === 'function') modalSecondaryViewer.jumpCameraToGoal();
    if (isPairedModal && modalViewer && modalViewer.loaded) {
      syncCamera(modalViewer, modalSecondaryViewer);
    }
  });
  modalSecondaryViewer.addEventListener('error', () => {
    if (modalSecondaryLoadingBadge) modalSecondaryLoadingBadge.hidden = true;
  });
}

if (modalWipeHandle && modalViewerStage) {
  let draggingWipe = false;
  const updateFromClientX = (clientX) => {
    const rect = modalViewerStage.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    setSplitPct(((clientX - rect.left) / rect.width) * 100);
  };
  modalWipeHandle.addEventListener('click', (e) => e.stopPropagation());
  modalWipeHandle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    draggingWipe = true;
    modalWipeHandle.classList.add('is-dragging');
    try { modalWipeHandle.setPointerCapture(e.pointerId); } catch (_) {}
    updateFromClientX(e.clientX);
  });
  modalWipeHandle.addEventListener('pointermove', (e) => {
    if (!draggingWipe) return;
    e.preventDefault();
    e.stopPropagation();
    updateFromClientX(e.clientX);
  });
  const finishDrag = (e) => {
    if (!draggingWipe) return;
    draggingWipe = false;
    modalWipeHandle.classList.remove('is-dragging');
    try {
      if (e && e.pointerId !== undefined && modalWipeHandle.hasPointerCapture(e.pointerId)) {
        modalWipeHandle.releasePointerCapture(e.pointerId);
      }
    } catch (_) {}
  };
  modalWipeHandle.addEventListener('pointerup', finishDrag);
  modalWipeHandle.addEventListener('pointercancel', finishDrag);
  modalWipeHandle.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === 'ArrowLeft') { e.preventDefault(); setSplitPct(splitPct - step); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setSplitPct(splitPct + step); }
    else if (e.key === 'Home') { e.preventDefault(); setSplitPct(0); }
    else if (e.key === 'End') { e.preventDefault(); setSplitPct(100); }
  });
}

const openModalWithModel = (modelUrl, modelTitle, autoRotate, opts = {}) => {
  const reqSeq = ++modalLoadSeq;
  const secSeq = ++modalSecondaryLoadSeq;
  currentModalOpts = Object.assign({}, opts, { title: modelTitle });
  window.currentModelTitle = modelTitle;
  window.currentModelSrc = modelUrl;
  isPairedModal = !!opts.secondaryUrl;
  setSplitPct(opts.splitPct !== undefined ? opts.splitPct : 50);

  modalDownloadBtn.href = modelUrl;
  modalDownloadBtn.setAttribute('download', opts.primaryDownloadName || (modelTitle + '.glb'));
  modalDownloadBtn.textContent = 'Download';

  if (modalDesktopBtn) {
    if (opts.scanDir) {
      modalDesktopBtn.href = 'desktop/desktop.html?scan=' + encodeURIComponent(opts.scanDir);
    } else if (opts.modelId) {
      modalDesktopBtn.href = 'desktop/desktop.html?model=' + encodeURIComponent(opts.modelId);
    } else {
      modalDesktopBtn.href = 'desktop/desktop.html';
    }
  }
  if (modalPotreeBtn) {
    if (opts.scanDir) {
      modalPotreeBtn.href = 'desktop/potree/index.html?scan=' + encodeURIComponent(opts.scanDir);
      modalPotreeBtn.style.display = 'inline-block';
    } else {
      modalPotreeBtn.style.display = 'none';
      modalPotreeBtn.href = '#';
    }
  }

  if (window.mobileDeployment && window.mobileDeployment.isDeployed) {
    window.mobileDeployment.contentHasChanged = true;
    if (window.mobileDeployment.sessionList.length > 0) {
      const refreshBtn = document.getElementById('refreshMobileBtn');
      if (refreshBtn) refreshBtn.style.display = 'block';
    }
  }

  const shadowVal = String(opts.shadowIntensity ?? (isPairedModal ? '0' : '1'));

  if (modalViewer) {
    modalViewer.src = '';
    if (opts.poster) modalViewer.setAttribute('poster', opts.poster);
    else modalViewer.removeAttribute('poster');
    if (modalLoadingBadge) modalLoadingBadge.hidden = false;
    modalViewer.setAttribute('shadow-intensity', shadowVal);
    modalViewer.interpolationDecay = 50;
    modalViewer.setAttribute('camera-orbit', opts.cameraOrbit || '0deg 75deg 105%');
    modalViewer.setAttribute('camera-target', opts.cameraTarget || 'auto auto auto');
    if (typeof modalViewer.jumpCameraToGoal === 'function') modalViewer.jumpCameraToGoal();
    modalViewer.setAttribute('alt', modelTitle);
    if (autoRotate && !isPairedModal) modalViewer.setAttribute('auto-rotate', '');
    else modalViewer.removeAttribute('auto-rotate');

    fetchBlobUrlCached(modelUrl).then(resolvedUrl => {
      if (reqSeq !== modalLoadSeq) return;
      modalViewer.setAttribute('src', resolvedUrl);
    });
  }

  if (modalSecondaryViewer) {
    modalSecondaryViewer.src = '';
    modalSecondaryViewer.removeAttribute('auto-rotate');
    modalSecondaryViewer.setAttribute('shadow-intensity', shadowVal);
    modalSecondaryViewer.interpolationDecay = 0;

    if (isPairedModal) {
      const secUrl = resolveModalAssetUrl(opts.secondaryUrl);
      if (opts.poster) modalSecondaryViewer.setAttribute('poster', opts.poster);
      else modalSecondaryViewer.removeAttribute('poster');
      if (modalSecondaryLoadingBadge) modalSecondaryLoadingBadge.hidden = false;
      modalSecondaryViewer.setAttribute('camera-orbit', opts.cameraOrbit || '0deg 75deg 105%');
      modalSecondaryViewer.setAttribute('camera-target', opts.cameraTarget || 'auto auto auto');
      modalSecondaryViewer.setAttribute('alt', opts.secondaryLabel || 'Comparison 3D model');

      fetchBlobUrlCached(secUrl).then(resolvedUrl => {
        if (secSeq !== modalSecondaryLoadSeq || !isPairedModal) return;
        modalSecondaryViewer.setAttribute('src', resolvedUrl);
      });
    } else if (modalSecondaryLoadingBadge) {
      modalSecondaryLoadingBadge.hidden = true;
    }
  }

  updatePairedOverlayUi(isPairedModal, currentModalOpts);

  if (overlay) {
    overlay.style.display = 'flex';
    document.body.style.overflow = 'hidden';
  }
};
window.openModelModal = openModalWithModel;
window.ModelModalSplit = {
  setSplitPct,
  syncNow() {
    syncCamera(modalViewer, modalSecondaryViewer);
  },
  getState() {
    return {
      isPairedModal,
      splitPct,
      primaryLoaded: !!(modalViewer && modalViewer.loaded),
      secondaryLoaded: !!(modalSecondaryViewer && modalSecondaryViewer.loaded)
    };
  }
};

function closeModelModal() {
  modalLoadSeq++;
  modalSecondaryLoadSeq++;
  isPairedModal = false;
  updatePairedOverlayUi(false);
  if (overlay) overlay.style.display = 'none';
  document.body.style.overflow = 'auto';
  if (modalLoadingBadge) modalLoadingBadge.hidden = true;
  if (modalSecondaryLoadingBadge) modalSecondaryLoadingBadge.hidden = true;
  if (modalViewer) {
    modalViewer.src = '';
  }
  if (modalSecondaryViewer) {
    modalSecondaryViewer.src = '';
  }
  if (modalViewer && window.ModelMeasure) {
    window.ModelMeasure.detach(modalViewer);
  }
  const measureBtn = document.getElementById('modalMeasureBtn');
  if (measureBtn) measureBtn.classList.remove('is-active');
}

document.addEventListener('DOMContentLoaded', () => {
  const params = new URLSearchParams(window.location.search);
  const reqModel = params.get('model');
  if (!reqModel || !Array.isArray(window.modelsConfig)) return;
  const q = reqModel.trim().toLowerCase();
  const match = window.modelsConfig.find((m, idx) =>
    (m.id && m.id.toLowerCase() === q) ||
    (m.title && m.title.toLowerCase() === q) ||
    String(idx) === q
  );
  if (!match) return;
  const splitParam = params.get('split');
  openModalWithModel(resolveModalAssetUrl(match.url), match.title, true, {
    poster: resolveModalAssetUrl(match.poster),
    modelId: match.id || match.title,
    secondaryUrl: match.secondaryUrl ? resolveModalAssetUrl(match.secondaryUrl) : '',
    primaryLabel: match.primaryLabel || match.title,
    secondaryLabel: match.secondaryLabel || '',
    primaryDownloadName: match.primaryDownloadName || '',
    splitPct: splitParam !== null ? parseFloat(splitParam) : 50,
    cameraOrbit: match.cameraOrbit || '',
    cameraTarget: match.cameraTarget || '',
    thermalLegend: match.thermalLegend || null
  });
});

// Close button functionality for modal
if (closeButton) {
  closeButton.addEventListener('click', closeModelModal);
}

// Measure toggle: click two points on the model in the modal to see the
// distance between them (see js/measure.js -- readings are in the GLB's
// own arbitrary units unless the model has been calibrated).
const modalMeasureBtn = document.getElementById('modalMeasureBtn');
if (modalMeasureBtn && modalViewer) {
  modalMeasureBtn.addEventListener('click', () => {
    if (!window.ModelMeasure) {
      console.warn('ModelMeasure not loaded yet.');
      return;
    }
    const active = window.ModelMeasure.toggle(modalViewer);
    modalMeasureBtn.classList.toggle('is-active', active);
  });
}

// Close modal when clicking outside the modal content
if (overlay) {
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) {
      closeModelModal();
    }
  });
}

// Close modal when pressing ESC key
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && overlay && overlay.style.display === 'flex') {
    closeModelModal();
  }
});

// Function to initialize gallery event delegation (from gallery.js)
// This function seems mostly for logging purposes as event delegation handles dynamic content.
function initializeGalleryEvents() {
  console.log('Gallery event delegation initialized (now part of app.js)');
}
window.initializeGalleryEvents = initializeGalleryEvents; // Export if needed elsewhere, though likely not.

console.log('app.js loaded');

// ===== Draggable Window Logic =====
function makeDraggable(element, handle) {
  let pos1 = 0, pos2 = 0, pos3 = 0, pos4 = 0;

  const dragMouseDown = (e) => {
    e = e || window.event;
    e.preventDefault();
    // Get the mouse cursor position at startup
    pos3 = e.clientX;
    pos4 = e.clientY;
    document.onmouseup = closeDragElement;
    // Call a function whenever the cursor moves
    document.onmousemove = elementDrag;
  };

  const elementDrag = (e) => {
    e = e || window.event;
    e.preventDefault();
    // Calculate the new cursor position
    pos1 = pos3 - e.clientX;
    pos2 = pos4 - e.clientY;
    pos3 = e.clientX;
    pos4 = e.clientY;
    // Set the element's new position
    element.style.top = (element.offsetTop - pos2) + "px";
    element.style.left = (element.offsetLeft - pos1) + "px";
  };

  const closeDragElement = () => {
    // Stop moving when mouse button is released
    document.onmouseup = null;
    document.onmousemove = null;
  };

  if (handle) {
    // If present, the header is where you move the DIV from
    handle.onmousedown = dragMouseDown;
  } else {
    // Otherwise, move the DIV from anywhere inside the DIV
    element.onmousedown = dragMouseDown;
  }
}

// Make the server status window draggable
// This is called in the main DOMContentLoaded listener
function initializeDraggableWindow() {
    const statusWindow = document.getElementById('serverStatusWindow');
    const statusHeader = document.getElementById('serverStatusHeader');
    if (statusWindow && statusHeader) {
        makeDraggable(statusWindow, statusHeader);
    }
}

// ===== New Dual-Mode Gallery Logic =====

let isCarouselMode = false;
let gallery, cards, numCards;

function applyStaticLayout() {
    if (!gallery || !cards) return;

    cards.forEach((card, i) => {
        // Store static transform for returning from carousel mode
        if (!card.dataset.staticTransform) {
            const center_x = gallery.offsetWidth / 2 - card.offsetWidth / 2;
            const center_y = gallery.offsetHeight / 2 - card.offsetHeight / 2;
            const random_rotate_z = (Math.random() * 20) - 10;
            const random_x = (Math.random() * 100) - 50;
            const random_y = (Math.random() * 100) - 50;
            const position_x = center_x + random_x + (i - numCards / 2) * 120; // Reduced spread
            const position_y = center_y + random_y;

            card.dataset.staticLeft = `${position_x}px`;
            card.dataset.staticTop = `${position_y}px`;
            card.dataset.staticTransform = `rotateZ(${random_rotate_z}deg) scale(0.7)`;
            card.dataset.staticZIndex = i;
        }

        card.style.left = card.dataset.staticLeft;
        card.style.top = card.dataset.staticTop;
        card.style.transform = card.dataset.staticTransform;
        card.style.zIndex = card.dataset.staticZIndex;

        const modelViewer = card.querySelector('model-viewer');
        if (modelViewer && !modelViewer.dataset.revealed) {
            modelViewer.reveal();
            modelViewer.dataset.revealed = 'true';
        }
    });
}

function applyCarouselLayout(progress) {
    if (!gallery || !cards) return;

    cards.forEach((card, i) => {
        const cardOffset = (numCards > 1) ? (i / (numCards - 1)) - 0.5 : 0;
        const mouseOffset = progress - 0.5;
        const distance = Math.abs(cardOffset - mouseOffset);

        const rotation = (cardOffset - mouseOffset) * 40;
        const translationX = (cardOffset - mouseOffset) * 400;
        const scale = 1 - (distance * 0.2);
        const zIndex = Math.round(100 - (distance * 50));

        // We need to position the cards from the center
        const center_x = gallery.offsetWidth / 2 - card.offsetWidth / 2;
        const center_y = gallery.offsetHeight / 2 - card.offsetHeight / 2;

        card.style.left = `${center_x}px`;
        card.style.top = `${center_y}px`;
        card.style.transform = `translateX(${translationX}px) rotateY(${rotation}deg) scale(${scale})`;
        card.style.zIndex = zIndex;
    });
}

// After the gallery is initialized, set up the dual-mode logic.
document.addEventListener('DOMContentLoaded', () => {
    gallery = document.getElementById('modelGallery');
    if (gallery) {
        const observer = new MutationObserver(() => {
            cards = gallery.querySelectorAll('.model-card');
            numCards = cards.length;
            if (numCards > 0) {
                // Set the initial static layout
                setTimeout(() => {
                    applyStaticLayout();
                }, 100);

                // Add event listeners for mode switching
                gallery.addEventListener('mouseenter', handleMouseEnter);
                gallery.addEventListener('mouseleave', handleMouseLeave);

                observer.disconnect();
            }
        });
        observer.observe(gallery, { childList: true });
    }
});

function handleMouseEnter() {
    isCarouselMode = true;
    gallery.addEventListener('mousemove', handleMouseMove);
    // Initial transition to carousel view (center)
    applyCarouselLayout(0.5);
}

function handleMouseLeave() {
    isCarouselMode = false;
    gallery.removeEventListener('mousemove', handleMouseMove);
    // Transition back to static layout
    applyStaticLayout();
}

function handleMouseMove(e) {
    if (!isCarouselMode) return;
    const galleryRect = gallery.getBoundingClientRect();
    const mouseX = e.clientX - galleryRect.left;
    const progress = mouseX / galleryRect.width;
    applyCarouselLayout(progress);
}
