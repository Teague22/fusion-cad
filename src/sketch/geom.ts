import type { Sketch, SketchEntity, Vec2 } from "../document/types";

export const EPS = 1e-6;

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function nearlyEqual(a: Vec2, b: Vec2, tol = 1e-4): boolean {
  return dist(a, b) <= tol;
}

export function rectangleCorners(entity: Extract<SketchEntity, { type: "rectangle" }>): Vec2[] {
  const { origin, width, height } = entity;
  return [
    { x: origin.x, y: origin.y },
    { x: origin.x + width, y: origin.y },
    { x: origin.x + width, y: origin.y + height },
    { x: origin.x, y: origin.y + height },
  ];
}

export function entityLength(entity: SketchEntity): number | null {
  if (entity.type === "line") return dist(entity.a, entity.b);
  if (entity.type === "circle") return entity.radius;
  return null;
}

export function hitEntity(sketch: Sketch, point: Vec2, tolerance: number): SketchEntity | null {
  let best: SketchEntity | null = null;
  let bestDist = tolerance;
  for (const entity of sketch.entities) {
    const d = distanceToEntity(entity, point);
    if (d <= bestDist) {
      best = entity;
      bestDist = d;
    }
  }
  return best;
}

export function distanceToEntity(entity: SketchEntity, point: Vec2): number {
  if (entity.type === "circle") {
    return Math.abs(dist(entity.center, point) - entity.radius);
  }
  if (entity.type === "line") {
    return distanceToSegment(point, entity.a, entity.b);
  }
  const corners = rectangleCorners(entity);
  let min = Infinity;
  for (let i = 0; i < 4; i += 1) {
    min = Math.min(min, distanceToSegment(point, corners[i], corners[(i + 1) % 4]));
  }
  return min;
}

export function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < EPS) return dist(p, a);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

export function sketchPoints(sketch: Sketch): Vec2[] {
  const points: Vec2[] = [];
  for (const entity of sketch.entities) {
    if (entity.type === "line") {
      points.push(entity.a, entity.b);
    } else if (entity.type === "circle") {
      points.push(entity.center);
    } else {
      points.push(...rectangleCorners(entity));
    }
  }
  return points;
}

export function pointInPolygon(point: Vec2, polygon: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    const intersect =
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y + EPS) + a.x;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInProfile(point: Vec2, profile: ClosedProfile): boolean {
  if (profile.kind === "circle") {
    return dist(point, profile.center) <= profile.radius + 1e-6;
  }
  return pointInPolygon(point, profile.points);
}

export type ClosedProfile =
  | { kind: "polygon"; points: Vec2[]; sourceIds: string[] }
  | { kind: "circle"; center: Vec2; radius: number; sourceIds: string[] };
