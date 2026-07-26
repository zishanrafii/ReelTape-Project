// Generic snapshot-based undo/redo stack. Each entry is a plain-object
// snapshot (from project.serialize()); undo/redo just swap the app back to
// a previous snapshot rather than trying to invert individual operations —
// simpler and far less error-prone for a mixer with many interacting knobs.
export class UndoStack {
  constructor({ limit = 50 } = {}) {
    this.past = [];
    this.future = [];
    this.limit = limit;
  }

  push(snapshot) {
    this.past.push(snapshot);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  canUndo() { return this.past.length > 1; }
  canRedo() { return this.future.length > 0; }

  undo() {
    if (!this.canUndo()) return null;
    const current = this.past.pop();
    this.future.push(current);
    return this.past[this.past.length - 1];
  }

  redo() {
    if (!this.canRedo()) return null;
    const next = this.future.pop();
    this.past.push(next);
    return next;
  }
}
