// src/plugins/sandbox/workletSandbox.js
//
// Real sandboxing for effect plugins that need genuine per-sample DSP.
// AudioWorkletProcessor code runs in AudioWorkletGlobalScope: a separate
// realtime thread with no `window`, no DOM, and no access to anything else
// on the page — the browser itself enforces this boundary, the same way it
// isolates Web Workers. This is exactly the mechanism Reeltape's own
// built-in Noise Gate / Bitcrusher effects already use (see
// src/effects/worklets.js) — third-party effect plugins get the same real
// isolation, not a simulated version of it.
//
// Two ways a plugin can supply its processor:
//   - `url`  — a build-time static asset (e.g. via Vite's `?url` import),
//              used by Reeltape's own bundled example plugins.
//   - `code` — a raw JS source string (must call registerProcessor(...)),
//              used for plugins loaded at runtime (e.g. pasted into the
//              Plugin Manager's "Add custom plugin" panel). This is loaded
//              via a Blob URL since it doesn't exist as a file on disk.
//
// Worklet modules are scoped per-AudioContext, so both live playback and
// any OfflineAudioContext used for mixdown/export need the module loaded
// separately — tracked per-context here exactly like worklets.js does.

const loadedByContext = new WeakMap(); // ctx -> Set<processorName>

export async function loadWorkletModule(ctx, { url, code, processorName }) {
  if (!processorName) throw new Error('loadWorkletModule requires a processorName');
  if (!url && !code) throw new Error('loadWorkletModule requires either url or code');

  let loaded = loadedByContext.get(ctx);
  if (!loaded) { loaded = new Set(); loadedByContext.set(ctx, loaded); }
  if (loaded.has(processorName)) return;

  let moduleUrl = url;
  let blobUrl = null;
  if (!moduleUrl) {
    const blob = new Blob([code], { type: 'application/javascript' });
    blobUrl = URL.createObjectURL(blob);
    moduleUrl = blobUrl;
  }
  try {
    await ctx.audioWorklet.addModule(moduleUrl);
    loaded.add(processorName);
  } finally {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  }
}

// Builds a Reeltape-shell-compatible effect ({input, output, setParam,
// setBypass, getParams, setParams, applyPreset, presets, toJSON}) around a
// sandboxed AudioWorkletNode, so plugin effects drop into the exact same
// insert chain (buildEffectChain in effects/index.js) as built-in ones —
// no bespoke handling needed anywhere else in the app.
export async function createSandboxedWorkletEffect(ctx, manifest, onRuntimeError = () => {}) {
  const { worklet, id, name, paramSchema = [] } = manifest;
  await loadWorkletModule(ctx, worklet);
  const node = new AudioWorkletNode(ctx, worklet.processorName, worklet.options || {});
  let runtimeFailed = false;
  node.addEventListener?.('processorerror', () => {
    if (runtimeFailed) return;
    runtimeFailed = true;
    bypassed = true;
    try {
      dryGain.gain.setTargetAtTime(1, ctx.currentTime, 0.012);
      wetGain.gain.setTargetAtTime(0, ctx.currentTime, 0.012);
    } catch { /* retain best-effort dry fallback */ }
    const error = new Error(`AudioWorklet processor for plugin \"${id}\" failed; its output may be silent`);
    try { onRuntimeError(error); } catch { /* runtime reporting must not break audio cleanup */ }
  });

  const input = ctx.createGain();
  const dryGain = ctx.createGain();
  const wetGain = ctx.createGain();
  const output = ctx.createGain();
  input.connect(dryGain).connect(output);
  input.connect(node);
  node.connect(wetGain).connect(output);
  dryGain.gain.value = 0;
  wetGain.gain.value = 1;

  let bypassed = false;
  const initial = {};
  paramSchema.forEach((p) => { initial[p.name] = p.default ?? node.parameters.get(p.name)?.defaultValue ?? 0; });
  const state = { ...initial };

  const effect = {
    id, type: id, name: name || id,
    input, output,
    get bypassed() { return bypassed; },
    get runtimeFailed() { return runtimeFailed; },
    setBypass(flag) {
      bypassed = !!flag;
      const now = ctx.currentTime;
      dryGain.gain.setTargetAtTime(bypassed ? 1 : 0, now, 0.012);
      wetGain.gain.setTargetAtTime(bypassed ? 0 : 1, now, 0.012);
    },
    getParams() { return { ...state }; },
    setParam(paramName, value) {
      const schema = paramSchema.find((parameter) => parameter.name === paramName);
      if (!schema || typeof value !== 'number' || !Number.isFinite(value)) return;
      const safeValue = Math.max(schema.min ?? -Infinity, Math.min(schema.max ?? Infinity, value));
      state[paramName] = safeValue;
      const audioParam = node.parameters.get(paramName);
      if (audioParam) audioParam.setTargetAtTime(safeValue, ctx.currentTime, 0.01);
    },
    setParams(obj) { Object.entries(obj).forEach(([k, v]) => effect.setParam(k, v)); },
    presets: manifest.presets || {},
    applyPreset(presetName) {
      const preset = (effect.presets || {})[presetName];
      if (preset) effect.setParams(preset);
    },
    toJSON() { return { type: id, params: state, bypassed }; }
  };
  effect.setParams(initial);
  return effect;
}
