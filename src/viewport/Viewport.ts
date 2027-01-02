import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { CadDocument, EdgeRef, FaceRef, PlaneId, Sketch, Vec2, Vec3 } from "../document/types";
import type { BodyMesh } from "../kernel/protocol";
import { edgeRefFromTopology, faceRefFromTopology, sameEdgeRef, sameFaceRef } from "../kernel/topology";
import { rectangleCorners } from "../sketch/geom";
import { PLANES, planeToWorld } from "../sketch/planes";

export type ViewName = "iso" | "front" | "back" | "left" | "right" | "top" | "bottom";

export interface ViewportPointer {
  ndc: THREE.Vector2;
  world: Vec3 | null;
  sketch: Vec2 | null;
  button: number;
  buttons: number;
  shift: boolean;
  alt: boolean;
  clientX: number;
  clientY: number;
}

export type SelectionMode = "none" | "edge" | "face" | "body";

export interface ViewportPick {
  bodyId: string;
  kind: "edge" | "face" | "body";
  edge?: EdgeRef;
  face?: FaceRef;
  edgeIndex?: number;
  faceIndex?: number;
}

export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly canvas: HTMLCanvasElement;

  private readonly bodiesGroup = new THREE.Group();
  private readonly sketchGroup = new THREE.Group();
  private readonly previewGroup = new THREE.Group();
  private readonly highlightGroup = new THREE.Group();
  private readonly helperGroup = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private sketchPlane: THREE.Plane | null = null;
  private animation = 0;
  private resizeObserver: ResizeObserver;
  private bodies: BodyMesh[] = [];
  private selectionMode: SelectionMode = "none";
  private selectedEdges: { bodyId: string; edge: EdgeRef }[] = [];
  private selectedFaces: { bodyId: string; face: FaceRef }[] = [];
  private selectedBodies: string[] = [];
  private pointerDown: { x: number; y: number } | null = null;

  onPointerDown?: (event: ViewportPointer) => void;
  onPointerMove?: (event: ViewportPointer) => void;
  onPointerUp?: (event: ViewportPointer) => void;
  onPick?: (pick: ViewportPick) => void;

  private readonly container: HTMLElement;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene.background = new THREE.Color(0x1b2128);
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(140, -160, 110);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.canvas = this.renderer.domElement;
    this.canvas.className = "viewport-canvas";
    container.appendChild(this.canvas);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    };

    const hemi = new THREE.HemisphereLight(0xf2f5f8, 0x2a333c, 1.05);
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(80, -60, 140);
    const fill = new THREE.DirectionalLight(0x9ec4ff, 0.35);
    fill.position.set(-90, 70, 40);
    this.scene.add(
      hemi,
      key,
      fill,
      this.helperGroup,
      this.bodiesGroup,
      this.sketchGroup,
      this.previewGroup,
      this.highlightGroup,
    );

    this.buildHelpers();
    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.tick();
  }

  setOrbitEnabled(enabled: boolean): void {
    this.controls.enabled = enabled;
  }

  setLeftButtonOrbit(enabled: boolean): void {
    this.controls.mouseButtons.LEFT = enabled ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    this.controls.enableRotate = true;
  }

  setSelectionMode(mode: SelectionMode): void {
    this.selectionMode = mode;
    if (mode === "none") {
      this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      this.controls.enableRotate = true;
    } else {
      this.controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
      this.controls.enableRotate = true;
    }
  }

  setSelectionHighlights(options: {
    edges?: { bodyId: string; edge: EdgeRef }[];
    faces?: { bodyId: string; face: FaceRef }[];
    bodies?: string[];
  }): void {
    this.selectedEdges = options.edges ?? [];
    this.selectedFaces = options.faces ?? [];
    this.selectedBodies = options.bodies ?? [];
    this.rebuildHighlights();
  }

  setBodies(bodies: BodyMesh[]): void {
    this.bodies = bodies;
    this.clearGroup(this.bodiesGroup);
    for (const body of bodies) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(body.positions, 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(body.normals, 3));
      geometry.setIndex(new THREE.BufferAttribute(body.indices, 1));
      const selected = this.selectedBodies.includes(body.id);
      const material = new THREE.MeshStandardMaterial({
        color: selected ? 0x8fd4f5 : 0xc5ced6,
        metalness: 0.18,
        roughness: 0.42,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = body.id;
      mesh.userData.bodyId = body.id;
      mesh.userData.faceGroups = body.faceGroups;

      const edgeGeom = new THREE.BufferGeometry();
      edgeGeom.setAttribute("position", new THREE.BufferAttribute(body.edges, 3));
      const edges = new THREE.LineSegments(
        edgeGeom,
        new THREE.LineBasicMaterial({ color: 0x1a1f24 }),
      );
      edges.userData.bodyId = body.id;
      edges.userData.edgeGroups = body.edgeGroups;
      const group = new THREE.Group();
      group.add(mesh, edges);
      this.bodiesGroup.add(group);
    }
    this.rebuildHighlights();
  }

  setDocumentSketches(doc: CadDocument, activeSketchId: string | null): void {
    this.clearGroup(this.sketchGroup);
    for (const sketch of doc.sketches) {
      if (!sketch.visible && sketch.id !== activeSketchId) continue;
      this.sketchGroup.add(this.buildSketchObject(sketch, sketch.id === activeSketchId));
    }
  }

  setPreview(points: Vec3[], closed = false): void {
    this.clearGroup(this.previewGroup);
    if (points.length < 2) return;
    const positions = points.flatMap((p) => [p.x, p.y, p.z]);
    if (closed) {
      positions.push(points[0].x, points[0].y, points[0].z);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    const line = new THREE.Line(
      geometry,
      new THREE.LineBasicMaterial({ color: 0x4cc3ff }),
    );
    this.previewGroup.add(line);
  }

  setPreviewCircle(plane: PlaneId, center: Vec2, radius: number): void {
    this.clearGroup(this.previewGroup);
    const pts: number[] = [];
    const segments = 64;
    for (let i = 0; i <= segments; i += 1) {
      const a = (i / segments) * Math.PI * 2;
      const w = planeToWorld(plane, {
        x: center.x + Math.cos(a) * radius,
        y: center.y + Math.sin(a) * radius,
      });
      pts.push(w.x, w.y, w.z);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    this.previewGroup.add(
      new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0x4cc3ff })),
    );
  }

  clearPreview(): void {
    this.clearGroup(this.previewGroup);
  }

  enterSketch(plane: PlaneId): void {
    const basis = PLANES[plane];
    this.sketchPlane = new THREE.Plane(
      new THREE.Vector3(basis.normal.x, basis.normal.y, basis.normal.z),
      0,
    );
    this.lookAtPlane(plane);
  }

  exitSketch(): void {
    this.sketchPlane = null;
    this.clearPreview();
  }

  setView(view: ViewName): void {
    const target = this.controls.target.clone();
    const distance = this.camera.position.distanceTo(target) || 180;
    const up = new THREE.Vector3(0, 0, 1);
    const positions: Record<ViewName, THREE.Vector3> = {
      iso: new THREE.Vector3(1, -1.15, 0.85),
      front: new THREE.Vector3(0, -1, 0),
      back: new THREE.Vector3(0, 1, 0),
      left: new THREE.Vector3(-1, 0, 0),
      right: new THREE.Vector3(1, 0, 0),
      top: new THREE.Vector3(0, 0, 1),
      bottom: new THREE.Vector3(0, 0, -1),
    };
    if (view === "top") up.set(0, 1, 0);
    if (view === "bottom") up.set(0, -1, 0);
    this.camera.up.copy(up);
    this.camera.position.copy(target).add(positions[view].normalize().multiplyScalar(distance));
    this.camera.lookAt(target);
    this.controls.update();
  }

  fit(): void {
    const box = new THREE.Box3();
    box.expandByObject(this.bodiesGroup);
    box.expandByObject(this.sketchGroup);
    if (box.isEmpty()) {
      box.setFromCenterAndSize(new THREE.Vector3(0, 0, 0), new THREE.Vector3(80, 80, 80));
    }
    const size = box.getSize(new THREE.Vector3()).length();
    const center = box.getCenter(new THREE.Vector3());
    this.controls.target.copy(center);
    const dir = this.camera.position.clone().sub(center).normalize();
    this.camera.position.copy(center).add(dir.multiplyScalar(Math.max(size * 1.4, 80)));
    this.controls.update();
  }

  pick(event: PointerEvent): ViewportPointer {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    let world: Vec3 | null = null;
    let sketch: Vec2 | null = null;
    if (this.sketchPlane) {
      const hit = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(this.sketchPlane, hit)) {
        world = { x: hit.x, y: hit.y, z: hit.z };
      }
    }
    return {
      ndc,
      world,
      sketch,
      button: event.button,
      buttons: event.buttons,
      shift: event.shiftKey,
      alt: event.altKey,
      clientX: event.clientX,
      clientY: event.clientY,
    };
  }

  pickTopology(event: ViewportPointer): ViewportPick | null {
    this.raycaster.setFromCamera(event.ndc, this.camera);
    this.raycaster.params.Line = { threshold: this.worldTolerance(8) };

    if (this.selectionMode === "edge") {
      const meshes: THREE.Object3D[] = [];
      const lines: THREE.Object3D[] = [];
      this.bodiesGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) meshes.push(obj);
        if ((obj as THREE.LineSegments).isLineSegments) lines.push(obj);
      });
      const faceHit = this.raycaster.intersectObjects(meshes, false)[0];
      const hits = this.raycaster.intersectObjects(lines, false);
      const ranked = faceHit
        ? [...hits].sort((a, b) => a.point.distanceTo(faceHit.point) - b.point.distanceTo(faceHit.point))
        : hits;
      const hit = ranked[0];
      if (!hit || hit.index === undefined) return null;
      const bodyId = hit.object.userData.bodyId as string;
      const body = this.bodies.find((item) => item.id === bodyId);
      if (!body) return null;
      const pointIndex = hit.index;
      const group = body.edgeGroups.find(
        (item) => pointIndex >= item.start && pointIndex < item.start + item.count,
      );
      if (!group || group.edgeIndex < 0) return null;
      const edge = body.topology.edges[group.edgeIndex];
      if (!edge) return null;
      return {
        bodyId,
        kind: "edge",
        edgeIndex: group.edgeIndex,
        edge: edgeRefFromTopology(edge),
      };
    }

    const meshes: THREE.Object3D[] = [];
    this.bodiesGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) meshes.push(obj);
    });
    const hits = this.raycaster.intersectObjects(meshes, false);
    const hit = hits[0];
    if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) return null;
    const bodyId = hit.object.userData.bodyId as string;
    const body = this.bodies.find((item) => item.id === bodyId);
    if (!body) return null;
    if (this.selectionMode === "body" || this.selectionMode === "none") {
      return { bodyId, kind: "body" };
    }
    const offset = hit.faceIndex * 3;
    const group = body.faceGroups.find(
      (item) => offset >= item.start && offset < item.start + item.count,
    );
    if (!group || group.faceIndex < 0) return { bodyId, kind: "body" };
    const face = body.topology.faces[group.faceIndex];
    if (!face) return { bodyId, kind: "body" };
    return {
      bodyId,
      kind: "face",
      faceIndex: group.faceIndex,
      face: faceRefFromTopology(face),
    };
  }

  worldTolerance(pixels = 8): number {
    const distance = this.camera.position.distanceTo(this.controls.target);
    return (distance * pixels) / Math.max(this.container.clientHeight, 1);
  }

  worldToClient(point: Vec3): { x: number; y: number } {
    const projected = new THREE.Vector3(point.x, point.y, point.z).project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: rect.left + ((projected.x + 1) / 2) * rect.width,
      y: rect.top + ((-projected.y + 1) / 2) * rect.height,
    };
  }

  dispose(): void {
    cancelAnimationFrame(this.animation);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
  }

  private lookAtPlane(plane: PlaneId): void {
    const basis = PLANES[plane];
    const normal = new THREE.Vector3(basis.normal.x, basis.normal.y, basis.normal.z);
    const up = new THREE.Vector3(basis.v.x, basis.v.y, basis.v.z);
    this.controls.target.set(0, 0, 0);
    this.camera.up.copy(up);
    this.camera.position.copy(normal.multiplyScalar(180));
    this.camera.lookAt(0, 0, 0);
    this.controls.update();
  }

  private buildHelpers(): void {
    const grid = new THREE.GridHelper(400, 40, 0x4d5b68, 0x2c3640);
    grid.rotation.x = Math.PI / 2;
    this.helperGroup.add(grid);

    const axes = new THREE.AxesHelper(40);
    this.helperGroup.add(axes);

    const origin = new THREE.Mesh(
      new THREE.SphereGeometry(1.4, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0xf0c14a }),
    );
    this.helperGroup.add(origin);
  }

  private buildSketchObject(sketch: Sketch, active: boolean): THREE.Object3D {
    const group = new THREE.Group();
    const color = active ? 0x6fe3a1 : 0xd7b15a;
    const material = new THREE.LineBasicMaterial({ color });

    const addPolyline = (pts: Vec3[], close = false) => {
      const arr = pts.flatMap((p) => [p.x, p.y, p.z]);
      if (close && pts.length) arr.push(pts[0].x, pts[0].y, pts[0].z);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
      group.add(new THREE.Line(geometry, material));
    };

    for (const entity of sketch.entities) {
      if (entity.type === "line") {
        addPolyline([planeToWorld(sketch.plane, entity.a), planeToWorld(sketch.plane, entity.b)]);
      } else if (entity.type === "rectangle") {
        addPolyline(
          rectangleCorners(entity).map((p) => planeToWorld(sketch.plane, p)),
          true,
        );
      } else {
        const pts: Vec3[] = [];
        for (let i = 0; i <= 64; i += 1) {
          const a = (i / 64) * Math.PI * 2;
          pts.push(
            planeToWorld(sketch.plane, {
              x: entity.center.x + Math.cos(a) * entity.radius,
              y: entity.center.y + Math.sin(a) * entity.radius,
            }),
          );
        }
        addPolyline(pts);
      }
    }

    for (const dim of sketch.dimensions) {
      const entity = sketch.entities.find((item) => item.id === dim.entityId);
      if (!entity) continue;
      const label = this.makeLabel(`${dim.value.toFixed(1)} mm`);
      let anchor: Vec2 = { x: 0, y: 0 };
      if (entity.type === "line") {
        anchor = { x: (entity.a.x + entity.b.x) / 2, y: (entity.a.y + entity.b.y) / 2 + 4 };
      } else if (entity.type === "circle") {
        anchor = { x: entity.center.x + entity.radius + 4, y: entity.center.y };
      } else {
        anchor = { x: entity.origin.x + entity.width / 2, y: entity.origin.y + entity.height + 4 };
      }
      const world = planeToWorld(sketch.plane, anchor);
      label.position.set(world.x, world.y, world.z);
      group.add(label);
    }

    return group;
  }

  private makeLabel(text: string): THREE.Sprite {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "rgba(18, 24, 30, 0.82)";
    ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = "#f4f7fa";
    ctx.font = "28px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 128, 32);
    const texture = new THREE.CanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({ map: texture, depthTest: false });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(18, 4.5, 1);
    return sprite;
  }

  private rebuildHighlights(): void {
    this.clearGroup(this.highlightGroup);
    for (const body of this.bodies) {
      const selectedEdges = this.selectedEdges.filter((item) => item.bodyId === body.id);
      if (selectedEdges.length) {
        const positions: number[] = [];
        for (const selected of selectedEdges) {
          const topo = body.topology.edges.find((edge) => sameEdgeRef(edge, selected.edge));
          if (!topo) continue;
          const group = body.edgeGroups.find((item) => item.edgeIndex === topo.index);
          if (!group) continue;
          for (let i = 0; i < group.count; i += 1) {
            const offset = (group.start + i) * 3;
            positions.push(body.edges[offset], body.edges[offset + 1], body.edges[offset + 2]);
          }
        }
        if (positions.length >= 6) {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
          this.highlightGroup.add(
            new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0x4cc3ff, linewidth: 2 })),
          );
        }
      }

      const selectedFaces = this.selectedFaces.filter((item) => item.bodyId === body.id);
      if (selectedFaces.length) {
        const indices: number[] = [];
        for (const selected of selectedFaces) {
          const topo = body.topology.faces.find((face) => sameFaceRef(face, selected.face));
          if (!topo) continue;
          const group = body.faceGroups.find((item) => item.faceIndex === topo.index);
          if (!group) continue;
          for (let i = 0; i < group.count; i += 1) {
            indices.push(body.indices[group.start + i]);
          }
        }
        if (indices.length) {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute("position", new THREE.BufferAttribute(body.positions, 3));
          geometry.setIndex(indices);
          this.highlightGroup.add(
            new THREE.Mesh(
              geometry,
              new THREE.MeshBasicMaterial({
                color: 0xf0c14a,
                transparent: true,
                opacity: 0.45,
                side: THREE.DoubleSide,
                depthTest: true,
              }),
            ),
          );
        }
      }
    }
  }

  private bindEvents(): void {
    this.canvas.addEventListener("pointerdown", (event) => {
      this.pointerDown = { x: event.clientX, y: event.clientY };
      this.onPointerDown?.(this.pick(event));
    });
    this.canvas.addEventListener("pointermove", (event) => {
      this.onPointerMove?.(this.pick(event));
    });
    this.canvas.addEventListener("pointerup", (event) => {
      const pointer = this.pick(event);
      this.onPointerUp?.(pointer);
      const start = this.pointerDown;
      this.pointerDown = null;
      if (!start || this.selectionMode === "none" || event.button !== 0) return;
      const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      if (moved > 4) return;
      const hit = this.pickTopology(pointer);
      if (hit) this.onPick?.(hit);
    });
    this.canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  }

  private resize(): void {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private tick = (): void => {
    this.animation = requestAnimationFrame(this.tick);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  private clearGroup(group: THREE.Group): void {
    while (group.children.length) {
      const child = group.children[0];
      group.remove(child);
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material?.dispose();
      });
    }
  }
}
