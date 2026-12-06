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

import { validateManifest, normalizeManifest, PLUGIN_API_VERSION, PLUGIN_MANIFEST_VERSION, PluginValidationError } from './manifest.js';
import { normalizePluginPermissions, getPluginRuntimeTrust } from './security.js';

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

function compareVersions(a = '0.0.0', b = '0.0.0') {
  const parse = (value) => String(value).split(/[+-]/)[0].split('.').map((part) => Number(part) || 0);
  const left = parse(a); const right = parse(b);
  for (let i = 0; i < 3; i += 1) if ((left[i] || 0) !== (right[i] || 0)) return (left[i] || 0) - (right[i] || 0);
  return 0;
}

class PluginManager {
  constructor() {
    this._plugins = new Map(); // id -> { manifest, status, adapter, error }
    this._adapters = {};       // type -> { activate(manifest), deactivate(manifest) }
    this._listeners = new Map(); // event -> Set<fn>
    this._persisted = loadPersistedState();
    this._permissionGrants = this._loadPermissionGrants();
  }

  _loadPermissionGrants() {
    try {
      const raw = JSON.parse(localStorage.getItem('reeltape-plugin-permissions') || '{}');
      const safe = Object.create(null);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return safe;
      for (const [id, value] of Object.entries(raw)) {
        if (!/^[a-z0-9][a-z0-9-_.]*$/i.test(id) || !Array.isArray(value)) continue;
        try { safe[id] = normalizePluginPermissions(value); } catch { /* discard corrupt persisted grants */ }
      }
      return safe;
    } catch { return Object.create(null); }
  }

  _savePermissionGrants() {
    try { localStorage.setItem('reeltape-plugin-permissions', JSON.stringify(this._permissionGrants)); }
    catch { /* best effort; grants remain session-scoped if storage is unavailable */ }
  }

  getGrantedPermissions(id) {
    try { return normalizePluginPermissions(this._permissionGrants[id] || []); }
    catch { return []; }
  }

  setGrantedPermissions(id, permissions) {
    const entry = this._plugins.get(id);
    if (!entry) throw new PluginValidationError(`Unknown plugin "${id}"`, { id });
    if (!(entry.manifest.type === 'instrument' && entry.manifest.sandboxedPatch)) {
      throw new PluginValidationError('Runtime permissions are currently supported only by Worker-compute instrument plugins', entry.manifest);
    }
    const requested = normalizePluginPermissions(entry.manifest.permissions || []);
    const next = normalizePluginPermissions(permissions);
    const unrequested = next.filter((permission) => !requested.includes(permission));
    if (unrequested.length) throw new PluginValidationError(`Cannot grant undeclared permission: ${unrequested.join(', ')}`, entry.manifest);
    this._permissionGrants[id] = next;
    this._savePermissionGrants();
    const wasActive = entry.status === 'active';
    if (wasActive) {
      this.deactivate(id);
      this.activate(id);
    } else this._emit('change', { id });
    return this.getGrantedPermissions(id);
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

  getApiInfo() {
    return { apiVersion: PLUGIN_API_VERSION, manifestVersion: PLUGIN_MANIFEST_VERSION, supportedTypes: ['effect', 'instrument', 'theme', 'midiProcessor', 'analysis', 'utility', 'uiExtension'], runtime: 'browser-web-audio' };
  }

  list(filters = {}) {
    const query = String(filters.query || '').trim().toLocaleLowerCase();
    const items = [...this._plugins.values()].map((p) => ({
      id: p.manifest.id, type: p.manifest.type, name: p.manifest.name,
      version: p.manifest.version, apiVersion: p.manifest.apiVersion, manifestVersion: p.manifest.manifestVersion, author: p.manifest.author || null,
      description: p.manifest.description || '', category: p.manifest.category || (p.manifest.type === 'theme' ? 'Theme' : p.manifest.type === 'midiProcessor' ? 'MIDI' : p.manifest.type === 'analysis' ? 'Analysis' : p.manifest.type === 'utility' ? 'Utility' : p.manifest.type === 'uiExtension' ? 'UI Extension' : 'Uncategorized'), status: p.status,
      compatibility: this.checkCompatibility(p.manifest),
      sandbox: p.manifest.worklet ? 'audioworklet' : (p.manifest.sandboxedPatch ? 'worker' : 'none'),
      runtimeTrust: getPluginRuntimeTrust(p.manifest),
      requestedPermissions: [...(p.manifest.permissions || [])],
      grantedPermissions: this.getGrantedPermissions(p.manifest.id),
      error: p.error ? String(p.error.message || p.error) : null,
      builtin: !!p.manifest.builtin
    }));
    const filtered = items.filter((item) => {
      if (query && ![item.id, item.name, item.description, item.author, item.category, item.type].some((v) => String(v || '').toLocaleLowerCase().includes(query))) return false;
      if (filters.type && filters.type !== 'all' && item.type !== filters.type) return false;
      if (filters.category && filters.category !== 'all' && item.category !== filters.category) return false;
      if (filters.status && filters.status !== 'all' && (filters.status === 'enabled' ? item.status !== 'active' && item.status !== 'activating' : filters.status === 'disabled' ? item.status === 'active' || item.status === 'activating' : item.status !== filters.status)) return false;
      return true;
    });
    if (filters.sort === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name));
    else if (filters.sort === 'version') filtered.sort((a, b) => compareVersions(b.version, a.version));
    return filtered;
  }

  getCategories() {
    return [...new Set(this.list().map((plugin) => plugin.category))].sort((a, b) => a.localeCompare(b));
  }

  checkCompatibility(manifest) {
    try {
      validateManifest(normalizeManifest(manifest));
      return { compatible: true, apiVersion: manifest.apiVersion || PLUGIN_API_VERSION, manifestVersion: manifest.manifestVersion || PLUGIN_MANIFEST_VERSION, reason: null };
    } catch (error) {
      return { compatible: false, apiVersion: manifest?.apiVersion || 'unknown', manifestVersion: manifest?.manifestVersion ?? 'unknown', reason: error.message };
    }
  }

  get(id) {
    return this._plugins.get(id) || null;
  }

  // Registers a plugin manifest. Does NOT activate it — see `enabledByDefault`
  // for what happens next. Throws PluginValidationError on a malformed
  // manifest so a broken plugin can never silently do nothing.
  register(manifest, { enabledByDefault = true } = {}) {
    manifest = normalizeManifest(manifest);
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
      const runtimeManifest = { ...entry.manifest, grantedPermissions: this.getGrantedPermissions(id) };
      const result = adapter.activate(runtimeManifest);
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
    delete this._permissionGrants[id];
    this._savePermissionGrants();
    savePersistedState(this._persisted);
    this._emit('unregister', { id });
    this._emit('change', { id });
  }

  reportRuntimeError(id, error) {
    const entry = this._plugins.get(id);
    if (!entry) return null;
    const normalized = error instanceof Error ? error : new Error(String(error || 'Plugin runtime failure'));
    try { this._adapters[entry.manifest.type]?.deactivate(entry.manifest); }
    catch (cleanupError) { normalized.cleanupError = String(cleanupError?.message || cleanupError); }
    entry.status = 'error';
    entry.error = normalized;
    this._persisted[id] = 'disabled';
    savePersistedState(this._persisted);
    this._emit('error', { id, error: normalized });
    this._emit('change', { id });
    return entry;
  }

  isActive(id) {
    return this._plugins.get(id)?.status === 'active';
  }
}

// Singleton — one plugin registry for the whole app, same lifetime as
// EFFECT_REGISTRY / INSTRUMENT_PRESETS which it extends.
export const pluginManager = new PluginManager();
