import type { SketchTool, WorkspaceMode } from "../document/types";
import { ICONS, type IconName } from "./icons";

export interface CommandButton {
  label: string;
  icon: IconName;
  shortcut?: string;
  action?: string;
  tool?: SketchTool;
  primary?: boolean;
}

export interface CommandGroup {
  id: string;
  label: string;
  commands: CommandButton[];
}

export const MODEL_GROUPS: CommandGroup[] = [
  {
    id: "file",
    label: "File",
    commands: [
      { label: "New", icon: "newFile", action: "new", shortcut: "Ctrl+N" },
      { label: "Open", icon: "open", action: "open", shortcut: "Ctrl+O" },
      { label: "Save", icon: "save", action: "save", shortcut: "Ctrl+S" },
    ],
  },
  {
    id: "edit",
    label: "Edit",
    commands: [
      { label: "Undo", icon: "undo", action: "undo", shortcut: "Ctrl+Z" },
      { label: "Redo", icon: "redo", action: "redo", shortcut: "Ctrl+Y" },
      { label: "Delete", icon: "delete", action: "delete-selected", shortcut: "Del" },
    ],
  },
  {
    id: "sketch",
    label: "Sketch",
    commands: [{ label: "Create Sketch", icon: "sketch", action: "create-sketch", shortcut: "S" }],
  },
  {
    id: "create",
    label: "Create",
    commands: [
      { label: "Extrude", icon: "extrude", action: "extrude", shortcut: "E" },
      { label: "Revolve", icon: "revolve", action: "revolve", shortcut: "R" },
    ],
  },
  {
    id: "solids",
    label: "Solids",
    commands: [
      { label: "Box", icon: "box", action: "box", shortcut: "B" },
      { label: "Cylinder", icon: "cylinder", action: "cylinder", shortcut: "C" },
      { label: "Sphere", icon: "sphere", action: "sphere", shortcut: "O" },
    ],
  },
  {
    id: "insert",
    label: "Insert",
    commands: [{ label: "Import STL", icon: "import", action: "import-stl", shortcut: "Ctrl+I" }],
  },
  {
    id: "export",
    label: "Export",
    commands: [
      { label: "STL", icon: "export", action: "export-stl", shortcut: "Ctrl+E" },
      { label: "STEP", icon: "export", action: "export-step", shortcut: "Ctrl+Shift+E" },
    ],
  },
  {
    id: "view",
    label: "View",
    commands: [{ label: "Fit", icon: "fit", action: "fit", shortcut: "F" }],
  },
];

export const SKETCH_GROUPS: CommandGroup[] = [
  {
    id: "draw",
    label: "Create",
    commands: [
      { label: "Select", icon: "select", tool: "select", shortcut: "V" },
      { label: "Line", icon: "line", tool: "line", shortcut: "L" },
      { label: "Rectangle", icon: "rectangle", tool: "rectangle", shortcut: "R" },
      { label: "Circle", icon: "circle", tool: "circle", shortcut: "C" },
    ],
  },
  {
    id: "constrain",
    label: "Constrain",
    commands: [{ label: "Dimension", icon: "dimension", tool: "dimension", shortcut: "D" }],
  },
  {
    id: "finish",
    label: "Finish",
    commands: [
      { label: "Finish Sketch", icon: "finish", action: "finish-sketch", shortcut: "Enter", primary: true },
      { label: "Cancel", icon: "cancel", action: "cancel-sketch", shortcut: "Esc" },
    ],
  },
];

export const SHORTCUT_HELP: { keys: string; action: string; scope: string }[] = [
  { keys: "Ctrl+N", action: "New document", scope: "Model" },
  { keys: "Ctrl+O", action: "Open project", scope: "Model" },
  { keys: "Ctrl+S", action: "Save project", scope: "Any" },
  { keys: "Ctrl+Z", action: "Undo", scope: "Any" },
  { keys: "Ctrl+Y / Ctrl+Shift+Z", action: "Redo", scope: "Any" },
  { keys: "S", action: "Create Sketch", scope: "Model" },
  { keys: "E", action: "Extrude", scope: "Model" },
  { keys: "R", action: "Revolve", scope: "Model" },
  { keys: "B", action: "Box", scope: "Model" },
  { keys: "C", action: "Cylinder", scope: "Model" },
  { keys: "O", action: "Sphere", scope: "Model" },
  { keys: "Ctrl+I", action: "Import STL", scope: "Model" },
  { keys: "Ctrl+E", action: "Export STL", scope: "Model" },
  { keys: "Ctrl+Shift+E", action: "Export STEP", scope: "Model" },
  { keys: "F", action: "Fit view", scope: "Any" },
  { keys: "Delete", action: "Delete selected feature", scope: "Model" },
  { keys: "V", action: "Select", scope: "Sketch" },
  { keys: "L", action: "Line", scope: "Sketch" },
  { keys: "R", action: "Rectangle", scope: "Sketch" },
  { keys: "C", action: "Circle", scope: "Sketch" },
  { keys: "D", action: "Dimension", scope: "Sketch" },
  { keys: "Enter", action: "Finish Sketch", scope: "Sketch" },
  { keys: "Esc", action: "Cancel draft / return to Select", scope: "Any" },
  { keys: "?", action: "Shortcut list", scope: "Any" },
];

export function groupsForMode(mode: WorkspaceMode): CommandGroup[] {
  return mode === "sketch" ? SKETCH_GROUPS : MODEL_GROUPS;
}

export function commandTitle(command: CommandButton): string {
  return command.shortcut ? `${command.label} (${command.shortcut})` : command.label;
}

export function commandIcon(command: CommandButton): string {
  return ICONS[command.icon];
}
