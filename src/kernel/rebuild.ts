import {
  draw,
  drawCircle,
  exportSTEP,
  makeBox,
  makeCylinder,
  makeSphere,
  type Drawing,
  type Shape3D,
  type Sketch as ReplicadSketch,
} from "replicad";
import type {
  CadDocument,
  ExtrudeFeature,
  Feature,
  MeshFeature,
  RevolveFeature,
  Sketch,
} from "../document/types";
import { meshEdges, meshNormals } from "../io/stl";
import { extractProfiles, groupProfileRegions, type ProfileRegion } from "../sketch/profiles";
import type { ClosedProfile } from "../sketch/geom";
import type { BodyMesh } from "./protocol";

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

function sketchToDrawings(sketch: Sketch, profileIds?: string[]): Drawing[] {
  let profiles = extractProfiles(sketch);
  if (profileIds && profileIds.length > 0) {
    const wanted = new Set(profileIds);
    profiles = profiles.filter((profile) => profile.sourceIds.some((id) => wanted.has(id)));
  }
  const regions = groupProfileRegions(profiles);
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
  const drawings = sketchToDrawings(sketch, feature.profileIds);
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

function meshBody(id: string, name: string, featureId: string, shape: Shape3D): BodyMesh {
  const faces = shape.mesh({ tolerance: 0.08, angularTolerance: 20 });
  const edges = shape.meshEdges({ tolerance: 0.08, angularTolerance: 20 });
  return {
    id,
    name,
    featureId,
    kind: "solid",
    positions: Float32Array.from(faces.vertices),
    normals: Float32Array.from(faces.normals),
    indices: Uint32Array.from(faces.triangles),
    edges: Float32Array.from(edges.lines),
  };
}

function meshFeatureBody(feature: MeshFeature): BodyMesh {
  if (feature.positions.length < 9 || feature.indices.length < 3) {
    throw new Error("Imported mesh has no triangles.");
  }
  const positions = Float32Array.from(feature.positions);
  const indices = Uint32Array.from(feature.indices);
  return {
    id: feature.id,
    name: feature.name,
    featureId: feature.id,
    kind: "mesh",
    positions,
    normals: meshNormals(positions, indices),
    indices,
    edges: meshEdges(indices, positions),
  };
}

function findSketch(doc: CadDocument, sketchId: string): Sketch {
  const sketch = doc.sketches.find((item) => item.id === sketchId);
  if (!sketch) throw new Error("A feature references a missing sketch.");
  return sketch;
}

export function rebuildDocument(doc: CadDocument): { bodies: BodyMesh[]; warnings: string[] } {
  const bodies: BodyMesh[] = [];
  const warnings: string[] = [];

  for (const feature of doc.features) {
    try {
      if (feature.type === "mesh") {
        bodies.push(meshFeatureBody(feature));
        continue;
      }
      const shape = evaluateFeature(doc, feature);
      if (shape) {
        bodies.push(meshBody(feature.id, feature.name, feature.id, shape));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`${feature.name}: ${message}`);
    }
  }

  return { bodies, warnings };
}

function evaluateFeature(doc: CadDocument, feature: Feature): Shape3D | null {
  switch (feature.type) {
    case "sketch":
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
    case "mesh":
      return null;
    default: {
      const unknown = feature as Feature;
      throw new Error(`Unsupported feature type: ${unknown.type}`);
    }
  }
}

export async function exportStepDocument(doc: CadDocument): Promise<{
  bytes: ArrayBuffer;
  skippedMeshes: string[];
}> {
  const shapes: { shape: Shape3D; name: string }[] = [];
  const skippedMeshes: string[] = [];
  const errors: string[] = [];

  for (const feature of doc.features) {
    if (feature.type === "mesh") {
      skippedMeshes.push(feature.name);
      continue;
    }
    try {
      const shape = evaluateFeature(doc, feature);
      if (shape) shapes.push({ shape, name: feature.name });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${feature.name}: ${message}`);
    }
  }

  if (shapes.length === 0) {
    throw new Error(
      skippedMeshes.length > 0
        ? "STEP export needs a B-rep solid. Imported meshes are reference geometry only."
        : "There are no solid bodies to export.",
    );
  }

  const blob =
    shapes.length === 1
      ? shapes[0].shape.blobSTEP()
      : exportSTEP(shapes, { unit: "mm", modelUnit: "mm" });
  if (errors.length > 0) {
    console.warn("STEP export skipped failed features:", errors);
  }
  return { bytes: await blob.arrayBuffer(), skippedMeshes };
}
