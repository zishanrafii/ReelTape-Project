// src/plugins/sandbox/workerSandbox.js
//
// Real sandboxing for plugin logic that only needs to *compute* something
// (e.g. an instrument plugin working out harmonic amplitudes for a custom
// waveform) rather than build a live AudioNode graph. A Web Worker has no
// access to `window`, the DOM, or anything else on the page — this is a
// genuine browser-enforced isolation boundary, not a cosmetic one.
//
// Honesty note (see README §1 policy): this does NOT sandbox real-time
// audio processing — the Web Audio API requires AudioNodes to be created
// on the context that owns them, which in a browser means the thread that
// has that AudioContext. For genuinely isolated real-time DSP, see
// workletSandbox.js instead, which uses AudioWorkletGlobalScope. This
// sandbox is for the "compute a patch/table/analysis result" half of a
// plugin, not for per-sample processing.
//
// Contract: the plugin's `workerSource` string must define a top-level
// function `run(args)` (sync or async) that returns plain, structured-
// cloneable data. Everything else (message plumbing, error propagation)
// is handled by the harness appended below.

const HARNESS = `
self.onmessage = async (e) => {
  const { id, args } = e.data;
  try {
    if (typeof run !== 'function') {
      throw new Error('Plugin worker source must define a top-level run(args) function');
    }
    const result = await run(args);
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
`;

export function createWorkerSandbox(pluginSource) {
  if (typeof pluginSource !== 'string' || !pluginSource.trim()) {
    throw new Error('createWorkerSandbox requires a non-empty source string');
  }
  const blob = new Blob([pluginSource, '\n;\n', HARNESS], { type: 'application/javascript' });
  const blobUrl = URL.createObjectURL(blob);
  const worker = new Worker(blobUrl, { type: 'classic', name: 'reeltape-plugin-sandbox' });

  let seq = 0;
  const pending = new Map();

  worker.onmessage = (e) => {
    const { id, ok, result, error } = e.data || {};
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (ok) p.resolve(result); else p.reject(new Error(error));
  };
  worker.onerror = (e) => {
    const err = new Error(e?.message || 'Plugin sandbox worker crashed');
    pending.forEach((p) => p.reject(err));
    pending.clear();
  };

  let terminated = false;

  return {
    // Runs the plugin's run(args) inside the worker and resolves with its
    // return value. Rejects if the plugin throws, times out is left to the
    // caller (deliberately unbounded here — instrument/theme patch
    // computations are expected to be fast; callers needing a hard
    // deadline can race this against their own timeout).
    run(args) {
      if (terminated) return Promise.reject(new Error('Sandbox already terminated'));
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, args });
      });
    },
    terminate() {
      if (terminated) return;
      terminated = true;
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      pending.forEach((p) => p.reject(new Error('Sandbox terminated')));
      pending.clear();
    }
  };
}
