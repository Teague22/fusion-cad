import type { CadDocument } from "../document/types";
import type { BodyTopology } from "./topology";

export interface MeshGroup {
  start: number;
  count: number;
}

export interface FaceMeshGroup extends MeshGroup {
  faceIndex: number;
}

export interface EdgeMeshGroup extends MeshGroup {
  edgeIndex: number;
}

export interface BodyMesh {
  id: string;
  name: string;
  featureId: string;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  edges: Float32Array;
  faceGroups: FaceMeshGroup[];
  edgeGroups: EdgeMeshGroup[];
  topology: BodyTopology;
}

export interface RebuildSuccess {
  type: "rebuilt";
  requestId: number;
  bodies: BodyMesh[];
  warnings: string[];
}

export interface RebuildFailure {
  type: "error";
  requestId: number;
  message: string;
}

export type KernelRequest =
  | { type: "init" }
  | { type: "rebuild"; requestId: number; document: CadDocument };

export type KernelResponse =
  | { type: "ready" }
  | { type: "init-error"; message: string }
  | RebuildSuccess
  | RebuildFailure;
