import {
  draw,
  drawCircle,
  makeBox,
  makeCylinder,
  makeSphere,
  measureVolume,
  type Drawing,
  type Shape3D,
  type Sketch as ReplicadSketch,
} from "replicad";
import type {
  BooleanFeature,
  CadDocument,
  ChamferFeature,
  ExtrudeFeature,
  Feature,
  FilletFeature,
  RevolveFeature,
  ShellFeature,
  Sketch,
} from "../document/types";
import { extractProfiles, groupProfileRegions, type ProfileRegion } from "../sketch/profiles";
import type { ClosedProfile } from "../sketch/geom";
import { formatKernelError } from "./errors";
import type { BodyMesh } from "./protocol";
import { describeTopology, matchEdges, matchFaces } from "./topology";

export interface LiveBody {
  id: string;
  name: string;
  featureId: string;
  shape: Shape3D;
}

function profileToDrawing(profile: ClosedProfile): Drawing {
  if (profile.kind === "circle") {
    return drawCircle(profile.radius).translate(profile.center.x, profile.center.y) as Drawing;
  }
  const [first, ...rest] = profile.points;
  let pen = draw([first.x, first.y]);
  for (const point of rest) {
    pen = pen.lineTo([point.x, point.y]);
  }
  return pen.close();
}

function regionToDrawing(region: ProfileRegion): Drawing {
  let drawing = profileToDrawing(region.outer);
  for (const hole of region.holes) {
    drawing = drawing.cut(profileToDrawing(hole));
  }
  return drawing;
}

function sketchToDrawings(sketch: Sketch): Drawing[] {
  const regions = groupProfileRegions(extractProfiles(sketch));
  if (regions.length === 0) {
    throw new Error(`${sketch.name} has no closed profile to build from.`);
  }
  return regions.map(regionToDrawing);
}

function asSketch(drawing: Drawing, plane: Sketch["plane"]): ReplicadSketch {
  const sketched = drawing.sketchOnPlane(plane);
  if (Array.isArray(sketched) || "sketches" in sketched) {
    throw new Error("Unexpected multi-sketch result from a single profile.");
  }
  return sketched as ReplicadSketch;
}

function fuseAll(shapes: Shape3D[]): Shape3D {
  if (shapes.length === 0) {
    throw new Error("No solid was produced.");
  }
  return shapes.reduce((acc, shape) => acc.fuse(shape));
}

function extrudeSketch(sketch: Sketch, feature: ExtrudeFeature): Shape3D {
  const drawings = sketchToDrawings(sketch);
  const solids = drawings.map((drawing) => {
    const profile = asSketch(drawing, sketch.plane);
    if (feature.direction === "symmetric") {
      const half = Math.abs(feature.distance) / 2;
      const positive = asSketch(drawing.clone(), sketch.plane).extrude(half);
      const negative = asSketch(drawing.clone(), sketch.plane).extrude(-half);
      return positive.fuse(negative);
    }
    const signed =
      feature.direction === "reverse" ? -Math.abs(feature.distance) : feature.distance;
    return profile.extrude(signed);
  });
  return fuseAll(solids);
}

function revolveSketch(sketch: Sketch, feature: RevolveFeature): Shape3D {
  const drawings = sketchToDrawings(sketch);
  const solids = drawings.map((drawing) => {
    const profile = asSketch(drawing, sketch.plane);
    return profile.revolve(feature.axis, { angle: feature.angle });
  });
  return fuseAll(solids);
}

function requirePositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be greater than zero.`);
  }
}

function requireSolid(shape: Shape3D, message: string): Shape3D {
  let volume = 0;
  try {
    volume = measureVolume(shape);
  } catch (error) {
    throw new Error(formatKernelError(error, message));
  }
  if (!Number.isFinite(volume) || Math.abs(volume) < 1e-8) {
    throw new Error(message);
  }
  return shape;
}

function applyFillet(shape: Shape3D, feature: FilletFeature): Shape3D {
  requirePositive(feature.radius, "Fillet radius");
  try {
    if (feature.edges === "all") {
      return requireSolid(
        shape.clone().fillet(feature.radius),
        "Fillet failed. The radius may be too large for this body.",
      );
    }
    if (feature.edges.length === 0) {
      throw new Error("Select at least one edge to fillet.");
    }
    const selected = matchEdges(shape, feature.edges);
    return requireSolid(
      shape.clone().fillet((edge) => (selected.some((item) => item.isSame(edge)) ? feature.radius : null)),
      "Fillet failed. The radius may be too large for one or more selected edges.",
    );
  } catch (error) {
    throw new Error(
      formatKernelError(error, "Fillet failed. The radius may be too large for one or more selected edges."),
    );
  }
}

function applyChamfer(shape: Shape3D, feature: ChamferFeature): Shape3D {
  requirePositive(feature.distance, "Chamfer distance");
  try {
    if (feature.edges === "all") {
      return requireSolid(
        shape.clone().chamfer(feature.distance),
        "Chamfer failed. The distance may be too large for this body.",
      );
    }
    if (feature.edges.length === 0) {
      throw new Error("Select at least one edge to chamfer.");
    }
    const selected = matchEdges(shape, feature.edges);
    return requireSolid(
      shape.clone().chamfer((edge) =>
        selected.some((item) => item.isSame(edge)) ? feature.distance : null,
      ),
      "Chamfer failed. The distance may be too large for one or more selected edges.",
    );
  } catch (error) {
    throw new Error(
      formatKernelError(
        error,
        "Chamfer failed. The distance may be too large for one or more selected edges.",
      ),
    );
  }
}

function applyShell(shape: Shape3D, feature: ShellFeature): Shape3D {
  requirePositive(feature.thickness, "Shell thickness");
  try {
    if (feature.faces === "closed") {
      return requireSolid(
        shape.clone().shell(feature.thickness, (finder) => finder.when(() => false)),
        "Shell failed. The thickness may be too large for this body.",
      );
    }
    if (feature.faces.length === 0) {
      throw new Error("Select at least one face to open, or choose a closed shell.");
    }
    const selected = matchFaces(shape, feature.faces);
    return requireSolid(
      shape.clone().shell(feature.thickness, (finder) =>
        finder.when(({ element }) => selected.some((face) => face.isSame(element))),
      ),
      "Shell failed. The thickness may be too large, or a selected face cannot be opened.",
    );
  } catch (error) {
    throw new Error(
      formatKernelError(
        error,
        "Shell failed. The thickness may be too large, or a selected face cannot be opened.",
      ),
    );
  }
}

function applyBoolean(
  target: Shape3D,
  tools: Shape3D[],
  feature: BooleanFeature,
): Shape3D {
  if (tools.length === 0) {
    throw new Error("Select at least one tool body.");
  }
  try {
    let result = target.clone();
    for (const tool of tools) {
      if (feature.operation === "join") result = result.fuse(tool.clone());
      else if (feature.operation === "cut") result = result.cut(tool.clone());
      else result = result.intersect(tool.clone());
    }
    const emptyMessage =
      feature.operation === "intersect"
        ? "Intersect failed. The selected bodies do not overlap."
        : feature.operation === "cut"
          ? "Cut failed. The tool body may not overlap the target, or the cut removed the whole solid."
          : "Join failed. The selected bodies could not be fused.";
    return requireSolid(result, emptyMessage);
  } catch (error) {
    throw new Error(
      formatKernelError(error, `Combine (${feature.operation}) failed.`),
    );
  }
}

function meshBody(body: LiveBody): BodyMesh {
  const faces = body.shape.mesh({ tolerance: 0.08, angularTolerance: 20 });
  const edges = body.shape.meshEdges({ tolerance: 0.08, angularTolerance: 20 });
  const topology = describeTopology(body.shape);
  const faceIndexByHash = new Map(topology.faces.map((face) => [face.hashCode, face.index]));
  const edgeIndexByHash = new Map(topology.edges.map((edge) => [edge.hashCode, edge.index]));
  return {
    id: body.id,
    name: body.name,
    featureId: body.featureId,
    positions: Float32Array.from(faces.vertices),
    normals: Float32Array.from(faces.normals),
    indices: Uint32Array.from(faces.triangles),
    edges: Float32Array.from(edges.lines),
    faceGroups: faces.faceGroups.map((group) => ({
      start: group.start,
      count: group.count,
      faceIndex: faceIndexByHash.get(group.faceId) ?? -1,
    })),
    edgeGroups: edges.edgeGroups.map((group) => ({
      start: group.start,
      count: group.count,
      edgeIndex: edgeIndexByHash.get(group.edgeId) ?? -1,
    })),
    topology,
  };
}

function findSketch(doc: CadDocument, sketchId: string): Sketch {
  const sketch = doc.sketches.find((item) => item.id === sketchId);
  if (!sketch) throw new Error("A feature references a missing sketch.");
  return sketch;
}

function requireBody(bodies: Map<string, LiveBody>, bodyId: string): LiveBody {
  const body = bodies.get(bodyId);
  if (!body) throw new Error("The target body is missing. It may have been consumed or deleted.");
  return body;
}

function createSolid(doc: CadDocument, feature: Feature): Shape3D | null {
  switch (feature.type) {
    case "sketch":
    case "fillet":
    case "chamfer":
    case "shell":
    case "boolean":
      return null;
    case "extrude":
      return extrudeSketch(findSketch(doc, feature.sketchId), feature);
    case "revolve":
      return revolveSketch(findSketch(doc, feature.sketchId), feature);
    case "box":
      return makeBox(
        [feature.origin.x, feature.origin.y, feature.origin.z],
        [
          feature.origin.x + feature.width,
          feature.origin.y + feature.depth,
          feature.origin.z + feature.height,
        ],
      );
    case "cylinder":
      return makeCylinder(
        feature.radius,
        feature.height,
        [feature.origin.x, feature.origin.y, feature.origin.z],
        [0, 0, 1],
      );
    case "sphere":
      return makeSphere(feature.radius).translate([
        feature.origin.x,
        feature.origin.y,
        feature.origin.z,
      ]);
    default: {
      const unknown = feature as Feature;
      throw new Error(`Unsupported feature type: ${unknown.type}`);
    }
  }
}

function applyModifyingFeature(feature: Feature, bodies: Map<string, LiveBody>): void {
  if (feature.type === "fillet") {
    const body = requireBody(bodies, feature.targetBodyId);
    body.shape = applyFillet(body.shape, feature);
    body.featureId = feature.id;
    return;
  }
  if (feature.type === "chamfer") {
    const body = requireBody(bodies, feature.targetBodyId);
    body.shape = applyChamfer(body.shape, feature);
    body.featureId = feature.id;
    return;
  }
  if (feature.type === "shell") {
    const body = requireBody(bodies, feature.targetBodyId);
    body.shape = applyShell(body.shape, feature);
    body.featureId = feature.id;
    return;
  }
  if (feature.type === "boolean") {
    const target = requireBody(bodies, feature.targetBodyId);
    const tools = feature.toolBodyIds.map((id) => {
      if (id === feature.targetBodyId) {
        throw new Error("The target body cannot also be a tool body.");
      }
      return requireBody(bodies, id);
    });
    target.shape = applyBoolean(
      target.shape,
      tools.map((tool) => tool.shape),
      feature,
    );
    target.featureId = feature.id;
    if (!feature.keepTools) {
      for (const tool of tools) bodies.delete(tool.id);
    }
  }
}

export function evaluateDocument(doc: CadDocument): { bodies: LiveBody[]; warnings: string[] } {
  const bodies = new Map<string, LiveBody>();
  const warnings: string[] = [];

  for (const feature of doc.features) {
    try {
      const created = createSolid(doc, feature);
      if (created) {
        bodies.set(feature.id, {
          id: feature.id,
          name: feature.name,
          featureId: feature.id,
          shape: created,
        });
      } else if (
        feature.type === "fillet" ||
        feature.type === "chamfer" ||
        feature.type === "shell" ||
        feature.type === "boolean"
      ) {
        applyModifyingFeature(feature, bodies);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`${feature.name}: ${message}`);
    }
  }

  return { bodies: [...bodies.values()], warnings };
}

export function rebuildDocument(doc: CadDocument): { bodies: BodyMesh[]; warnings: string[] } {
  const evaluated = evaluateDocument(doc);
  const bodies: BodyMesh[] = [];
  const warnings = [...evaluated.warnings];

  for (const body of evaluated.bodies) {
    try {
      bodies.push(meshBody(body));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`${body.name}: ${message}`);
    }
  }

  return { bodies, warnings };
}
