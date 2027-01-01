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
  ExtrudeDirection,
  PlaneId,
  Sketch,
  SketchEntity,
  SketchTool,
  Vec2,
  Vec3,
  WorkspaceMode,
} from "../document/types";
import { featureLabel } from "../features/registry";
import { downloadBlob, safeFilename } from "../io/download";
import { parseStl, writeAsciiStl, writeBinaryStl } from "../io/stl";
import { KernelClient } from "../kernel/client";
import type { BodyMesh } from "../kernel/protocol";
import { dist, hitEntity, type ClosedProfile } from "../sketch/geom";
import { defaultRevolveAxis, planeToWorld, PLANES, worldToPlane } from "../sketch/planes";
import { extractProfiles, profileAnchor } from "../sketch/profiles";
import { snapPoint } from "../sketch/snap";
import { Viewport, type ViewportPointer } from "../viewport/Viewport";
import { openFormDialog, toast } from "./dialogs";

const GRID = 5;
const DRAG_THRESHOLD_PX = 4;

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
  private selectedPlane: PlaneId | null = null;
  private browserHoveredPlane: PlaneId | null = null;
  private rectangleGesture: {
    startClientX: number;
    startClientY: number;
    fromExistingDraft: boolean;
  } | null = null;
  private modelClick: {
    startClientX: number;
    startClientY: number;
    plane: PlaneId | null;
  } | null = null;
  private extrudeSketchId: string | null = null;
  private extrudeProfiles: ClosedProfile[] = [];
  private extrudeProfileIndex: number | null = null;
  private extrudeHoverIndex: number | null = null;
  private extrudeDistance = 10;
  private extrudeDirection: ExtrudeDirection = "normal";
  private extrudeDrag: {
    origin: Vec3;
    startAxis: number;
    startDistance: number;
  } | null = null;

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
      mode: () => this.mode,
      sketchTool: () => this.sketchTool,
      selectedPlane: () => this.selectedPlane,
      highlightedPlane: () => this.viewport.highlightedPlane(),
      planeHighlightColor: (plane: PlaneId) => this.viewport.planeHighlightColor(plane),
      activeSketch: () => this.activeSketch(),
      sketches: () => this.store.doc.sketches,
      planePointToClient: (u: number, v: number, plane?: PlaneId) => {
        const sketch = this.activeSketch() ?? this.extrudeSketch();
        const planeId = plane ?? sketch?.plane;
        if (!planeId) return null;
        return this.viewport.worldToClient(planeToWorld(planeId, { x: u, y: v }));
      },
      extrude: () => ({
        sketchId: this.extrudeSketchId,
        profileIndex: this.extrudeProfileIndex,
        profileCount: this.extrudeProfiles.length,
        distance: this.extrudeDistance,
        direction: this.extrudeDirection,
      }),
      extrudeProfileToClient: (index = 0, offset = 0) => {
        const sketch = this.extrudeSketch();
        const profile = this.extrudeProfiles[index];
        if (!sketch || !profile) return null;
        return this.viewport.profileClientPoint(sketch.plane, profile, offset);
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
          <form class="command-panel hidden" id="extrude-panel">
            <h2>Extrude</h2>
            <p class="muted" id="extrude-profile-label">Select a sketch profile face</p>
            <label class="field">
              <span>Distance (mm)</span>
              <input id="extrude-distance" name="distance" type="number" step="0.1" value="10" />
            </label>
            <label class="field">
              <span>Direction</span>
              <select id="extrude-direction" name="direction">
                <option value="normal">Normal</option>
                <option value="reverse">Reverse</option>
                <option value="symmetric">Symmetric</option>
              </select>
            </label>
            <div class="modal-actions">
              <button type="button" class="btn ghost" data-action="cancel-extrude">Cancel</button>
              <button type="submit" class="btn primary">OK</button>
            </div>
          </form>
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
        <input id="file-stl" type="file" accept=".stl,model/stl,application/sla" hidden />
      </div>
    `;
  }

  private bindChrome(): void {
    this.root.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement).closest("[data-action], [data-view], [data-tool], [data-select], [data-plane]") as HTMLElement | null;
      if (!target) return;
      if (target.dataset.action) void this.handleAction(target.dataset.action);
      if (target.dataset.view) this.viewport.setView(target.dataset.view as never);
      if (target.dataset.tool) this.setSketchTool(target.dataset.tool as SketchTool);
      if (target.dataset.select) this.selectFeature(target.dataset.select);
      if (target.dataset.plane && this.mode === "model") this.startSketchOnPlane(target.dataset.plane as PlaneId);
    });

    const browser = this.root.querySelector(".browser")!;
    browser.addEventListener("pointerover", (event) => {
      const item = (event.target as HTMLElement).closest("[data-plane]") as HTMLElement | null;
      if (!item?.dataset.plane) return;
      this.setBrowserHoveredPlane(item.dataset.plane as PlaneId);
    });
    browser.addEventListener("pointerout", (event) => {
      const pointer = event as PointerEvent;
      const item = (pointer.target as HTMLElement).closest("[data-plane]") as HTMLElement | null;
      if (!item) return;
      const next = pointer.relatedTarget as Node | null;
      if (next && item.contains(next)) return;
      this.setBrowserHoveredPlane(null);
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
        if (this.mode === "extrude") this.exitExtrude();
        else this.cancelDraft();
      } else if (event.key === "Enter" && this.mode === "sketch") {
        this.finishSketch();
      } else if (event.key === "Enter" && this.mode === "extrude") {
        event.preventDefault();
        this.commitExtrude();
      }
    });

    const extrudePanel = this.root.querySelector("#extrude-panel") as HTMLFormElement;
    extrudePanel.addEventListener("submit", (event) => {
      event.preventDefault();
      this.commitExtrude();
    });
    extrudePanel.addEventListener("input", () => this.readExtrudePanel());
    extrudePanel.addEventListener("change", () => this.readExtrudePanel());

    const fileInput = this.root.querySelector("#file-open") as HTMLInputElement;
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file) return;
      try {
        const doc = await readDocumentFile(file);
        this.exitExtrude();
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

  private async handleAction(action: string): Promise<void> {
    switch (action) {
      case "new":
        this.exitExtrude();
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
        this.createExtrude();
        break;
      case "cancel-extrude":
        this.exitExtrude();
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
    if (this.selectedPlane) {
      this.startSketchOnPlane(this.selectedPlane);
      return;
    }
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
    this.startSketchOnPlane(result.plane as PlaneId);
  }

  private startSketchOnPlane(plane: PlaneId): void {
    if (this.mode === "sketch") this.finishSketch();
    this.selectedPlane = plane;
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
    this.selectedPlane = sketch.plane;
    this.viewport.setSelectedPlane(sketch.plane);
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
    this.rectangleGesture = null;
    this.viewport.exitSketch();
    this.viewport.setLeftButtonOrbit(true);
    this.selectedPlane = null;
    this.viewport.setSelectedPlane(null);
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
    this.rectangleGesture = null;
    this.viewport.clearPreview();
    this.refreshChrome();
  }

  private cancelDraft(): void {
    this.draftPoints = [];
    this.lineChainStart = null;
    this.rectangleGesture = null;
    this.viewport.clearPreview();
  }

  private setBrowserHoveredPlane(plane: PlaneId | null): void {
    this.browserHoveredPlane = plane;
    this.viewport.setBrowserHoveredPlane(plane);
    for (const item of this.root.querySelectorAll<HTMLElement>("[data-plane]")) {
      item.classList.toggle("hovered", item.dataset.plane === plane);
    }
  }

  private onPointerMove(pointer: ViewportPointer): void {
    if (this.mode === "model") {
      this.viewport.setViewportHoveredPlane(pointer.originPlane);
    }
    if (this.mode === "extrude") {
      this.extrudeHoverIndex = pointer.extrudeProfile;
      if (this.extrudeDrag) {
        const sketch = this.extrudeSketch();
        if (sketch) {
          const normal = PLANES[sketch.plane].normal;
          const axis = this.viewport.axisParameter(this.extrudeDrag.origin, normal);
          if (axis !== null) {
            this.applyExtrudeDragDistance(this.extrudeDrag.startDistance + (axis - this.extrudeDrag.startAxis));
            return;
          }
        }
      }
      this.syncExtrudePreview();
      return;
    }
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
    if (pointer.button !== 0) return;
    if (this.mode === "model") {
      this.modelClick = {
        startClientX: pointer.clientX,
        startClientY: pointer.clientY,
        plane: pointer.originPlane,
      };
      return;
    }
    if (this.mode === "extrude") {
      const sketch = this.extrudeSketch();
      if (!sketch) return;
      if (pointer.extrudeProfile !== null) {
        this.extrudeProfileIndex = pointer.extrudeProfile;
        const profile = this.extrudeProfiles[pointer.extrudeProfile];
        const origin = planeToWorld(sketch.plane, profileAnchor(profile));
        const startAxis = this.viewport.axisParameter(origin, PLANES[sketch.plane].normal) ?? 0;
        this.extrudeDrag = {
          origin,
          startAxis,
          startDistance: this.signedExtrudeDistance(),
        };
        this.syncExtrudePreview();
      }
      return;
    }
    if (this.mode !== "sketch") return;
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
      this.rectangleGesture = {
        startClientX: pointer.clientX,
        startClientY: pointer.clientY,
        fromExistingDraft: this.draftPoints.length > 0,
      };
      if (this.draftPoints.length === 0) this.draftPoints = [point];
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
    if (pointer.button !== 0) return;
    if (this.mode === "extrude") {
      this.extrudeDrag = null;
      this.syncExtrudePreview();
      return;
    }
    if (this.mode === "model") {
      const click = this.modelClick;
      this.modelClick = null;
      if (!click?.plane) return;
      const moved = Math.hypot(pointer.clientX - click.startClientX, pointer.clientY - click.startClientY);
      if (moved > DRAG_THRESHOLD_PX) return;
      this.startSketchOnPlane(click.plane);
      return;
    }
    if (this.mode !== "sketch" || this.sketchTool !== "rectangle" || !this.rectangleGesture) return;
    const gesture = this.rectangleGesture;
    this.rectangleGesture = null;
    const point = this.sketchPointFromPointer(pointer);
    const start = this.draftPoints[0];
    if (!point || !start) {
      this.draftPoints = [];
      this.updatePreview();
      return;
    }
    const moved = Math.hypot(pointer.clientX - gesture.startClientX, pointer.clientY - gesture.startClientY);
    if (!gesture.fromExistingDraft && moved <= DRAG_THRESHOLD_PX) {
      this.updatePreview();
      return;
    }
    this.commitRectangle(start, point);
  }

  private commitRectangle(a: Vec2, b: Vec2): void {
    const origin = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) };
    const width = Math.abs(b.x - a.x);
    const height = Math.abs(b.y - a.y);
    if (width > 1e-6 && height > 1e-6) {
      this.addEntity({ id: createId("rc"), type: "rectangle", origin, width, height });
    }
    this.draftPoints = [];
    this.updatePreview();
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

  private createExtrude(): void {
    if (this.mode === "sketch") this.finishSketch();
    if (this.mode === "extrude") this.exitExtrude();
    const sketch = this.latestSketch();
    if (!sketch) {
      toast("Create a sketch with a closed profile first.", "error");
      return;
    }
    const profiles = extractProfiles(sketch);
    if (profiles.length === 0) {
      toast(`${sketch.name} has no closed profile.`, "error");
      return;
    }
    this.mode = "extrude";
    this.extrudeSketchId = sketch.id;
    this.extrudeProfiles = profiles;
    this.extrudeProfileIndex = null;
    this.extrudeHoverIndex = null;
    this.extrudeDistance = 10;
    this.extrudeDirection = "normal";
    this.extrudeDrag = null;
    this.viewport.setLeftButtonOrbit(false);
    this.viewport.enterExtrude(sketch.plane, profiles);
    this.syncExtrudePreview();
    this.refreshChrome();
    this.syncViewport();
    this.syncExtrudePreview();
  }

  private exitExtrude(): void {
    if (this.mode !== "extrude") return;
    this.mode = "model";
    this.extrudeSketchId = null;
    this.extrudeProfiles = [];
    this.extrudeProfileIndex = null;
    this.extrudeHoverIndex = null;
    this.extrudeDrag = null;
    this.viewport.exitExtrude();
    this.viewport.setLeftButtonOrbit(true);
    this.viewport.camera.up.set(0, 0, 1);
    this.refreshChrome();
    this.syncViewport();
  }

  private commitExtrude(): void {
    if (this.mode !== "extrude") return;
    this.readExtrudePanel();
    const sketch = this.extrudeSketch();
    const profile = this.selectedExtrudeProfile();
    if (!sketch || !profile) {
      toast("Select a sketch profile face to extrude.", "error");
      return;
    }
    if (!Number.isFinite(this.extrudeDistance) || this.extrudeDistance === 0) {
      toast("Enter a non-zero extrusion distance.", "error");
      return;
    }
    const distance = this.extrudeDistance;
    const direction = this.extrudeDirection;
    const profileIds = [...profile.sourceIds];
    this.exitExtrude();
    this.store.commit((doc) => {
      const name = nextName(doc.features.map((f) => f.name), "Extrude");
      const id = createId("ft");
      doc.features.push({
        id,
        type: "extrude",
        name,
        sketchId: sketch.id,
        distance,
        direction,
        profileIds,
      });
      this.selectedFeatureId = id;
    });
  }

  private readExtrudePanel(): void {
    if (this.mode !== "extrude") return;
    const distanceInput = this.root.querySelector("#extrude-distance") as HTMLInputElement | null;
    const directionInput = this.root.querySelector("#extrude-direction") as HTMLSelectElement | null;
    if (!distanceInput || !directionInput) return;
    const distance = Number(distanceInput.value);
    if (Number.isFinite(distance)) this.extrudeDistance = distance;
    this.extrudeDirection = directionInput.value as ExtrudeDirection;
    this.syncExtrudePreview();
  }

  private syncExtrudePreview(): void {
    const sketch = this.extrudeSketch();
    if (!sketch || this.mode !== "extrude") return;
    this.viewport.setExtrudeProfiles(this.extrudeProfiles, this.extrudeProfileIndex, this.extrudeHoverIndex);
    this.viewport.setExtrudePreview(
      this.selectedExtrudeProfile(),
      this.extrudeDistance,
      this.extrudeDirection,
    );
    this.writeExtrudePanel();
  }

  private writeExtrudePanel(): void {
    const panel = this.root.querySelector("#extrude-panel");
    const distanceInput = this.root.querySelector("#extrude-distance") as HTMLInputElement | null;
    const directionInput = this.root.querySelector("#extrude-direction") as HTMLSelectElement | null;
    const label = this.root.querySelector("#extrude-profile-label");
    if (!panel || !distanceInput || !directionInput || !label) return;
    panel.classList.toggle("hidden", this.mode !== "extrude");
    if (this.mode !== "extrude") return;
    if (document.activeElement !== distanceInput) {
      distanceInput.value = String(Number(this.extrudeDistance.toFixed(2)));
    }
    if (document.activeElement !== directionInput) {
      directionInput.value = this.extrudeDirection;
    }
    label.textContent =
      this.extrudeProfileIndex === null
        ? "Select a sketch profile face"
        : `Profile ${this.extrudeProfileIndex + 1} selected · drag the face up or down`;
  }

  private applyExtrudeDragDistance(signed: number): void {
    const snapped = Math.round(signed * 10) / 10;
    if (this.extrudeDirection === "symmetric") {
      this.extrudeDistance = Math.abs(snapped);
    } else if (snapped < 0) {
      this.extrudeDirection = "reverse";
      this.extrudeDistance = Math.abs(snapped);
    } else {
      this.extrudeDirection = "normal";
      this.extrudeDistance = snapped;
    }
    this.syncExtrudePreview();
  }

  private extrudeSketch(): Sketch | null {
    return this.store.doc.sketches.find((item) => item.id === this.extrudeSketchId) ?? null;
  }

  private selectedExtrudeProfile(): ClosedProfile | null {
    if (this.extrudeProfileIndex === null) return null;
    return this.extrudeProfiles[this.extrudeProfileIndex] ?? null;
  }

  private signedExtrudeDistance(): number {
    if (this.extrudeDirection === "reverse") return -Math.abs(this.extrudeDistance);
    if (this.extrudeDirection === "symmetric") return Math.abs(this.extrudeDistance);
    return this.extrudeDistance;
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
  }

  private selectFeature(id: string): void {
    this.selectedFeatureId = id;
    const feature = this.store.doc.features.find((item) => item.id === id);
    if (feature?.type === "sketch" && this.mode === "model") {
      this.enterSketch(feature.sketchId);
      return;
    }
    if (this.mode === "extrude") {
      this.refreshChrome();
      return;
    }
    this.refreshChrome();
  }

  private onDocumentChanged(): void {
    autosaveDocument(this.store.doc);
    if (this.mode === "sketch" && this.activeSketchId && !this.activeSketch()) {
      this.exitSketch(false);
    }
    if (this.mode === "extrude" && this.extrudeSketchId && !this.extrudeSketch()) {
      this.exitExtrude();
    }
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
  }

  private refreshChrome(): void {
    const doc = this.store.doc;
    const nameEl = this.root.querySelector("#doc-name");
    if (nameEl) nameEl.textContent = `${doc.name}${this.store.dirty ? " *" : ""}`;

    const tools = this.root.querySelector("#toolbar-tools")!;
    if (this.mode === "extrude") {
      tools.innerHTML = `
        <div class="tool-group">
          <span>Extrude</span>
          <button class="btn primary" data-action="extrude">Extrude</button>
          <button class="btn" data-action="cancel-extrude">Cancel</button>
        </div>
      `;
    } else if (this.mode === "sketch") {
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
          <button class="btn" data-action="import-stl">Import STL</button>
          <button class="btn" data-action="export-stl">Export STL</button>
          <button class="btn" data-action="export-step">Export STEP</button>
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
      banner.textContent = `${sketch?.name ?? "Sketch"} on ${sketch?.plane ?? ""} · grid ${GRID} mm · drag or click two corners · Enter to finish`;
    } else if (this.mode === "extrude") {
      banner.classList.remove("hidden");
      banner.textContent = "Extrude · select a profile face, then drag up or down · Enter to confirm";
    } else if (this.selectedPlane) {
      banner.classList.remove("hidden");
      banner.textContent = `${this.selectedPlane} plane selected · click a plane to start sketching`;
    } else {
      banner.classList.add("hidden");
    }

    this.writeExtrudePanel();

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
        const feature = doc.features.find((item) => item.id === body.featureId);
        const selected = feature?.id === this.selectedFeatureId ? "selected" : "";
        const suffix = body.kind === "mesh" ? " <small>mesh</small>" : "";
        return `<button class="tree-item ${selected}" data-select="${feature?.id ?? ""}">${body.name}${suffix}</button>`;
      })
      .join("") || `<div class="muted">No bodies yet</div>`;
    tree.innerHTML = `
      <div class="tree-section">
        <h3>Origin</h3>
        <button class="tree-item plane-item ${this.browserHoveredPlane === "XY" ? "hovered" : ""} ${this.selectedPlane === "XY" ? "selected" : ""}" data-plane="XY">XY Plane</button>
        <button class="tree-item plane-item ${this.browserHoveredPlane === "XZ" ? "hovered" : ""} ${this.selectedPlane === "XZ" ? "selected" : ""}" data-plane="XZ">XZ Plane</button>
        <button class="tree-item plane-item ${this.browserHoveredPlane === "YZ" ? "hovered" : ""} ${this.selectedPlane === "YZ" ? "selected" : ""}" data-plane="YZ">YZ Plane</button>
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
    const feature = this.store.doc.features.find((item) => item.id === this.selectedFeatureId);
    if (!feature) {
      body.innerHTML = `<p class="muted">Select a timeline feature to inspect it. Click a sketch in the browser to edit it.</p>
        <p class="muted">Click an origin plane in the viewport to start a sketch. Orbit: left or right drag. Pan: middle drag. Zoom: wheel.</p>`;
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
