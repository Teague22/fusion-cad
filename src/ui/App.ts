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
  CadDocument,
  PlaneId,
  Sketch,
  SketchEntity,
  SketchTool,
  Vec2,
  WorkspaceMode,
} from "../document/types";
import { featureLabel } from "../features/registry";
import { downloadBlob, safeFilename } from "../io/download";
import { parseStl, writeAsciiStl, writeBinaryStl } from "../io/stl";
import { KernelClient } from "../kernel/client";
import type { BodyMesh } from "../kernel/protocol";
import { dist, hitEntity } from "../sketch/geom";
import { defaultRevolveAxis, planeToWorld, PLANES, worldToPlane } from "../sketch/planes";
import { extractProfiles } from "../sketch/profiles";
import { snapPoint } from "../sketch/snap";
import { Viewport, type ViewportPointer } from "../viewport/Viewport";
import {
  commandIcon,
  commandTitle,
  groupsForMode,
  SHORTCUT_HELP,
} from "./commands";
import { openFormDialog, toast } from "./dialogs";
import { ICONS } from "./icons";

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
  private selectedSketchEntityId: string | null = null;
  private hoverFeatureId: string | null = null;
  private collapsedBrowser = new Set<string>();
  private draftPoints: Vec2[] = [];
  private lineChainStart: Vec2 | null = null;
  private hover: Vec2 | null = null;
  private rebuildToken = 0;
  private pointerDown: { x: number; y: number; button: number } | null = null;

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
      bodyNames: () => this.bodies.map((body) => body.name),
      bodyKinds: () => this.bodies.map((body) => body.kind),
      selectedFeatureId: () => this.selectedFeatureId,
      selectedSketchEntityId: () => this.selectedSketchEntityId,
      mode: () => this.mode,
      sketchTool: () => this.sketchTool,
      planePointToClient: (u: number, v: number) => {
        const sketch = this.activeSketch();
        if (!sketch) return null;
        return this.viewport.worldToClient(planeToWorld(sketch.plane, { x: u, y: v }));
      },
    };
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="shell">
        <header class="toolbar">
          <div class="toolbar-top">
            <div class="brand">
              <span class="logo">FC</span>
              <div>
                <strong>Fusion CAD</strong>
                <small id="doc-name">Untitled</small>
              </div>
            </div>
            <div class="workspace-tabs" id="workspace-tabs"></div>
            <div class="toolbar-end">
              <button class="cmd compact" data-action="toggle-shortcuts" title="Keyboard shortcuts (?)">
                ${ICONS.dimension}
                <span>Shortcuts</span>
              </button>
            </div>
          </div>
          <div class="tool-groups" id="toolbar-tools"></div>
        </header>
        <aside class="browser">
          <div class="panel-head">
            <h2>Browser</h2>
          </div>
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
          <div class="panel-head">
            <h2>Properties</h2>
          </div>
          <div id="inspector-body"></div>
        </aside>
        <footer class="timeline">
          <div class="panel-head timeline-head">
            <h2>Timeline</h2>
            <span class="muted" id="timeline-count"></span>
          </div>
          <div id="timeline-track"></div>
        </footer>
        <div class="statusbar">
          <span id="status-text">Starting…</span>
          <span id="selection-text">No selection</span>
          <span id="coord-text">X 0.00  Y 0.00</span>
          <span>mm</span>
        </div>
        <div class="shortcut-panel hidden" id="shortcut-panel"></div>
        <input id="file-open" type="file" accept=".json,.fusioncad.json,application/json" hidden />
        <input id="file-stl" type="file" accept=".stl,model/stl,application/sla" hidden />
      </div>
    `;
  }

  private bindChrome(): void {
    this.root.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement).closest(
        "[data-action], [data-view], [data-tool], [data-select], [data-toggle]",
      ) as HTMLElement | null;
      if (!target) return;
      if (target.dataset.toggle) {
        this.toggleBrowserSection(target.dataset.toggle);
        return;
      }
      if (target.dataset.action) void this.handleAction(target.dataset.action);
      if (target.dataset.view) this.viewport.setView(target.dataset.view as never);
      if (target.dataset.tool) this.setSketchTool(target.dataset.tool as SketchTool);
      if (target.dataset.select) this.selectFeature(target.dataset.select);
    });

    window.addEventListener("keydown", (event) => this.onKeyDown(event));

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

    const stlInput = this.root.querySelector("#file-stl") as HTMLInputElement;
    stlInput.addEventListener("change", async () => {
      const file = stlInput.files?.[0];
      stlInput.value = "";
      if (!file) return;
      await this.importStlFile(file);
    });
  }

  private bindViewport(): void {
    this.viewport.onPointerDown = (pointer) => this.onPointerDown(pointer);
    this.viewport.onPointerMove = (pointer) => this.onPointerMove(pointer);
    this.viewport.onPointerUp = (pointer) => this.onPointerUp(pointer);
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (this.isTypingTarget(event.target) || document.querySelector(".modal-overlay")) return;

    const key = event.key;
    const lower = key.toLowerCase();
    const mod = event.ctrlKey || event.metaKey;

    if (mod && lower === "z") {
      event.preventDefault();
      if (event.shiftKey) this.store.redo();
      else this.store.undo();
      return;
    }
    if (mod && lower === "y") {
      event.preventDefault();
      this.store.redo();
      return;
    }
    if (mod && lower === "s") {
      event.preventDefault();
      this.saveProject();
      return;
    }
    if (mod && lower === "n") {
      event.preventDefault();
      void this.handleAction("new");
      return;
    }
    if (mod && lower === "o") {
      event.preventDefault();
      void this.handleAction("open");
      return;
    }
    if (mod && lower === "i" && this.mode === "model") {
      event.preventDefault();
      void this.handleAction("import-stl");
      return;
    }
    if (mod && lower === "e") {
      event.preventDefault();
      void this.handleAction(event.shiftKey ? "export-step" : "export-stl");
      return;
    }
    if (key === "?" || (event.shiftKey && key === "/")) {
      event.preventDefault();
      this.toggleShortcutPanel();
      return;
    }
    if (key === "Escape") {
      this.handleEscape();
      return;
    }
    if (key === "Enter" && this.mode === "sketch") {
      this.finishSketch();
      return;
    }
    if ((key === "Delete" || key === "Backspace") && this.mode === "model") {
      event.preventDefault();
      this.deleteSelected();
      return;
    }
    if (mod || event.altKey) return;

    if (lower === "f") {
      this.viewport.fit();
      return;
    }

    if (this.mode === "sketch") {
      const tools: Record<string, SketchTool> = {
        v: "select",
        l: "line",
        r: "rectangle",
        c: "circle",
        d: "dimension",
      };
      const tool = tools[lower];
      if (tool) {
        event.preventDefault();
        this.setSketchTool(tool);
      }
      return;
    }

    const actions: Record<string, string> = {
      s: "create-sketch",
      e: "extrude",
      r: "revolve",
      b: "box",
      c: "cylinder",
      o: "sphere",
    };
    const action = actions[lower];
    if (action) {
      event.preventDefault();
      void this.handleAction(action);
    }
  }

  private isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || target.isContentEditable;
  }

  private handleEscape(): void {
    const panel = this.root.querySelector("#shortcut-panel");
    if (panel && !panel.classList.contains("hidden")) {
      panel.classList.add("hidden");
      return;
    }
    this.cancelDraft();
    this.selectedSketchEntityId = null;
    if (this.mode === "sketch" && this.sketchTool !== "select") {
      this.setSketchTool("select");
      return;
    }
    if (this.mode === "model" && this.selectedFeatureId) {
      this.selectedFeatureId = null;
      this.refreshChrome();
    }
  }

  private toggleShortcutPanel(): void {
    const panel = this.root.querySelector("#shortcut-panel");
    if (!panel) return;
    if (!panel.classList.contains("hidden")) {
      panel.classList.add("hidden");
      return;
    }
    panel.innerHTML = `
      <div class="shortcut-card">
        <div class="panel-head">
          <h2>Keyboard shortcuts</h2>
          <button class="btn ghost" data-action="toggle-shortcuts">Close</button>
        </div>
        <table>
          <thead><tr><th>Keys</th><th>Command</th><th>Where</th></tr></thead>
          <tbody>
            ${SHORTCUT_HELP.map(
              (row) => `<tr><td><kbd>${row.keys}</kbd></td><td>${row.action}</td><td>${row.scope}</td></tr>`,
            ).join("")}
          </tbody>
        </table>
      </div>
    `;
    panel.classList.remove("hidden");
  }

  private toggleBrowserSection(id: string): void {
    if (this.collapsedBrowser.has(id)) this.collapsedBrowser.delete(id);
    else this.collapsedBrowser.add(id);
    this.renderBrowser();
  }

  private async handleAction(action: string): Promise<void> {
    switch (action) {
      case "new":
        this.exitSketch(false);
        this.store.replace(createEmptyDocument(), true);
        break;
      case "open":
        (this.root.querySelector("#file-open") as HTMLInputElement).click();
        break;
      case "save":
        this.saveProject();
        break;
      case "import-stl":
        (this.root.querySelector("#file-stl") as HTMLInputElement).click();
        break;
      case "export-stl":
        await this.exportStl();
        break;
      case "export-step":
        await this.exportStep();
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
      case "toggle-shortcuts":
        this.toggleShortcutPanel();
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
      case "delete-selected":
        this.deleteSelected();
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

  private async importStlFile(file: File): Promise<void> {
    try {
      const parsed = parseStl(await file.arrayBuffer());
      const base = file.name.replace(/\.stl$/i, "") || "Mesh";
      this.store.commit((doc) => {
        const name = nextName(
          doc.features.map((feature) => feature.name),
          base,
        );
        const id = createId("ft");
        doc.features.push({
          id,
          type: "mesh",
          name,
          sourceName: file.name,
          positions: Array.from(parsed.positions),
          indices: Array.from(parsed.indices),
        });
        this.selectedFeatureId = id;
      });
      toast(`Imported ${file.name} (${parsed.triangleCount} triangles)`);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  }

  private solidBodies(): BodyMesh[] {
    return this.bodies.filter((body) => body.kind === "solid");
  }

  private async exportStl(): Promise<void> {
    const solids = this.solidBodies();
    if (solids.length === 0) {
      toast("There are no solid bodies to export.", "error");
      return;
    }
    const result = await openFormDialog(
      "Export STL",
      [
        {
          name: "format",
          label: "Format",
          type: "select",
          value: "binary",
          options: [
            { value: "binary", label: "Binary" },
            { value: "ascii", label: "ASCII" },
          ],
        },
      ],
      "Export",
    );
    if (!result) return;
    const meshes = solids.map((body) => ({
      positions: body.positions,
      indices: body.indices,
    }));
    const filename = `${safeFilename(this.store.doc.name)}.stl`;
    if (result.format === "ascii") {
      downloadBlob(filename, new Blob([writeAsciiStl(meshes, this.store.doc.name)], { type: "model/stl" }));
    } else {
      downloadBlob(filename, new Blob([writeBinaryStl(meshes)], { type: "model/stl" }));
    }
    const triangles = solids.reduce((sum, body) => sum + body.indices.length / 3, 0);
    toast(`Exported STL (${triangles} triangles)`);
  }

  private async exportStep(): Promise<void> {
    if (!this.kernelReady) {
      toast("The geometry kernel is still loading.", "error");
      return;
    }
    if (this.solidBodies().length === 0) {
      toast("STEP export needs a B-rep solid body.", "error");
      return;
    }
    this.setStatus("Exporting STEP…");
    try {
      const result = await this.kernel.exportStep(this.store.doc);
      downloadBlob(
        `${safeFilename(this.store.doc.name)}.step`,
        new Blob([result.bytes], { type: "application/step" }),
      );
      if (result.skippedMeshes.length > 0) {
        toast(`Exported STEP. Skipped mesh bodies: ${result.skippedMeshes.join(", ")}`);
      } else {
        toast("Exported STEP");
      }
      this.setStatus(
        `${this.bodies.length} ${this.bodies.length === 1 ? "body" : "bodies"}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(message);
      toast(message, "error");
    }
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
    this.selectedSketchEntityId = null;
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
    this.selectedSketchEntityId = null;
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
    if (tool !== "select") this.selectedSketchEntityId = null;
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
    if (this.mode === "model") {
      const featureId = this.viewport.pickBody(pointer.clientX, pointer.clientY);
      if (featureId !== this.hoverFeatureId) {
        this.hoverFeatureId = featureId;
        this.syncSelectionHighlight();
      }
    }
  }

  private onPointerDown(pointer: ViewportPointer): void {
    this.pointerDown = { x: pointer.clientX, y: pointer.clientY, button: pointer.button };
    if (this.mode !== "sketch" || pointer.button !== 0) return;
    const sketch = this.activeSketch();
    const point = this.sketchPointFromPointer(pointer);
    if (!sketch || !point) return;

    if (this.sketchTool === "select") {
      const entity = hitEntity(sketch, point, this.viewport.worldTolerance(10));
      this.selectedSketchEntityId = entity?.id ?? null;
      this.refreshChrome();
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

  private onPointerUp(pointer: ViewportPointer): void {
    const start = this.pointerDown;
    this.pointerDown = null;
    if (!start || start.button !== 0 || this.mode !== "model") return;
    const moved = Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y);
    if (moved > 4) return;
    const featureId = this.viewport.pickBody(pointer.clientX, pointer.clientY);
    if (featureId) this.selectFeature(featureId, false);
    else {
      this.selectedFeatureId = null;
      this.refreshChrome();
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
    this.selectedSketchEntityId = null;
  }

  private selectFeature(id: string, enterSketchOnSelect = true): void {
    this.selectedFeatureId = id;
    this.selectedSketchEntityId = null;
    const feature = this.store.doc.features.find((item) => item.id === id);
    if (enterSketchOnSelect && feature?.type === "sketch" && this.mode === "model") {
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
      this.warnings = result.warnings;
      this.viewport.setBodies(this.bodies);
      this.refreshChrome();
      this.setStatus(
        this.warnings[0] ??
          `${this.bodies.length} ${this.bodies.length === 1 ? "body" : "bodies"}`,
      );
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
    this.syncSelectionHighlight();
  }

  private syncSelectionHighlight(): void {
    const feature = this.store.doc.features.find((item) => item.id === this.selectedFeatureId);
    const sketchId =
      feature?.type === "sketch"
        ? feature.sketchId
        : this.activeSketchId;
    this.viewport.setHighlight({
      featureId: feature && feature.type !== "sketch" ? feature.id : null,
      sketchId,
      entityId: this.selectedSketchEntityId,
      hoverFeatureId: this.hoverFeatureId,
    });
  }

  private refreshChrome(): void {
    const doc = this.store.doc;
    const nameEl = this.root.querySelector("#doc-name");
    if (nameEl) nameEl.textContent = `${doc.name}${this.store.dirty ? " *" : ""}`;

    const tabs = this.root.querySelector("#workspace-tabs");
    if (tabs) {
      tabs.innerHTML =
        this.mode === "sketch"
          ? `<span class="tab">Design</span><span class="tab active">Sketch</span>`
          : `<span class="tab active">Design</span>`;
    }

    const tools = this.root.querySelector("#toolbar-tools")!;
    tools.innerHTML = groupsForMode(this.mode)
      .map((group) => {
        const buttons = group.commands
          .map((command) => {
            const active = command.tool && command.tool === this.sketchTool ? "active" : "";
            const primary = command.primary ? "primary" : "";
            const attrs = command.tool
              ? `data-tool="${command.tool}"`
              : `data-action="${command.action}"`;
            return `<button class="cmd ${active} ${primary}" ${attrs} title="${commandTitle(command)}">
              ${commandIcon(command)}
              <span>${command.label}</span>
            </button>`;
          })
          .join("");
        return `<div class="tool-group" data-group="${group.id}">
          <div class="tool-row">${buttons}</div>
          <span class="group-label">${group.label}</span>
        </div>`;
      })
      .join("");

    const undoBtn = this.root.querySelector('[data-action="undo"]') as HTMLButtonElement | null;
    const redoBtn = this.root.querySelector('[data-action="redo"]') as HTMLButtonElement | null;
    const deleteBtn = this.root.querySelector('[data-action="delete-selected"]') as HTMLButtonElement | null;
    if (undoBtn) undoBtn.disabled = !this.store.canUndo();
    if (redoBtn) redoBtn.disabled = !this.store.canRedo();
    if (deleteBtn) deleteBtn.disabled = !this.selectedFeatureId;

    const banner = this.root.querySelector("#mode-banner")!;
    if (this.mode === "sketch") {
      const sketch = this.activeSketch();
      banner.classList.remove("hidden");
      banner.textContent = `${sketch?.name ?? "Sketch"} on ${sketch?.plane ?? ""} · ${this.sketchTool} · grid ${GRID} mm · Enter to finish`;
    } else {
      banner.classList.add("hidden");
    }

    const selection = this.root.querySelector("#selection-text");
    if (selection) selection.textContent = this.selectionLabel();

    this.renderBrowser();
    this.renderTimeline();
    this.renderInspector();
    this.syncSelectionHighlight();
  }

  private selectionLabel(): string {
    if (this.selectedSketchEntityId && this.activeSketch()) {
      const entity = this.activeSketch()?.entities.find((item) => item.id === this.selectedSketchEntityId);
      return entity ? `Selected ${entity.type}` : "No selection";
    }
    const feature = this.store.doc.features.find((item) => item.id === this.selectedFeatureId);
    return feature ? `Selected ${feature.name}` : "No selection";
  }

  private renderBrowser(): void {
    const doc = this.store.doc;
    const tree = this.root.querySelector("#browser-tree")!;
    const sketches = doc.sketches
      .map((sketch) => {
        const feature = doc.features.find((item) => item.type === "sketch" && item.sketchId === sketch.id);
        const selected = feature?.id === this.selectedFeatureId ? "selected" : "";
        return `<button class="tree-item ${selected}" data-select="${feature?.id ?? ""}">
          <span class="tree-icon">${ICONS.sketch}</span>
          <span class="tree-label">${sketch.name}</span>
          <small>${sketch.plane}</small>
        </button>`;
      })
      .join("");
    const bodies = this.bodies
      .map((body) => {
        const feature = doc.features.find((item) => item.id === body.featureId);
        const selected = feature?.id === this.selectedFeatureId ? "selected" : "";
        const icon = body.kind === "mesh" ? ICONS.mesh : ICONS.body;
        const suffix = body.kind === "mesh" ? "mesh" : "solid";
        return `<button class="tree-item ${selected}" data-select="${feature?.id ?? ""}">
          <span class="tree-icon">${icon}</span>
          <span class="tree-label">${body.name}</span>
          <small>${suffix}</small>
        </button>`;
      })
      .join("") || `<div class="tree-empty">No bodies yet</div>`;

    tree.innerHTML = `
      <div class="tree-root">
        <span class="tree-icon">${ICONS.body}</span>
        <strong>${doc.name}</strong>
      </div>
      ${this.browserSection(
        "origin",
        "Origin",
        ICONS.origin,
        `
          <div class="tree-item static"><span class="tree-icon">${ICONS.plane}</span><span class="tree-label">XY Plane</span></div>
          <div class="tree-item static"><span class="tree-icon">${ICONS.plane}</span><span class="tree-label">XZ Plane</span></div>
          <div class="tree-item static"><span class="tree-icon">${ICONS.plane}</span><span class="tree-label">YZ Plane</span></div>
        `,
      )}
      ${this.browserSection("sketches", "Sketches", ICONS.sketch, sketches || `<div class="tree-empty">None</div>`)}
      ${this.browserSection("bodies", "Bodies", ICONS.body, bodies)}
    `;
  }

  private browserSection(id: string, title: string, icon: string, body: string): string {
    const collapsed = this.collapsedBrowser.has(id);
    return `
      <div class="tree-section ${collapsed ? "collapsed" : ""}">
        <button class="tree-folder" data-toggle="${id}">
          <span class="chevron">${ICONS.chevron}</span>
          <span class="tree-icon">${icon}</span>
          <span>${title}</span>
        </button>
        <div class="tree-children">${body}</div>
      </div>
    `;
  }

  private renderTimeline(): void {
    const track = this.root.querySelector("#timeline-track")!;
    const count = this.root.querySelector("#timeline-count");
    const features = this.store.doc.features;
    if (count) count.textContent = features.length ? `${features.length} features` : "";
    const items = features
      .map((feature, index) => {
        const icon =
          feature.type === "sketch"
            ? ICONS.sketch
            : feature.type === "extrude"
              ? ICONS.extrude
              : feature.type === "revolve"
                ? ICONS.revolve
                : feature.type === "box"
                  ? ICONS.box
                  : feature.type === "cylinder"
                    ? ICONS.cylinder
                    : feature.type === "sphere"
                      ? ICONS.sphere
                      : ICONS.mesh;
        return `<button class="timeline-item ${feature.id === this.selectedFeatureId ? "selected" : ""}" data-select="${feature.id}" title="${feature.name} · ${featureLabel(feature)}">
          <span class="timeline-icon">${icon}</span>
          <span class="timeline-name">${feature.name}</span>
          <small>${index + 1}</small>
        </button>`;
      })
      .join("");
    track.innerHTML = items
      ? `${items}<span class="timeline-end" title="End of timeline"></span>`
      : `<div class="tree-empty">Feature history is empty. Create a sketch to begin.</div>`;
  }

  private renderInspector(): void {
    const body = this.root.querySelector("#inspector-body")!;
    const feature = this.store.doc.features.find((item) => item.id === this.selectedFeatureId);
    if (!feature) {
      body.innerHTML = `<p class="muted">Select a timeline feature to inspect it. Click a sketch in the browser to edit it.</p>
        <p class="muted">Orbit: left or right drag. Pan: middle drag. Zoom: wheel.</p>`;
      return;
    }
    const rows =
      feature.type === "mesh"
        ? [
            ["type", "mesh"],
            ["name", feature.name],
            ["source", feature.sourceName],
            ["triangles", String(feature.indices.length / 3)],
            ["vertices", String(feature.positions.length / 3)],
          ]
            .map(([key, value]) => `<div class="prop"><span>${key}</span><strong>${value}</strong></div>`)
            .join("")
        : Object.entries(feature)
            .filter(([key]) => key !== "id")
            .map(([key, value]) => `<div class="prop"><span>${key}</span><strong>${typeof value === "object" ? JSON.stringify(value) : String(value)}</strong></div>`)
            .join("");
    body.innerHTML = `${rows}<button class="btn danger" data-action="delete-selected">Delete feature</button>`;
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
