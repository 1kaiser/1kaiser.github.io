# Repository Rules — 1kaiser.github.io

## Sub-Repository GitHub Pages Integration
- Never duplicate multi-megabyte assets (`docs/index.html`, media carousels) from sub-repositories into `1kaiser.github.io` or redistribute third-party proprietary scripts (e.g., Andrew Marsh apps; sync only via URL params / JSURL / clipboard JSON).
- Mount heavy or project-specific viewers via GitHub Pages on their own public repo (`https://1kaiser.github.io/<repo>/`, built from `docs/` or GitHub Actions `upload-pages-artifact`) and link via relative root path (`/<repo>/`) from `index.html` and `experiments.html`.
- Never reuse an existing top-level directory name (`cv`, `desktop`, `js`, `css`, `models`, `soundcloud`, `tests`) as a sub-repo Pages path. Ensure every public build excludes private/unwanted datasets (`outputs/`, personal social streams, excluded sources).
- Include visible navigation back to `1kaiser.github.io` (`a[href*="1kaiser.github.io"]`), a `References` section/modal, zero `404` requests, and register every linked Pages deployment in `tests/navigation.spec.js`.

## 3D Desktop (`desktop/`) Architecture Invariants
- Keep site/solar state centralized in `DesktopState` (`desktop/state-bridge.js`, `localStorage['desktop3d:state:v1']`) and pass explicit numeric `tz` (`opts.tzOffset`) into `SunLighting.solarPosition` instead of deriving timezone from `Math.round(lon / 15)` (preserves fractional offsets such as IST `+5.5`).
- Keep superseded legacy Marsh tools marked `legacy: true` (hidden behind `#chk-show-legacy`) and preserve custom/pinned `.glb` stage entries via `ModelCache.registerBlob(virtualUrl, blob)`.
- Dispose Three.js geometries, textures, materials, and `URL.createObjectURL` blobs when tearing down or re-building tools, and keep Three.js renders on-demand (`requestRender()`).

## Playwright & Static Verification Workflow
- `playwright.config.js` launches `/usr/bin/google-chrome` (`--no-sandbox --disable-dev-shm-usage --disable-gpu-sandbox`). Standalone scripts invoking `playwright` directly must either copy those `launchOptions` or run `npx playwright test --workers=1`.
- Because `desktop/potree/` issues `Range: bytes=...` GET requests that fail under Python stdlib `http.server`, local Playwright runs targeting `desktop/` must serve static files via a `206 Partial Content` Range-capable HTTP handler and terminate the server cleanly on exit.
- On laptop `L1`, always pass `OMP_NUM_THREADS=3 MKL_NUM_THREADS=3 OPENBLAS_NUM_THREADS=3 UV_THREADPOOL_SIZE=3 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`.
- After pushing to `main`, check `gh api repos/1kaiser/1kaiser.github.io/pages/builds/latest` (or workflow status on sub-repos) via `schedule` timers until `built` before running `BASE_URL=https://1kaiser.github.io npx playwright test --workers=1`.
