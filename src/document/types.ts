export type Vec2 = { x: number; y: number };
export type Vec3 = { x: number; y: number; z: number };

export type PlaneId = "XY" | "XZ" | "YZ";

export type SketchEntity =
  | { id: string; type: "line"; a: Vec2; b: Vec2 }
  | { id: string; type: "circle"; center: Vec2; radius: number }
  | {
      id: string;
      type: "rectangle";
      origin: Vec2;
      width: number;
      height: number;
    };

export type DimensionKind = "length" | "radius" | "width" | "height";

export interface SketchDimension {
  id: string;
  kind: DimensionKind;
  entityId: string;
  value: number;
}

export interface Sketch {
  id: string;
  name: string;
  plane: PlaneId;
  entities: SketchEntity[];
  dimensions: SketchDimension[];
  visible: boolean;
}

export type ExtrudeDirection = "normal" | "reverse" | "symmetric";
export type AxisName = "X" | "Y" | "Z";

export interface SketchFeature {
  id: string;
  type: "sketch";
  name: string;
  sketchId: string;
}

export interface ExtrudeFeature {
  id: string;
  type: "extrude";
  name: string;
  sketchId: string;
  distance: number;
  direction: ExtrudeDirection;
}

export interface RevolveFeature {
  id: string;
  type: "revolve";
  name: string;
  sketchId: string;
  axis: AxisName;
  angle: number;
}

export interface BoxFeature {
  id: string;
  type: "box";
  name: string;
  width: number;
  depth: number;
  height: number;
  origin: Vec3;
}

export interface CylinderFeature {
  id: string;
  type: "cylinder";
  name: string;
  radius: number;
  height: number;
  origin: Vec3;
}

export interface SphereFeature {
  id: string;
  type: "sphere";
  name: string;
  radius: number;
  origin: Vec3;
}

/** Geometric fingerprint used to rematch an edge after a parametric rebuild. */
export interface EdgeRef {
  midpoint: Vec3;
  direction: Vec3;
  length: number;
  normalizedMidpoint: Vec3;
}

/** Geometric fingerprint used to rematch a face after a parametric rebuild. */
export interface FaceRef {
  center: Vec3;
  normal: Vec3;
  area: number;
  normalizedCenter: Vec3;
}

export type EdgeSelection = "all" | EdgeRef[];
export type FaceSelection = "closed" | FaceRef[];

export interface FilletFeature {
  id: string;
  type: "fillet";
  name: string;
  targetBodyId: string;
  radius: number;
  edges: EdgeSelection;
}

export interface ChamferFeature {
  id: string;
  type: "chamfer";
  name: string;
  targetBodyId: string;
  distance: number;
  edges: EdgeSelection;
}

export interface ShellFeature {
  id: string;
  type: "shell";
  name: string;
  targetBodyId: string;
  thickness: number;
  faces: FaceSelection;
}

export type BooleanOperation = "join" | "cut" | "intersect";

export interface BooleanFeature {
  id: string;
  type: "boolean";
  name: string;
  operation: BooleanOperation;
  targetBodyId: string;
  toolBodyIds: string[];
  keepTools: boolean;
}

export type Feature =
  | SketchFeature
  | ExtrudeFeature
  | RevolveFeature
  | BoxFeature
  | CylinderFeature
  | SphereFeature
  | FilletFeature
  | ChamferFeature
  | ShellFeature
  | BooleanFeature;

export type FeatureType = Feature["type"];

export interface CadDocument {
  format: "fusion-cad";
  version: 1;
  name: string;
  units: "mm";
  sketches: Sketch[];
  features: Feature[];
}

export interface BodyRecord {
  id: string;
  name: string;
  featureId: string;
}

export type WorkspaceMode = "model" | "sketch";

export type SketchTool = "select" | "line" | "rectangle" | "circle" | "dimension";

export type ModelTool = "select" | "extrude" | "revolve" | "box" | "cylinder" | "sphere";

export type SolidCommand = "fillet" | "chamfer" | "shell" | "boolean";
