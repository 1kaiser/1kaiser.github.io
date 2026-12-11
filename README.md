# 1kaiser.github.io

This repository hosts a personal portfolio showcasing a 3D Model Gallery, SoundCloud playback history visualizations, and various AI/ML experiments.

## Acknowledgements

This project leverages several key technologies and AI assistance:

*   <a href="https://developers.google.com/community/jules" target="_blank" rel="noopener noreferrer"><img src="https://github.com/google-labs-code/jules-awesome-list/blob/main/assets/jules-readme.png?raw=true" alt="Jules AI Logo" title="AI Development Assistance by Jules" width="40"></a>
    **AI Development Assistance**: Initial development, refactoring, feature implementation, and debugging significantly aided by Jules (a large language model from Google).

*   <a href="https://modelviewer.dev/" target="_blank" rel="noopener noreferrer"><img src="https://modelviewer.dev/assets/ic_modelviewer.svg" alt="Model Viewer Icon" title="Google <model-viewer>" width="40"></a>
    **[Google `<model-viewer>`](https://modelviewer.dev/)**: For rendering 3D models interactively on the web and enabling AR experiences.

*   <a href="https://threejs.org/" target="_blank" rel="noopener noreferrer"><img src="https://raw.githubusercontent.com/mrdoob/three.js/dev/editor/images/icon.png" alt="Three.js Icon" title="Three.js" width="40"></a>
    **[Three.js](https://threejs.org/)**: The powerful WebGL library used for the 3D Desktop environment and as the foundation for `<model-viewer>`.

*   <a href="https://google.github.io/draco/" target="_blank" rel="noopener noreferrer"><img src="https://google.github.io/draco/artwork/draco3d-vert-360x274.png" alt="Draco 3D Logo" title="Google Draco" width="40"></a>
    **[Google Draco](https://google.github.io/draco/)**: For 3D graphics compression, helping reduce the size of the 3D models.

*   <a href="https://vuejs.org/" target="_blank" rel="noopener noreferrer"><img src="https://vuejs.org/images/logo.png" alt="Vue.js Logo" title="Vue.js" width="40"></a>
    **[Vue.js](https://vuejs.org/)**: The Progressive JavaScript Framework used for building the user interface of the gallery (Vue 3).

*   <a href="https://bulma.io/" target="_blank" rel="noopener noreferrer"><img src="https://bulma.io/images/bulma-logo.png" alt="Bulma Logo" title="Bulma" width="40"></a>
    **[Bulma](https://bulma.io/)**: A modern CSS framework based on Flexbox, used for the DEM to GLB converter interface.

*   <a href="https://d3js.org/" target="_blank" rel="noopener noreferrer"><img src="https://d3js.org/logo.svg" alt="D3.js Logo" title="D3.js" width="40"></a>
    **[D3.js](https://d3js.org/)**: Used for repository timeline and various data visualizations.

*   **[Piping Server](https://github.com/nwtgck/piping-server)**: Used to facilitate the real-time transfer of model data for the 'Deploy to Mobile' QR code feature.

## Key Features

*   **3D Model Gallery**:
    *   Interactive display using Google `<model-viewer>`.
    *   **Bento-style layout**: Models are presented in a modern, responsive grid.
    *   **Interactive Loading**: Models load on interaction to optimize performance.
    *   **Synchronized Overlay Wipe Modal View (Paired Models)**: For paired multi-modal 3D captures (including the Session 2 16-View LoopViM + MoGe-3 Optical RGB & HT-203U Thermal 3D pair with Inferno °C colorbar, `?model=session2-thermal-3d`), stacks both WebGL canvases in camera-locked lockstep with a draggable CSS `clip-path` partition curtain across the clean existing modal toolbar (`Download`, `Deploy to Mobile`, `Measure`, `Explore in 3D Desktop`).
*   **SoundCloud Playback Rewind**:
    *   Visualizes top tracks from SoundCloud in a bento-style grid.
    *   Includes track artwork, titles, and artists with direct links to SoundCloud.
*   **Map Imagery 3D GLB (`cv/MapImagery_3d_GLB.html`)**:
    *   Streams Google GEM-15 (`15 m` bare-earth `DTM`, `DSM`, `CHM`, percentile surfaces) via HTTP Range requests in a WebWorker (`cv/gem15-glb-worker.js`) and packs binary `.glb` 3D terrain meshes with selectable CORS satellite overlays (Esri, Google, EOX Sentinel-2) or hypsometric/matte shading.
    *   Also supports local GeoTIFF DEM/texture conversion directly in the browser using `loam` (GDAL in WebAssembly), Three.js `GLTFExporter`, and `<model-viewer>`.
*   **3D Desktop Environment (`desktop/desktop.html`)**:
    *   Unified Three.js `r152` inspection stage (`GLTFLoader` + `DRACOLoader` `1.5.6` + shared `ModelCache` API) loading both the 10 gallery GLBs and 8 Pi3X reconstructions (`?model=<id>`, `?scan=<dir>`, `?tool=sunpath|supershapes`), paired with fixed Spencer (1971) `3D Sun-Path` real-time shadow casting, Gielis (2003) `Supershapes` with `.glb` export, Potree 2.0 octree measurement (`desktop/potree/`), and 30 embedded Andrew Marsh / `jax-js` modules.
*   **Deploy to Mobile (QR Code)**:
    *   Easily view 3D models on mobile devices in AR.
    *   Uses piping servers for peer-to-peer data transfer.
*   **Repository Timeline**:
    *   A scrollable timeline of GitHub repository history.

## 🚀 Featured Experiments

*   **Wordy**: [Live Demo](https://1kaiser.github.io/wordy/) | [GitHub](https://github.com/1kaiser/wordy)
*   **TextGraph**: [Live Demo](https://1kaiser.github.io/TextGraph/) | [GitHub](https://github.com/1kaiser/TextGraph)
*   **Gemma Chat App**: [Live Demo](https://1kaiser.github.io/gemma-chat-app/) | [GitHub](https://github.com/1kaiser/gemma-chat-app)
*   **LLM Consistency Vis**: [Live Demo](https://1kaiser.github.io/llm-consistency-vis/) | [GitHub](https://github.com/1kaiser/llm-consistency-vis)
*   **LLM Wordgraph Exact**: [Live Demo](https://1kaiser.github.io/llm-wordgraph-exact/) | [GitHub](https://github.com/1kaiser/llm-wordgraph-exact)
*   **Graph Queen**: [Live Demo](https://1kaiser.github.io/graph-queen/) | [GitHub](https://github.com/1kaiser/graph-queen)
*   **moge2_loopvim**: [Live Demo](https://1kaiser.github.io/moge2_loopvim/) | [GitHub](https://github.com/1kaiser/moge2_loopvim)
*   **GrainLoop Edge**: [Live Demo](https://1kaiser.github.io/grainloop-edge/) | [GitHub](https://github.com/1kaiser/grainloop-edge)

## Current Folder Structure

```ascii
.
├── css/
│   ├── bg-carousel.css
│   ├── styles.css
│   └── soundcloud-integration.css
├── cv/
│   ├── cv.html
│   ├── dem-to-glb.html (redirect -> MapImagery_3d_GLB.html)
│   ├── gem15-glb-worker.js
│   ├── googlephotos.html
│   ├── images.json
│   ├── layerflow-BERT.html
│   ├── MapImagery_3d_GLB.html
│   ├── Neuron_Factors.html
│   ├── TextGraph.html
│   ├── WMO_2012.html
│   └── chat-app.html
├── desktop/
│   ├── desktop.css
│   ├── desktop.html
│   ├── desktop.js
│   └── potree/ (pointclouds & viewer)
├── js/
│   ├── app.js
│   ├── bg-carousel.js
│   ├── experiments.js
│   ├── gallery-fit.js
│   ├── gallery-vue.js
│   ├── measure.js
│   ├── model-cache.js
│   ├── piping-utils.js
│   ├── qr-deploy.js
│   ├── soundcloud-integration.js
│   └── sun-lighting.js
├── models/
│   ├── bg_scans/
│   └── models.js
├── soundcloud/
│   ├── index.html
│   └── playback_data.json
├── tests/
│   └── navigation.spec.js
├── view/ (Mobile View)
│   ├── index.html
│   ├── mobile-view.css
│   └── mobile_view.js
├── experiments.html
├── index.html
└── README.md
```

## TODO

- [X] Upgrade gallery to Vue 3.
- [X] Implement SoundCloud bento-style integration.
- [X] Add DEM to GLB converter.
- [X] Add 3D Desktop environment.
- [ ] Refine mobile responsiveness across all sub-pages.
- [ ] Add more 3D models to the gallery.
- [ ] Implement search functionality for models and experiments.

## Visuals

### SoundCloud Integration
![SoundCloud Integration](soundcloud_integration.png)
![SoundCloud Interaction](soundcloud_interaction.gif)

### Map Imagery 3D GLB (`cv/MapImagery_3d_GLB.html`)
![DEM to GLB Demo](cv/dem-to-glb-demo.gif)

## References & Citations

- **3D Rendering & Compression:** Google [`<model-viewer>`](https://modelviewer.dev/), [Three.js](https://threejs.org/), [Google Draco 1.5.6](https://github.com/google/draco), [Potree 2.0](https://github.com/potree/potree) (Schütz, 2016), [Pi3X Dataset](https://huggingface.co/datasets/kaiser-1/pi3x), [Piping Server](https://github.com/nwtgck/piping-server).
- **Browser ML & Explainability:** [Hugging Face Transformers.js](https://huggingface.co/docs/transformers.js), Google Gemma 3 ([arXiv:2503.19786](https://arxiv.org/abs/2503.19786)), EmbeddingGemma, IBM Granite 4.0, Ecco (Alammar, 2021, [ACL Demo](https://aclanthology.org/2021.acl-demo.30/)), NMF (Lee & Seung, 1999, *Nature* 401), UMAP (McInnes et al., 2018, [arXiv:1802.03426](https://arxiv.org/abs/1802.03426)), Scatter-GL.
- **Graph & Retrieval Research:** Graph Attention Networks (Veličković et al., 2018, [arXiv:1710.10903](https://arxiv.org/abs/1710.10903)), *A Gentle Introduction to Graph Neural Networks* (Sanchez-Lengeling et al., 2021, [doi:10.23915/distill.00033](https://doi.org/10.23915/distill.00033)), LLM Consistency Wordgraph (Reif et al., [`EmilyReif/llm-consistency-vis`](https://github.com/EmilyReif/llm-consistency-vis)), WordNet 3.1 (Miller, 1995; Fellbaum, 1998), MUVERA (Jayaram et al., 2024, [arXiv:2405.19504](https://arxiv.org/abs/2405.19504)).
- **Geospatial & Hydrology:** WMO & UNESCO (2012) *International Glossary of Hydrology* (WMO-No. 385), Google GEM-15 ("This dataset is produced by Google.", Batchu et al., 2026, [doi:10.31223/X55N75](https://doi.org/10.31223/X55N75)), [geotiff.js](https://geotiffjs.github.io/), [Leaflet](https://leafletjs.com/), [GDAL](https://gdal.org/) / [Azavea Loam](https://github.com/azavea/loam), [Proj4js](https://proj4js.org/).
- **Solar & Array Computing Tools:** Spencer (1971) solar declination & Equation of Time (*Search* 2(5):172), Dr. Andrew Marsh ([andrewmarsh.com](https://andrewmarsh.com/), [drajmarsh.bitbucket.io](https://drajmarsh.bitbucket.io/)), Eric Zhang ([jax-js](https://jax-js.com/)), Johan Gielis (2003, Superformula, *Am. J. Bot.* 90(3):333–338).
