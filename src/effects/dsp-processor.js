// AudioWorkletProcessor implementations for the two Phase 3 effects that
// need real per-sample control the native Web Audio node graph can't
// express on its own: a true level-following Noise Gate, and a Bitcrusher
// (bit-depth + sample-rate reduction). Loaded once per AudioContext via
// ensureWorkletsLoaded() in worklets.js.

class NoiseGateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'thresholdDb', defaultValue: -50, minValue: -100, maxValue: 0 },
      { name: 'attack', defaultValue: 0.005, minValue: 0.0005, maxValue: 0.5 },
      { name: 'release', defaultValue: 0.15, minValue: 0.005, maxValue: 2 },
      { name: 'range', defaultValue: 1, minValue: 0, maxValue: 1 } // 1 = fully closes when gated
    ];
  }
  constructor() {
    super();
    this._env = 0;
    this._gain = 1;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;
    const thresholdDb = parameters.thresholdDb[0];
    const attack = Math.max(parameters.attack[0], 0.0005);
    const release = Math.max(parameters.release[0], 0.005);
    const range = parameters.range[0];
    const threshold = Math.pow(10, thresholdDb / 20);
    const attackCoef = Math.exp(-1 / (sampleRate * attack));
    const releaseCoef = Math.exp(-1 / (sampleRate * release));

    for (let ch = 0; ch < input.length; ch++) {
      const inCh = input[ch];
      const outCh = output[ch];
      for (let i = 0; i < inCh.length; i++) {
        const rectified = Math.abs(inCh[i]);
        this._env = rectified > this._env
          ? attackCoef * this._env + (1 - attackCoef) * rectified
          : releaseCoef * this._env + (1 - releaseCoef) * rectified;
        const open = this._env >= threshold;
        const targetGain = open ? 1 : 1 - range;
        this._gain += (targetGain - this._gain) * 0.05; // smoothed to avoid zipper/click noise
        outCh[i] = inCh[i] * this._gain;
      }
    }
    return true;
  }
}
registerProcessor('noise-gate-processor', NoiseGateProcessor);

class BitcrusherProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'bitDepth', defaultValue: 8, minValue: 1, maxValue: 16 },
      { name: 'sampleRateReduction', defaultValue: 4, minValue: 1, maxValue: 50 }
    ];
  }
  constructor() {
    super();
    this._holdValues = [];
    this._counter = 0;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;
    const bitDepth = parameters.bitDepth[0];
    const reduction = Math.max(1, Math.round(parameters.sampleRateReduction[0]));
    const steps = Math.pow(2, bitDepth);

    if (this._holdValues.length !== input.length) this._holdValues = new Array(input.length).fill(0);

    for (let ch = 0; ch < input.length; ch++) {
      const inCh = input[ch];
      const outCh = output[ch];
      for (let i = 0; i < inCh.length; i++) {
        if (this._counter % reduction === 0) {
          this._holdValues[ch] = Math.round(inCh[i] * steps) / steps;
        }
        outCh[i] = this._holdValues[ch];
        if (ch === input.length - 1) this._counter++;
      }
    }
    return true;
  }
}
registerProcessor('bitcrusher-processor', BitcrusherProcessor);
