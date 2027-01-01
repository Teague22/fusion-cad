import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { DocumentStore } from "../src/document/store";
import type { CadDocument } from "../src/document/types";
import {
  boxDocument,
  edgeRefs,
  faceRefs,
  firstBodyShape,
  initTestKernel,
  meshCounts,
  topologyOf,
  twoBoxDocument,
  volumeOf,
} from "./kernel";

function cloneDoc(doc: CadDocument): CadDocument {
  return structuredClone(doc);
}

describe("solid features", () => {
  before(async () => {
    await initTestKernel();
  });

  it("builds a box with the expected volume", () => {
    const result = volumeOf(boxDocument());
    assert.equal(result.warnings.length, 0);
    assert.equal(result.bodyCount, 1);
    assert.ok(Math.abs(result.volumes[0] - 24000) < 1e-6);
  });

  it("fillets all edges of a box", () => {
    const doc = boxDocument();
    doc.features.push({
      id: "fillet1",
      type: "fillet",
      name: "Fillet",
      targetBodyId: "box1",
      radius: 2,
      edges: "all",
    });
    const result = volumeOf(doc);
    assert.equal(result.warnings.length, 0);
    assert.equal(result.bodyCount, 1);
    assert.ok(result.volumes[0] < 24000);
    assert.ok(result.volumes[0] > 23000);
    assert.ok(meshCounts(doc).faces > 6);
  });

  it("fillets selected edges and rematches them after a size change", () => {
    const base = boxDocument();
    const vertical = edgeRefs(base, (edge) => Math.abs(edge.direction.z) > 0.99);
    assert.equal(vertical.length, 4);
    const doc = cloneDoc(base);
    doc.features.push({
      id: "fillet1",
      type: "fillet",
      name: "Fillet",
      targetBodyId: "box1",
      radius: 2,
      edges: vertical,
    });
    const first = volumeOf(doc);
    assert.equal(first.warnings.length, 0);
    assert.ok(first.volumes[0] < 24000);

    const box = doc.features[0];
    assert.equal(box.type, "box");
    if (box.type === "box") box.width = 50;
    const rebuilt = volumeOf(doc);
    assert.equal(rebuilt.warnings.length, 0, rebuilt.warnings.join("; "));
    assert.ok(rebuilt.volumes[0] < 50 * 30 * 20);
    assert.ok(rebuilt.volumes[0] > first.volumes[0]);
  });

  it("keeps the original body and reports a clear error when the fillet radius is too large", () => {
    const doc = boxDocument();
    doc.features.push({
      id: "fillet1",
      type: "fillet",
      name: "Fillet",
      targetBodyId: "box1",
      radius: 50,
      edges: "all",
    });
    const result = volumeOf(doc);
    assert.equal(result.bodyCount, 1);
    assert.ok(Math.abs(result.volumes[0] - 24000) < 1e-6);
    assert.match(result.warnings[0] ?? "", /Fillet failed/i);
  });

  it("chamfers all edges of a box", () => {
    const doc = boxDocument();
    doc.features.push({
      id: "chamfer1",
      type: "chamfer",
      name: "Chamfer",
      targetBodyId: "box1",
      distance: 2,
      edges: "all",
    });
    const result = volumeOf(doc);
    assert.equal(result.warnings.length, 0);
    assert.ok(result.volumes[0] < 24000);
    assert.ok(meshCounts(doc).faces > 6);
  });

  it("chamfers selected edges and rebuilds after the box height changes", () => {
    const base = boxDocument();
    const top = edgeRefs(base, (edge) => Math.abs(edge.midpoint.z - 20) < 1e-4);
    assert.ok(top.length >= 4);
    const doc = cloneDoc(base);
    doc.features.push({
      id: "chamfer1",
      type: "chamfer",
      name: "Chamfer",
      targetBodyId: "box1",
      distance: 1.5,
      edges: top,
    });
    const first = volumeOf(doc);
    assert.equal(first.warnings.length, 0, first.warnings.join("; "));
    const box = doc.features[0];
    if (box.type === "box") box.height = 28;
    const rebuilt = volumeOf(doc);
    assert.equal(rebuilt.warnings.length, 0, rebuilt.warnings.join("; "));
    assert.ok(rebuilt.volumes[0] < 40 * 30 * 28);
  });

  it("shells a box by opening the top face", () => {
    const base = boxDocument();
    const top = faceRefs(base, (face) => face.normal.z > 0.99);
    assert.equal(top.length, 1);
    const doc = cloneDoc(base);
    doc.features.push({
      id: "shell1",
      type: "shell",
      name: "Shell",
      targetBodyId: "box1",
      thickness: 2,
      faces: top,
    });
    const result = volumeOf(doc);
    assert.equal(result.warnings.length, 0, result.warnings.join("; "));
    assert.ok(result.volumes[0] < 24000);
    assert.ok(result.volumes[0] > 5000);
    assert.ok(topologyOf(doc).faces.length > 6);
  });

  it("rebuilds an open shell after the box depth changes", () => {
    const base = boxDocument();
    const top = faceRefs(base, (face) => face.normal.z > 0.99);
    const doc = cloneDoc(base);
    doc.features.push({
      id: "shell1",
      type: "shell",
      name: "Shell",
      targetBodyId: "box1",
      thickness: 2,
      faces: top,
    });
    const box = doc.features[0];
    if (box.type === "box") box.depth = 36;
    const rebuilt = volumeOf(doc);
    assert.equal(rebuilt.warnings.length, 0, rebuilt.warnings.join("; "));
    assert.ok(rebuilt.volumes[0] < 40 * 36 * 20);
  });

  it("creates a closed shell when no faces are opened", () => {
    const doc = boxDocument();
    doc.features.push({
      id: "shell1",
      type: "shell",
      name: "Shell",
      targetBodyId: "box1",
      thickness: 2,
      faces: "closed",
    });
    const result = volumeOf(doc);
    assert.equal(result.warnings.length, 0, result.warnings.join("; "));
    assert.ok(result.volumes[0] < 24000);
    assert.equal(topologyOf(doc).faces.length, 6);
  });

  it("reports a clear error when shell thickness is too large", () => {
    const base = boxDocument();
    const top = faceRefs(base, (face) => face.normal.z > 0.99);
    const doc = cloneDoc(base);
    doc.features.push({
      id: "shell1",
      type: "shell",
      name: "Shell",
      targetBodyId: "box1",
      thickness: 20,
      faces: top,
    });
    const result = volumeOf(doc);
    assert.equal(result.bodyCount, 1);
    assert.ok(Math.abs(result.volumes[0] - 24000) < 1e-6);
    assert.match(result.warnings[0] ?? "", /Shell failed/i);
  });

  it("joins two overlapping boxes", () => {
    const doc = twoBoxDocument();
    doc.features.push({
      id: "bool1",
      type: "boolean",
      name: "Join",
      operation: "join",
      targetBodyId: "box1",
      toolBodyIds: ["box2"],
      keepTools: false,
    });
    const result = volumeOf(doc);
    assert.equal(result.warnings.length, 0, result.warnings.join("; "));
    assert.equal(result.bodyCount, 1);
    assert.ok(Math.abs(result.volumes[0] - 14000) < 1e-4);
  });

  it("cuts one box from another", () => {
    const doc = twoBoxDocument();
    doc.features.push({
      id: "bool1",
      type: "boolean",
      name: "Cut",
      operation: "cut",
      targetBodyId: "box1",
      toolBodyIds: ["box2"],
      keepTools: false,
    });
    const result = volumeOf(doc);
    assert.equal(result.warnings.length, 0, result.warnings.join("; "));
    assert.equal(result.bodyCount, 1);
    assert.ok(Math.abs(result.volumes[0] - 6000) < 1e-4);
  });

  it("intersects two overlapping boxes", () => {
    const doc = twoBoxDocument();
    doc.features.push({
      id: "bool1",
      type: "boolean",
      name: "Intersect",
      operation: "intersect",
      targetBodyId: "box1",
      toolBodyIds: ["box2"],
      keepTools: false,
    });
    const result = volumeOf(doc);
    assert.equal(result.warnings.length, 0, result.warnings.join("; "));
    assert.equal(result.bodyCount, 1);
    assert.ok(Math.abs(result.volumes[0] - 2000) < 1e-4);
  });

  it("rebuilds a cut after the tool body is moved by changing its origin", () => {
    const doc = twoBoxDocument();
    doc.features.push({
      id: "bool1",
      type: "boolean",
      name: "Cut",
      operation: "cut",
      targetBodyId: "box1",
      toolBodyIds: ["box2"],
      keepTools: false,
    });
    const tool = doc.features[1];
    if (tool.type === "box") tool.origin = { x: 15, y: 15, z: 0 };
    const result = volumeOf(doc);
    assert.equal(result.warnings.length, 0, result.warnings.join("; "));
    assert.ok(Math.abs(result.volumes[0] - 7500) < 1e-4);
  });

  it("undoes and redoes a fillet through the document store", () => {
    const store = new DocumentStore(boxDocument());
    store.commit((doc) => {
      doc.features.push({
        id: "fillet1",
        type: "fillet",
        name: "Fillet",
        targetBodyId: "box1",
        radius: 2,
        edges: "all",
      });
    });
    const filleted = volumeOf(store.doc);
    assert.equal(filleted.warnings.length, 0);
    assert.ok(filleted.volumes[0] < 24000);

    assert.equal(store.undo(), true);
    const undone = volumeOf(store.doc);
    assert.equal(store.doc.features.some((feature) => feature.type === "fillet"), false);
    assert.ok(Math.abs(undone.volumes[0] - 24000) < 1e-6);

    assert.equal(store.redo(), true);
    const redone = volumeOf(store.doc);
    assert.equal(store.doc.features.some((feature) => feature.type === "fillet"), true);
    assert.ok(Math.abs(redone.volumes[0] - filleted.volumes[0]) < 1e-6);
  });

  it("undoes and redoes chamfer, shell, and boolean features", () => {
    const store = new DocumentStore(twoBoxDocument());
    store.commit((doc) => {
      doc.features.push({
        id: "bool1",
        type: "boolean",
        name: "Join",
        operation: "join",
        targetBodyId: "box1",
        toolBodyIds: ["box2"],
        keepTools: false,
      });
    });
    store.commit((doc) => {
      doc.features.push({
        id: "chamfer1",
        type: "chamfer",
        name: "Chamfer",
        targetBodyId: "box1",
        distance: 1,
        edges: "all",
      });
    });
    store.commit((doc) => {
      const faces = faceRefs(store.doc, (face) => face.normal.z > 0.9);
      doc.features.push({
        id: "shell1",
        type: "shell",
        name: "Shell",
        targetBodyId: "box1",
        thickness: 1,
        faces: faces.length ? faces : "closed",
      });
    });

    const finished = volumeOf(store.doc);
    assert.equal(finished.warnings.length, 0, finished.warnings.join("; "));
    assert.equal(store.doc.features.length, 5);

    assert.equal(store.undo(), true);
    assert.equal(store.doc.features.some((feature) => feature.type === "shell"), false);
    assert.equal(volumeOf(store.doc).warnings.length, 0);

    assert.equal(store.undo(), true);
    assert.equal(store.doc.features.some((feature) => feature.type === "chamfer"), false);

    assert.equal(store.undo(), true);
    assert.equal(store.doc.features.length, 2);
    assert.equal(volumeOf(store.doc).bodyCount, 2);

    assert.equal(store.redo(), true);
    assert.equal(store.redo(), true);
    assert.equal(store.redo(), true);
    assert.equal(store.doc.features.length, 5);
    const restored = volumeOf(store.doc);
    assert.equal(restored.warnings.length, 0, restored.warnings.join("; "));
    assert.ok(Math.abs(restored.volumes[0] - finished.volumes[0]) < 1e-4);
  });

  it("still produces a mesh for a filleted solid", () => {
    const doc = boxDocument();
    doc.features.push({
      id: "fillet1",
      type: "fillet",
      name: "Fillet",
      targetBodyId: "box1",
      radius: 2,
      edges: "all",
    });
    const shape = firstBodyShape(doc);
    assert.ok(shape.faces.length > 6);
    const mesh = meshCounts(doc);
    assert.equal(mesh.warnings.length, 0);
    assert.ok(mesh.faces > 6);
  });
});
