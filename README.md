# Fusion CAD

Browser-based parametric 3D modeller. The long-term aim is Fusion 360-style modelling in a static client-side app that can be hosted on GitHub Pages.

This repository currently contains a Fusion-like workspace, sketching on origin planes, B-rep solids, and modify/combine features.

## What works now

- Desktop-style workspace: top toolbar, left browser, central 3D viewport, right properties panel, bottom feature timeline
- Viewport navigation: orbit, pan, zoom, named views, fit, XY grid, origin axes
- Sketching on XY, XZ, or YZ: line, rectangle, circle, grid/point snap, basic driving dimensions
- Solid features from closed sketch profiles: extrude (normal / reverse / symmetric) and revolve
- Primitive solids: box, cylinder, sphere
- Modify solids: fillet, chamfer, and shell, with edge/face picking
- Combine bodies with join, cut, and intersect
- Parametric document with feature history; changing a sketch or dimension rebuilds later solids
- Undo / redo
- Save and open a local `.fusioncad.json` project file (download / upload)
- Autosave of the current document in browser `localStorage`

## Geometry kernel

Solids are real OpenCASCADE B-rep models, compiled to WebAssembly through:

- [`replicad`](https://replicad.xyz/) — modelling API (sketches, extrude, revolve, primitives, fillet, chamfer, shell, booleans)
- [`replicad-opencascadejs`](https://www.npmjs.com/package/replicad-opencascadejs) — single-threaded OCCT WASM build

The app loads **only the single-threaded kernel**. GitHub Pages cannot set COOP/COEP headers, so this project does not use `SharedArrayBuffer` or multithreaded WASM. The kernel runs in a Web Worker so the UI stays responsive while the ~22 MB WASM module loads and rebuilds.

Three.js draws the tessellated solids, sketch curves, grid, and axes.

## Run locally

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://127.0.0.1:5173/`).

Tests:

```bash
npm test
```

Production build:

```bash
npm run build
npm run preview:pages
```

`npm run build` emits a static `dist/` folder with asset URLs under `/fusion-cad/`, matching GitHub Pages project hosting at `https://teague22.github.io/fusion-cad/`.

## GitHub Pages

The workflow in `.github/workflows/pages.yml` builds the app and uploads a Pages artifact. Pull requests build only. Pushes to `main` (and manual runs) also deploy.

Pages is **not** assumed to be enabled already. After this lands on `main`:

1. Open the GitHub repo **Settings → Pages**
2. Set **Source** to **GitHub Actions**
3. Re-run the workflow if the first deploy happened before Pages was enabled

The site is then served at [https://teague22.github.io/fusion-cad/](https://teague22.github.io/fusion-cad/).

## How to model

1. Wait for the status bar to report that the kernel is ready.
2. **Create Sketch**, choose XY / XZ / YZ.
3. Draw a closed profile with Rectangle, Circle, or a closed Line chain. Snap is 5 mm, and existing points snap too.
4. Optional: **Dimension** a line, rectangle, or circle and type a value.
5. **Finish Sketch** (or Enter).
6. **Extrude** or **Revolve**. Select the sketch in the browser or timeline first if you have more than one.
7. Use **Fillet**, **Chamfer**, or **Shell**. Click edges or faces in the viewport, set the radius, distance, or thickness, then **Apply**.
8. Use **Combine** to join, cut, or intersect bodies. Click the target body, then the tool bodies.
9. Orbit with right drag, pan with middle drag, zoom with the wheel. During a modify command, left-click picks geometry.

## Architecture and extension points

Keep new work inside these modules so later Fusion-like features do not require a rewrite:

| Module | Role |
| --- | --- |
| `src/document/` | Parametric document, feature history, undo/redo, JSON save/open |
| `src/sketch/` | Plane bases, snapping, closed-profile extraction |
| `src/features/registry.ts` | Feature type catalogue. Add new types here first |
| `src/kernel/` | OCCT/replicad rebuild, topology matching, and failure messages. Runs in `worker.ts` |
| `src/viewport/` | Three.js scene, camera, sketch overlay |
| `src/ui/` | Workspace chrome and modelling commands |

Document shape (`src/document/types.ts`):

- `CadDocument.sketches` holds 2D geometry and dimensions
- `CadDocument.features` is the timeline, in evaluation order
- Solid features reference sketches by id and store their own parameters

To add a feature such as fillet, chamfer, shell, boolean, or pattern:

1. Extend the `Feature` union in `src/document/types.ts`
2. Register it in `src/features/registry.ts`
3. Evaluate it in `src/kernel/rebuild.ts`
4. Add a toolbar command in `src/ui/App.ts`

Fillet, chamfer, shell, and boolean features store geometric edge/face fingerprints so they can rematch topology after an upstream rebuild. If OpenCASCADE rejects an operation, the previous body stays in the viewport and the timeline reports the error.

`src/sketch/planes.ts` matches replicad named planes, so sketch `(u, v)` coordinates stay consistent when more plane types (offset planes, face planes) are added.

## Current limits

- No constraint solver yet; dimensions rewrite the selected entity directly
- Sketching is on the three origin planes, not on solid faces
- No assemblies, drawings, or STEP/STL export UI yet (the kernel can already write those formats)
- Revolve uses a world axis (X/Y/Z), not a sketched construction line
- Line profiles must form a closed chain of degree-2 vertices

## Planned next

- Face picking and sketch-on-face
- Construction geometry and a real sketch constraint solver
- Patterns, mirror, hole
- STEP / STL import and export
- Assemblies and 2D drawings
