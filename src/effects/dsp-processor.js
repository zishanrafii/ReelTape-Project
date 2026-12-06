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

class ExpanderProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'thresholdDb', defaultValue: -42, minValue: -100, maxValue: 0 },
      { name: 'ratio', defaultValue: 2, minValue: 1, maxValue: 10 },
      { name: 'attack', defaultValue: 0.008, minValue: 0.0005, maxValue: 0.5 },
      { name: 'release', defaultValue: 0.18, minValue: 0.005, maxValue: 2 },
      { name: 'rangeDb', defaultValue: 36, minValue: 0, maxValue: 60 }
    ];
  }
  constructor() { super(); this._env = 0; this._gain = 1; }
  process(inputs, outputs, p) {
    const input = inputs[0]; const output = outputs[0];
    if (!input?.length) return true;
    const threshold = Math.pow(10, p.thresholdDb[0] / 20);
    const attack = Math.exp(-1 / (sampleRate * Math.max(0.0005, p.attack[0])));
    const release = Math.exp(-1 / (sampleRate * Math.max(0.005, p.release[0])));
    const ratio = Math.max(1, p.ratio[0]); const range = Math.pow(10, -p.rangeDb[0] / 20);
    for (let ch = 0; ch < output.length; ch++) {
      const src = input[Math.min(ch, input.length - 1)]; const dst = output[ch];
      for (let i = 0; i < dst.length; i++) {
        const level = Math.abs(src[i]);
        this._env = level > this._env ? attack * this._env + (1 - attack) * level : release * this._env + (1 - release) * level;
        const over = Math.max(0, 20 * Math.log10(Math.max(this._env, 1e-8) / Math.max(threshold, 1e-8)));
        const attenuationDb = Math.min(p.rangeDb[0], Math.max(0, -over * (ratio - 1)));
        const target = this._env >= threshold ? 1 : Math.max(range, Math.pow(10, -attenuationDb / 20));
        this._gain += (target - this._gain) * 0.04;
        dst[i] = src[i] * this._gain;
      }
    }
    return true;
  }
}
registerProcessor('expander-processor', ExpanderProcessor);

class SidechainCompressorProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'thresholdDb', defaultValue: -24, minValue: -80, maxValue: 0 },
      { name: 'ratio', defaultValue: 6, minValue: 1, maxValue: 20 },
      { name: 'attack', defaultValue: 0.003, minValue: 0.0005, maxValue: 0.5 },
      { name: 'release', defaultValue: 0.18, minValue: 0.005, maxValue: 2 },
      { name: 'makeupDb', defaultValue: 0, minValue: 0, maxValue: 24 }
    ];
  }
  constructor() { super(); this._env = 0; this._gain = 1; }
  process(inputs, outputs, p) {
    const main = inputs[0]; const key = inputs[1]; const output = outputs[0];
    if (!main?.length) return true;
    const keyConnected = !!key?.length && key.some((channel) => channel.length > 0);
    const thresholdDb = p.thresholdDb[0];
    const attack = Math.exp(-1 / (sampleRate * Math.max(0.0005, p.attack[0])));
    const release = Math.exp(-1 / (sampleRate * Math.max(0.005, p.release[0])));
    const ratio = Math.max(1, p.ratio[0]); const makeup = Math.pow(10, p.makeupDb[0] / 20);
    for (let ch = 0; ch < output.length; ch++) {
      const src = main[Math.min(ch, main.length - 1)]; const dst = output[ch];
      const keyCh = keyConnected ? key[Math.min(ch, key.length - 1)] : null;
      for (let i = 0; i < dst.length; i++) {
        const detector = keyCh ? Math.abs(keyCh[i] || 0) : Math.abs(src[i]);
        this._env = detector > this._env ? attack * this._env + (1 - attack) * detector : release * this._env + (1 - release) * detector;
        const levelDb = 20 * Math.log10(Math.max(this._env, 1e-8));
        const reductionDb = levelDb > thresholdDb ? (levelDb - thresholdDb) * (1 - 1 / ratio) : 0;
        const target = Math.pow(10, -reductionDb / 20);
        this._gain += (target - this._gain) * 0.08;
        dst[i] = src[i] * this._gain * makeup;
      }
    }
    return true;
  }
}
registerProcessor('sidechain-compressor-processor', SidechainCompressorProcessor);
