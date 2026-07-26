// src/plugins/processors/ringModulatorProcessor.js
//
// Real per-sample DSP: classic ring modulation, multiplying the input
// signal by an internal sine-wave carrier oscillator computed sample-
// accurately inside the audio render thread. This runs in
// AudioWorkletGlobalScope — the same isolated realtime thread Reeltape's
// built-in Noise Gate / Bitcrusher effects use (src/effects/dsp-
// processor.js) — which is what makes this a genuinely *sandboxed* effect
// plugin rather than a labeled-but-unenforced one: this code has no way to
// reach `window`, the DOM, or any other page state even if it wanted to.
//
// This file is bundled and served as a static asset (loaded via Vite's
// `?url` import in examples/ringModulatorPlugin.js) — the same pattern
// worklets.js already uses for dsp-processor.js.

class RingModulatorProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'carrierFreq', defaultValue: 440, minValue: 1, maxValue: 8000 },
      { name: 'mix', defaultValue: 1, minValue: 0, maxValue: 1 }
    ];
  }

  constructor() {
    super();
    this._phase = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;

    const freqParam = parameters.carrierFreq;
    const mixParam = parameters.mix;
    const twoPi = Math.PI * 2;

    for (let ch = 0; ch < input.length; ch++) {
      const inCh = input[ch];
      const outCh = output[ch];
      let phase = this._phase;
      for (let i = 0; i < inCh.length; i++) {
        const freq = freqParam.length > 1 ? freqParam[i] : freqParam[0];
        const mix = mixParam.length > 1 ? mixParam[i] : mixParam[0];
        const carrier = Math.sin(phase);
        outCh[i] = inCh[i] * (1 - mix) + (inCh[i] * carrier) * mix;
        phase += (twoPi * freq) / sampleRate;
        if (phase > twoPi) phase -= twoPi;
        if (ch === input.length - 1) this._phase = phase; // advance once per block, not per channel
      }
    }
    return true;
  }
}

registerProcessor('ring-modulator-plugin-processor', RingModulatorProcessor);
