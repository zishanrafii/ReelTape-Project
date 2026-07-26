import { saveProject, saveVersionSnapshot } from './projectStore.js';

// Periodically persists the current project state. Debounced/interval-based
// rather than on every tick, so it doesn't thrash IndexedDB while dragging
// a slider.
//
// Phase 8 additions:
// - "Background save": also saves immediately when the tab is hidden/about
//   to unload (visibilitychange/pagehide), so switching apps or closing the
//   tab doesn't lose the last few seconds of work between intervals.
// - Version snapshots: every `versionIntervalMs`, in addition to the plain
//   autosave, a full copy of the project is written to the versions store
//   (see projectStore.js) so History/Restore has real past states to offer.
export class AutoSaver {
  constructor(getProjectSnapshot, { intervalMs = 20000, versionIntervalMs = 5 * 60 * 1000 } = {}) {
    this.getProjectSnapshot = getProjectSnapshot;
    this.intervalMs = intervalMs;
    this.versionIntervalMs = versionIntervalMs;
    this._timer = null;
    this._versionTimer = null;
    this.lastSavedAt = null;
    this.lastVersionAt = null;
    this.onSave = null; // optional callback(project)
    this._onVisibility = () => { if (document.visibilityState === 'hidden') this.saveNow(); };
    this._onPageHide = () => { this.saveNow(); };
  }

  start() {
    this.stop();
    this._timer = setInterval(() => this.saveNow(), this.intervalMs);
    this._versionTimer = setInterval(() => this.saveVersionNow(), this.versionIntervalMs);
    document.addEventListener('visibilitychange', this._onVisibility);
    window.addEventListener('pagehide', this._onPageHide);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    if (this._versionTimer) clearInterval(this._versionTimer);
    this._timer = null;
    this._versionTimer = null;
    document.removeEventListener('visibilitychange', this._onVisibility);
    window.removeEventListener('pagehide', this._onPageHide);
  }

  async saveNow() {
    const project = this.getProjectSnapshot();
    if (!project) return;
    project.updatedAt = Date.now();
    await saveProject(project);
    this.lastSavedAt = project.updatedAt;
    if (this.onSave) this.onSave(project);
  }

  async saveVersionNow() {
    const project = this.getProjectSnapshot();
    if (!project) return;
    project.updatedAt = Date.now();
    await saveProject(project);
    await saveVersionSnapshot(project);
    this.lastSavedAt = project.updatedAt;
    this.lastVersionAt = project.updatedAt;
    if (this.onSave) this.onSave(project);
  }
}
