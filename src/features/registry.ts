import type { Feature, FeatureType } from "../document/types";

/**
 * Feature handlers are the main extension point for later solids work.
 * Add a new FeatureType to the document union, register a handler here,
 * and teach the kernel rebuild switch how to evaluate it.
 */
export interface FeatureDefinition {
  type: FeatureType;
  label: string;
  createsSolid: boolean;
}

export const FEATURE_DEFINITIONS: Record<FeatureType, FeatureDefinition> = {
  sketch: { type: "sketch", label: "Sketch", createsSolid: false },
  extrude: { type: "extrude", label: "Extrude", createsSolid: true },
  revolve: { type: "revolve", label: "Revolve", createsSolid: true },
  box: { type: "box", label: "Box", createsSolid: true },
  cylinder: { type: "cylinder", label: "Cylinder", createsSolid: true },
  sphere: { type: "sphere", label: "Sphere", createsSolid: true },
  fillet: { type: "fillet", label: "Fillet", createsSolid: true },
  chamfer: { type: "chamfer", label: "Chamfer", createsSolid: true },
  shell: { type: "shell", label: "Shell", createsSolid: true },
  boolean: { type: "boolean", label: "Combine", createsSolid: true },
};

export function featureLabel(feature: Feature): string {
  return FEATURE_DEFINITIONS[feature.type]?.label ?? feature.type;
}

/** Reserved names for features planned after this foundation. */
export const PLANNED_FEATURE_TYPES = [
  "pattern",
  "mirror",
  "hole",
  "sweep",
  "loft",
] as const;

export function isModifyingFeature(feature: Feature): boolean {
  return (
    feature.type === "fillet" ||
    feature.type === "chamfer" ||
    feature.type === "shell" ||
    feature.type === "boolean"
  );
}
