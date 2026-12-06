// Versioned, backwards-compatible browser plugin manifest contract.
export const PLUGIN_TYPES = ['effect', 'instrument', 'theme', 'midiProcessor', 'analysis', 'utility', 'uiExtension'];
export const PLUGIN_MANIFEST_VERSION = 1;
export const PLUGIN_API_VERSION = '1.0.0';
import { normalizePluginPermissions } from './security.js';

const TYPE_REQUIREMENTS = {
  effect: [
    ['category', (v) => typeof v === 'string' && v.trim().length > 0],
    ['paramSchema', (v) => Array.isArray(v)],
    ['create', (v, m) => (typeof v === 'function') !== !!m.worklet],
    ['worklet', (v, m) => (!v && typeof m.create === 'function') || (v && !m.create && typeof v.processorName === 'string' && (typeof v.url === 'string' || typeof v.code === 'string'))]
  ],
  instrument: [
    ['make', (v, m) => (typeof v === 'function') !== !!m.sandboxedPatch],
    ['sandboxedPatch', (v, m) => (!v && typeof m.make === 'function') || (v && !m.make && typeof v.workerSource === 'string' && typeof v.build === 'function')]
  ],
  theme: [['vars', (v) => v && typeof v === 'object' && !Array.isArray(v)]],
  midiProcessor: [['processNotes', (v) => typeof v === 'function']],
  analysis: [['run', (v) => typeof v === 'function']],
  utility: [['run', (v) => typeof v === 'function']],
  uiExtension: [
    ['slot', (v) => typeof v === 'string' && /^[a-z][a-z0-9-]{1,63}$/.test(v)],
    ['mount', (v) => typeof v === 'function']
  ]
};

export class PluginValidationError extends Error {
  constructor(message, manifest) {
    super(message);
    this.name = 'PluginValidationError';
    this.manifest = manifest;
  }
}

export function normalizeManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return manifest;
  return {
    manifestVersion: PLUGIN_MANIFEST_VERSION,
    apiVersion: PLUGIN_API_VERSION,
    ...manifest
  };
}

function parseVersion(value, label, manifest) {
  if (typeof value !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value)) {
    throw new PluginValidationError(`Plugin "${manifest?.id || 'unknown'}" has an invalid ${label}; use semantic versioning (for example 1.0.0)`, manifest);
  }
  const [core] = value.split(/[+-]/);
  return core.split('.').map(Number);
}

function validateParamSchema(schema, manifest) {
  const names = new Set();
  for (const field of schema) {
    if (!field || typeof field !== 'object' || typeof field.name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(field.name)) {
      throw new PluginValidationError(`Plugin "${manifest.id}" has an invalid parameter schema entry`, manifest);
    }
    if (names.has(field.name)) throw new PluginValidationError(`Plugin "${manifest.id}" has duplicate parameter "${field.name}"`, manifest);
    names.add(field.name);
    for (const key of ['min', 'max', 'step', 'default']) {
      if (field[key] != null && (typeof field[key] !== 'number' || !Number.isFinite(field[key]))) {
        throw new PluginValidationError(`Parameter "${field.name}" has an invalid ${key}`, manifest);
      }
    }
    if (field.min != null && field.max != null && field.min > field.max) throw new PluginValidationError(`Parameter "${field.name}" has min greater than max`, manifest);
    if (field.default != null && ((field.min != null && field.default < field.min) || (field.max != null && field.default > field.max))) {
      throw new PluginValidationError(`Parameter "${field.name}" default is outside its range`, manifest);
    }
  }
}

export function validateManifest(input) {
  const manifest = normalizeManifest(input);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new PluginValidationError('Plugin manifest must be an object', manifest);
  const { id, type, name, version } = manifest;
  if (!id || typeof id !== 'string' || !/^[a-z0-9][a-z0-9-_.]*$/i.test(id)) throw new PluginValidationError(`Plugin id "${id}" is missing or not a safe identifier`, manifest);
  if (!PLUGIN_TYPES.includes(type)) throw new PluginValidationError(`Plugin "${id}" has unknown type "${type}" (expected one of ${PLUGIN_TYPES.join(', ')})`, manifest);
  if (!name || typeof name !== 'string' || !name.trim()) throw new PluginValidationError(`Plugin "${id}" is missing a display name`, manifest);
  parseVersion(version, 'version', manifest);
  try { manifest.permissions = normalizePluginPermissions(manifest.permissions || []); }
  catch (error) { throw new PluginValidationError(`Plugin \"${id}\" has invalid permissions: ${error.message}`, manifest); }
  if (manifest.permissions.length && !(type === 'instrument' && manifest.sandboxedPatch)) {
    throw new PluginValidationError(`Plugin \"${id}\" can request runtime permissions only for Worker-compute instrument plugins`, manifest);
  }
  if (manifest.manifestVersion !== PLUGIN_MANIFEST_VERSION) throw new PluginValidationError(`Plugin "${id}" uses unsupported manifest version ${manifest.manifestVersion}; supported: ${PLUGIN_MANIFEST_VERSION}`, manifest);
  const api = parseVersion(manifest.apiVersion, 'apiVersion', manifest);
  const supported = PLUGIN_API_VERSION.split('.').map(Number);
  if (api[0] !== supported[0] || api[1] > supported[1]) throw new PluginValidationError(`Plugin "${id}" requires Plugin API ${manifest.apiVersion}; this host supports ${PLUGIN_API_VERSION}`, manifest);
  for (const [field, check] of TYPE_REQUIREMENTS[type]) {
    if (!check(manifest[field], manifest)) throw new PluginValidationError(`Plugin "${id}" (type "${type}") has an invalid or missing "${field}"`, manifest);
  }
  if (type === 'effect') validateParamSchema(manifest.paramSchema, manifest);
  if (type === 'analysis' || type === 'utility') {
    for (const field of ['input', 'output']) {
      if (manifest[field] != null && (typeof manifest[field] !== 'string' || manifest[field].length > 160)) {
        throw new PluginValidationError(`Plugin \"${id}\" has an invalid ${field} contract`, manifest);
      }
    }
  }
  if (type === 'theme') {
    for (const [key, value] of Object.entries(manifest.vars)) {
      if (!/^--[a-zA-Z0-9_-]+$/.test(key.startsWith('--') ? key : `--${key}`) || typeof value !== 'string' || /[{};]/.test(value)) {
        throw new PluginValidationError(`Plugin "${id}" has an unsafe theme variable "${key}"`, manifest);
      }
    }
  }
  return true;
}
