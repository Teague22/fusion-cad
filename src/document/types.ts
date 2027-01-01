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
  /** When set, only these sketch profile source ids are extruded. */
  profileIds?: string[];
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

/**
 * Imported triangle mesh used as a reference body.
 * Geometry is stored in the project file so save/open works offline.
 */
export interface MeshFeature {
  id: string;
  type: "mesh";
  name: string;
  sourceName: string;
  positions: number[];
  indices: number[];
}

export type Feature =
  | SketchFeature
  | ExtrudeFeature
  | RevolveFeature
  | BoxFeature
  | CylinderFeature
  | SphereFeature
  | MeshFeature;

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

export type WorkspaceMode = "model" | "sketch" | "extrude";

export type SketchTool = "select" | "line" | "rectangle" | "circle" | "dimension";

export type ModelTool = "select" | "extrude" | "revolve" | "box" | "cylinder" | "sphere";
