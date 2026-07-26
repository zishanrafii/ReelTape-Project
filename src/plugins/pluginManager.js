// src/plugins/pluginManager.js
//
// Phase 11 — Plugin Architecture: the central registry.
//
// Lifecycle of a plugin, start to finish:
//   register()   -> validated, stored, status = 'registered' (inert: not
//                    wired into any effect chain / instrument list / theme
//                    switcher yet)
//   activate()   -> the type-specific adapter (see adapters/*.js) wires it
//                    into the live app (EFFECT_REGISTRY, INSTRUMENT_PRESETS,
//                    or the theme list), status = 'active'
//   deactivate() -> the adapter un-wires it again, status = 'registered'
//   unregister() -> deactivates if needed, then removed entirely
//
// Every transition emits an event other modules (the Plugin Manager UI,
// app.js's dropdown builders) can subscribe to via on(event, cb), so the
// rest of the app never needs to poll.
//
// Enable/disable state is persisted to localStorage so a plugin a user
// disabled stays disabled after a reload — same pattern as ui/theme.js's
// STORAGE_KEY approach elsewhere in this codebase.

import { validateManifest, PluginValidationError } from './manifest.js';

const STORAGE_KEY = 'reeltape-plugins-state';

function loadPersistedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePersistedState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // best-effort only — a full storage quota shouldn't break plugin use
  }
}

class PluginManager {
  constructor() {
    this._plugins = new Map(); // id -> { manifest, status, adapter, error }
    this._adapters = {};       // type -> { activate(manifest), deactivate(manifest) }
    this._listeners = new Map(); // event -> Set<fn>
    this._persisted = loadPersistedState();
  }

  // Adapters register themselves here once, at bootstrap (see
  // adapters/*.js + plugins/index.js). This keeps the manager itself free
  // of any knowledge of EFFECT_REGISTRY / INSTRUMENT_PRESETS / theme.js.
  registerAdapter(type, adapter) {
    this._adapters[type] = adapter;
  }

  on(event, cb) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(cb);
    return () => this._listeners.get(event)?.delete(cb);
  }

  _emit(event, payload) {
    (this._listeners.get(event) || new Set()).forEach((cb) => {
      try { cb(payload); } catch (e) { console.error(`[plugins] listener for "${event}" threw`, e); }
    });
    (this._listeners.get('*') || new Set()).forEach((cb) => {
      try { cb({ event, ...payload }); } catch (e) { console.error('[plugins] wildcard listener threw', e); }
    });
  }

  list() {
    return [...this._plugins.values()].map((p) => ({
      id: p.manifest.id, type: p.manifest.type, name: p.manifest.name,
      version: p.manifest.version, author: p.manifest.author || null,
      description: p.manifest.description || '', status: p.status,
      sandbox: p.manifest.worklet ? 'audioworklet' : (p.manifest.sandboxedPatch ? 'worker' : 'none'),
      error: p.error ? String(p.error.message || p.error) : null,
      builtin: !!p.manifest.builtin
    }));
  }

  get(id) {
    return this._plugins.get(id) || null;
  }

  // Registers a plugin manifest. Does NOT activate it — see `enabledByDefault`
  // for what happens next. Throws PluginValidationError on a malformed
  // manifest so a broken plugin can never silently do nothing.
  register(manifest, { enabledByDefault = true } = {}) {
    validateManifest(manifest);
    if (this._plugins.has(manifest.id)) {
      throw new PluginValidationError(`Plugin id "${manifest.id}" is already registered`, manifest);
    }
    const entry = { manifest, status: 'registered', error: null };
    this._plugins.set(manifest.id, entry);
    this._emit('register', { id: manifest.id, manifest });

    const persistedFlag = this._persisted[manifest.id];
    const shouldEnable = persistedFlag === undefined ? enabledByDefault : persistedFlag === 'enabled';
    if (shouldEnable) {
      this.activate(manifest.id);
    } else {
      this._emit('change', { id: manifest.id });
    }
    return entry;
  }

  // Adapters may activate synchronously (theme plugins, plain-function
  // effect/instrument plugins) or asynchronously (anything that spins up a
  // sandbox first — see instrumentPluginAdapter.js computing a patch in a
  // Worker before it can register a make() factory). Either is supported:
  // while an async activation is in flight, status is 'activating', and a
  // 'change' event fires again once it settles.
  activate(id) {
    const entry = this._plugins.get(id);
    if (!entry) throw new PluginValidationError(`Cannot activate unknown plugin "${id}"`, { id });
    if (entry.status === 'active' || entry.status === 'activating') return entry;
    const adapter = this._adapters[entry.manifest.type];
    if (!adapter) throw new PluginValidationError(`No adapter registered for plugin type "${entry.manifest.type}"`, entry.manifest);

    const finish = (err) => {
      if (err) {
        entry.status = 'error';
        entry.error = err;
        this._emit('error', { id, error: err });
      } else {
        entry.status = 'active';
        entry.error = null;
        this._persisted[id] = 'enabled';
        savePersistedState(this._persisted);
        this._emit('activate', { id, manifest: entry.manifest });
      }
      this._emit('change', { id });
    };

    try {
      const result = adapter.activate(entry.manifest);
      if (result && typeof result.then === 'function') {
        entry.status = 'activating';
        this._emit('change', { id });
        result.then(() => finish(null), (e) => finish(e));
      } else {
        finish(null);
      }
    } catch (e) {
      finish(e);
      throw e;
    }
    return entry;
  }

  deactivate(id) {
    const entry = this._plugins.get(id);
    if (!entry) return null;
    if (entry.status !== 'active') {
      this._persisted[id] = 'disabled';
      savePersistedState(this._persisted);
      return entry;
    }
    const adapter = this._adapters[entry.manifest.type];
    try {
      adapter?.deactivate(entry.manifest);
    } finally {
      entry.status = 'registered';
      this._persisted[id] = 'disabled';
      savePersistedState(this._persisted);
      this._emit('deactivate', { id, manifest: entry.manifest });
      this._emit('change', { id });
    }
    return entry;
  }

  unregister(id) {
    const entry = this._plugins.get(id);
    if (!entry) return;
    if (entry.status === 'active') this.deactivate(id);
    this._plugins.delete(id);
    delete this._persisted[id];
    savePersistedState(this._persisted);
    this._emit('unregister', { id });
    this._emit('change', { id });
  }

  isActive(id) {
    return this._plugins.get(id)?.status === 'active';
  }
}

// Singleton — one plugin registry for the whole app, same lifetime as
// EFFECT_REGISTRY / INSTRUMENT_PRESETS which it extends.
export const pluginManager = new PluginManager();
