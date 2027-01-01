import type { CadDocument } from "../document/types";

export interface BodyMesh {
  id: string;
  name: string;
  featureId: string;
  kind: "solid" | "mesh";
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  edges: Float32Array;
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

export interface ExportSuccess {
  type: "exported";
  requestId: number;
  filename: string;
  mime: string;
  bytes: ArrayBuffer;
  skippedMeshes: string[];
}

export type KernelRequest =
  | { type: "init" }
  | { type: "rebuild"; requestId: number; document: CadDocument }
  | { type: "export-step"; requestId: number; document: CadDocument };

export type KernelResponse =
  | { type: "ready" }
  | { type: "init-error"; message: string }
  | RebuildSuccess
  | RebuildFailure
  | ExportSuccess;
