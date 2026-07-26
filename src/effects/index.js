// Central Phase 3 effects registry + factory dispatcher. Every effect
// created here returns the same shape (see shell.js): {input, output,
// setParam, setBypass, applyPreset, presets, toJSON}. paramSchema below
// describes each param for generic UI slider generation (see ui/fxRack.js)
// so adding a new effect never requires bespoke UI code.
import { createParametricEQ, createGraphicEQ } from './eq.js';
import { createCompressor, createMultibandCompressor, createLimiter, createNoiseGate, createDeEsser } from './dynamics.js';
import { createSaturation, createTubeEmulator, createTapeEmulator, createExciter, createDistortion, createBitcrusher } from './colour.js';
import { createChorus, createFlanger, createPhaser, createVibrato, createTremolo } from './modulation.js';
import { createStereoWidener } from './spatial.js';
import { ensureWorkletsLoaded } from './worklets.js';

const WORKLET_TYPES = new Set(['noiseGate', 'gate', 'bitcrusher']);

export const EFFECT_REGISTRY = {
  parametricEq: {
    label: 'Parametric EQ', category: 'EQ', create: createParametricEQ,
    paramSchema: [
      { name: 'hpFreq', label: 'HP Freq', min: 20, max: 2000, step: 1, unit: 'Hz' },
      { name: 'lpFreq', label: 'LP Freq', min: 2000, max: 20000, step: 10, unit: 'Hz' },
      { name: 'band1Freq', label: 'Band 1 Freq', min: 40, max: 500, step: 1, unit: 'Hz' },
      { name: 'band1Gain', label: 'Band 1 Gain', min: -18, max: 18, step: 0.5, unit: 'dB' },
      { name: 'band2Freq', label: 'Band 2 Freq', min: 200, max: 2000, step: 1, unit: 'Hz' },
      { name: 'band2Gain', label: 'Band 2 Gain', min: -18, max: 18, step: 0.5, unit: 'dB' },
      { name: 'band3Freq', label: 'Band 3 Freq', min: 800, max: 6000, step: 1, unit: 'Hz' },
      { name: 'band3Gain', label: 'Band 3 Gain', min: -18, max: 18, step: 0.5, unit: 'dB' },
      { name: 'band4Freq', label: 'Band 4 Freq', min: 3000, max: 16000, step: 10, unit: 'Hz' },
      { name: 'band4Gain', label: 'Band 4 Gain', min: -18, max: 18, step: 0.5, unit: 'dB' }
    ]
  },
  graphicEq: {
    label: 'Graphic EQ', category: 'EQ', create: createGraphicEQ,
    paramSchema: [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].map((f, i) => ({
      name: `band${i}`, label: f >= 1000 ? `${f / 1000}k` : `${f}`, min: -12, max: 12, step: 0.5, unit: 'dB'
    }))
  },
  compressor: {
    label: 'Compressor', category: 'Dynamics', create: createCompressor,
    paramSchema: [
      { name: 'threshold', label: 'Threshold', min: -60, max: 0, step: 1, unit: 'dB' },
      { name: 'ratio', label: 'Ratio', min: 1, max: 20, step: 0.5, unit: ':1' },
      { name: 'attack', label: 'Attack', min: 0, max: 200, step: 1, unit: 'ms' },
      { name: 'release', label: 'Release', min: 10, max: 1000, step: 10, unit: 'ms' },
      { name: 'knee', label: 'Knee', min: 0, max: 40, step: 1, unit: 'dB' },
      { name: 'makeupDb', label: 'Makeup', min: 0, max: 24, step: 0.5, unit: 'dB' }
    ]
  },
  multibandCompressor: {
    label: 'Multiband Compressor', category: 'Dynamics', create: createMultibandCompressor,
    paramSchema: [
      { name: 'lowXover', label: 'Low/Mid Split', min: 60, max: 500, step: 10, unit: 'Hz' },
      { name: 'highXover', label: 'Mid/High Split', min: 1000, max: 8000, step: 100, unit: 'Hz' },
      { name: 'lowThreshold', label: 'Low Thresh', min: -40, max: 0, step: 1, unit: 'dB' },
      { name: 'lowRatio', label: 'Low Ratio', min: 1, max: 10, step: 0.5, unit: ':1' },
      { name: 'midThreshold', label: 'Mid Thresh', min: -40, max: 0, step: 1, unit: 'dB' },
      { name: 'midRatio', label: 'Mid Ratio', min: 1, max: 10, step: 0.5, unit: ':1' },
      { name: 'highThreshold', label: 'High Thresh', min: -40, max: 0, step: 1, unit: 'dB' },
      { name: 'highRatio', label: 'High Ratio', min: 1, max: 10, step: 0.5, unit: ':1' }
    ]
  },
  limiter: {
    label: 'Limiter', category: 'Dynamics', create: createLimiter,
    paramSchema: [
      { name: 'ceilingDb', label: 'Ceiling', min: -6, max: 0, step: 0.1, unit: 'dB' },
      { name: 'release', label: 'Release', min: 5, max: 500, step: 5, unit: 'ms' },
      { name: 'inputDriveDb', label: 'Input Drive', min: 0, max: 12, step: 0.5, unit: 'dB' }
    ]
  },
  noiseGate: {
    label: 'Noise Gate', category: 'Dynamics', create: createNoiseGate,
    paramSchema: [
      { name: 'thresholdDb', label: 'Threshold', min: -100, max: 0, step: 1, unit: 'dB' },
      { name: 'attack', label: 'Attack', min: 0.5, max: 200, step: 0.5, unit: 'ms' },
      { name: 'release', label: 'Release', min: 5, max: 1000, step: 5, unit: 'ms' },
      { name: 'range', label: 'Range', min: 0, max: 1, step: 0.05, unit: '' }
    ]
  },
  gate: {
    label: 'Gate', category: 'Dynamics', create: createNoiseGate, // same DSP core as Noise Gate, exposed separately per spec
    paramSchema: [
      { name: 'thresholdDb', label: 'Threshold', min: -100, max: 0, step: 1, unit: 'dB' },
      { name: 'attack', label: 'Attack', min: 0.5, max: 200, step: 0.5, unit: 'ms' },
      { name: 'release', label: 'Release', min: 5, max: 1000, step: 5, unit: 'ms' },
      { name: 'range', label: 'Range', min: 0, max: 1, step: 0.05, unit: '' }
    ]
  },
  deEsser: {
    label: 'De-Esser', category: 'Dynamics', create: createDeEsser,
    paramSchema: [
      { name: 'freq', label: 'Frequency', min: 2000, max: 12000, step: 100, unit: 'Hz' },
      { name: 'thresholdDb', label: 'Threshold', min: -50, max: 0, step: 1, unit: 'dB' },
      { name: 'ratio', label: 'Ratio', min: 2, max: 20, step: 0.5, unit: ':1' }
    ]
  },
  exciter: {
    label: 'Exciter', category: 'Colour', create: createExciter,
    paramSchema: [
      { name: 'freq', label: 'Frequency', min: 1000, max: 8000, step: 100, unit: 'Hz' },
      { name: 'amount', label: 'Amount', min: 0, max: 100, step: 1, unit: '%' }
    ]
  },
  saturation: {
    label: 'Saturation', category: 'Colour', create: createSaturation,
    paramSchema: [{ name: 'drive', label: 'Drive', min: 0, max: 100, step: 1, unit: '%' }]
  },
  tubeEmulator: {
    label: 'Tube Emulator', category: 'Colour', create: createTubeEmulator,
    paramSchema: [
      { name: 'drive', label: 'Drive', min: 0, max: 100, step: 1, unit: '%' },
      { name: 'warmth', label: 'Warmth', min: -6, max: 6, step: 0.5, unit: 'dB' },
      { name: 'highCut', label: 'High Cut', min: 3000, max: 18000, step: 100, unit: 'Hz' }
    ]
  },
  tapeEmulator: {
    label: 'Tape Emulator', category: 'Colour', create: createTapeEmulator,
    paramSchema: [
      { name: 'drive', label: 'Drive', min: 0, max: 100, step: 1, unit: '%' },
      { name: 'wobble', label: 'Wow/Flutter', min: 0, max: 100, step: 1, unit: '%' },
      { name: 'brightness', label: 'Brightness', min: -12, max: 4, step: 0.5, unit: 'dB' }
    ]
  },
  distortion: {
    label: 'Distortion', category: 'Colour', create: createDistortion,
    paramSchema: [
      { name: 'drive', label: 'Drive', min: 0, max: 100, step: 1, unit: '%' },
      { name: 'tone', label: 'Tone', min: 500, max: 12000, step: 50, unit: 'Hz' }
    ]
  },
  bitcrusher: {
    label: 'Bitcrusher', category: 'Colour', create: createBitcrusher,
    paramSchema: [
      { name: 'bitDepth', label: 'Bit Depth', min: 1, max: 16, step: 1, unit: 'bit' },
      { name: 'sampleRateReduction', label: 'SR Reduction', min: 1, max: 50, step: 1, unit: 'x' }
    ]
  },
  chorus: {
    label: 'Chorus', category: 'Modulation', create: createChorus,
    paramSchema: [
      { name: 'rate', label: 'Rate', min: 0.05, max: 5, step: 0.05, unit: 'Hz' },
      { name: 'depth', label: 'Depth', min: 0, max: 100, step: 1, unit: '%' }
    ]
  },
  flanger: {
    label: 'Flanger', category: 'Modulation', create: createFlanger,
    paramSchema: [
      { name: 'rate', label: 'Rate', min: 0.02, max: 3, step: 0.02, unit: 'Hz' },
      { name: 'depth', label: 'Depth', min: 0, max: 100, step: 1, unit: '%' },
      { name: 'feedback', label: 'Feedback', min: 0, max: 90, step: 1, unit: '%' }
    ]
  },
  phaser: {
    label: 'Phaser', category: 'Modulation', create: createPhaser,
    paramSchema: [
      { name: 'rate', label: 'Rate', min: 0.02, max: 3, step: 0.02, unit: 'Hz' },
      { name: 'depth', label: 'Depth', min: 100, max: 1500, step: 10, unit: 'Hz' },
      { name: 'feedback', label: 'Feedback', min: 0, max: 90, step: 1, unit: '%' }
    ]
  },
  vibrato: {
    label: 'Vibrato', category: 'Modulation', create: createVibrato,
    paramSchema: [
      { name: 'rate', label: 'Rate', min: 0.5, max: 12, step: 0.1, unit: 'Hz' },
      { name: 'depth', label: 'Depth', min: 0, max: 100, step: 1, unit: '%' }
    ]
  },
  tremolo: {
    label: 'Tremolo', category: 'Modulation', create: createTremolo,
    paramSchema: [
      { name: 'rate', label: 'Rate', min: 0.5, max: 15, step: 0.1, unit: 'Hz' },
      { name: 'depth', label: 'Depth', min: 0, max: 100, step: 1, unit: '%' }
    ]
  },
  stereoWidener: {
    label: 'Stereo Widener', category: 'Spatial', create: createStereoWidener,
    paramSchema: [{ name: 'width', label: 'Width', min: 0, max: 200, step: 1, unit: '%' }]
  }
};

export async function createEffect(ctx, type) {
  const def = EFFECT_REGISTRY[type];
  if (!def) throw new Error(`Unknown effect type: ${type}`);
  if (WORKLET_TYPES.has(type)) await ensureWorkletsLoaded(ctx);
  return def.create(ctx);
}

// Builds a live in-series effect chain from persisted insert descriptors
// ([{type, params, bypassed}, ...]) — used by Mixer for both playback and
// offline mixdown rendering. Returns {input, output, instances}.
export async function buildEffectChain(ctx, descriptors = []) {
  const instances = [];
  for (const desc of descriptors) {
    const fx = await createEffect(ctx, desc.type);
    fx.setParams(desc.params || {});
    fx.setBypass(!!desc.bypassed);
    instances.push(fx);
  }
  if (!instances.length) return { input: null, output: null, instances };
  for (let i = 0; i < instances.length - 1; i++) instances[i].output.connect(instances[i + 1].input);
  return { input: instances[0].input, output: instances[instances.length - 1].output, instances };
}
