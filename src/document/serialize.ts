import { downloadBlob, safeFilename } from "../io/download";
import type { CadDocument, MeshFeature } from "./types";

function isMeshFeature(value: unknown): value is MeshFeature {
  if (!value || typeof value !== "object") return false;
  const feature = value as Partial<MeshFeature>;
  return (
    feature.type === "mesh" &&
    Array.isArray(feature.positions) &&
    Array.isArray(feature.indices)
  );
}

export function serializeDocument(doc: CadDocument): string {
  return JSON.stringify(doc, null, 2);
}

export function parseDocument(text: string): CadDocument {
  const data = JSON.parse(text) as Partial<CadDocument>;
  if (data.format !== "fusion-cad" || data.version !== 1) {
    throw new Error("This file is not a Fusion CAD v1 project.");
  }
  if (!Array.isArray(data.sketches) || !Array.isArray(data.features)) {
    throw new Error("Project file is missing sketches or features.");
  }
  for (const feature of data.features) {
    if ((feature as { type?: string }).type === "mesh" && !isMeshFeature(feature)) {
      throw new Error("A mesh body in this project is missing triangle data.");
    }
  }
  return {
    format: "fusion-cad",
    version: 1,
    name: data.name || "Untitled",
    units: "mm",
    sketches: data.sketches,
    features: data.features,
  };
}

export function downloadDocument(doc: CadDocument): void {
  const blob = new Blob([serializeDocument(doc)], { type: "application/json" });
  downloadBlob(`${safeFilename(doc.name)}.fusioncad.json`, blob);
}

export async function readDocumentFile(file: File): Promise<CadDocument> {
  const text = await file.text();
  return parseDocument(text);
}

const STORAGE_KEY = "fusion-cad:autosave";

export function autosaveDocument(doc: CadDocument): void {
  try {
    localStorage.setItem(STORAGE_KEY, serializeDocument(doc));
  } catch {
    // Ignore quota errors; download/upload remains the source of truth.
  }
}

export function loadAutosave(): CadDocument | null {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    return text ? parseDocument(text) : null;
  } catch {
    return null;
  }
}
