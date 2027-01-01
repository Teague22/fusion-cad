import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEmptyDocument } from "../src/document/create";
import { DocumentStore } from "../src/document/store";

describe("document store", () => {
  it("undoes and redoes committed feature edits", () => {
    const store = new DocumentStore(createEmptyDocument());
    store.commit((doc) => {
      doc.features.push({
        id: "box1",
        type: "box",
        name: "Box",
        width: 10,
        depth: 10,
        height: 10,
        origin: { x: 0, y: 0, z: 0 },
      });
    });
    store.commit((doc) => {
      doc.features.push({
        id: "fillet1",
        type: "fillet",
        name: "Fillet",
        targetBodyId: "box1",
        radius: 1,
        edges: "all",
      });
    });
    assert.equal(store.doc.features.length, 2);
    assert.equal(store.undo(), true);
    assert.equal(store.doc.features.length, 1);
    assert.equal(store.redo(), true);
    assert.equal(store.doc.features[1]?.type, "fillet");
  });
});
