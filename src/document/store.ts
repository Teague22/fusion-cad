import { cloneDocument, createEmptyDocument } from "./create";
import type { CadDocument } from "./types";

type Listener = () => void;

export class DocumentStore {
  private document: CadDocument;
  private undoStack: CadDocument[] = [];
  private redoStack: CadDocument[] = [];
  private listeners = new Set<Listener>();
  dirty = false;

  constructor(initial?: CadDocument) {
    this.document = initial ? cloneDocument(initial) : createEmptyDocument();
  }

  get doc(): CadDocument {
    return this.document;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  replace(doc: CadDocument, markDirty = true): void {
    this.document = cloneDocument(doc);
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = markDirty;
    this.emit();
  }

  commit(mutator: (doc: CadDocument) => void): void {
    this.undoStack.push(cloneDocument(this.document));
    this.redoStack = [];
    mutator(this.document);
    this.dirty = true;
    this.emit();
  }

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) return false;
    this.redoStack.push(cloneDocument(this.document));
    this.document = previous;
    this.dirty = true;
    this.emit();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(cloneDocument(this.document));
    this.document = next;
    this.dirty = true;
    this.emit();
    return true;
  }

  markClean(): void {
    this.dirty = false;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
