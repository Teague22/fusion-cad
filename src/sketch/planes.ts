import type { PlaneId, Vec2, Vec3 } from "../document/types";

export interface PlaneBasis {
  id: PlaneId;
  label: string;
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
}

/** Matches replicad named planes so sketch (u, v) maps onto the solid kernel. */
export const PLANES: Record<PlaneId, PlaneBasis> = {
  XY: {
    id: "XY",
    label: "XY Plane (Top)",
    origin: { x: 0, y: 0, z: 0 },
    u: { x: 1, y: 0, z: 0 },
    v: { x: 0, y: 1, z: 0 },
    normal: { x: 0, y: 0, z: 1 },
  },
  XZ: {
    id: "XZ",
    label: "XZ Plane (Front)",
    origin: { x: 0, y: 0, z: 0 },
    u: { x: 1, y: 0, z: 0 },
    v: { x: 0, y: 0, z: 1 },
    normal: { x: 0, y: -1, z: 0 },
  },
  YZ: {
    id: "YZ",
    label: "YZ Plane (Right)",
    origin: { x: 0, y: 0, z: 0 },
    u: { x: 0, y: 1, z: 0 },
    v: { x: 0, y: 0, z: 1 },
    normal: { x: 1, y: 0, z: 0 },
  },
};

export function planeToWorld(plane: PlaneId, p: Vec2): Vec3 {
  const basis = PLANES[plane];
  return {
    x: basis.origin.x + basis.u.x * p.x + basis.v.x * p.y,
    y: basis.origin.y + basis.u.y * p.x + basis.v.y * p.y,
    z: basis.origin.z + basis.u.z * p.x + basis.v.z * p.y,
  };
}

export function worldToPlane(plane: PlaneId, p: Vec3): Vec2 {
  const basis = PLANES[plane];
  const dx = p.x - basis.origin.x;
  const dy = p.y - basis.origin.y;
  const dz = p.z - basis.origin.z;
  return {
    x: dx * basis.u.x + dy * basis.u.y + dz * basis.u.z,
    y: dx * basis.v.x + dy * basis.v.y + dz * basis.v.z,
  };
}

export function defaultRevolveAxis(plane: PlaneId): "X" | "Y" | "Z" {
  if (plane === "XY") return "Y";
  if (plane === "XZ") return "Z";
  return "Z";
}
