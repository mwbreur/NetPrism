/* =============================================================================
 *  BOUNDED UNDO / REDO HISTORY FOR TOPOLOGY EDITING
 *  -----------------------------------------------------------------------------
 *  Stores deep-cloned topology snapshots (default max 50 entries).
 *  Each completed edit or 3D drag pushes one snapshot; importing or resetting
 *  clears history so stale snapshots can never replay into a new topology.
 * ========================================================================== */

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

export class TopologyHistory {
  constructor(maxEntries = 50) {
    this.maxEntries = Math.max(1, maxEntries);
    this.past = [];
    this.future = [];
    this.current = null;
  }

  /** Initializes or resets history to a fresh baseline (e.g. on load, import, or reset). */
  reset(snapshot) {
    this.past = [];
    this.future = [];
    this.current = snapshot ? clone(snapshot) : null;
  }

  /** Records a new committed state (clears redo stack and bounds past length). */
  push(snapshot) {
    const next = clone(snapshot);
    if (this.current !== null) {
      this.past.push(this.current);
      if (this.past.length > this.maxEntries) {
        this.past.splice(0, this.past.length - this.maxEntries);
      }
    }
    this.current = next;
    this.future = [];
  }

  get canUndo() {
    return this.past.length > 0;
  }

  get canRedo() {
    return this.future.length > 0;
  }

  undo() {
    if (!this.canUndo) return null;
    if (this.current !== null) this.future.push(this.current);
    this.current = this.past.pop();
    return clone(this.current);
  }

  redo() {
    if (!this.canRedo) return null;
    if (this.current !== null) this.past.push(this.current);
    this.current = this.future.pop();
    return clone(this.current);
  }
}
