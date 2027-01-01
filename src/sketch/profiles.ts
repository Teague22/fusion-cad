import type { Sketch, SketchEntity, Vec2 } from "../document/types";
import {
  dist,
  nearlyEqual,
  pointInProfile,
  rectangleCorners,
  type ClosedProfile,
} from "./geom";

interface GraphNode {
  point: Vec2;
  edges: number[];
}

interface GraphEdge {
  a: number;
  b: number;
  entityId: string;
  used: boolean;
}

function keyOf(p: Vec2): string {
  return `${p.x.toFixed(4)},${p.y.toFixed(4)}`;
}

function addNode(nodes: GraphNode[], index: Map<string, number>, p: Vec2): number {
  const key = keyOf(p);
  const existing = index.get(key);
  if (existing !== undefined) return existing;
  const id = nodes.length;
  nodes.push({ point: { x: p.x, y: p.y }, edges: [] });
  index.set(key, id);
  return id;
}

function collectLineLoops(entities: SketchEntity[]): ClosedProfile[] {
  const nodes: GraphNode[] = [];
  const index = new Map<string, number>();
  const edges: GraphEdge[] = [];

  for (const entity of entities) {
    if (entity.type !== "line") continue;
    if (dist(entity.a, entity.b) < 1e-6) continue;
    const a = addNode(nodes, index, entity.a);
    const b = addNode(nodes, index, entity.b);
    const edgeId = edges.length;
    edges.push({ a, b, entityId: entity.id, used: false });
    nodes[a].edges.push(edgeId);
    nodes[b].edges.push(edgeId);
  }

  const profiles: ClosedProfile[] = [];

  const other = (edge: GraphEdge, node: number) => (edge.a === node ? edge.b : edge.a);

  for (let startEdge = 0; startEdge < edges.length; startEdge += 1) {
    if (edges[startEdge].used) continue;
    const start = edges[startEdge].a;
    let current = edges[startEdge].b;
    let prevEdge = startEdge;
    const points: Vec2[] = [nodes[start].point];
    const sourceIds: string[] = [edges[startEdge].entityId];
    const walked = [startEdge];
    let closed = false;

    for (let guard = 0; guard < edges.length + 2; guard += 1) {
      points.push(nodes[current].point);
      if (current === start && points.length > 3) {
        closed = true;
        break;
      }
      const candidates = nodes[current].edges.filter((id) => id !== prevEdge && !edges[id].used);
      if (candidates.length === 0) break;
      const nextEdge = candidates[0];
      walked.push(nextEdge);
      sourceIds.push(edges[nextEdge].entityId);
      prevEdge = nextEdge;
      current = other(edges[nextEdge], current);
    }

    if (closed) {
      for (const id of walked) edges[id].used = true;
      if (nearlyEqual(points[0], points[points.length - 1])) points.pop();
      if (points.length >= 3) {
        profiles.push({ kind: "polygon", points, sourceIds });
      }
    }
  }

  return profiles;
}

export function profileAnchor(profile: ClosedProfile): Vec2 {
  if (profile.kind === "circle") return { ...profile.center };
  const count = profile.points.length || 1;
  return {
    x: profile.points.reduce((sum, point) => sum + point.x, 0) / count,
    y: profile.points.reduce((sum, point) => sum + point.y, 0) / count,
  };
}

export function extractProfiles(sketch: Sketch): ClosedProfile[] {
  const profiles: ClosedProfile[] = [];

  for (const entity of sketch.entities) {
    if (entity.type === "circle" && entity.radius > 1e-6) {
      profiles.push({
        kind: "circle",
        center: entity.center,
        radius: entity.radius,
        sourceIds: [entity.id],
      });
    } else if (entity.type === "rectangle" && Math.abs(entity.width) > 1e-6 && Math.abs(entity.height) > 1e-6) {
      const width = Math.abs(entity.width);
      const height = Math.abs(entity.height);
      const origin = {
        x: entity.width < 0 ? entity.origin.x + entity.width : entity.origin.x,
        y: entity.height < 0 ? entity.origin.y + entity.height : entity.origin.y,
      };
      profiles.push({
        kind: "polygon",
        points: rectangleCorners({ ...entity, origin, width, height }),
        sourceIds: [entity.id],
      });
    }
  }

  profiles.push(...collectLineLoops(sketch.entities));
  return profiles;
}

export interface ProfileRegion {
  outer: ClosedProfile;
  holes: ClosedProfile[];
}

export function groupProfileRegions(profiles: ClosedProfile[]): ProfileRegion[] {
  const remaining = [...profiles];
  const regions: ProfileRegion[] = [];

  const samplePoint = (profile: ClosedProfile): Vec2 => {
    if (profile.kind === "circle") return profile.center;
    const cx = profile.points.reduce((s, p) => s + p.x, 0) / profile.points.length;
    const cy = profile.points.reduce((s, p) => s + p.y, 0) / profile.points.length;
    return { x: cx, y: cy };
  };

  remaining.sort((a, b) => profileArea(b) - profileArea(a));

  while (remaining.length > 0) {
    const outer = remaining.shift()!;
    const holes: ClosedProfile[] = [];
    for (let i = remaining.length - 1; i >= 0; i -= 1) {
      if (pointInProfile(samplePoint(remaining[i]), outer)) {
        holes.push(remaining[i]);
        remaining.splice(i, 1);
      }
    }
    regions.push({ outer, holes });
  }

  return regions;
}

function profileArea(profile: ClosedProfile): number {
  if (profile.kind === "circle") return Math.PI * profile.radius * profile.radius;
  let area = 0;
  for (let i = 0; i < profile.points.length; i += 1) {
    const a = profile.points[i];
    const b = profile.points[(i + 1) % profile.points.length];
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2;
}
