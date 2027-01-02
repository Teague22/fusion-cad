import { createRequire } from "node:module";
import opencascade from "replicad-opencascadejs";
import { measureVolume, setOC, type Shape3D } from "replicad";
import type { CadDocument, EdgeRef, FaceRef } from "../src/document/types";
import { evaluateDocument, rebuildDocument } from "../src/kernel/rebuild";
import { describeTopology } from "../src/kernel/topology";

const require = createRequire(import.meta.url);
let ready: Promise<void> | null = null;

export function initTestKernel(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const oc = await opencascade({
        locateFile: () => require.resolve("replicad-opencascadejs/wasm"),
      });
      setOC(oc as never);
    })();
  }
  return ready;
}

export function boxDocument(width = 40, depth = 30, height = 20): CadDocument {
  return {
    format: "fusion-cad",
    version: 1,
    name: "Test",
    units: "mm",
    sketches: [],
    features: [
      {
        id: "box1",
        type: "box",
        name: "Box",
        width,
        depth,
        height,
        origin: { x: 0, y: 0, z: 0 },
      },
    ],
  };
}

export function twoBoxDocument(): CadDocument {
  return {
    format: "fusion-cad",
    version: 1,
    name: "Test",
    units: "mm",
    sketches: [],
    features: [
      {
        id: "box1",
        type: "box",
        name: "Target",
        width: 20,
        depth: 20,
        height: 20,
        origin: { x: 0, y: 0, z: 0 },
      },
      {
        id: "box2",
        type: "box",
        name: "Tool",
        width: 20,
        depth: 20,
        height: 20,
        origin: { x: 10, y: 10, z: 0 },
      },
    ],
  };
}

export function volumeOf(doc: CadDocument): { volumes: number[]; warnings: string[]; bodyCount: number } {
  const result = evaluateDocument(doc);
  return {
    volumes: result.bodies.map((body) => measureVolume(body.shape)),
    warnings: result.warnings,
    bodyCount: result.bodies.length,
  };
}

export function firstBodyShape(doc: CadDocument): Shape3D {
  const result = evaluateDocument(doc);
  if (result.warnings.length) {
    throw new Error(result.warnings.join("; "));
  }
  const body = result.bodies[0];
  if (!body) throw new Error("No body produced.");
  return body.shape;
}

export function topologyOf(doc: CadDocument) {
  return describeTopology(firstBodyShape(doc));
}

export function edgeRefs(doc: CadDocument, predicate: (edge: EdgeRef) => boolean): EdgeRef[] {
  return topologyOf(doc).edges.filter(predicate);
}

export function faceRefs(doc: CadDocument, predicate: (face: FaceRef) => boolean): FaceRef[] {
  return topologyOf(doc).faces.filter(predicate);
}

export function meshCounts(doc: CadDocument): { faces: number; warnings: string[] } {
  const rebuilt = rebuildDocument(doc);
  return {
    faces: rebuilt.bodies[0]?.topology.faces.length ?? 0,
    warnings: rebuilt.warnings,
  };
}
