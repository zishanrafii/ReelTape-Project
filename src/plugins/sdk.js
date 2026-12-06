// Public ReelTape Plugin SDK.
// This is a browser-hosted plugin contract, not a native VST/AU ABI.
import { validateManifest, normalizeManifest, PluginValidationError } from './manifest.js';

export const PLUGIN_API_VERSION = '1.0.0';
export const PLUGIN_MANIFEST_VERSION = 1;

/** Validate and normalize a plugin definition at authoring time. */
export function definePlugin(manifest) {
  const normalized = normalizeManifest(manifest);
  validateManifest(normalized);
  return normalized;
}

/** Create a manifest with stable SDK defaults without hiding required fields. */
export function createPluginManifest(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new PluginValidationError('createPluginManifest expects a manifest object', fields);
  }
  return definePlugin({
    manifestVersion: PLUGIN_MANIFEST_VERSION,
    apiVersion: PLUGIN_API_VERSION,
    ...fields
  });
}

/** Validate a parameter object against a plugin's declared paramSchema. */
export function validatePluginParams(manifest, params, { allowUnknown = false } = {}) {
  validateManifest(manifest);
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new PluginValidationError(`Parameters for "${manifest.id}" must be an object`, manifest);
  }
  const schema = manifest.paramSchema || [];
  const byName = new Map(schema.map((item) => [item.name, item]));
  for (const [name, value] of Object.entries(params)) {
    const field = byName.get(name);
    if (!field) {
      if (allowUnknown) continue;
      throw new PluginValidationError(`Unknown parameter "${name}" for plugin "${manifest.id}"`, manifest);
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new PluginValidationError(`Parameter "${name}" must be a finite number`, manifest);
    }
    if (field.min != null && value < field.min) throw new PluginValidationError(`Parameter "${name}" is below its minimum (${field.min})`, manifest);
    if (field.max != null && value > field.max) throw new PluginValidationError(`Parameter "${name}" is above its maximum (${field.max})`, manifest);
  }
  return true;
}

export { PluginValidationError };
