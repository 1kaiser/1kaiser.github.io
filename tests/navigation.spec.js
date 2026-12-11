const { test, expect } = require('@playwright/test');

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const IS_LIVE = BASE_URL.startsWith('https://');
const RUN_SUBREPOS = IS_LIVE || process.env.RUN_SUBREPOS === '1';

async function stubHeavyWeights(page) {
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (
      url.includes('huggingface.co') ||
      url.includes('.hf.co/') ||
      /\.(onnx|onnx_data|tflite)(\?|$)/i.test(url) ||
      url.includes('corpus-embeddings.bin') ||
      url.includes('releases/download/')
    ) {
      return route.abort('aborted');
    }
    return route.continue();
  });
}

function attachTrackers(page) {
  const pageErrors = [];
  const sameOrigin404s = [];
  const downloads404s = [];
  const potreeErrors = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    const url = res.url();
    const status = res.status();
    if (status === 404) {
      if (url.includes('/downloads/')) downloads404s.push(url);
      if (url.startsWith(BASE_URL)) sameOrigin404s.push(url);
    }
    if (status >= 400 && url.includes('/pointclouds/')) {
      potreeErrors.push(`${status} ${url}`);
    }
  });

  return { pageErrors, sameOrigin404s, downloads404s, potreeErrors };
}

test('homepage navigation, CSP/Piping fixes, and References footer', async ({ page }) => {
  await stubHeavyWeights(page);
  const { pageErrors, sameOrigin404s, downloads404s } = attachTrackers(page);

  const resp = await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded' });
  expect(resp.status()).toBe(200);

  const expectedHrefs = [
    'cv/cv.html',
    'cv/googlephotos.html',
    'cv/MapImagery_3d_GLB.html',
    'cv/WMO_2012.html',
    'cv/layerflow-BERT.html',
    'cv/Neuron_Factors.html',
    'desktop/desktop.html',
    'soundcloud/index.html',
    'experiments.html',
    '/gemma-chat-app/',
    '/graph-queen/',
    '/llm-consistency-vis/',
    '/llm-wordgraph-exact/',
    '/TextGraph/',
    '/wordy/',
    '/proccessing_sketches/',
    '/Positive/',
    '/ResearchHabbit/',
    '/moge2_loopvim/',
    '/grainloop-edge/'
  ];

  for (const href of expectedHrefs) {
    const link = page.locator(`nav a[href="${href}"]`);
    await expect(link).toBeVisible();
  }

  const pipingOk = await page.evaluate(() => typeof window.PipingServerUtils === 'object' && !!window.PipingServerUtils.CURRENT_DOMAIN);
  expect(pipingOk).toBe(true);

  const refsDetails = page.locator('#site-references details');
  await expect(refsDetails).toBeVisible();
  await refsDetails.locator('summary').click();
  await expect(refsDetails.locator('li')).toHaveCount(4);

  await expect(page.locator('#bg-scan-desktop')).toHaveAttribute('href', /desktop\/desktop\.html\?scan=/);
  await expect(page.locator('#bg-scan-potree')).toHaveAttribute('href', /desktop\/potree\/index\.html\?scan=/);

  await expect(page.locator('.model-card-pair-badge')).toBeVisible();

  await expect(page.locator('#modalViewModeGroup')).toHaveCount(0);
  await expect(page.locator('#modalSyncBtn')).toHaveCount(0);
  await expect(page.locator('#modalSplitBtn')).toHaveCount(0);
  await expect(page.locator('#modalCompareSelect')).toHaveCount(0);
  await expect(page.locator('#modalSecondaryDownloadBtn')).toHaveCount(0);

  await page.locator('.model-card').first().hover();
  await page.locator('.model-card-expand').first().click();
  await expect(page.locator('#modelOverlay')).toBeVisible();
  await expect(page.locator('#modalDesktopBtn')).toHaveAttribute('href', /desktop\/desktop\.html\?model=my-model/);
  await expect(page.locator('#modalSecondaryPane')).toBeHidden();
  await expect(page.locator('#modalWipeHandle')).toBeHidden();
  await expect(page.locator('#modalPrimaryLabel')).toBeHidden();
  await expect(page.locator('#modalSecondaryLabel')).toBeHidden();
  await expect(page.locator('#modalThermalLegend')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modelOverlay')).toBeHidden();

  await page.locator('.model-card').last().hover();
  await page.locator('.model-card-expand[aria-label="Expand Session 2 RGB + Thermal 3D"]').click();
  await expect(page.locator('#modelOverlay')).toBeVisible();
  await expect(page.locator('#modalViewerStage')).toHaveClass(/is-overlay/);
  await expect(page.locator('#modalSecondaryPane')).toBeVisible();
  await expect(page.locator('#modalWipeHandle')).toBeVisible();
  await expect(page.locator('#modalWipeHandle')).toHaveAttribute('aria-valuenow', '50');
  await expect(page.locator('#modalPrimaryLabel')).toContainText('Optical RGB');
  await expect(page.locator('#modalSecondaryLabel')).toContainText('HT-203U Thermal');
  await expect(page.locator('#modalThermalLegend')).toBeVisible();

  const stageBox = await page.locator('#modalViewerStage').boundingBox();
  const handleBox = await page.locator('#modalWipeHandle').boundingBox();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(stageBox.x + stageBox.width * 0.25, handleBox.y + handleBox.height / 2, { steps: 8 });
  await page.mouse.up();
  const newWipeVal = parseInt(await page.locator('#modalWipeHandle').getAttribute('aria-valuenow') || '50', 10);
  expect(newWipeVal).toBeLessThan(35);

  await page.keyboard.press('Escape');
  await expect(page.locator('#modelOverlay')).toBeHidden();
  await expect(page.locator('#modalViewerStage')).not.toHaveClass(/is-overlay/);
  await expect(page.locator('#modalWipeHandle')).toBeHidden();

  expect(downloads404s).toEqual([]);
  expect(sameOrigin404s).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('cv/cv.html loads cleanly with no runtime errors or 404s', async ({ page }) => {
  const { pageErrors, sameOrigin404s } = attachTrackers(page);
  const resp = await page.goto(BASE_URL + '/cv/cv.html');
  expect(resp.status()).toBe(200);

  const bodyText = (await page.locator('body').innerText()).trim();
  expect(bodyText.length).toBeGreaterThan(0);

  expect(sameOrigin404s).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('cv/googlephotos.html loads cv/images.json, searches, and closes lightbox with Escape', async ({ page }) => {
  const { pageErrors, sameOrigin404s } = attachTrackers(page);
  const resp = await page.goto(BASE_URL + '/cv/googlephotos.html', { waitUntil: 'domcontentloaded' });
  expect(resp.status()).toBe(200);

  await page.locator('.photo-item').first().waitFor({ state: 'visible', timeout: 15000 });
  const totalPhotos = await page.locator('.photo-item').count();
  expect(totalPhotos).toBe(18);
  await expect(page.locator('.profile-icon')).toHaveText('K');
  await expect(page.locator('a[href="../index.html"]').first()).toBeVisible();

  await page.locator('.photo-item').first().click();
  await expect(page.locator('#lightbox')).not.toHaveClass(/hidden/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#lightbox')).toHaveClass(/hidden/);

  await page.locator('#search-input').fill('Temple');
  const filtered = await page.locator('.photo-item').count();
  expect(filtered).toBe(1);

  expect(sameOrigin404s).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('local cv/ desktop/ soundcloud/ and experiments.html pages mount cleanly', async ({ page }) => {
  test.setTimeout(IS_LIVE ? 360000 : 300000);
  await stubHeavyWeights(page);

  const localPages = [
    { path: '/cv/MapImagery_3d_GLB.html', refText: 'References' },
    { path: '/cv/WMO_2012.html', refText: 'WMO' },
    { path: '/cv/layerflow-BERT.html', refText: 'EmbeddingGemma' },
    { path: '/cv/Neuron_Factors.html', refText: 'Alammar' },
    { path: '/cv/chat-app.html', refText: 'References' },
    { path: '/cv/TextGraph.html', refText: 'References' },
    { path: '/desktop/desktop.html', refText: 'References' },
    { path: '/desktop/potree/index.html?scan=VID20230408113045_1', refText: 'Potree' },
    { path: '/soundcloud/index.html', refText: 'Playback Rewind' },
    { path: '/experiments.html', refText: 'D3.js' }
  ];

  for (const item of localPages) {
    const { pageErrors, sameOrigin404s, downloads404s, potreeErrors } = attachTrackers(page);
    const resp = await page.goto(BASE_URL + item.path);
    expect(resp.status(), `status for ${item.path}`).toBe(200);

    const html = await page.content();
    expect(html, `reference marker in ${item.path}`).toContain(item.refText);

    if (item.path === '/cv/MapImagery_3d_GLB.html') {
      expect(html).toContain('This dataset is produced by Google.');
      expect(html).toContain('10.31223/X55N75');
      await expect(page.locator('#downloadBtn')).toBeVisible();
      await expect(page.locator('#downloadBtn')).toBeDisabled();
      await page.locator('#tabLocal').click();
      await expect(page.locator('#panelLocal')).toBeVisible();
      await expect(page.locator('#convertBtn')).toBeVisible();
      await page.locator('#tabGem15').click();
      await expect(page.locator('#gem15GenerateBtn')).toBeVisible();

      await page.locator('#gem15Map').scrollIntoViewIfNeeded();
      await expect(page.locator('#gem15RoiInfo')).toBeVisible();
      await expect(page.locator('#gem15RoiInfo')).toContainText('km²');

      const mapBox = await page.locator('#gem15Map').boundingBox();
      expect(mapBox && mapBox.width).toBeGreaterThan(200);

      // 0) Verify idle vs active Draw button styling, CSS draw locks, and non-draggable tiles
      await expect(page.locator('#gem15DrawBtn')).toHaveClass(/is-light/);
      await page.locator('#gem15Map img.leaflet-tile').first().waitFor({ state: 'attached', timeout: 10000 });
      const tileGuard = await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll('#gem15Map img.leaflet-tile'));
        const ev = new Event('dragstart', { bubbles: true, cancelable: true });
        imgs[0].dispatchEvent(ev);
        return { count: imgs.length, draggable: imgs[0].draggable, dragPrevented: !imgs[0].dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true })) };
      });
      expect(tileGuard.count).toBeGreaterThan(0);
      expect(tileGuard.draggable).toBe(false);
      expect(tileGuard.dragPrevented).toBe(true);

      // 1) Manual drag-to-draw rectangle ROI
      const westInit = await page.locator('#gem15West').inputValue();
      await page.locator('#gem15DrawBtn').click();
      await expect(page.locator('#gem15DrawBtn')).toHaveClass(/is-warning/);
      await expect(page.locator('#gem15DrawBtn')).not.toHaveClass(/is-light/);
      await expect(page.locator('#gem15Map')).toHaveClass(/draw-active/);
      const activeCss = await page.locator('#gem15Map').evaluate((el) => {
        const cs = getComputedStyle(el);
        return { touchAction: cs.touchAction, userSelect: cs.userSelect };
      });
      expect(activeCss.touchAction).toBe('none');
      expect(activeCss.userSelect).toBe('none');
      await expect(page.locator('#gem15DrawBanner')).toBeVisible();
      await page.mouse.move(mapBox.x + mapBox.width * 0.25, mapBox.y + mapBox.height * 0.25);
      await page.mouse.down();
      await page.mouse.move(mapBox.x + mapBox.width * 0.65, mapBox.y + mapBox.height * 0.65, { steps: 8 });
      await expect(page.locator('#gem15DrawReadout')).toBeVisible();
      await page.mouse.up();
      await expect(page.locator('#gem15Map')).not.toHaveClass(/draw-active/);
      await expect(page.locator('#gem15DrawBtn')).toHaveClass(/is-light/);
      const westDrag = await page.locator('#gem15West').inputValue();
      expect(westDrag).not.toBe(westInit);
      await expect(page.locator('.roi-handle-corner')).toHaveCount(4);
      await expect(page.locator('.roi-handle-move')).toHaveCount(1);

      // 1b) Drag past map border & release outside map commits clamped ROI cleanly
      const eastBeforeEdge = await page.locator('#gem15East').inputValue();
      await page.locator('#gem15DrawBtn').click();
      await page.mouse.move(mapBox.x + mapBox.width * 0.32, mapBox.y + mapBox.height * 0.28);
      await page.mouse.down();
      await page.mouse.move(mapBox.x + mapBox.width + 45, mapBox.y + mapBox.height * 0.72, { steps: 8 });
      await expect(page.locator('#gem15DrawReadout')).toBeVisible();
      await page.mouse.up();
      await expect(page.locator('#gem15Map')).not.toHaveClass(/draw-active/);
      const eastAfterEdge = await page.locator('#gem15East').inputValue();
      expect(eastAfterEdge).not.toBe(eastBeforeEdge);

      // 1c) Shift+Drag draws without panning map pane
      const westBeforeShift = await page.locator('#gem15West').inputValue();
      const paneBeforeShift = await page.locator('#gem15Map .leaflet-map-pane').evaluate((el) => el.style.transform);
      await page.keyboard.down('Shift');
      await page.mouse.move(mapBox.x + mapBox.width * 0.22, mapBox.y + mapBox.height * 0.22);
      await page.mouse.down();
      await page.mouse.move(mapBox.x + mapBox.width * 0.58, mapBox.y + mapBox.height * 0.58, { steps: 8 });
      const paneDuringShift = await page.locator('#gem15Map .leaflet-map-pane').evaluate((el) => el.style.transform);
      await page.mouse.up();
      await page.keyboard.up('Shift');
      expect(paneDuringShift).toBe(paneBeforeShift);
      const westAfterShift = await page.locator('#gem15West').inputValue();
      expect(westAfterShift).not.toBe(westBeforeShift);

      // 2) Manual 2-click corner-to-corner rectangle ROI
      await page.locator('#gem15DrawBtn').click();
      await page.mouse.click(mapBox.x + mapBox.width * 0.30, mapBox.y + mapBox.height * 0.30);
      await expect(page.locator('#gem15DrawBanner')).toContainText('Corner 1');
      await page.mouse.move(mapBox.x + mapBox.width * 0.70, mapBox.y + mapBox.height * 0.70, { steps: 4 });
      await expect(page.locator('#gem15DrawReadout')).toBeVisible();
      await page.mouse.click(mapBox.x + mapBox.width * 0.70, mapBox.y + mapBox.height * 0.70);
      await expect(page.locator('#gem15Map')).not.toHaveClass(/draw-active/);
      const westClick2 = await page.locator('#gem15West').inputValue();
      expect(westClick2).not.toBe(westAfterShift);

      // 3) Escape cancels active drawing without mutating bbox
      await page.locator('#gem15DrawBtn').click();
      await page.mouse.click(mapBox.x + mapBox.width * 0.22, mapBox.y + mapBox.height * 0.22);
      await page.keyboard.press('Escape');
      await expect(page.locator('#gem15Map')).not.toHaveClass(/draw-active/);
      expect(await page.locator('#gem15West').inputValue()).toBe(westClick2);

      // 4) Draggable NE corner handle resizes ROI live
      const eastBeforeHandle = parseFloat(await page.locator('#gem15East').inputValue());
      const neHandleBox = await page.locator('.roi-handle-corner[data-corner="ne"]').boundingBox();
      expect(neHandleBox).toBeTruthy();
      const neCx = neHandleBox.x + neHandleBox.width / 2;
      const neCy = neHandleBox.y + neHandleBox.height / 2;
      await page.mouse.move(neCx, neCy);
      await page.mouse.down();
      await page.mouse.move(neCx + 30, neCy - 20, { steps: 6 });
      await page.mouse.up();
      const eastAfterHandle = parseFloat(await page.locator('#gem15East').inputValue());
      expect(eastAfterHandle).toBeGreaterThan(eastBeforeHandle);

      await page.locator('#gem15Presets button', { hasText: 'Jodhpur (Mehrangarh)' }).click();
      await page.locator('#gem15GridSize').selectOption('256');
      await page.locator('#gem15Layer').selectOption('dtm');
      await page.locator('#gem15Overlay').selectOption('google-max');
      await expect(page.locator('#gem15SatZoom')).toHaveValue('max');
      await expect(page.locator('#gem15SatEstimate')).toContainText('@ z');
      await page.locator('#gem15Overlay').selectOption('none-hypsometric');
      await expect(page.locator('#gem15SatZoom')).toBeDisabled();
      await expect(page.locator('#gem15SatEstimate')).toContainText('Imagery disabled');
      await page.locator('#gem15GenerateBtn').click();
      await expect(page.locator('#status.notification')).toContainText('GLB ready', { timeout: 45000 });
      await expect(page.locator('#viewer')).toHaveAttribute('src', /^blob:/);
      await expect(page.locator('#downloadBtn')).toBeVisible();
      await expect(page.locator('#downloadBtn')).toBeEnabled();
      await expect(page.locator('#viewerDownloadBtn')).toBeVisible();

      const [glbDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.locator('#downloadBtn').click(),
      ]);
      expect(glbDownload.suggestedFilename()).toMatch(/^gem15_dtm_256x\d+\.glb$/);
      const glbPath = await glbDownload.path();
      const glbBuf = require('fs').readFileSync(glbPath);
      expect(glbBuf.subarray(0, 4).toString('ascii')).toBe('glTF');
      expect(glbBuf.length).toBeGreaterThan(10000);

      await page.locator('#gem15Layer').selectOption('dsm');
      await page.locator('#gem15Overlay').selectOption('esri');
      await expect(page.locator('#gem15SatZoom')).toBeEnabled();
      await page.locator('#gem15SatZoom').selectOption('auto');
      await page.locator('#gem15GenerateBtn').click();
      await expect(page.locator('#status.notification')).toContainText('GLB ready', { timeout: 45000 });
      await expect(page.locator('#status.notification')).toContainText('Esri');

      // High-zoom Google Satellite Max Res test on compact Mehrangarh Fort bbox
      await page.locator('#gem15West').fill('73.012');
      await page.locator('#gem15South').fill('26.292');
      await page.locator('#gem15East').fill('73.026');
      await page.locator('#gem15North').fill('26.304');
      await page.locator('#gem15North').dispatchEvent('change');
      await page.locator('#gem15Overlay').selectOption('google-max');
      await expect(page.locator('#gem15SatZoom')).toHaveValue('max');
      await expect(page.locator('#gem15SatEstimate')).toContainText(/@ z(1[89]|2[01])/);
      await page.locator('#gem15GenerateBtn').click();
      await expect(page.locator('#status.notification')).toContainText('GLB ready', { timeout: 60000 });
      await expect(page.locator('#status.notification')).toContainText(/@ z(1[89]|2[01])/);
      await expect(page.locator('#status.notification')).toContainText(/\d+×\d+ px/);

      await page.goto(BASE_URL + '/cv/dem-to-glb.html', { waitUntil: 'domcontentloaded' });
      await page.waitForURL(/\/cv\/MapImagery_3d_GLB\.html$/, { timeout: 15000 });
      await expect(page.locator('#gem15GenerateBtn')).toBeVisible();
    }

    if (item.path === '/cv/Neuron_Factors.html') {
      const selectedModel = await page.locator('#model-select').inputValue();
      expect(selectedModel).toBe('Xenova/all-MiniLM-L6-v2');
      const colabInHead = await page.locator('head img').count();
      expect(colabInHead).toBe(0);
    }

    if (item.path === '/desktop/desktop.html') {
      await page.locator('#btn-references').click();
      await expect(page.locator('#references-modal')).toBeVisible();
      await expect(page.locator('#references-modal')).toContainText('Spencer');
      await expect(page.locator('#references-modal')).toContainText('Gielis');
      await expect(page.locator('#references-modal')).toContainText('Crane');
      await expect(page.locator('#references-modal')).toContainText('@jax-js/jax');
      await page.locator('#btn-references-close').click();
      await expect(page.locator('#references-modal')).toBeHidden();

      // Verify Models & Scans drawer and dark navbar styling + white #tool-frame
      const refBg = await page.locator('#btn-references').evaluate(el => getComputedStyle(el).backgroundColor);
      expect(refBg).not.toBe('rgb(239, 239, 239)');
      const frameBg = await page.locator('#tool-frame').evaluate(el => getComputedStyle(el).backgroundColor);
      expect(frameBg).toBe('rgb(255, 255, 255)');
      await page.locator('#btn-models').click();
      await expect(page.locator('#models-drawer')).toBeVisible();
      expect(await page.locator('#models-drawer .drawer-item').count()).toBe(19);
      await page.keyboard.press('Escape');
      await expect(page.locator('#models-drawer')).toBeHidden();
      await expect(page.locator('#bg-scan-select option')).toHaveCount(19);

      // Verify 5 superseded legacy Marsh duplicates are hidden by default & revealed via #chk-show-legacy
      const legacyNames = ['Daylight Room', '3D Shading', 'Heat Balance', 'Weather Data', 'Poly 3D'];
      for (const name of legacyNames) {
        await expect(page.locator(`.tool-btn[data-tool-name="${name}"]`)).toHaveCount(0);
      }
      await page.locator('#chk-show-legacy').check();
      for (const name of legacyNames) {
        await expect(page.locator(`.tool-btn[data-tool-name="${name}"]`)).toHaveCount(1);
      }
      await page.locator('#chk-show-legacy').uncheck();
      for (const name of legacyNames) {
        await expect(page.locator(`.tool-btn[data-tool-name="${name}"]`)).toHaveCount(0);
      }

      // Verify deep-linked Gallery model + 3D Sun-Path (with explicit TZ + DesktopState persistence)
      await page.goto(BASE_URL + '/desktop/desktop.html?model=momos&tool=sunpath', { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#stage-hud-meta')).toContainText('Draco/GLB', { timeout: IS_LIVE ? 95000 : 30000 });
      await page.locator('#sp-preset-delhi').click();
      await expect(page.locator('#sp-tz')).toHaveValue('5.5');
      const spTxt = await page.locator('#sp-info').innerText();
      expect(spTxt).toContain('UTC+5.5');
      const altMatch = spTxt.match(/Alt:\s*([\d.]+)/);
      expect(altMatch && parseFloat(altMatch[1])).toBeGreaterThan(75);

      // Close and reopen 3D Sun-Path to verify DesktopState localStorage persistence
      await page.locator('#btn-native-close').click();
      await page.locator('.tool-btn[data-tool-name="3D Sun-Path"]').click();
      await expect(page.locator('#sp-tz')).toHaveValue('5.5');
      await expect(page.locator('#sp-lat')).toHaveValue('28.5');
      await page.locator('#btn-native-close').click();

      // Verify Marsh Gen-2 JSURL sync (Shading Box) & Gen-3 URL param sync (Polyhedra 2.0) + Gen-1 Copy JSON
      await page.locator('.cat-toggle', { hasText: 'Shading' }).click();
      await page.locator('.tool-btn[data-tool-name="Shading Box"]').click();
      const shadingSrc = await page.locator('#tool-frame').getAttribute('src');
      expect(shadingSrc).toContain('?shadingData=');
      await expect(page.locator('#btn-copy-marsh-json')).toBeHidden();
      await page.locator('#btn-overlay-close').click();

      await page.locator('.tool-btn[data-tool-name="2D Sun-Path"]').click();
      await expect(page.locator('#btn-copy-marsh-json')).toBeVisible();
      await page.locator('#btn-overlay-close').click();

      await page.locator('.cat-toggle', { hasText: '3D Geometry' }).click();
      await page.locator('.tool-btn[data-tool-name="Polyhedra 2.0"]').click();
      const polySrc = await page.locator('#tool-frame').getAttribute('src');
      expect(polySrc).toContain('lat=28.5');
      expect(polySrc).toContain('tz=5.5');
      await page.locator('#btn-overlay-close').click();

      // Verify Supershapes Star preset & Pin to Stage (19 -> 20 options in #bg-scan-select)
      await page.locator('.tool-btn[data-tool-name="Supershapes"]').click();
      await page.locator('.np-preset-btn', { hasText: 'Star' }).click();
      expect(await page.locator('#ss-n1').inputValue()).toBe('0.3');
      expect(await page.locator('#ss-n2').inputValue()).toBe('1.7');
      expect(await page.locator('#ss-n3').inputValue()).toBe('1.7');
      await page.locator('#btn-ss-pin').click();
      await expect(page.locator('#bg-scan-select option')).toHaveCount(20, { timeout: 15000 });
      await expect(page.locator('#stage-hud-meta')).toContainText('Custom GLB', { timeout: 15000 });
      await page.locator('#btn-native-close').click();

      // Restore momos on stage and exercise all 4 native @jax-js/jax GPU/WASM tools
      await page.locator('#bg-scan-select').selectOption('model:momos');
      await expect(page.locator('#stage-hud-meta')).toContainText('Draco/GLB', { timeout: IS_LIVE ? 95000 : 30000 });

      await page.locator('.cat-toggle', { hasText: 'JAX-JS ML' }).click();
      await page.locator('.tool-btn[data-tool-name="Point-Cloud PCA & Level"]').click();
      await expect(page.locator('#jax-pca-info')).toContainText('Device:', { timeout: 45000 });
      await expect(page.locator('#jax-pca-info')).toContainText('PC1:');
      await page.locator('#jax-pca-level').click();
      await expect(page.locator('#jax-pca-info')).toContainText('OBB:', { timeout: 30000 });
      await page.locator('#jax-pca-reset').click();
      await expect(page.locator('#jax-pca-info')).toContainText('OBB:', { timeout: 30000 });

      await page.locator('.tool-btn[data-tool-name="GPU Solar Insolation"]').click();
      await expect(page.locator('#jax-ins-info')).toContainText('Peak:', { timeout: 45000 });
      await page.locator('#jax-ins-restore').click();
      await expect(page.locator('#jax-ins-info')).toContainText('Restored');

      await page.locator('.tool-btn[data-tool-name="Geodesics in Heat"]').click();
      await expect(page.locator('#jax-geo-info')).toContainText('Span', { timeout: 45000 });

      await page.locator('.tool-btn[data-tool-name="Solar Form Optimizer"]').click();
      await page.locator('#jax-opt-step').click();
      await expect(page.locator('#jax-opt-info')).toHaveText(/Step\s+1[\s\S]*Loss:\s*-?\d+\.\d+/, { timeout: 45000 });
      await page.locator('#btn-native-close').click();
    }

    if (item.path.startsWith('/desktop/potree/')) {
      await page.waitForTimeout(1500);
      expect(potreeErrors, 'Potree HTTP >=400 responses').toEqual([]);
      const noOverlap = await page.evaluate(() => {
        const picker = document.getElementById('scan-picker')?.getBoundingClientRect();
        const desc = document.getElementById('potree_description')?.getBoundingClientRect();
        if (!picker || !desc) return true;
        return picker.bottom <= desc.top || picker.right <= desc.left || desc.right <= picker.left;
      });
      expect(noOverlap).toBe(true);
    }

    if (item.path === '/experiments.html') {
      await expect(page.locator('#featured-experiments')).toHaveCount(0);
      await page.locator('#timeline svg circle.repo-node').first().waitFor({ state: 'visible', timeout: 15000 });
      await expect(page.locator('#timeline svg text.milestone-date').first()).toBeVisible();
      await expect(page.locator('#timeline svg a.repo-link').first()).toBeVisible();

      const getFitMetrics = () => page.evaluate(() => {
        const wrap = document.getElementById('timeline-wrapper');
        const svg = document.querySelector('#timeline svg');
        const svgW = parseFloat(svg.getAttribute('width') || '0');
        const rects = Array.from(document.querySelectorAll('#timeline svg rect.milestone-block-bg')).map(r => ({
          x0: parseFloat(r.getAttribute('x') || '0'),
          y0: parseFloat(r.getAttribute('y') || '0'),
          w: parseFloat(r.getAttribute('width') || '0'),
          h: parseFloat(r.getAttribute('height') || '0')
        }));
        let overlaps = 0;
        let clipped = 0;
        for (let i = 0; i < rects.length; i++) {
          const a = rects[i];
          if (a.x0 < -0.5 || a.x0 + a.w > svgW + 0.5) clipped++;
          for (let j = i + 1; j < rects.length; j++) {
            const b = rects[j];
            if (a.x0 + 1 < b.x0 + b.w && a.x0 + a.w - 1 > b.x0 && a.y0 + 1 < b.y0 + b.h && a.y0 + a.h - 1 > b.y0) {
              overlaps++;
            }
          }
        }
        return {
          wrapClientW: wrap.clientWidth,
          wrapScrollW: wrap.scrollWidth,
          svgW,
          overlaps,
          clipped,
          dotCount: document.querySelectorAll('#timeline svg circle.repo-node').length
        };
      });

      const fitM = await getFitMetrics();
      expect(fitM.svgW).toBeLessThanOrEqual(fitM.wrapClientW + 2);
      expect(fitM.wrapScrollW).toBeLessThanOrEqual(fitM.wrapClientW + 2);
      expect(fitM.overlaps).toBe(0);
      expect(fitM.clipped).toBe(0);

      await page.locator('[data-width-mode="wide"]').click();
      const wideM = await getFitMetrics();
      expect(wideM.svgW).toBeGreaterThanOrEqual(2400);
      expect(wideM.svgW).toBeGreaterThan(fitM.svgW);

      await page.locator('[data-width-mode="fit"]').click();
      const backM = await getFitMetrics();
      expect(backM.svgW).toBeLessThanOrEqual(backM.wrapClientW + 2);

      await page.locator('[data-group-mode="month"]').click();
      const monthM = await getFitMetrics();
      expect(monthM.dotCount).toBeLessThan(fitM.dotCount);
      await page.locator('[data-group-mode="day"]').click();

      const getSecondDotCx = () => page.locator('#timeline svg circle.repo-node').nth(1).getAttribute('cx').then(Number);
      const cxBalanced = await getSecondDotCx();
      await page.locator('[data-scale-mode="linear"]').click();
      const cxLinear = await getSecondDotCx();
      expect(Math.abs(cxLinear - cxBalanced)).toBeGreaterThan(5);
      await page.locator('[data-scale-mode="balanced"]').click();
    }

    expect(downloads404s, `downloads 404s on ${item.path}`).toEqual([]);
    expect(sameOrigin404s, `same-origin 404s on ${item.path}`).toEqual([]);
    expect(pageErrors, `pageerrors on ${item.path}`).toEqual([]);
  }
});

test('all 11 linked sub-repository GitHub Pages deployments (live)', async ({ page }) => {
  test.setTimeout(180000);
  test.skip(!RUN_SUBREPOS, 'Skipped on local-only HTTP server unless BASE_URL=https://1kaiser.github.io');
  await stubHeavyWeights(page);

  const subRepos = [
    { path: '/TextGraph/', checkRef: async () => { await page.getByRole('button', { name: 'References' }).click(); await expect(page.getByText('Veličković, P.')).toBeVisible(); } },
    { path: '/gemma-chat-app/', checkRef: async () => {
      const opts = await page.locator('#model-select option').count();
      expect(opts).toBeGreaterThanOrEqual(8);
      await page.locator('#refs-btn').click();
      await expect(page.getByText('arXiv:2503.19786')).toBeVisible();
    }},
    { path: '/graph-queen/', checkRef: async () => { await page.getByRole('button', { name: /References/ }).click(); await expect(page.locator('#references-slide-panel')).toHaveClass(/visible/); } },
    { path: '/llm-consistency-vis/', checkRef: async () => { await expect(page.locator('footer')).toContainText('EmilyReif/llm-consistency-vis'); } },
    { path: '/llm-wordgraph-exact/', checkRef: async () => { await page.locator('#refsToggleBtn').click(); await expect(page.locator('#refsModal')).toBeVisible(); await expect(page.locator('#refsModal')).toContainText('EmilyReif/llm-consistency-vis'); } },
    { path: '/wordy/', checkRef: async () => { await page.locator('#wordy-refs-btn').click(); await expect(page.locator('#wordy-refs-modal')).toBeVisible(); await expect(page.locator('#wordy-refs-modal')).toContainText('arXiv:2405.19504'); } },
    { path: '/wordy/muvera.html', checkRef: async () => { await expect(page.locator('footer')).toContainText('arXiv:2405.19504'); } },
    { path: '/wordy/rag-demo.html', checkRef: async () => { await expect(page.locator('footer')).toContainText('WordNet 3.1'); } },
    { path: '/proccessing_sketches/', checkRef: async () => {
      await page.locator('#stage-img').waitFor({ state: 'visible', timeout: 15000 });
      await expect(page.locator('#slide-counter')).toContainText('/ 148');
      await page.locator('#btn-next').click();
      await expect(page.locator('#slide-counter')).toContainText('2 / 148');
      await page.locator('#refs-btn').click();
      await expect(page.locator('#refs-modal')).toBeVisible();
      await expect(page.locator('#refs-modal')).toContainText('Processing');
      await page.keyboard.press('Escape');
    }},
    { path: '/Positive/', checkRef: async () => {
      await page.waitForFunction(() => (document.getElementById('visible-counter')?.textContent || '').includes('4884'), null, { timeout: 25000 });
      const bodyText = await page.evaluate(() => document.body.innerText);
      expect(bodyText).not.toMatch(/QAnon\.pub|qresearch|google_feedback/i);
      await page.locator('#kg-fold summary').click();
      await expect(page.locator('#kg-fold summary')).toContainText('7 Clusters');
      await page.locator('#refs-fold summary').click();
      await expect(page.locator('#refs-fold')).toContainText('EmbeddingGemma-2');
    }},
    { path: '/ResearchHabbit/', checkRef: async () => {
      await page.locator('#refsBtn').click();
      await expect(page.locator('#refsModal')).toHaveClass(/open/);
      await expect(page.locator('#refsModal')).toContainText('2205.01833');
      await page.keyboard.press('Escape');
      await expect(page.locator('#refsModal')).not.toHaveClass(/open/);
      await page.locator('.starter-chip').first().click();
      await page.locator('.paper-card').first().waitFor({ state: 'visible', timeout: 25000 });
      await page.locator('.paper-card').first().click();
      await expect(page.locator('#detailPane')).toHaveClass(/visible/);
      await page.locator('#viewMap').click();
      await expect(page.locator('#mapCanvas')).toBeVisible();
    }},
    { path: '/moge2_loopvim/', checkRef: async () => {
      await expect(page.locator('#modelSourceSelect')).toHaveValue('hf');
      await expect(page.locator('#depthModelSelect')).toHaveValue('moge3');
      await expect(page.locator('#depthModelSelect option[value="moge2"]')).toHaveCount(1);
      await expect(page.locator('#viewModeSelect option[value="4"]')).toHaveCount(1);
      await expect(page.locator('#viewModeSelect option[value="16"]')).toHaveCount(1);
      await expect(page.locator('#framesGrid .frame-tile')).toHaveCount(4, { timeout: 25000 });
      await expect(page.locator('#dlRgbGlbBtn')).toBeVisible();
      await expect(page.locator('#dlThOnlyGlbBtn')).toBeVisible();
      await expect(page.locator('#dlPlyBtn')).toBeVisible();
      await expect(page.locator('#downloadSkillBtn')).toBeVisible();
      const apiInfo = await page.evaluate(() => ({
        version: window.LOOPVIM_AGENT_API?.version,
        hasGetSkill: typeof window.LOOPVIM_AGENT_API?.getSkillMarkdown === 'function',
        hasRun: typeof window.LOOPVIM_AGENT_API?.runPipeline === 'function',
        hasExportGlb: typeof window.LOOPVIM_AGENT_API?.exportGlb === 'function',
        hasExportPly: typeof window.LOOPVIM_AGENT_API?.exportPly === 'function',
        hasSplit: typeof window.LOOPVIM_AGENT_API?.setSplitRatio === 'function',
        embeddedSkillLen: (document.getElementById('loopvim-agent-skill')?.textContent || '').trim().length,
      }));
      expect(apiInfo.version).toBe('1.0.0');
      expect(apiInfo.hasGetSkill).toBe(true);
      expect(apiInfo.hasRun).toBe(true);
      expect(apiInfo.hasExportGlb).toBe(true);
      expect(apiInfo.hasExportPly).toBe(true);
      expect(apiInfo.hasSplit).toBe(true);
      expect(apiInfo.embeddedSkillLen).toBeGreaterThan(500);
      await page.locator('#refsBtn').click();
      await expect(page.locator('#refsModal')).toHaveClass(/open/);
      await expect(page.locator('#refsModal')).toContainText('LoopViM');
      await expect(page.locator('#refsModal')).toContainText('MoGe-3');
      await expect(page.locator('#refsModal')).toContainText('MoGe-2');
      await page.keyboard.press('Escape');
      await expect(page.locator('#refsModal')).not.toHaveClass(/open/);
    }},
    { path: '/grainloop-edge/?autorun=0', checkRef: async () => {
      await expect(page.locator('#tileCanvas')).toBeVisible();
      await expect(page.locator('#sceneModeBar button')).toHaveCount(4);
      await expect(page.locator('.tile-btn')).toHaveCount(4);
      await expect(page.locator('#downloadSkillBtn')).toBeVisible();
      const apiInfo = await page.evaluate(() => ({
        version: window.GRAINLOOP_AGENT_API?.version,
        hasGetSkill: typeof window.GRAINLOOP_AGENT_API?.getSkillMarkdown === 'function',
        hasAnalyzeUrl: typeof window.GRAINLOOP_AGENT_API?.analyzeImageUrl === 'function',
        hasExportJson: typeof window.GRAINLOOP_AGENT_API?.exportJson === 'function',
        embeddedSkillLen: (document.getElementById('grainloop-agent-skill')?.textContent || '').trim().length,
      }));
      expect(apiInfo.version).toBe('1.1.0');
      expect(apiInfo.hasGetSkill).toBe(true);
      expect(apiInfo.hasAnalyzeUrl).toBe(true);
      expect(apiInfo.hasExportJson).toBe(true);
      expect(apiInfo.embeddedSkillLen).toBeGreaterThan(500);
      await page.locator('#refsBtn').click();
      await expect(page.locator('#refsModal')).toHaveClass(/open/);
      await expect(page.locator('#refsModal')).toContainText('LoopGrainViT');
      await page.keyboard.press('Escape');
      await expect(page.locator('#refsModal')).not.toHaveClass(/open/);
    }}
  ];

  for (const sub of subRepos) {
    const { pageErrors, sameOrigin404s } = attachTrackers(page);
    const resp = await page.goto(BASE_URL + sub.path);
    expect(resp.status(), `status for ${sub.path}`).toBe(200);
    await expect(page.locator('a[href*="1kaiser.github.io"]').first()).toBeVisible();
    await sub.checkRef();
    expect(sameOrigin404s, `same-origin 404s on ${sub.path}`).toEqual([]);
    expect(pageErrors, `pageerrors on ${sub.path}`).toEqual([]);
  }
});
