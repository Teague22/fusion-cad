import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { CadDocument, ExtrudeDirection, PlaneId, Sketch, Vec2, Vec3 } from "../document/types";
import type { BodyMesh } from "../kernel/protocol";
import { rectangleCorners, type ClosedProfile } from "../sketch/geom";
import { PLANES, planeToWorld } from "../sketch/planes";
import { profileAnchor } from "../sketch/profiles";

export type ViewName = "iso" | "front" | "back" | "left" | "right" | "top" | "bottom";

export interface ViewportPointer {
  ndc: THREE.Vector2;
  world: Vec3 | null;
  sketch: Vec2 | null;
  originPlane: PlaneId | null;
  extrudeProfile: number | null;
  button: number;
  buttons: number;
  shift: boolean;
  alt: boolean;
  clientX: number;
  clientY: number;
  pointerId: number;
}

type PlaneVisual = {
  fill: THREE.Mesh;
  border: THREE.LineLoop;
  fillMaterial: THREE.MeshBasicMaterial;
  borderMaterial: THREE.LineBasicMaterial;
};

export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly canvas: HTMLCanvasElement;

  private readonly bodiesGroup = new THREE.Group();
  private readonly sketchGroup = new THREE.Group();
  private readonly previewGroup = new THREE.Group();
  private readonly helperGroup = new THREE.Group();
  private readonly originPlanesGroup = new THREE.Group();
  private readonly extrudeGroup = new THREE.Group();
  private readonly originPlanes = new Map<PlaneId, PlaneVisual>();
  private extrudeActive = false;
  private extrudePlane: PlaneId | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private sketchPlane: THREE.Plane | null = null;
  private originPlanesVisible = true;
  private viewportHoveredPlane: PlaneId | null = null;
  private browserHoveredPlane: PlaneId | null = null;
  private selectedPlane: PlaneId | null = null;
  private animation = 0;
  private resizeObserver: ResizeObserver;

  onPointerDown?: (event: ViewportPointer) => void;
  onPointerMove?: (event: ViewportPointer) => void;
  onPointerUp?: (event: ViewportPointer) => void;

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
      this.originPlanesGroup,
      this.bodiesGroup,
      this.sketchGroup,
      this.extrudeGroup,
      this.previewGroup,
    );

    this.buildHelpers();
    this.buildOriginPlanes();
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
    this.controls.mouseButtons.LEFT = enabled ? THREE.MOUSE.ROTATE : (-1 as THREE.MOUSE);
    this.controls.enableRotate = true;
  }

  setOriginPlanesVisible(visible: boolean): void {
    this.originPlanesVisible = visible;
    this.refreshOriginPlaneAppearance();
  }

  setViewportHoveredPlane(plane: PlaneId | null): void {
    this.viewportHoveredPlane = plane;
    this.refreshOriginPlaneAppearance();
  }

  setBrowserHoveredPlane(plane: PlaneId | null): void {
    this.browserHoveredPlane = plane;
    this.refreshOriginPlaneAppearance();
  }

  setSelectedPlane(plane: PlaneId | null): void {
    this.selectedPlane = plane;
    this.refreshOriginPlaneAppearance();
  }

  highlightedPlane(): PlaneId | null {
    return this.browserHoveredPlane ?? this.viewportHoveredPlane ?? this.selectedPlane;
  }

  planeHighlightColor(plane: PlaneId): number | null {
    const visual = this.originPlanes.get(plane);
    if (!visual || !visual.fill.visible) return null;
    return visual.fillMaterial.color.getHex();
  }

  setBodies(bodies: BodyMesh[]): void {
    this.clearGroup(this.bodiesGroup);
    for (const body of bodies) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(body.positions, 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(body.normals, 3));
      geometry.setIndex(new THREE.BufferAttribute(body.indices, 1));
      const material = new THREE.MeshStandardMaterial({
        color: body.kind === "mesh" ? 0xd7b15a : 0xc5ced6,
        metalness: body.kind === "mesh" ? 0.05 : 0.18,
        roughness: body.kind === "mesh" ? 0.62 : 0.42,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = body.id;

      const edgeGeom = new THREE.BufferGeometry();
      edgeGeom.setAttribute("position", new THREE.BufferAttribute(body.edges, 3));
      const edges = new THREE.LineSegments(
        edgeGeom,
        new THREE.LineBasicMaterial({ color: 0x1a1f24 }),
      );
      const group = new THREE.Group();
      group.add(mesh, edges);
      this.bodiesGroup.add(group);
    }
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

  enterExtrude(plane: PlaneId, profiles: ClosedProfile[]): void {
    this.extrudeActive = true;
    this.extrudePlane = plane;
    this.setOriginPlanesVisible(false);
    this.setView("iso");
    this.setExtrudeProfiles(profiles, null, null);
  }

  exitExtrude(): void {
    this.extrudeActive = false;
    this.extrudePlane = null;
    this.clearGroup(this.extrudeGroup);
    this.setOriginPlanesVisible(true);
  }

  setExtrudeProfiles(
    profiles: ClosedProfile[],
    selected: number | null,
    hovered: number | null,
  ): void {
    for (const child of [...this.extrudeGroup.children]) {
      if (child.userData.profileIndex === undefined) continue;
      this.extrudeGroup.remove(child);
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material?.dispose();
      });
    }
    const plane = this.extrudePlane;
    if (!plane) return;
    profiles.forEach((profile, index) => {
      const selectedFace = selected === index;
      const hoveredFace = hovered === index;
      const material = new THREE.MeshBasicMaterial({
        color: selectedFace ? 0x6fe3a1 : hoveredFace ? 0x8fd4f5 : 0x3aa0d8,
        transparent: true,
        opacity: selectedFace ? 0.48 : hoveredFace ? 0.36 : 0.24,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.profileShapeGeometry(profile), material);
      mesh.userData.profileIndex = index;
      this.orientToPlane(mesh, plane);
      mesh.renderOrder = 3;
      this.extrudeGroup.add(mesh);
    });
  }

  setExtrudePreview(
    profile: ClosedProfile | null,
    distance: number,
    direction: ExtrudeDirection,
  ): void {
    const plane = this.extrudePlane;
    const keep = this.extrudeGroup.children.filter((child) => child.userData.profileIndex !== undefined);
    for (const child of [...this.extrudeGroup.children]) {
      if (child.userData.profileIndex === undefined) {
        this.extrudeGroup.remove(child);
        child.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          mesh.geometry?.dispose();
          const material = mesh.material;
          if (Array.isArray(material)) material.forEach((item) => item.dispose());
          else material?.dispose();
        });
      }
    }
    void keep;
    if (!plane || !profile || Math.abs(distance) < 1e-6) return;

    const signed =
      direction === "reverse" ? -Math.abs(distance) : direction === "symmetric" ? Math.abs(distance) : distance;
    const depth = direction === "symmetric" ? Math.abs(distance) : Math.abs(signed);
    if (depth < 1e-6) return;

    const geometry = new THREE.ExtrudeGeometry(this.profileShape(profile), {
      depth,
      bevelEnabled: false,
    });
    const material = new THREE.MeshStandardMaterial({
      color: 0x7ec8e8,
      transparent: true,
      opacity: 0.38,
      metalness: 0.08,
      roughness: 0.45,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    this.orientToPlane(mesh, plane);
    const basis = PLANES[plane];
    const normal = new THREE.Vector3(basis.normal.x, basis.normal.y, basis.normal.z);
    if (direction === "symmetric") {
      mesh.position.add(normal.clone().multiplyScalar(-depth / 2));
    } else if (signed < 0) {
      mesh.position.add(normal.clone().multiplyScalar(signed));
    }
    this.extrudeGroup.add(mesh);

    const anchor = planeToWorld(plane, profileAnchor(profile));
    const tip = {
      x: anchor.x + basis.normal.x * signed,
      y: anchor.y + basis.normal.y * signed,
      z: anchor.z + basis.normal.z * signed,
    };
    const arrowGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(anchor.x, anchor.y, anchor.z),
      new THREE.Vector3(tip.x, tip.y, tip.z),
    ]);
    this.extrudeGroup.add(
      new THREE.Line(arrowGeom, new THREE.LineBasicMaterial({ color: 0xf0c14a })),
    );
  }

  pickExtrudeProfile(): number | null {
    const meshes = this.extrudeGroup.children.filter(
      (child) => child.userData.profileIndex !== undefined,
    );
    if (meshes.length === 0) return null;
    const hits = this.raycaster.intersectObjects(meshes, false);
    const index = hits[0]?.object.userData.profileIndex;
    return typeof index === "number" ? index : null;
  }

  axisParameter(origin: Vec3, normal: Vec3): number | null {
    const ray = this.raycaster.ray;
    const axis = new THREE.Vector3(normal.x, normal.y, normal.z).normalize();
    const w0 = ray.origin.clone().sub(new THREE.Vector3(origin.x, origin.y, origin.z));
    const a = ray.direction.dot(ray.direction);
    const b = ray.direction.dot(axis);
    const c = axis.dot(axis);
    const d = ray.direction.dot(w0);
    const e = axis.dot(w0);
    const denom = a * c - b * b;
    if (Math.abs(denom) < 1e-8) return null;
    return (a * e - b * d) / denom;
  }

  profileClientPoint(plane: PlaneId, profile: ClosedProfile, offset = 0): { x: number; y: number } {
    const anchor = planeToWorld(plane, profileAnchor(profile));
    const basis = PLANES[plane];
    return this.worldToClient({
      x: anchor.x + basis.normal.x * offset,
      y: anchor.y + basis.normal.y * offset,
      z: anchor.z + basis.normal.z * offset,
    });
  }

  enterSketch(plane: PlaneId): void {
    const basis = PLANES[plane];
    this.sketchPlane = new THREE.Plane(
      new THREE.Vector3(basis.normal.x, basis.normal.y, basis.normal.z),
      0,
    );
    this.selectedPlane = plane;
    this.viewportHoveredPlane = null;
    this.setOriginPlanesVisible(false);
    this.lookAtPlane(plane);
  }

  exitSketch(): void {
    this.sketchPlane = null;
    this.clearPreview();
    this.setOriginPlanesVisible(true);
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
      originPlane: this.sketchPlane || this.extrudeActive ? null : this.pickOriginPlane(),
      extrudeProfile: this.extrudeActive ? this.pickExtrudeProfile() : null,
      button: event.button,
      buttons: event.buttons,
      shift: event.shiftKey,
      alt: event.altKey,
      clientX: event.clientX,
      clientY: event.clientY,
      pointerId: event.pointerId,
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

  private buildOriginPlanes(): void {
    const size = 160;
    for (const plane of Object.keys(PLANES) as PlaneId[]) {
      const basis = PLANES[plane];
      const fillMaterial = new THREE.MeshBasicMaterial({
        color: 0x6aa7c7,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const fill = new THREE.Mesh(new THREE.PlaneGeometry(size, size), fillMaterial);
      fill.userData.planeId = plane;
      fill.renderOrder = 1;

      const borderMaterial = new THREE.LineBasicMaterial({
        color: 0x8eb6cc,
        transparent: true,
        opacity: 0.85,
      });
      const half = size / 2;
      const borderGeom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-half, -half, 0),
        new THREE.Vector3(half, -half, 0),
        new THREE.Vector3(half, half, 0),
        new THREE.Vector3(-half, half, 0),
      ]);
      const border = new THREE.LineLoop(borderGeom, borderMaterial);
      border.renderOrder = 2;

      const group = new THREE.Group();
      const u = new THREE.Vector3(basis.u.x, basis.u.y, basis.u.z);
      const v = new THREE.Vector3(basis.v.x, basis.v.y, basis.v.z);
      const normal = new THREE.Vector3(basis.normal.x, basis.normal.y, basis.normal.z);
      group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v, normal));
      group.add(fill, border);
      this.originPlanesGroup.add(group);
      this.originPlanes.set(plane, { fill, border, fillMaterial, borderMaterial });
    }
    this.refreshOriginPlaneAppearance();
  }

  private pickOriginPlane(): PlaneId | null {
    const meshes = [...this.originPlanes.values()]
      .filter((visual) => visual.fill.visible)
      .map((visual) => visual.fill);
    if (meshes.length === 0) return null;
    const hits = this.raycaster.intersectObjects(meshes, false);
    const plane = hits[0]?.object.userData.planeId;
    return plane === "XY" || plane === "XZ" || plane === "YZ" ? plane : null;
  }

  private profileShape(profile: ClosedProfile): THREE.Shape {
    const shape = new THREE.Shape();
    if (profile.kind === "circle") {
      shape.absarc(profile.center.x, profile.center.y, profile.radius, 0, Math.PI * 2, false);
      return shape;
    }
    const [first, ...rest] = profile.points;
    shape.moveTo(first.x, first.y);
    for (const point of rest) shape.lineTo(point.x, point.y);
    shape.closePath();
    return shape;
  }

  private profileShapeGeometry(profile: ClosedProfile): THREE.ShapeGeometry {
    return new THREE.ShapeGeometry(this.profileShape(profile));
  }

  private orientToPlane(object: THREE.Object3D, plane: PlaneId): void {
    const basis = PLANES[plane];
    const u = new THREE.Vector3(basis.u.x, basis.u.y, basis.u.z);
    const v = new THREE.Vector3(basis.v.x, basis.v.y, basis.v.z);
    const normal = new THREE.Vector3(basis.normal.x, basis.normal.y, basis.normal.z);
    object.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v, normal));
  }

  private refreshOriginPlaneAppearance(): void {
    for (const [plane, visual] of this.originPlanes) {
      const browserHover = this.browserHoveredPlane === plane;
      const viewportHover = this.viewportHoveredPlane === plane;
      const selected = this.selectedPlane === plane;
      const visible = this.originPlanesVisible || browserHover;
      visual.fill.visible = visible;
      visual.border.visible = visible;
      if (!visible) continue;

      if (browserHover) {
        visual.fillMaterial.color.setHex(0x3dcc6e);
        visual.fillMaterial.opacity = 0.42;
        visual.borderMaterial.color.setHex(0x6fe3a1);
        visual.borderMaterial.opacity = 1;
      } else if (selected) {
        visual.fillMaterial.color.setHex(0x4cc3ff);
        visual.fillMaterial.opacity = 0.28;
        visual.borderMaterial.color.setHex(0x8fd4f5);
        visual.borderMaterial.opacity = 1;
      } else if (viewportHover) {
        visual.fillMaterial.color.setHex(0x8fd4f5);
        visual.fillMaterial.opacity = 0.24;
        visual.borderMaterial.color.setHex(0xb7e4f7);
        visual.borderMaterial.opacity = 1;
      } else {
        visual.fillMaterial.color.setHex(0x6aa7c7);
        visual.fillMaterial.opacity = 0.14;
        visual.borderMaterial.color.setHex(0x8eb6cc);
        visual.borderMaterial.opacity = 0.85;
      }
    }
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

  private bindEvents(): void {
    this.canvas.addEventListener("pointerdown", (event) => {
      this.canvas.setPointerCapture(event.pointerId);
      this.onPointerDown?.(this.pick(event));
    });
    this.canvas.addEventListener("pointermove", (event) => {
      this.onPointerMove?.(this.pick(event));
    });
    this.canvas.addEventListener("pointerup", (event) => {
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
      this.onPointerUp?.(this.pick(event));
    });
    this.canvas.addEventListener("pointerleave", () => {
      this.setViewportHoveredPlane(null);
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
