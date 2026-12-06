// Worker isolation for bounded plugin computations. A Worker has no DOM/window,
// but it is NOT a complete security sandbox: browser APIs vary and a worker may
// still have network/storage access unless the host policy blocks them.

const DEFAULT_LIMITS = Object.freeze({ timeoutMs: 5000, maxPending: 8, maxMessageBytes: 256 * 1024 });

function workerGuards(permissions) {
  const allowNetwork = permissions.includes('network.fetch');
  const allowStorage = permissions.includes('storage.indexeddb');
  return `
(() => {
  const deny = (name) => {
    try { Object.defineProperty(self, name, { configurable: false, writable: false, value: () => { throw new Error('Plugin permission denied: ' + name); } }); } catch {}
  };
  ${allowNetwork ? '' : "deny('fetch');"}
  ${allowStorage ? '' : "deny('indexedDB'); deny('caches');"}
  deny('XMLHttpRequest'); deny('WebSocket'); deny('EventSource'); deny('importScripts');
})();
`;
}

function messageSize(value) {
  let json;
  try { json = JSON.stringify(value); } catch { throw new Error('Plugin message must contain serializable data'); }
  if (json === undefined) throw new Error('Plugin message must contain serializable data');
  return new TextEncoder().encode(json).byteLength;
}

export function createWorkerSandbox(pluginSource, options = {}) {
  if (typeof pluginSource !== 'string' || !pluginSource.trim()) throw new Error('createWorkerSandbox requires a non-empty source string');
  const limits = { ...DEFAULT_LIMITS, ...options };
  const permissions = Array.isArray(options.permissions) ? options.permissions.filter((p) => ['network.fetch', 'storage.indexeddb'].includes(p)) : [];
  if (typeof Worker !== 'function' || typeof Blob !== 'function' || !globalThis.URL?.createObjectURL) {
    throw new Error('Web Worker runtime is unavailable in this browser');
  }
  const harness = `
const MAX_PLUGIN_RESULT_BYTES = ${Math.max(1, Number(limits.maxMessageBytes) || DEFAULT_LIMITS.maxMessageBytes)};
self.onmessage = async (event) => {
  const message = event.data || {};
  const { id, args } = message;
  if (!Number.isSafeInteger(id) || id < 1) return;
  try {
    if (typeof run !== 'function') throw new Error('Plugin worker source must define run(args)');
    const result = await run(args);
    const encoded = JSON.stringify(result);
    if (encoded === undefined || new TextEncoder().encode(encoded).byteLength > MAX_PLUGIN_RESULT_BYTES) {
      throw new Error('Plugin result exceeds the configured message-size limit');
    }
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String((error && error.message) || error).slice(0, 1000) });
  }
};
`;
  const blob = new Blob([workerGuards(permissions), pluginSource, '\n;\n', harness], { type: 'application/javascript' });
  const blobUrl = URL.createObjectURL(blob);
  let worker;
  try { worker = new Worker(blobUrl, { type: 'classic', name: 'reeltape-plugin-compute' }); }
  catch (error) { URL.revokeObjectURL(blobUrl); throw error; }

  let seq = 0;
  let terminated = false;
  const pending = new Map();
  const cleanup = (reason, terminateWorker = true) => {
    if (terminated) return;
    terminated = true;
    if (terminateWorker) worker.terminate();
    URL.revokeObjectURL(blobUrl);
    for (const task of pending.values()) { clearTimeout(task.timer); task.reject(reason); }
    pending.clear();
  };
  const failWorker = (reason) => cleanup(reason instanceof Error ? reason : new Error(String(reason || 'Plugin worker failed')));

  worker.onmessage = (event) => {
    const { id, ok, result, error } = event.data || {};
    const task = pending.get(id);
    if (!task) return;
    pending.delete(id);
    clearTimeout(task.timer);
    if (!ok) { task.reject(new Error(String(error || 'Plugin computation failed').slice(0, 1000))); return; }
    try {
      if (messageSize(result) > limits.maxMessageBytes) throw new Error('Plugin result exceeds the configured message-size limit');
      task.resolve(result);
    } catch (err) { task.reject(err); }
  };
  worker.onerror = (event) => { event?.preventDefault?.(); failWorker(new Error(event?.message || 'Plugin worker crashed')); };
  worker.onmessageerror = () => failWorker(new Error('Plugin worker sent an unreadable message'));

  return {
    limits: { ...limits },
    permissions: [...permissions],
    run(args, runOptions = {}) {
      if (terminated) return Promise.reject(new Error('Plugin runtime is terminated'));
      if (pending.size >= limits.maxPending) return Promise.reject(new Error('Plugin runtime is busy: pending-task limit reached'));
      try { if (messageSize(args) > limits.maxMessageBytes) throw new Error('Plugin input exceeds the configured message-size limit'); }
      catch (error) { return Promise.reject(error); }
      const id = ++seq;
      const timeoutMs = Math.max(50, Math.min(Number(runOptions.timeoutMs) || limits.timeoutMs, 30000));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const error = new Error(`Plugin computation exceeded ${timeoutMs} ms and was terminated`);
          failWorker(error);
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try { worker.postMessage({ id, args }); }
        catch (error) { pending.delete(id); clearTimeout(timer); reject(error); }
      });
    },
    terminate() { cleanup(new Error('Plugin runtime terminated')); },
    get terminated() { return terminated; },
    get pendingCount() { return pending.size; }
  };
}
