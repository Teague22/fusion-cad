import type { CadDocument } from "./types";

export function createEmptyDocument(name = "Untitled"): CadDocument {
  return {
    format: "fusion-cad",
    version: 1,
    name,
    units: "mm",
    sketches: [],
    features: [],
  };
}

export function cloneDocument(doc: CadDocument): CadDocument {
  return structuredClone(doc);
}
