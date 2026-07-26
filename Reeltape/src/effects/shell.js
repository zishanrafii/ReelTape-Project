// Every Phase 3 effect is wrapped in this shell so the rest of the app can
// treat all 18 effect types identically: input/output nodes, click-free
// bypass (dry/wet crossfade), generic param get/set, and presets.
export function makeEffectShell(ctx, { id, type, name, wetInput, wetOutput, params }) {
  const input = ctx.createGain();
  const dryGain = ctx.createGain();
  const wetGain = ctx.createGain();
  const output = ctx.createGain();

  input.connect(dryGain).connect(output);
  input.connect(wetInput);
  wetOutput.connect(wetGain).connect(output);
  dryGain.gain.value = 0;
  wetGain.gain.value = 1;

  let bypassed = false;
  const state = { ...params };
  const setters = {};

  const effect = {
    id, type, name,
    input, output,
    get bypassed() { return bypassed; },
    setBypass(flag) {
      bypassed = !!flag;
      const now = ctx.currentTime;
      dryGain.gain.setTargetAtTime(bypassed ? 1 : 0, now, 0.012);
      wetGain.gain.setTargetAtTime(bypassed ? 0 : 1, now, 0.012);
    },
    // Registers how a given param name is actually applied to the audio
    // graph; called by each effect factory below for each of its params.
    _defineParam(name, applyFn) { setters[name] = applyFn; },
    getParams() { return { ...state }; },
    setParam(paramName, value) {
      state[paramName] = value;
      const applyFn = setters[paramName];
      if (applyFn) applyFn(value, state);
    },
    setParams(obj) { Object.entries(obj).forEach(([k, v]) => effect.setParam(k, v)); },
    applyPreset(presetName) {
      const preset = (effect.presets || {})[presetName];
      if (preset) effect.setParams(preset);
    },
    toJSON() { return { type, params: state, bypassed }; }
  };
  return effect;
}
