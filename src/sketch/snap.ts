import type { Sketch, Vec2 } from "../document/types";
import { dist, sketchPoints } from "./geom";

export function snapPoint(
  point: Vec2,
  sketch: Sketch | null,
  grid: number,
  worldTolerance: number,
): Vec2 {
  if (sketch) {
    let best: Vec2 | null = null;
    let bestDist = worldTolerance;
    for (const candidate of sketchPoints(sketch)) {
      const d = dist(point, candidate);
      if (d < bestDist) {
        best = candidate;
        bestDist = d;
      }
    }
    if (best) return { x: best.x, y: best.y };
  }

  if (grid > 0) {
    return {
      x: Math.round(point.x / grid) * grid,
      y: Math.round(point.y / grid) * grid,
    };
  }
  return point;
}
