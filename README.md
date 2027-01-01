# Fusion CAD

Browser-based parametric 3D modeller. The long-term aim is Fusion 360-style modelling in a static client-side app that can be hosted on GitHub Pages.

This repository currently contains the first usable foundation: a Fusion-like workspace, sketching on origin planes, and real B-rep solids from extrude, revolve, and primitives.

## What works now

- Desktop-style workspace: grouped command ribbon, left browser, central 3D viewport, right properties panel, bottom feature timeline
- Keyboard shortcuts for existing tools, plus selection highlighting in the viewport, browser, and timeline
- Viewport navigation: orbit, pan, zoom, named views, fit, XY grid, origin axes
- Sketching on XY, XZ, or YZ: line, rectangle, circle, grid/point snap, basic driving dimensions
- Solid features from closed sketch profiles: extrude (normal / reverse / symmetric) and revolve
- Primitive solids: box, cylinder, sphere
- Parametric document with feature history; changing a sketch or dimension rebuilds later solids
- Undo / redo
- Save and open a local `.fusioncad.json` project file (download / upload)
- Autosave of the current document in browser `localStorage`
- STL export of the current solid bodies (binary by default, ASCII optional)
- STEP export of B-rep solids through the OpenCASCADE WASM kernel
- STL import as a mesh reference body, shown in the viewport and browser tree

## Geometry kernel

Solids are real OpenCASCADE B-rep models, compiled to WebAssembly through:

- [`replicad`](https://replicad.xyz/) — modelling API (sketches, extrude, revolve, primitives, later fillet/boolean/export)
- [`replicad-opencascadejs`](https://www.npmjs.com/package/replicad-opencascadejs) — single-threaded OCCT WASM build

The app loads **only the single-threaded kernel**. GitHub Pages cannot set COOP/COEP headers, so this project does not use `SharedArrayBuffer` or multithreaded WASM. The kernel runs in a Web Worker so the UI stays responsive while the ~22 MB WASM module loads and rebuilds.

Three.js draws the tessellated solids, sketch curves, grid, and axes.

## Run locally

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://127.0.0.1:5173/`).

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
7. Orbit with left or right drag, pan with middle drag, zoom with the wheel. Click a body in the viewport to select it.
8. **Export STL** or **Export STEP** to download the current solids. **Import STL** adds a mesh reference body.
9. Press **?** for the shortcut list.

## Keyboard shortcuts

Model workspace: `Ctrl+N` new, `Ctrl+O` open, `Ctrl+S` save, `Ctrl+Z` undo, `Ctrl+Y` redo, `S` sketch, `E` extrude, `R` revolve, `B` box, `C` cylinder, `O` sphere, `Ctrl+I` import STL, `Ctrl+E` export STL, `Ctrl+Shift+E` export STEP, `F` fit, `Delete` delete selected.

Sketch workspace: `V` select, `L` line, `R` rectangle, `C` circle, `D` dimension, `Enter` finish, `Esc` cancel the current draft or return to Select.

## Import, export, and project files

STL export writes the tessellated solid bodies currently in the document. Binary STL is the default; ASCII is available from the export dialog. Imported mesh bodies are reference geometry and are not included in STL or STEP export.

STEP export is real OpenCASCADE output. The single-threaded `replicad-opencascadejs` WASM build includes `STEPControl_Writer` / `STEPCAFControl_Writer`, and replicad writes a Part 21 file (`ISO-10303-21`) in the browser worker. Mesh bodies cannot be converted back into B-rep solids here, so they are skipped.

Imported STL files are parsed in the browser (binary or ASCII) and stored as `mesh` features. The project file **embeds** the triangle positions and indices. GitHub Pages has no server filesystem, and a path or filename reference would break as soon as the original STL is gone. Embedding keeps save, open, undo, and autosave self-contained. Large meshes make larger `.fusioncad.json` files; if `localStorage` quota is exceeded, autosave is skipped and download/upload remains the source of truth.

Existing v1 `.fusioncad.json` files without mesh features still open.

## Architecture and extension points

Keep new work inside these modules so later Fusion-like features do not require a rewrite:

| Module | Role |
| --- | --- |
| `src/document/` | Parametric document, feature history, undo/redo, JSON save/open |
| `src/sketch/` | Plane bases, snapping, closed-profile extraction |
| `src/features/registry.ts` | Feature type catalogue. Add new types here first |
| `src/kernel/` | OCCT/replicad rebuild and STEP export. Runs in `worker.ts` |
| `src/io/` | STL parse/write and file download helpers |
| `src/viewport/` | Three.js scene, camera, sketch overlay |
| `src/ui/` | Workspace chrome and modelling commands |

Document shape (`src/document/types.ts`):

- `CadDocument.sketches` holds 2D geometry and dimensions
- `CadDocument.features` is the timeline, in evaluation order
- Solid features reference sketches by id and store their own parameters
- Imported STL bodies are `mesh` features with embedded triangle data

To add a feature such as fillet, chamfer, shell, boolean, or pattern:

1. Extend the `Feature` union in `src/document/types.ts`
2. Register it in `src/features/registry.ts`
3. Evaluate it in `src/kernel/rebuild.ts` (`evaluateFeature`)
4. Add a toolbar command in `src/ui/App.ts`

The kernel already has replicad/OCCT operations for fillet, chamfer, shell, fuse/cut, and STEP import. Those are the intended next modelling slices.

`src/sketch/planes.ts` matches replicad named planes, so sketch `(u, v)` coordinates stay consistent when more plane types (offset planes, face planes) are added.

## Current limits

- No constraint solver yet; dimensions rewrite the selected entity directly
- Sketching is on the three origin planes, not on solid faces
- Each solid feature currently creates its own body; join/cut/intersect booleans are not in the UI yet
- No assemblies, drawings, or STEP import yet
- Imported STL bodies are display-only meshes, not editable parametric solids
- Revolve uses a world axis (X/Y/Z), not a sketched construction line
- Line profiles must form a closed chain of degree-2 vertices

## Planned next

- Face picking and sketch-on-face
- Boolean join / cut / intersect
- Fillet, chamfer, shell
- Construction geometry and a real sketch constraint solver
- Patterns, mirror, hole
- STEP import
- Assemblies and 2D drawings
