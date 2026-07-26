// src/plugins/manifest.js
//
// Phase 11 — Plugin Architecture.
//
// A "manifest" is the plain-object contract every plugin must satisfy to be
// registered. Validation here is intentionally strict: a malformed plugin
// should fail loudly at registration time, not produce a confusing error
// three layers deep inside the audio graph or the mixer UI.

export const PLUGIN_TYPES = ['effect', 'instrument', 'theme'];

// What each plugin type must additionally provide, beyond the common
// fields (id, type, name, version). Each entry is [fieldName, validator].
const TYPE_REQUIREMENTS = {
  effect: [
    ['category', (v) => typeof v === 'string' && v.length > 0],
    ['paramSchema', (v) => Array.isArray(v)],
    // A plugin provides EITHER a plain create(ctx) factory (runs on the
    // main thread, like Reeltape's built-in effects) OR a `worklet`
    // descriptor ({ url, processorName }) which is loaded into a real
    // AudioWorkletGlobalScope — see sandbox/workletSandbox.js. Exactly one
    // of the two is required.
    ['create', (v, m) => (typeof v === 'function') || (!v && m.worklet)],
    ['worklet', (v, m) => (!v && typeof m.create === 'function') ||
      (v && typeof v.processorName === 'string' && typeof v.url === 'string')]
  ],
  instrument: [
    // Same either/or shape: a direct make(ctx, dest) factory, or a
    // `sandboxedPatch` descriptor whose patch data is computed inside a
    // Worker (see sandbox/workerSandbox.js) before any AudioNode is built.
    ['make', (v, m) => (typeof v === 'function') || (!v && m.sandboxedPatch)],
    ['sandboxedPatch', (v, m) => (!v && typeof m.make === 'function') ||
      (v && typeof v.workerSource === 'string' && typeof v.build === 'function')]
  ],
  theme: [
    ['vars', (v) => v && typeof v === 'object' && !Array.isArray(v)]
  ]
};

export class PluginValidationError extends Error {
  constructor(message, manifest) {
    super(message);
    this.name = 'PluginValidationError';
    this.manifest = manifest;
  }
}

export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new PluginValidationError('Plugin manifest must be an object', manifest);
  }
  const { id, type, name, version } = manifest;
  if (!id || typeof id !== 'string' || !/^[a-z0-9][a-z0-9-_.]*$/i.test(id)) {
    throw new PluginValidationError(`Plugin id "${id}" is missing or not a safe identifier`, manifest);
  }
  if (!PLUGIN_TYPES.includes(type)) {
    throw new PluginValidationError(`Plugin "${id}" has unknown type "${type}" (expected one of ${PLUGIN_TYPES.join(', ')})`, manifest);
  }
  if (!name || typeof name !== 'string') {
    throw new PluginValidationError(`Plugin "${id}" is missing a display name`, manifest);
  }
  if (!version || typeof version !== 'string') {
    throw new PluginValidationError(`Plugin "${id}" is missing a version string`, manifest);
  }
  const requirements = TYPE_REQUIREMENTS[type];
  for (const [field, check] of requirements) {
    if (!check(manifest[field], manifest)) {
      throw new PluginValidationError(`Plugin "${id}" (type "${type}") has an invalid or missing "${field}"`, manifest);
    }
  }
  return true;
}
