import {
  measureArea,
  type Edge,
  type Face,
  type Shape3D,
} from "replicad";
import type { EdgeRef, FaceRef, Vec3 } from "../document/types";

export interface TopologyEdge extends EdgeRef {
  index: number;
  hashCode: number;
}

export interface TopologyFace extends FaceRef {
  index: number;
  hashCode: number;
}

export interface BodyTopology {
  edges: TopologyEdge[];
  faces: TopologyFace[];
}

interface Bounds {
  min: Vec3;
  size: Vec3;
}

function fromTuple(tuple: [number, number, number]): Vec3 {
  return { x: tuple[0], y: tuple[1], z: tuple[2] };
}

function lengthOf(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function normalize(v: Vec3): Vec3 {
  const len = lengthOf(v) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dist(a: Vec3, b: Vec3): number {
  return lengthOf(sub(a, b));
}

function absDot(a: Vec3, b: Vec3): number {
  return Math.abs(a.x * b.x + a.y * b.y + a.z * b.z);
}

function shapeBounds(shape: Shape3D): Bounds {
  const [minTuple, maxTuple] = shape.boundingBox.bounds;
  const min = fromTuple(minTuple);
  const max = fromTuple(maxTuple);
  return {
    min,
    size: {
      x: Math.max(max.x - min.x, 1e-9),
      y: Math.max(max.y - min.y, 1e-9),
      z: Math.max(max.z - min.z, 1e-9),
    },
  };
}

function normalizePoint(point: Vec3, bounds: Bounds): Vec3 {
  return {
    x: (point.x - bounds.min.x) / bounds.size.x,
    y: (point.y - bounds.min.y) / bounds.size.y,
    z: (point.z - bounds.min.z) / bounds.size.z,
  };
}

export function describeEdge(edge: Edge, bounds: Bounds, index: number): TopologyEdge {
  const midpoint = fromTuple(edge.pointAt(0.5).toTuple());
  const tangent = edge.tangentAt(0.5).toTuple();
  const direction = normalize({ x: tangent[0], y: tangent[1], z: tangent[2] });
  return {
    index,
    hashCode: edge.hashCode,
    midpoint,
    direction,
    length: edge.length,
    normalizedMidpoint: normalizePoint(midpoint, bounds),
  };
}

export function describeFace(face: Face, bounds: Bounds, index: number): TopologyFace {
  const center = fromTuple(face.center.toTuple());
  const normalTuple = face.normalAt().toTuple();
  return {
    index,
    hashCode: face.hashCode,
    center,
    normal: normalize({ x: normalTuple[0], y: normalTuple[1], z: normalTuple[2] }),
    area: measureArea(face),
    normalizedCenter: normalizePoint(center, bounds),
  };
}

export function describeTopology(shape: Shape3D): BodyTopology {
  const bounds = shapeBounds(shape);
  return {
    edges: shape.edges.map((edge, index) => describeEdge(edge, bounds, index)),
    faces: shape.faces.map((face, index) => describeFace(face, bounds, index)),
  };
}

function edgeScore(candidate: TopologyEdge, ref: EdgeRef): number {
  const direction = absDot(candidate.direction, ref.direction);
  if (direction < 0.85) return Number.POSITIVE_INFINITY;
  const normalized = dist(candidate.normalizedMidpoint, ref.normalizedMidpoint);
  const absolute = dist(candidate.midpoint, ref.midpoint);
  const lengthDelta =
    Math.abs(candidate.length - ref.length) / Math.max(candidate.length, ref.length, 1e-6);
  return normalized * 4 + absolute * 0.02 + lengthDelta + (1 - direction);
}

function faceScore(candidate: TopologyFace, ref: FaceRef): number {
  const alignment = absDot(candidate.normal, ref.normal);
  if (alignment < 0.75) return Number.POSITIVE_INFINITY;
  const normalized = dist(candidate.normalizedCenter, ref.normalizedCenter);
  const absolute = dist(candidate.center, ref.center);
  const areaDelta =
    Math.abs(candidate.area - ref.area) / Math.max(candidate.area, ref.area, 1e-6);
  return normalized * 4 + absolute * 0.02 + areaDelta + (1 - alignment);
}

function uniqueBest<T>(
  items: T[],
  score: (item: T) => number,
  limit: number,
): T | null {
  let best: T | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let second = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const value = score(item);
    if (value < bestScore) {
      second = bestScore;
      bestScore = value;
      best = item;
    } else if (value < second) {
      second = value;
    }
  }
  if (!best || bestScore > limit) return null;
  if (second - bestScore < 1e-4 && second <= limit) return best;
  return best;
}

export function matchEdges(shape: Shape3D, refs: EdgeRef[]): Edge[] {
  const topology = describeTopology(shape);
  const used = new Set<number>();
  const matched: Edge[] = [];
  for (const ref of refs) {
    const available = topology.edges.filter((edge) => !used.has(edge.index));
    const best = uniqueBest(available, (edge) => edgeScore(edge, ref), 1.25);
    if (!best) {
      throw new Error("A selected edge could not be found after rebuild. Pick the edges again.");
    }
    used.add(best.index);
    matched.push(shape.edges[best.index]);
  }
  return matched;
}

export function matchFaces(shape: Shape3D, refs: FaceRef[]): Face[] {
  const topology = describeTopology(shape);
  const used = new Set<number>();
  const matched: Face[] = [];
  for (const ref of refs) {
    const available = topology.faces.filter((face) => !used.has(face.index));
    const best = uniqueBest(available, (face) => faceScore(face, ref), 1.35);
    if (!best) {
      throw new Error("A selected face could not be found after rebuild. Pick the faces again.");
    }
    used.add(best.index);
    matched.push(shape.faces[best.index]);
  }
  return matched;
}

export function edgeRefFromTopology(edge: TopologyEdge): EdgeRef {
  return {
    midpoint: edge.midpoint,
    direction: edge.direction,
    length: edge.length,
    normalizedMidpoint: edge.normalizedMidpoint,
  };
}

export function faceRefFromTopology(face: TopologyFace): FaceRef {
  return {
    center: face.center,
    normal: face.normal,
    area: face.area,
    normalizedCenter: face.normalizedCenter,
  };
}

export function sameEdgeRef(a: EdgeRef, b: EdgeRef): boolean {
  return dist(a.midpoint, b.midpoint) < 1e-4 && absDot(a.direction, b.direction) > 0.999;
}

export function sameFaceRef(a: FaceRef, b: FaceRef): boolean {
  return dist(a.center, b.center) < 1e-4 && absDot(a.normal, b.normal) > 0.999;
}
