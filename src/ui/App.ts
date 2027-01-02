import { createEmptyDocument } from "../document/create";
import { createId, nextName } from "../document/ids";
import {
  autosaveDocument,
  downloadDocument,
  loadAutosave,
  readDocumentFile,
} from "../document/serialize";
import { DocumentStore } from "../document/store";
import type {
  BooleanOperation,
  CadDocument,
  EdgeRef,
  FaceRef,
  PlaneId,
  Sketch,
  SketchEntity,
  SketchTool,
  SolidCommand,
  Vec2,
  WorkspaceMode,
} from "../document/types";
import { featureLabel } from "../features/registry";
import { KernelClient } from "../kernel/client";
import type { BodyMesh } from "../kernel/protocol";
import { dist, hitEntity } from "../sketch/geom";
import { defaultRevolveAxis, planeToWorld, PLANES, worldToPlane } from "../sketch/planes";
import { extractProfiles } from "../sketch/profiles";
import { snapPoint } from "../sketch/snap";
import { Viewport, type ViewportPointer } from "../viewport/Viewport";
import { openFormDialog, toast } from "./dialogs";

const GRID = 5;

export class App {
  private readonly store = new DocumentStore();
  private readonly kernel = new KernelClient();
  private viewport!: Viewport;
  private bodies: BodyMesh[] = [];
  private warnings: string[] = [];
  private kernelReady = false;
  private mode: WorkspaceMode = "model";
  private sketchTool: SketchTool = "select";
  private activeSketchId: string | null = null;
  private selectedFeatureId: string | null = null;
  private draftPoints: Vec2[] = [];
  private lineChainStart: Vec2 | null = null;
  private hover: Vec2 | null = null;
  private rebuildToken = 0;
  private solidCommand: SolidCommand | null = null;
  private commandBodyId: string | null = null;
  private commandToolIds: string[] = [];
  private commandEdges: EdgeRef[] = [];
  private commandFaces: FaceRef[] = [];
  private commandAllEdges = false;
  private commandClosedShell = false;
  private commandValue = 2;
  private commandBooleanOp: BooleanOperation = "join";
  private commandKeepTools = false;

  private readonly root: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async start(): Promise<void> {
    const autosave = loadAutosave();
    if (autosave && (autosave.features.length > 0 || autosave.sketches.length > 0)) {
      this.store.replace(autosave, false);
    }
    this.renderShell();
    this.viewport = new Viewport(this.root.querySelector("#viewport")!);
    this.bindViewport();
    this.bindChrome();
    this.store.subscribe(() => this.onDocumentChanged());
    this.refreshChrome();
    this.setStatus("Loading OpenCASCADE kernel…");
    try {
      await this.kernel.waitUntilReady();
      this.kernelReady = true;
      this.setStatus("Kernel ready");
      await this.rebuild();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`Kernel failed: ${message}`);
      toast(message, "error");
    }

    (window as unknown as { fusionCad: unknown }).fusionCad = {
      status: () => this.root.querySelector("#status-text")?.textContent ?? "",
      bodies: () => this.bodies.length,
      bodyInfo: () =>
        this.bodies.map((body) => ({
          id: body.id,
          name: body.name,
          edges: body.topology.edges.length,
          faces: body.topology.faces.length,
        })),
      warnings: () => this.warnings,
      features: () => this.store.doc.features.map((feature) => feature.type),
      planePointToClient: (u: number, v: number) => {
        const sketch = this.activeSketch();
        if (!sketch) return null;
        return this.viewport.worldToClient(planeToWorld(sketch.plane, { x: u, y: v }));
      },
      edgeClientPoint: (bodyIndex: number, edgeIndex: number) => {
        const edge = this.bodies[bodyIndex]?.topology.edges[edgeIndex];
        return edge ? this.viewport.worldToClient(edge.midpoint) : null;
      },
      faceClientPoint: (bodyIndex: number, faceIndex: number) => {
        const face = this.bodies[bodyIndex]?.topology.faces[faceIndex];
        return face ? this.viewport.worldToClient(face.center) : null;
      },
    };
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="shell">
        <header class="toolbar">
          <div class="brand">
            <span class="logo">FC</span>
            <div>
              <strong>Fusion CAD</strong>
              <small id="doc-name">Untitled</small>
            </div>
          </div>
          <div class="tool-groups" id="toolbar-tools"></div>
          <div class="toolbar-end">
            <button class="btn" data-action="undo" title="Undo (Ctrl+Z)">Undo</button>
            <button class="btn" data-action="redo" title="Redo (Ctrl+Y)">Redo</button>
          </div>
        </header>
        <aside class="browser">
          <h2>Browser</h2>
          <div id="browser-tree"></div>
        </aside>
        <main class="viewport-wrap">
          <div id="viewport"></div>
          <div class="viewcube" id="viewcube">
            <button data-view="top">Top</button>
            <button data-view="front">Front</button>
            <button data-view="right">Right</button>
            <button data-view="iso">Iso</button>
            <button data-view="left">Left</button>
            <button data-view="back">Back</button>
            <button data-view="bottom">Bottom</button>
            <button data-action="fit">Fit</button>
          </div>
          <div class="mode-banner hidden" id="mode-banner"></div>
        </main>
        <aside class="inspector">
          <h2>Properties</h2>
          <div id="inspector-body"></div>
        </aside>
        <footer class="timeline">
          <h2>Timeline</h2>
          <div id="timeline-track"></div>
        </footer>
        <div class="statusbar">
          <span id="status-text">Starting…</span>
          <span id="coord-text">X 0.00  Y 0.00</span>
          <span>mm</span>
        </div>
        <input id="file-open" type="file" accept=".json,.fusioncad.json,application/json" hidden />
      </div>
    `;
  }

  private bindChrome(): void {
    this.root.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement).closest("[data-action], [data-view], [data-tool], [data-select]") as HTMLElement | null;
      if (!target) return;
      if (target.dataset.action) void this.handleAction(target.dataset.action);
      if (target.dataset.view) this.viewport.setView(target.dataset.view as never);
      if (target.dataset.tool) this.setSketchTool(target.dataset.tool as SketchTool);
      if (target.dataset.select) this.selectFeature(target.dataset.select);
      if (target.dataset.body) this.onBodyChosen(target.dataset.body);
    });

    window.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) this.store.redo();
        else this.store.undo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        this.store.redo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        this.saveProject();
      } else if (event.key === "Escape") {
        if (this.solidCommand) this.cancelSolidCommand();
        else this.cancelDraft();
      } else if (event.key === "Enter" && this.mode === "sketch") {
        this.finishSketch();
      } else if (event.key === "Enter" && this.solidCommand) {
        this.applySolidCommand();
      }
    });

    this.root.addEventListener("change", (event) => {
      const target = event.target as HTMLInputElement | HTMLSelectElement;
      if (!target.dataset.commandField) return;
      this.readCommandFields();
      if (target.dataset.commandField === "body") {
        this.commandEdges = [];
        this.commandFaces = [];
        this.syncSelectionHighlights();
        this.refreshChrome();
      }
    });
    this.root.addEventListener("input", (event) => {
      const target = event.target as HTMLInputElement;
      if (target.dataset.commandField) this.readCommandFields();
    });

    const fileInput = this.root.querySelector("#file-open") as HTMLInputElement;
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file) return;
      try {
        const doc = await readDocumentFile(file);
        this.exitSketch(false);
        this.store.replace(doc, true);
        toast(`Opened ${doc.name}`);
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), "error");
      }
    });
  }

  private bindViewport(): void {
    this.viewport.onPointerDown = (pointer) => this.onPointerDown(pointer);
    this.viewport.onPointerMove = (pointer) => this.onPointerMove(pointer);
    this.viewport.onPointerUp = () => undefined;
    this.viewport.onPick = (pick) => this.onSolidPick(pick);
  }

  private async handleAction(action: string): Promise<void> {
    switch (action) {
      case "new":
        this.cancelSolidCommand();
        this.exitSketch(false);
        this.store.replace(createEmptyDocument(), true);
        break;
      case "open":
        (this.root.querySelector("#file-open") as HTMLInputElement).click();
        break;
      case "save":
        this.saveProject();
        break;
      case "undo":
        this.store.undo();
        break;
      case "redo":
        this.store.redo();
        break;
      case "fit":
        this.viewport.fit();
        break;
      case "create-sketch":
        await this.createSketch();
        break;
      case "finish-sketch":
        this.finishSketch();
        break;
      case "cancel-sketch":
        this.exitSketch(true);
        break;
      case "extrude":
        await this.createExtrude();
        break;
      case "revolve":
        await this.createRevolve();
        break;
      case "box":
        await this.createBox();
        break;
      case "cylinder":
        await this.createCylinder();
        break;
      case "sphere":
        await this.createSphere();
        break;
      case "fillet":
        this.beginSolidCommand("fillet");
        break;
      case "chamfer":
        this.beginSolidCommand("chamfer");
        break;
      case "shell":
        this.beginSolidCommand("shell");
        break;
      case "boolean":
        this.beginSolidCommand("boolean");
        break;
      case "apply-solid":
        this.applySolidCommand();
        break;
      case "cancel-solid":
        this.cancelSolidCommand();
        break;
      case "select-all-edges":
        this.commandAllEdges = true;
        this.commandEdges = [];
        this.refreshChrome();
        this.syncSelectionHighlights();
        break;
      case "closed-shell":
        this.commandClosedShell = !this.commandClosedShell;
        if (this.commandClosedShell) this.commandFaces = [];
        this.refreshChrome();
        this.syncSelectionHighlights();
        break;
      case "delete-selected":
        this.deleteSelected();
        break;
      case "update-selected":
        this.updateSelectedFeature();
        break;
      default:
        break;
    }
  }

  private saveProject(): void {
    downloadDocument(this.store.doc);
    this.store.markClean();
    toast("Project downloaded");
  }

  private async createSketch(): Promise<void> {
    const result = await openFormDialog("Create Sketch", [
      {
        name: "plane",
        label: "Plane",
        type: "select",
        value: "XY",
        options: [
          { value: "XY", label: PLANES.XY.label },
          { value: "XZ", label: PLANES.XZ.label },
          { value: "YZ", label: PLANES.YZ.label },
        ],
      },
    ], "Create");
    if (!result) return;
    const plane = result.plane as PlaneId;
    const sketchId = createId("sk");
    this.store.commit((doc) => {
      const name = nextName(doc.sketches.map((s) => s.name), "Sketch");
      doc.sketches.push({
        id: sketchId,
        name,
        plane,
        entities: [],
        dimensions: [],
        visible: true,
      });
      doc.features.push({
        id: createId("ft"),
        type: "sketch",
        name,
        sketchId,
      });
    });
    this.enterSketch(sketchId);
  }

  private enterSketch(sketchId: string): void {
    const sketch = this.store.doc.sketches.find((item) => item.id === sketchId);
    if (!sketch) return;
    this.mode = "sketch";
    this.activeSketchId = sketchId;
    this.sketchTool = "line";
    this.selectedFeatureId = this.store.doc.features.find((f) => f.type === "sketch" && f.sketchId === sketchId)?.id ?? null;
    this.draftPoints = [];
    this.lineChainStart = null;
    this.viewport.enterSketch(sketch.plane);
    this.viewport.setLeftButtonOrbit(false);
    this.refreshChrome();
    this.syncViewport();
  }

  private finishSketch(): void {
    if (this.mode !== "sketch") return;
    this.exitSketch(false);
  }

  private exitSketch(cancelEmpty: boolean): void {
    const sketch = this.activeSketch();
    if (cancelEmpty && sketch && sketch.entities.length === 0) {
      this.store.commit((doc) => {
        doc.sketches = doc.sketches.filter((item) => item.id !== sketch.id);
        doc.features = doc.features.filter((item) => !(item.type === "sketch" && item.sketchId === sketch.id));
      });
    }
    this.mode = "model";
    this.activeSketchId = null;
    this.draftPoints = [];
    this.lineChainStart = null;
    this.viewport.exitSketch();
    this.viewport.setLeftButtonOrbit(true);
    this.viewport.camera.up.set(0, 0, 1);
    const coord = this.root.querySelector("#coord-text");
    if (coord) coord.textContent = "X 0.00  Y 0.00  Z 0.00";
    this.refreshChrome();
    this.syncViewport();
  }

  private setSketchTool(tool: SketchTool): void {
    this.sketchTool = tool;
    this.draftPoints = [];
    this.lineChainStart = null;
    this.viewport.clearPreview();
    this.refreshChrome();
  }

  private cancelDraft(): void {
    this.draftPoints = [];
    this.lineChainStart = null;
    this.viewport.clearPreview();
  }

  private onPointerMove(pointer: ViewportPointer): void {
    const sketchPoint = this.sketchPointFromPointer(pointer);
    this.hover = sketchPoint;
    const coord = this.root.querySelector("#coord-text");
    if (coord) {
      if (sketchPoint) coord.textContent = `U ${sketchPoint.x.toFixed(2)}  V ${sketchPoint.y.toFixed(2)}`;
      else if (pointer.world) coord.textContent = `X ${pointer.world.x.toFixed(2)}  Y ${pointer.world.y.toFixed(2)}  Z ${pointer.world.z.toFixed(2)}`;
    }
    this.updatePreview();
  }

  private onPointerDown(pointer: ViewportPointer): void {
    if (this.solidCommand) return;
    if (this.mode !== "sketch" || pointer.button !== 0) return;
    const sketch = this.activeSketch();
    const point = this.sketchPointFromPointer(pointer);
    if (!sketch || !point) return;

    if (this.sketchTool === "select") {
      return;
    }

    if (this.sketchTool === "dimension") {
      void this.applyDimension(sketch, point);
      return;
    }

    if (this.sketchTool === "line") {
      if (this.draftPoints.length === 0) {
        this.draftPoints = [point];
        this.lineChainStart = point;
      } else {
        const start = this.draftPoints[0];
        if (dist(start, point) < 1e-6) return;
        this.addEntity({ id: createId("ln"), type: "line", a: start, b: point });
        const closed =
          this.lineChainStart !== null &&
          dist(this.lineChainStart, point) <= Math.max(GRID * 0.6, this.viewport.worldTolerance(10));
        if (closed) {
          this.draftPoints = [];
          this.lineChainStart = null;
        } else {
          this.draftPoints = [point];
        }
      }
      this.updatePreview();
      return;
    }

    if (this.sketchTool === "rectangle") {
      if (this.draftPoints.length === 0) this.draftPoints = [point];
      else {
        const a = this.draftPoints[0];
        const origin = { x: Math.min(a.x, point.x), y: Math.min(a.y, point.y) };
        const width = Math.abs(point.x - a.x);
        const height = Math.abs(point.y - a.y);
        if (width > 1e-6 && height > 1e-6) {
          this.addEntity({ id: createId("rc"), type: "rectangle", origin, width, height });
        }
        this.draftPoints = [];
      }
      this.updatePreview();
      return;
    }

    if (this.sketchTool === "circle") {
      if (this.draftPoints.length === 0) this.draftPoints = [point];
      else {
        const radius = dist(this.draftPoints[0], point);
        if (radius > 1e-6) {
          this.addEntity({
            id: createId("ci"),
            type: "circle",
            center: this.draftPoints[0],
            radius,
          });
        }
        this.draftPoints = [];
      }
      this.updatePreview();
    }
  }

  private async applyDimension(sketch: Sketch, point: Vec2): Promise<void> {
    const entity = hitEntity(sketch, point, this.viewport.worldTolerance(10));
    if (!entity) {
      toast("Click a line, rectangle, or circle to dimension it.");
      return;
    }
    if (entity.type === "line") {
      const current = dist(entity.a, entity.b);
      const result = await openFormDialog("Linear Dimension", [
        { name: "value", label: "Length (mm)", type: "number", value: current.toFixed(2), step: 0.1 },
      ]);
      if (!result) return;
      const value = Number(result.value);
      if (!(value > 0)) return;
      this.store.commit((doc) => {
        const live = this.findEntity(doc, sketch.id, entity.id);
        if (!live || live.type !== "line") return;
        const dx = live.b.x - live.a.x;
        const dy = live.b.y - live.a.y;
        const len = Math.hypot(dx, dy) || 1;
        live.b = { x: live.a.x + (dx / len) * value, y: live.a.y + (dy / len) * value };
        this.upsertDimension(doc, sketch.id, live.id, "length", value);
      });
    } else if (entity.type === "circle") {
      const result = await openFormDialog("Radial Dimension", [
        { name: "value", label: "Radius (mm)", type: "number", value: entity.radius.toFixed(2), step: 0.1 },
      ]);
      if (!result) return;
      const value = Number(result.value);
      if (!(value > 0)) return;
      this.store.commit((doc) => {
        const live = this.findEntity(doc, sketch.id, entity.id);
        if (!live || live.type !== "circle") return;
        live.radius = value;
        this.upsertDimension(doc, sketch.id, live.id, "radius", value);
      });
    } else {
      const result = await openFormDialog("Rectangle Dimensions", [
        { name: "width", label: "Width (mm)", type: "number", value: entity.width.toFixed(2), step: 0.1 },
        { name: "height", label: "Height (mm)", type: "number", value: entity.height.toFixed(2), step: 0.1 },
      ]);
      if (!result) return;
      const width = Number(result.width);
      const height = Number(result.height);
      if (!(width > 0) || !(height > 0)) return;
      this.store.commit((doc) => {
        const live = this.findEntity(doc, sketch.id, entity.id);
        if (!live || live.type !== "rectangle") return;
        live.width = width;
        live.height = height;
        this.upsertDimension(doc, sketch.id, live.id, "width", width);
        this.upsertDimension(doc, sketch.id, live.id, "height", height);
      });
    }
  }

  private upsertDimension(
    doc: CadDocument,
    sketchId: string,
    entityId: string,
    kind: "length" | "radius" | "width" | "height",
    value: number,
  ): void {
    const sketch = doc.sketches.find((item) => item.id === sketchId);
    if (!sketch) return;
    const existing = sketch.dimensions.find((item) => item.entityId === entityId && item.kind === kind);
    if (existing) existing.value = value;
    else sketch.dimensions.push({ id: createId("dm"), kind, entityId, value });
  }

  private addEntity(entity: SketchEntity): void {
    const sketchId = this.activeSketchId;
    if (!sketchId) return;
    this.store.commit((doc) => {
      const sketch = doc.sketches.find((item) => item.id === sketchId);
      sketch?.entities.push(entity);
    });
  }

  private updatePreview(): void {
    const sketch = this.activeSketch();
    if (!sketch || !this.hover) {
      this.viewport.clearPreview();
      return;
    }
    if (this.sketchTool === "line" && this.draftPoints[0]) {
      this.viewport.setPreview([
        planeToWorld(sketch.plane, this.draftPoints[0]),
        planeToWorld(sketch.plane, this.hover),
      ]);
    } else if (this.sketchTool === "rectangle" && this.draftPoints[0]) {
      const a = this.draftPoints[0];
      const b = this.hover;
      this.viewport.setPreview(
        [
          planeToWorld(sketch.plane, a),
          planeToWorld(sketch.plane, { x: b.x, y: a.y }),
          planeToWorld(sketch.plane, b),
          planeToWorld(sketch.plane, { x: a.x, y: b.y }),
        ],
        true,
      );
    } else if (this.sketchTool === "circle" && this.draftPoints[0]) {
      this.viewport.setPreviewCircle(sketch.plane, this.draftPoints[0], dist(this.draftPoints[0], this.hover));
    } else {
      this.viewport.clearPreview();
    }
  }

  private sketchPointFromPointer(pointer: ViewportPointer): Vec2 | null {
    const sketch = this.activeSketch();
    if (!sketch || !pointer.world) return null;
    const raw = worldToPlane(sketch.plane, pointer.world);
    return snapPoint(raw, sketch, GRID, this.viewport.worldTolerance(10));
  }

  private latestSketch(): Sketch | null {
    if (this.activeSketchId) return this.activeSketch();
    if (this.selectedFeatureId) {
      const feature = this.store.doc.features.find((item) => item.id === this.selectedFeatureId);
      if (feature?.type === "sketch") {
        return this.store.doc.sketches.find((item) => item.id === feature.sketchId) ?? null;
      }
      if (feature && "sketchId" in feature) {
        return this.store.doc.sketches.find((item) => item.id === feature.sketchId) ?? null;
      }
    }
    return this.store.doc.sketches.at(-1) ?? null;
  }

  private async createExtrude(): Promise<void> {
    if (this.mode === "sketch") this.finishSketch();
    const sketch = this.latestSketch();
    if (!sketch) {
      toast("Create a sketch with a closed profile first.", "error");
      return;
    }
    if (extractProfiles(sketch).length === 0) {
      toast(`${sketch.name} has no closed profile.`, "error");
      return;
    }
    const result = await openFormDialog("Extrude", [
      { name: "distance", label: "Distance (mm)", type: "number", value: 10, step: 0.1 },
      {
        name: "direction",
        label: "Direction",
        type: "select",
        value: "normal",
        options: [
          { value: "normal", label: "Normal" },
          { value: "reverse", label: "Reverse" },
          { value: "symmetric", label: "Symmetric" },
        ],
      },
    ], "Extrude");
    if (!result) return;
    const distance = Number(result.distance);
    if (!Number.isFinite(distance) || distance === 0) return;
    this.store.commit((doc) => {
      const name = nextName(doc.features.map((f) => f.name), "Extrude");
      const id = createId("ft");
      doc.features.push({
        id,
        type: "extrude",
        name,
        sketchId: sketch.id,
        distance,
        direction: result.direction as "normal" | "reverse" | "symmetric",
      });
      this.selectedFeatureId = id;
    });
  }

  private async createRevolve(): Promise<void> {
    if (this.mode === "sketch") this.finishSketch();
    const sketch = this.latestSketch();
    if (!sketch) {
      toast("Create a sketch with a closed profile first.", "error");
      return;
    }
    const result = await openFormDialog("Revolve", [
      {
        name: "axis",
        label: "Axis",
        type: "select",
        value: defaultRevolveAxis(sketch.plane),
        options: [
          { value: "X", label: "X axis" },
          { value: "Y", label: "Y axis" },
          { value: "Z", label: "Z axis" },
        ],
      },
      { name: "angle", label: "Angle (deg)", type: "number", value: 360, step: 1 },
    ], "Revolve");
    if (!result) return;
    this.store.commit((doc) => {
      const name = nextName(doc.features.map((f) => f.name), "Revolve");
      doc.features.push({
        id: createId("ft"),
        type: "revolve",
        name,
        sketchId: sketch.id,
        axis: result.axis as "X" | "Y" | "Z",
        angle: Number(result.angle) || 360,
      });
    });
  }

  private async createBox(): Promise<void> {
    const result = await openFormDialog("Box", [
      { name: "width", label: "Width X (mm)", type: "number", value: 40, step: 0.1 },
      { name: "depth", label: "Depth Y (mm)", type: "number", value: 30, step: 0.1 },
      { name: "height", label: "Height Z (mm)", type: "number", value: 20, step: 0.1 },
    ], "Create");
    if (!result) return;
    this.store.commit((doc) => {
      doc.features.push({
        id: createId("ft"),
        type: "box",
        name: nextName(doc.features.map((f) => f.name), "Box"),
        width: Number(result.width),
        depth: Number(result.depth),
        height: Number(result.height),
        origin: { x: 0, y: 0, z: 0 },
      });
    });
  }

  private async createCylinder(): Promise<void> {
    const result = await openFormDialog("Cylinder", [
      { name: "radius", label: "Radius (mm)", type: "number", value: 15, step: 0.1 },
      { name: "height", label: "Height (mm)", type: "number", value: 30, step: 0.1 },
    ], "Create");
    if (!result) return;
    this.store.commit((doc) => {
      doc.features.push({
        id: createId("ft"),
        type: "cylinder",
        name: nextName(doc.features.map((f) => f.name), "Cylinder"),
        radius: Number(result.radius),
        height: Number(result.height),
        origin: { x: 0, y: 0, z: 0 },
      });
    });
  }

  private async createSphere(): Promise<void> {
    const result = await openFormDialog("Sphere", [
      { name: "radius", label: "Radius (mm)", type: "number", value: 18, step: 0.1 },
    ], "Create");
    if (!result) return;
    this.store.commit((doc) => {
      doc.features.push({
        id: createId("ft"),
        type: "sphere",
        name: nextName(doc.features.map((f) => f.name), "Sphere"),
        radius: Number(result.radius),
        origin: { x: 0, y: 0, z: 0 },
      });
    });
  }

  private beginSolidCommand(command: SolidCommand): void {
    if (this.mode === "sketch") this.finishSketch();
    if (this.bodies.length === 0) {
      toast("Create a solid body first.", "error");
      return;
    }
    if (command === "boolean" && this.bodies.length < 2) {
      toast("Combine needs at least two bodies.", "error");
      return;
    }
    this.solidCommand = command;
    this.commandBodyId =
      command === "boolean"
        ? null
        : this.bodies.length === 1
          ? this.bodies[0].id
          : this.selectedBodyId();
    this.commandToolIds = [];
    this.commandEdges = [];
    this.commandFaces = [];
    this.commandAllEdges = false;
    this.commandClosedShell = false;
    this.commandValue = command === "shell" ? 2 : 2;
    this.commandBooleanOp = "join";
    this.commandKeepTools = false;
    const mode = command === "fillet" || command === "chamfer" ? "edge" : command === "shell" ? "face" : "body";
    this.viewport.setSelectionMode(mode);
    this.viewport.setLeftButtonOrbit(false);
    this.refreshChrome();
    this.syncSelectionHighlights();
  }

  private cancelSolidCommand(): void {
    if (!this.solidCommand) return;
    this.solidCommand = null;
    this.commandBodyId = null;
    this.commandToolIds = [];
    this.commandEdges = [];
    this.commandFaces = [];
    this.viewport.setSelectionMode("none");
    this.viewport.setLeftButtonOrbit(true);
    this.viewport.setSelectionHighlights({});
    this.refreshChrome();
  }

  private selectedBodyId(): string | null {
    if (!this.selectedFeatureId) return this.bodies.at(-1)?.id ?? null;
    const body = this.bodies.find(
      (item) => item.id === this.selectedFeatureId || item.featureId === this.selectedFeatureId,
    );
    return body?.id ?? this.bodies.at(-1)?.id ?? null;
  }

  private onBodyChosen(bodyId: string): void {
    if (this.solidCommand === "boolean") {
      this.pickBooleanBody(bodyId);
      return;
    }
    if (this.solidCommand) {
      this.commandBodyId = bodyId;
      this.commandEdges = [];
      this.commandFaces = [];
      this.refreshChrome();
      this.syncSelectionHighlights();
    }
  }

  private pickBooleanBody(bodyId: string): void {
    if (!this.commandBodyId) {
      this.commandBodyId = bodyId;
    } else if (bodyId === this.commandBodyId) {
      this.commandBodyId = this.commandToolIds.shift() ?? null;
    } else if (this.commandToolIds.includes(bodyId)) {
      this.commandToolIds = this.commandToolIds.filter((id) => id !== bodyId);
    } else {
      this.commandToolIds.push(bodyId);
    }
    this.refreshChrome();
    this.syncSelectionHighlights();
  }

  private onSolidPick(pick: { bodyId: string; kind: string; edge?: EdgeRef; face?: FaceRef }): void {
    if (!this.solidCommand) return;
    this.readCommandFields();
    if (this.solidCommand === "boolean") {
      this.pickBooleanBody(pick.bodyId);
      return;
    }
    if (this.commandBodyId && pick.bodyId !== this.commandBodyId) {
      this.commandBodyId = pick.bodyId;
      this.commandEdges = [];
      this.commandFaces = [];
    } else if (!this.commandBodyId) {
      this.commandBodyId = pick.bodyId;
    }
    if ((this.solidCommand === "fillet" || this.solidCommand === "chamfer") && pick.edge) {
      this.commandAllEdges = false;
      const exists = this.commandEdges.some(
        (edge) =>
          Math.hypot(
            edge.midpoint.x - pick.edge!.midpoint.x,
            edge.midpoint.y - pick.edge!.midpoint.y,
            edge.midpoint.z - pick.edge!.midpoint.z,
          ) < 1e-4,
      );
      this.commandEdges = exists
        ? this.commandEdges.filter(
            (edge) =>
              Math.hypot(
                edge.midpoint.x - pick.edge!.midpoint.x,
                edge.midpoint.y - pick.edge!.midpoint.y,
                edge.midpoint.z - pick.edge!.midpoint.z,
              ) >= 1e-4,
          )
        : [...this.commandEdges, pick.edge];
    }
    if (this.solidCommand === "shell" && pick.face) {
      this.commandClosedShell = false;
      const exists = this.commandFaces.some(
        (face) =>
          Math.hypot(
            face.center.x - pick.face!.center.x,
            face.center.y - pick.face!.center.y,
            face.center.z - pick.face!.center.z,
          ) < 1e-4,
      );
      this.commandFaces = exists
        ? this.commandFaces.filter(
            (face) =>
              Math.hypot(
                face.center.x - pick.face!.center.x,
                face.center.y - pick.face!.center.y,
                face.center.z - pick.face!.center.z,
              ) >= 1e-4,
          )
        : [...this.commandFaces, pick.face];
    }
    this.refreshChrome();
    this.syncSelectionHighlights();
  }

  private readCommandFields(): void {
    const body = this.root.querySelector("[data-command-field='body']") as HTMLSelectElement | null;
    if (body) this.commandBodyId = body.value;
    const value = this.root.querySelector("[data-command-field='value']") as HTMLInputElement | null;
    if (value) this.commandValue = Number(value.value);
    const operation = this.root.querySelector("[data-command-field='operation']") as HTMLSelectElement | null;
    if (operation) this.commandBooleanOp = operation.value as BooleanOperation;
    const keep = this.root.querySelector("[data-command-field='keepTools']") as HTMLInputElement | null;
    if (keep) this.commandKeepTools = keep.checked;
  }

  private applySolidCommand(): void {
    this.readCommandFields();
    const command = this.solidCommand;
    if (!command) return;
    if (!this.commandBodyId) {
      toast("Select a target body.", "error");
      return;
    }
    if (command === "fillet" || command === "chamfer") {
      if (!this.commandAllEdges && this.commandEdges.length === 0) {
        toast("Select one or more edges, or choose All edges.", "error");
        return;
      }
      if (!(this.commandValue > 0)) {
        toast(command === "fillet" ? "Fillet radius must be greater than zero." : "Chamfer distance must be greater than zero.", "error");
        return;
      }
    }
    if (command === "shell") {
      if (!this.commandClosedShell && this.commandFaces.length === 0) {
        toast("Select one or more faces to open, or choose Closed shell.", "error");
        return;
      }
      if (!(this.commandValue > 0)) {
        toast("Shell thickness must be greater than zero.", "error");
        return;
      }
    }
    if (command === "boolean" && this.commandToolIds.length === 0) {
      toast("Select at least one tool body.", "error");
      return;
    }

    this.store.commit((doc) => {
      const id = createId("ft");
      if (command === "fillet") {
        doc.features.push({
          id,
          type: "fillet",
          name: nextName(doc.features.map((f) => f.name), "Fillet"),
          targetBodyId: this.commandBodyId!,
          radius: this.commandValue,
          edges: this.commandAllEdges ? "all" : this.commandEdges,
        });
      } else if (command === "chamfer") {
        doc.features.push({
          id,
          type: "chamfer",
          name: nextName(doc.features.map((f) => f.name), "Chamfer"),
          targetBodyId: this.commandBodyId!,
          distance: this.commandValue,
          edges: this.commandAllEdges ? "all" : this.commandEdges,
        });
      } else if (command === "shell") {
        doc.features.push({
          id,
          type: "shell",
          name: nextName(doc.features.map((f) => f.name), "Shell"),
          targetBodyId: this.commandBodyId!,
          thickness: this.commandValue,
          faces: this.commandClosedShell ? "closed" : this.commandFaces,
        });
      } else {
        const labels = { join: "Join", cut: "Cut", intersect: "Intersect" };
        doc.features.push({
          id,
          type: "boolean",
          name: nextName(doc.features.map((f) => f.name), labels[this.commandBooleanOp]),
          operation: this.commandBooleanOp,
          targetBodyId: this.commandBodyId!,
          toolBodyIds: [...this.commandToolIds],
          keepTools: this.commandKeepTools,
        });
      }
      this.selectedFeatureId = id;
    });
    this.cancelSolidCommand();
  }

  private updateSelectedFeature(): void {
    const feature = this.store.doc.features.find((item) => item.id === this.selectedFeatureId);
    if (!feature) return;
    const input = this.root.querySelector("[data-edit-field='value']") as HTMLInputElement | null;
    if (!input) return;
    const value = Number(input.value);
    if (!(value > 0)) {
      toast("Value must be greater than zero.", "error");
      return;
    }
    this.store.commit((doc) => {
      const live = doc.features.find((item) => item.id === feature.id);
      if (!live) return;
      if (live.type === "fillet") live.radius = value;
      if (live.type === "chamfer") live.distance = value;
      if (live.type === "shell") live.thickness = value;
    });
  }

  private syncSelectionHighlights(): void {
    if (!this.solidCommand) {
      this.viewport.setSelectionHighlights({});
      return;
    }
    if (this.solidCommand === "boolean") {
      this.viewport.setSelectionHighlights({
        bodies: [this.commandBodyId, ...this.commandToolIds].filter((id): id is string => Boolean(id)),
      });
      this.viewport.setBodies(this.bodies);
      return;
    }
    const bodyId = this.commandBodyId;
    this.viewport.setSelectionHighlights({
      bodies: bodyId ? [bodyId] : [],
      edges: bodyId ? this.commandEdges.map((edge) => ({ bodyId, edge })) : [],
      faces: bodyId ? this.commandFaces.map((face) => ({ bodyId, face })) : [],
    });
    this.viewport.setBodies(this.bodies);
  }

  private deleteSelected(): void {
    if (!this.selectedFeatureId) return;
    const feature = this.store.doc.features.find((item) => item.id === this.selectedFeatureId);
    if (!feature) return;
    this.store.commit((doc) => {
      doc.features = doc.features.filter((item) => item.id !== feature.id);
      if (feature.type === "sketch") {
        doc.sketches = doc.sketches.filter((item) => item.id !== feature.sketchId);
        doc.features = doc.features.filter((item) => !("sketchId" in item) || item.sketchId !== feature.sketchId);
      }
    });
    this.selectedFeatureId = null;
  }

  private selectFeature(id: string): void {
    this.selectedFeatureId = id;
    const feature = this.store.doc.features.find((item) => item.id === id);
    if (feature?.type === "sketch" && this.mode === "model") {
      this.enterSketch(feature.sketchId);
      return;
    }
    this.refreshChrome();
  }

  private onDocumentChanged(): void {
    autosaveDocument(this.store.doc);
    this.refreshChrome();
    this.syncViewport();
    void this.rebuild();
  }

  private async rebuild(): Promise<void> {
    if (!this.kernelReady) return;
    const token = ++this.rebuildToken;
    this.setStatus("Rebuilding…");
    try {
      const result = await this.kernel.rebuild(this.store.doc);
      if (token !== this.rebuildToken) return;
      this.bodies = result.bodies;
      const previousWarning = this.warnings[0];
      this.warnings = result.warnings;
      this.viewport.setBodies(this.bodies);
      this.syncSelectionHighlights();
      this.refreshChrome();
      this.setStatus(
        this.warnings[0] ??
          `${this.bodies.length} ${this.bodies.length === 1 ? "body" : "bodies"}`,
      );
      if (this.warnings[0] && this.warnings[0] !== previousWarning) {
        toast(this.warnings[0], "error");
      }
    } catch (error) {
      if (token !== this.rebuildToken) return;
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(message);
      toast(message, "error");
    }
  }

  private syncViewport(): void {
    this.viewport.setDocumentSketches(this.store.doc, this.activeSketchId);
    this.viewport.setBodies(this.bodies);
  }

  private refreshChrome(): void {
    const doc = this.store.doc;
    const nameEl = this.root.querySelector("#doc-name");
    if (nameEl) nameEl.textContent = `${doc.name}${this.store.dirty ? " *" : ""}`;

    const tools = this.root.querySelector("#toolbar-tools")!;
    if (this.mode === "sketch") {
      tools.innerHTML = `
        <div class="tool-group">
          <span>Sketch</span>
          <button class="btn ${this.sketchTool === "select" ? "active" : ""}" data-tool="select">Select</button>
          <button class="btn ${this.sketchTool === "line" ? "active" : ""}" data-tool="line">Line</button>
          <button class="btn ${this.sketchTool === "rectangle" ? "active" : ""}" data-tool="rectangle">Rectangle</button>
          <button class="btn ${this.sketchTool === "circle" ? "active" : ""}" data-tool="circle">Circle</button>
          <button class="btn ${this.sketchTool === "dimension" ? "active" : ""}" data-tool="dimension">Dimension</button>
        </div>
        <div class="tool-group">
          <button class="btn primary" data-action="finish-sketch">Finish Sketch</button>
          <button class="btn" data-action="cancel-sketch">Cancel</button>
        </div>
      `;
    } else {
      tools.innerHTML = `
        <div class="tool-group">
          <span>File</span>
          <button class="btn" data-action="new">New</button>
          <button class="btn" data-action="open">Open</button>
          <button class="btn" data-action="save">Save</button>
        </div>
        <div class="tool-group">
          <span>Sketch</span>
          <button class="btn" data-action="create-sketch">Create Sketch</button>
        </div>
        <div class="tool-group">
          <span>Solid</span>
          <button class="btn" data-action="extrude">Extrude</button>
          <button class="btn" data-action="revolve">Revolve</button>
          <button class="btn" data-action="box">Box</button>
          <button class="btn" data-action="cylinder">Cylinder</button>
          <button class="btn" data-action="sphere">Sphere</button>
        </div>
        <div class="tool-group">
          <span>Modify</span>
          <button class="btn ${this.solidCommand === "fillet" ? "active" : ""}" data-action="fillet">Fillet</button>
          <button class="btn ${this.solidCommand === "chamfer" ? "active" : ""}" data-action="chamfer">Chamfer</button>
          <button class="btn ${this.solidCommand === "shell" ? "active" : ""}" data-action="shell">Shell</button>
          <button class="btn ${this.solidCommand === "boolean" ? "active" : ""}" data-action="boolean">Combine</button>
        </div>
      `;
    }

    const undoBtn = this.root.querySelector('[data-action="undo"]') as HTMLButtonElement;
    const redoBtn = this.root.querySelector('[data-action="redo"]') as HTMLButtonElement;
    undoBtn.disabled = !this.store.canUndo();
    redoBtn.disabled = !this.store.canRedo();

    const banner = this.root.querySelector("#mode-banner")!;
    if (this.mode === "sketch") {
      const sketch = this.activeSketch();
      banner.classList.remove("hidden");
      banner.textContent = `${sketch?.name ?? "Sketch"} on ${sketch?.plane ?? ""} · grid ${GRID} mm · Enter to finish`;
    } else if (this.solidCommand === "fillet" || this.solidCommand === "chamfer") {
      banner.classList.remove("hidden");
      banner.textContent = `${this.solidCommand === "fillet" ? "Fillet" : "Chamfer"}: click edges, set the ${this.solidCommand === "fillet" ? "radius" : "distance"}, then Apply`;
    } else if (this.solidCommand === "shell") {
      banner.classList.remove("hidden");
      banner.textContent = "Shell: click faces to open, set thickness, then Apply";
    } else if (this.solidCommand === "boolean") {
      banner.classList.remove("hidden");
      banner.textContent = this.commandBodyId
        ? "Combine: click tool bodies, choose join/cut/intersect, then Apply"
        : "Combine: click the target body first, then the tool bodies";
    } else {
      banner.classList.add("hidden");
    }

    this.renderBrowser();
    this.renderTimeline();
    this.renderInspector();
  }

  private renderBrowser(): void {
    const doc = this.store.doc;
    const tree = this.root.querySelector("#browser-tree")!;
    const sketches = doc.sketches
      .map((sketch) => {
        const feature = doc.features.find((item) => item.type === "sketch" && item.sketchId === sketch.id);
        return `<button class="tree-item ${feature?.id === this.selectedFeatureId ? "selected" : ""}" data-select="${feature?.id ?? ""}">${sketch.name} <small>${sketch.plane}</small></button>`;
      })
      .join("");
    const bodies = this.bodies
      .map((body) => {
        const selected =
          body.id === this.commandBodyId || this.commandToolIds.includes(body.id) ? "selected" : "";
        return `<button class="tree-item ${selected}" data-body="${body.id}">${body.name}</button>`;
      })
      .join("") || `<div class="muted">No bodies yet</div>`;
    tree.innerHTML = `
      <div class="tree-section">
        <h3>Origin</h3>
        <div class="tree-item static">XY Plane</div>
        <div class="tree-item static">XZ Plane</div>
        <div class="tree-item static">YZ Plane</div>
      </div>
      <div class="tree-section">
        <h3>Sketches</h3>
        ${sketches || `<div class="muted">None</div>`}
      </div>
      <div class="tree-section">
        <h3>Bodies</h3>
        ${bodies}
      </div>
    `;
  }

  private renderTimeline(): void {
    const track = this.root.querySelector("#timeline-track")!;
    const items = this.store.doc.features
      .map((feature, index) => {
        return `<button class="timeline-item ${feature.id === this.selectedFeatureId ? "selected" : ""}" data-select="${feature.id}">
          <span class="idx">${index + 1}</span>
          <span>${feature.name}</span>
          <small>${featureLabel(feature)}</small>
        </button>`;
      })
      .join("");
    track.innerHTML = items || `<div class="muted">Feature history is empty. Create a sketch to begin.</div>`;
  }

  private renderInspector(): void {
    const body = this.root.querySelector("#inspector-body")!;
    if (this.solidCommand) {
      body.innerHTML = this.commandInspectorHtml();
      return;
    }
    const feature = this.store.doc.features.find((item) => item.id === this.selectedFeatureId);
    if (!feature) {
      body.innerHTML = `<p class="muted">Select a timeline feature to inspect it. Click a sketch in the browser to edit it.</p>
        <p class="muted">Orbit: left or right drag. Pan: middle drag. Zoom: wheel.</p>`;
      return;
    }
    const rows = Object.entries(feature)
      .filter(([key]) => key !== "id")
      .map(([key, value]) => `<div class="prop"><span>${key}</span><strong>${this.formatInspectorValue(key, value)}</strong></div>`)
      .join("");
    const editable =
      feature.type === "fillet" || feature.type === "chamfer" || feature.type === "shell"
        ? `<label class="field"><span>${feature.type === "fillet" ? "Radius" : feature.type === "chamfer" ? "Distance" : "Thickness"} (mm)</span>
            <input data-edit-field="value" type="number" step="0.1" value="${feature.type === "fillet" ? feature.radius : feature.type === "chamfer" ? feature.distance : feature.thickness}" /></label>
           <button class="btn" data-action="update-selected">Update</button>`
        : "";
    body.innerHTML = `${rows}${editable}<button class="btn danger" data-action="delete-selected">Delete feature</button>`;
  }

  private bodyDisplayName(bodyId: string): string {
    return (
      this.bodies.find((body) => body.id === bodyId)?.name ??
      this.store.doc.features.find((feature) => feature.id === bodyId)?.name ??
      bodyId
    );
  }

  private formatInspectorValue(key: string, value: unknown): string {
    if (key === "edges") {
      if (value === "all") return "All edges";
      if (Array.isArray(value)) return `${value.length} edge${value.length === 1 ? "" : "s"}`;
    }
    if (key === "faces") {
      if (value === "closed") return "Closed shell";
      if (Array.isArray(value)) return `${value.length} face${value.length === 1 ? "" : "s"}`;
    }
    if (key === "toolBodyIds" && Array.isArray(value)) {
      return value.map((id) => this.bodyDisplayName(String(id))).join(", ");
    }
    if (key === "targetBodyId" && typeof value === "string") {
      return this.bodyDisplayName(value);
    }
    if (value && typeof value === "object") return JSON.stringify(value);
    return String(value);
  }

  private commandInspectorHtml(): string {
    const bodies = this.bodies
      .map((item) => `<option value="${item.id}" ${item.id === this.commandBodyId ? "selected" : ""}>${item.name}</option>`)
      .join("");
    if (this.solidCommand === "boolean") {
      const tools = this.commandToolIds
        .map((id) => this.bodies.find((item) => item.id === id)?.name ?? id)
        .join(", ") || "None";
      return `
        <p class="muted">Click a body to set the target, then click tool bodies.</p>
        <label class="field"><span>Operation</span>
          <select data-command-field="operation">
            <option value="join" ${this.commandBooleanOp === "join" ? "selected" : ""}>Join</option>
            <option value="cut" ${this.commandBooleanOp === "cut" ? "selected" : ""}>Cut</option>
            <option value="intersect" ${this.commandBooleanOp === "intersect" ? "selected" : ""}>Intersect</option>
          </select>
        </label>
        <div class="prop"><span>Target</span><strong>${this.bodies.find((item) => item.id === this.commandBodyId)?.name ?? "None"}</strong></div>
        <div class="prop"><span>Tools</span><strong>${tools}</strong></div>
        <label class="field check"><input data-command-field="keepTools" type="checkbox" ${this.commandKeepTools ? "checked" : ""} /> Keep tool bodies</label>
        <div class="inspector-actions">
          <button class="btn primary" data-action="apply-solid">Apply</button>
          <button class="btn" data-action="cancel-solid">Cancel</button>
        </div>
      `;
    }
    const valueLabel =
      this.solidCommand === "fillet" ? "Radius (mm)" : this.solidCommand === "chamfer" ? "Distance (mm)" : "Thickness (mm)";
    const selection =
      this.solidCommand === "shell"
        ? this.commandClosedShell
          ? "Closed shell"
          : `${this.commandFaces.length} face${this.commandFaces.length === 1 ? "" : "s"}`
        : this.commandAllEdges
          ? "All edges"
          : `${this.commandEdges.length} edge${this.commandEdges.length === 1 ? "" : "s"}`;
    const extra =
      this.solidCommand === "shell"
        ? `<button class="btn ${this.commandClosedShell ? "active" : ""}" data-action="closed-shell">Closed shell</button>`
        : `<button class="btn ${this.commandAllEdges ? "active" : ""}" data-action="select-all-edges">All edges</button>`;
    return `
      <label class="field"><span>Body</span><select data-command-field="body">${bodies}</select></label>
      <label class="field"><span>${valueLabel}</span>
        <input data-command-field="value" type="number" min="0.1" step="0.1" value="${this.commandValue}" />
      </label>
      <div class="prop"><span>Selection</span><strong>${selection}</strong></div>
      ${extra}
      <div class="inspector-actions">
        <button class="btn primary" data-action="apply-solid">Apply</button>
        <button class="btn" data-action="cancel-solid">Cancel</button>
      </div>
    `;
  }

  private setStatus(text: string): void {
    const el = this.root.querySelector("#status-text");
    if (el) el.textContent = text;
  }

  private activeSketch(): Sketch | null {
    return this.store.doc.sketches.find((item) => item.id === this.activeSketchId) ?? null;
  }

  private findEntity(doc: CadDocument, sketchId: string, entityId: string): SketchEntity | undefined {
    return doc.sketches.find((item) => item.id === sketchId)?.entities.find((item) => item.id === entityId);
  }
}
