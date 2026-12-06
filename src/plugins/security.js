// Plugin runtime policy helpers. These controls reduce accidental exposure;
// they do not turn same-origin module code or AudioWorklets into hard sandboxes.
export const PLUGIN_PERMISSIONS = Object.freeze(['network.fetch', 'storage.indexeddb']);
export const DEFAULT_PLUGIN_LIMITS = Object.freeze({ workerTimeoutMs: 5000, workerMaxPending: 8, workerMaxMessageBytes: 256 * 1024 });

export function normalizePluginPermissions(value = []) {
  if (!Array.isArray(value)) throw new TypeError('Plugin permissions must be an array');
  const unique = [...new Set(value)];
  const unsupported = unique.filter((permission) => !PLUGIN_PERMISSIONS.includes(permission));
  if (unsupported.length) throw new TypeError(`Unsupported plugin permission: ${unsupported.join(', ')}`);
  return unique;
}

export function getPluginRuntimeTrust(manifest = {}) {
  if (manifest.worklet) return 'audio-worklet-isolated-thread-not-security-boundary';
  if (manifest.sandboxedPatch) return 'worker-compute-with-main-thread-factory';
  return 'trusted-main-thread-code';
}

export function validateRuntimeMessage(value, maxBytes = DEFAULT_PLUGIN_LIMITS.workerMaxMessageBytes) {
  let encoded;
  try { encoded = JSON.stringify(value); } catch { return { valid: false, reason: 'Message is not serializable' }; }
  if (encoded === undefined) return { valid: false, reason: 'Message is not serializable' };
  const bytes = new TextEncoder().encode(encoded).byteLength;
  return bytes <= maxBytes
    ? { valid: true, bytes }
    : { valid: false, bytes, reason: `Message exceeds ${maxBytes} bytes` };
}
