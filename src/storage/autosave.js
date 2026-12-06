import { saveProject, saveVersionSnapshot } from './projectStore.js';
import { classifySaveError } from './saveErrors.js';
import { requestPersistentStorage } from './persistence.js';

// Periodically persists the current project state. Debounced/interval-based
// rather than on every tick, so it doesn't thrash IndexedDB while dragging
// a slider.
//
// Phase 8: "Background save" (visibilitychange/pagehide) and version snapshots
// every `versionIntervalMs`.
//
// Phase 3 / Prompt 02 (Task 5) — reliability:
// - EVERY save goes through one guarded runner (_run). Nothing here can reject, so a failed save
//   can no longer become an unhandled promise rejection from a timer or event handler.
// - A visible status model (SAVE_STATE) that only says "saved" after the write actually succeeded.
//   A failure keeps the state at "error" until a later save really succeeds.
// - Failures are classified (quota / too large / storage blocked / unknown) into plain-language
//   messages, reported once per failure episode via onFailure, retried with backoff, and can be
//   retried by hand with retryNow().
// - A watchdog turns a save that never settles into a failure instead of wedging every later save.
// - Persistent storage is requested once, after the first successful save.
//
// The actual work is injected as `tasks` (the app serializes its live workspace); each task returns
// the saved project, or null/undefined when there was nothing to save.

export const SAVE_STATE = Object.freeze({ IDLE: 'idle', DIRTY: 'dirty', SAVING: 'saving', SAVED: 'saved', ERROR: 'error' });

export class AutoSaver {
  constructor(getProjectSnapshot, opts = {}) {
    const {
      intervalMs = 20000, versionIntervalMs = 5 * 60 * 1000,
      tasks = null, classify = classifySaveError,
      retryDelaysMs = [2000, 5000, 15000, 30000, 60000], debounceMs = 1500, taskTimeoutMs = 120000,
      onStatus = null, onFailure = null, onRecovered = null,
      requestPersistent = requestPersistentStorage,
      doc = globalThis.document, win = globalThis.window, now = Date.now,
      timers = {
        setTimeout: (...a) => globalThis.setTimeout(...a), clearTimeout: (...a) => globalThis.clearTimeout(...a),
        setInterval: (...a) => globalThis.setInterval(...a), clearInterval: (...a) => globalThis.clearInterval(...a)
      }
    } = opts;
    this.getProjectSnapshot = getProjectSnapshot;
    this.intervalMs = intervalMs;
    this.versionIntervalMs = versionIntervalMs;
    this.tasks = tasks || {
      // Legacy default: snapshot -> write (kept so existing callers/tests of the old API still work).
      save: async () => { const p = this.getProjectSnapshot(); if (!p) return null; p.updatedAt = this.now(); await saveProject(p); return p; },
      saveVersion: async () => { const p = this.getProjectSnapshot(); if (!p) return null; p.updatedAt = this.now(); await saveProject(p); await saveVersionSnapshot(p); return p; }
    };
    this.classify = classify; this.retryDelaysMs = retryDelaysMs; this.debounceMs = debounceMs; this.taskTimeoutMs = taskTimeoutMs;
    this.onStatus = onStatus; this.onFailure = onFailure; this.onRecovered = onRecovered;
    this.requestPersistent = requestPersistent;
    this.doc = doc; this.win = win; this.now = now; this.timers = timers;

    this._timer = null; this._versionTimer = null; this._retryTimer = null; this._debounceTimer = null;
    this._inFlight = null; this._persistTried = false; this._failureEpisode = false;
    this.lastSavedAt = null; this.lastVersionAt = null;
    this.onSave = null; // optional callback(project)
    this.status = { state: SAVE_STATE.IDLE, savedAt: null, attempts: 0, error: null, retryInMs: null, persistent: null, versionSaved: false };
    this._onVisibility = () => { if (this.doc && this.doc.visibilityState === 'hidden') this.saveNow(); };
    this._onPageHide = () => { this.saveNow(); };
  }

  start() {
    this.stop();
    this._timer = this.timers.setInterval(() => { this.saveNow(); }, this.intervalMs);
    this._versionTimer = this.timers.setInterval(() => { this.saveVersionNow(); }, this.versionIntervalMs);
    if (this.doc && this.doc.addEventListener) this.doc.addEventListener('visibilitychange', this._onVisibility);
    if (this.win && this.win.addEventListener) this.win.addEventListener('pagehide', this._onPageHide);
  }

  stop() {
    [this._timer, this._versionTimer].forEach((t) => { if (t) this.timers.clearInterval(t); });
    [this._retryTimer, this._debounceTimer].forEach((t) => { if (t) this.timers.clearTimeout(t); });
    this._timer = this._versionTimer = this._retryTimer = this._debounceTimer = null;
    if (this.doc && this.doc.removeEventListener) this.doc.removeEventListener('visibilitychange', this._onVisibility);
    if (this.win && this.win.removeEventListener) this.win.removeEventListener('pagehide', this._onPageHide);
  }

  // ---- public save entry points (none of these ever reject) ----
  saveNow() { return this._run('save', this.tasks.save); }
  saveVersionNow() { return this._run('version', this.tasks.saveVersion); }
  // Manual "Save" button: same guarded path, so the status badge reflects it too.
  saveManual(task) { return this._run('manual', task || this.tasks.save, { wait: true }); }
  // Retry now, cancelling any pending backoff timer.
  retryNow() { this._clearRetry(); return this._run('retry', this.tasks.save, { wait: true }); }

  // Something changed (chord edit, lyrics edit, ...): show "Unsaved changes" immediately and save
  // after a short quiet period, instead of waiting for the next 20 s tick.
  markDirty() {
    if (this.status.state !== SAVE_STATE.SAVING && this.status.state !== SAVE_STATE.ERROR) this._set({ state: SAVE_STATE.DIRTY });
    if (this._debounceTimer) this.timers.clearTimeout(this._debounceTimer);
    this._debounceTimer = this.timers.setTimeout(() => { this._debounceTimer = null; this.saveNow(); }, this.debounceMs);
  }

  // ---- internals ----
  _set(patch) {
    this.status = { ...this.status, ...patch };
    if (this.onStatus) { try { this.onStatus(this.status); } catch (e) { console.error('save status listener failed', e); } }
  }

  _clearRetry() { if (this._retryTimer) { this.timers.clearTimeout(this._retryTimer); this._retryTimer = null; } }

  _withWatchdog(promise) {
    if (!this.taskTimeoutMs) return promise;
    let t;
    const timeout = new Promise((_, reject) => {
      t = this.timers.setTimeout(() => { const e = new Error('Saving did not finish in time.'); e.name = 'SaveTimeoutError'; reject(e); }, this.taskTimeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => this.timers.clearTimeout(t));
  }

  async _run(kind, task, { wait = false } = {}) {
    if (typeof task !== 'function') return { ok: false, skipped: true };
    if (this._inFlight) {
      if (!wait) return { ok: false, skipped: true, reason: 'busy' };
      await this._inFlight.catch(() => {}); // _inFlight never rejects, but be safe
    }
    const run = this._execute(kind, task);
    this._inFlight = run;
    try { return await run; } finally { if (this._inFlight === run) this._inFlight = null; }
  }

  async _execute(kind, task) {
    if (this._debounceTimer && kind !== 'save') { this.timers.clearTimeout(this._debounceTimer); this._debounceTimer = null; }
    const before = this.status;
    const wasError = before.state === SAVE_STATE.ERROR;
    this._set({ state: SAVE_STATE.SAVING, retryInMs: null });
    let result;
    try {
      result = await this._withWatchdog(Promise.resolve().then(task));
    } catch (err) {
      return this._failed(err);
    }
    if (result && result.busy === true) {
      // The task declined to run right now (e.g. a project is being opened). That says nothing about
      // whether the last save worked, so the previous status - including an error - is kept as is.
      this._set({ state: before.state, retryInMs: before.retryInMs });
      return { ok: false, skipped: true, reason: 'busy' };
    }
    if (result === null || result === undefined) {
      // Nothing needed saving: the workspace equals what was last saved successfully.
      this._clearRetry(); this._failureEpisode = false;
      this._set({ state: this.status.savedAt ? SAVE_STATE.SAVED : SAVE_STATE.IDLE, error: null, attempts: 0, retryInMs: null });
      return { ok: true, skipped: true };
    }
    const savedAt = Number.isFinite(result.updatedAt) ? result.updatedAt : this.now();
    this.lastSavedAt = savedAt;
    if (kind === 'version') this.lastVersionAt = savedAt;
    this._clearRetry();
    this._failureEpisode = false;
    this._set({ state: SAVE_STATE.SAVED, savedAt, error: null, attempts: 0, retryInMs: null, versionSaved: kind === 'version' });
    if (this.onSave) { try { this.onSave(result); } catch (e) { console.error('onSave listener failed', e); } }
    if (wasError && this.onRecovered) { try { this.onRecovered(this.status); } catch (e) { console.error('onRecovered listener failed', e); } }
    this._requestPersistentOnce();
    return { ok: true, project: result };
  }

  _failed(err) {
    console.error('[ReelTape] save failed:', err); // never swallowed silently
    const info = this.classify(err, { audioBytes: err && err.audioBytes });
    const attempts = this.status.attempts + 1;
    const delay = info.retryable ? this.retryDelaysMs[Math.min(attempts - 1, this.retryDelaysMs.length - 1)] : null;
    this._set({ state: SAVE_STATE.ERROR, error: info, attempts, retryInMs: delay });
    const firstInEpisode = !this._failureEpisode;
    this._failureEpisode = true;
    if (this.onFailure) { try { this.onFailure(info, { firstInEpisode, attempts }); } catch (e) { console.error('onFailure listener failed', e); } }
    this._clearRetry();
    if (delay !== null) this._retryTimer = this.timers.setTimeout(() => { this._retryTimer = null; this.saveNow(); }, delay);
    return { ok: false, error: err, info, firstInEpisode };
  }

  // A different project was opened/created: forget the previous project's save state and timers.
  reset() {
    this._clearRetry();
    if (this._debounceTimer) { this.timers.clearTimeout(this._debounceTimer); this._debounceTimer = null; }
    this._failureEpisode = false;
    this._set({ state: SAVE_STATE.IDLE, savedAt: null, attempts: 0, error: null, retryInMs: null, versionSaved: false });
  }

  _requestPersistentOnce() {
    if (this._persistTried) return;
    this._persistTried = true;
    Promise.resolve().then(() => this.requestPersistent())
      .then((r) => this._set({ persistent: r ? !!r.persisted : false }))
      .catch((e) => console.warn('Persistent storage request failed', e));
  }
}

// Human-readable text for a status object (used by the UI; pure so it can be tested).
export function describeSaveStatus(status, { formatTime = (t) => new Date(t).toLocaleTimeString() } = {}) {
  switch (status.state) {
    case SAVE_STATE.SAVING: return { text: 'Saving…', tone: 'info' };
    case SAVE_STATE.DIRTY: return { text: 'Unsaved changes…', tone: 'warning' };
    case SAVE_STATE.ERROR: {
      const e = status.error || {};
      const retry = status.retryInMs ? ` Retrying in ${Math.ceil(status.retryInMs / 1000)} s.` : '';
      return { text: `⚠ NOT SAVED: ${e.title || "Couldn't save"}.${retry}`, tone: 'error' };
    }
    case SAVE_STATE.SAVED: return { text: `${status.versionSaved ? 'Saved + version' : 'Saved'} ${formatTime(status.savedAt)}`, tone: 'success' };
    default: return { text: '', tone: 'neutral' };
  }
}
