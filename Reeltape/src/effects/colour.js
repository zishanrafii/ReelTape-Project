import { makeEffectShell } from './shell.js';
import { makeId } from '../utils/id.js';

function softCurve(drive01, n = 44100) {
  const k = drive01 * 40;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = k === 0 ? x : ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

function asymmetricTubeCurve(drive01, n = 44100) {
  const k = drive01 * 30;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    // slightly asymmetric soft clip — even-harmonic-heavy, tube-ish character
    const shaped = k === 0 ? x : Math.tanh((1 + k) * x + 0.15 * k * x * x) / Math.tanh(1 + k);
    curve[i] = shaped;
  }
  return curve;
}

function hardCurve(drive01, n = 44100) {
  const k = 1 + drive01 * 25;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.max(-1, Math.min(1, x * k));
  }
  return curve;
}

export function createSaturation(ctx) {
  const shaper = ctx.createWaveShaper();
  shaper.curve = softCurve(0.3);
  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'saturation', name: 'Saturation',
    wetInput: shaper, wetOutput: shaper,
    params: { drive: 30 }
  });
  effect._defineParam('drive', (v) => { shaper.curve = softCurve(v / 100); });
  effect.presets = { subtle: { drive: 15 }, thick: { drive: 55 } };
  return effect;
}

export function createTubeEmulator(ctx) {
  const shaper = ctx.createWaveShaper();
  shaper.curve = asymmetricTubeCurve(0.3);
  const warmth = ctx.createBiquadFilter(); warmth.type = 'peaking'; warmth.frequency.value = 250; warmth.Q.value = 0.9; warmth.gain.value = 2;
  const highCut = ctx.createBiquadFilter(); highCut.type = 'lowpass'; highCut.frequency.value = 12000;
  shaper.connect(warmth).connect(highCut);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'tubeEmulator', name: 'Tube Emulator',
    wetInput: shaper, wetOutput: highCut,
    params: { drive: 30, warmth: 2, highCut: 12000 }
  });
  effect._defineParam('drive', (v) => { shaper.curve = asymmetricTubeCurve(v / 100); });
  effect._defineParam('warmth', (v) => { warmth.gain.value = v; });
  effect._defineParam('highCut', (v) => { highCut.frequency.value = v; });
  effect.presets = { warmVocal: { drive: 25, warmth: 3, highCut: 11000 }, driven: { drive: 60, warmth: 1, highCut: 9000 } };
  return effect;
}

export function createTapeEmulator(ctx) {
  const shaper = ctx.createWaveShaper();
  shaper.curve = softCurve(0.15);
  const rolloff = ctx.createBiquadFilter(); rolloff.type = 'highshelf'; rolloff.frequency.value = 8000; rolloff.gain.value = -4;
  const lowThump = ctx.createBiquadFilter(); lowThump.type = 'lowshelf'; lowThump.frequency.value = 100; lowThump.gain.value = 1.5;
  // Wow/flutter: a tiny slowly-modulated delay for subtle pitch instability.
  const wobbleDelay = ctx.createDelay(0.02);
  wobbleDelay.delayTime.value = 0.006;
  const wobbleLfo = ctx.createOscillator(); wobbleLfo.frequency.value = 0.6;
  const wobbleDepth = ctx.createGain(); wobbleDepth.gain.value = 0.0004;
  wobbleLfo.connect(wobbleDepth).connect(wobbleDelay.delayTime);
  wobbleLfo.start();

  shaper.connect(lowThump).connect(rolloff).connect(wobbleDelay);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'tapeEmulator', name: 'Tape Emulator',
    wetInput: shaper, wetOutput: wobbleDelay,
    params: { drive: 15, wobble: 0.4, brightness: -4 }
  });
  effect._defineParam('drive', (v) => { shaper.curve = softCurve(v / 100); });
  effect._defineParam('wobble', (v) => { wobbleDepth.gain.value = (v / 100) * 0.001; });
  effect._defineParam('brightness', (v) => { rolloff.gain.value = v; });
  effect.presets = { cassette: { drive: 30, wobble: 1.2, brightness: -8 }, reelToReel: { drive: 12, wobble: 0.3, brightness: -3 } };
  return effect;
}

// Harmonic exciter — generates harmonics from the high band only and
// blends them back in, which is the classic "exciter" technique (adds
// perceived clarity/air without boosting the whole signal's level).
export function createExciter(ctx) {
  const input = ctx.createGain();
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3000; hp.Q.value = 0.7;
  const shaper = ctx.createWaveShaper(); shaper.curve = softCurve(0.6);
  const harmonicsGain = ctx.createGain(); harmonicsGain.gain.value = 0.25;
  const sum = ctx.createGain();
  input.connect(sum); // dry-through inside the wet chain
  input.connect(hp).connect(shaper).connect(harmonicsGain).connect(sum);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'exciter', name: 'Exciter',
    wetInput: input, wetOutput: sum,
    params: { freq: 3000, amount: 25 }
  });
  effect._defineParam('freq', (v) => { hp.frequency.value = v; });
  effect._defineParam('amount', (v) => { harmonicsGain.gain.value = v / 100; });
  effect.presets = { airLift: { freq: 5000, amount: 20 }, presence: { freq: 2500, amount: 30 } };
  return effect;
}

export function createDistortion(ctx) {
  const shaper = ctx.createWaveShaper();
  shaper.curve = hardCurve(0.2);
  const tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 8000;
  shaper.connect(tone);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'distortion', name: 'Distortion',
    wetInput: shaper, wetOutput: tone,
    params: { drive: 20, tone: 8000 }
  });
  effect._defineParam('drive', (v) => { shaper.curve = hardCurve(v / 100); });
  effect._defineParam('tone', (v) => { tone.frequency.value = v; });
  effect.presets = { crunch: { drive: 35, tone: 6000 }, fuzz: { drive: 80, tone: 4000 } };
  return effect;
}

// Bit-depth + sample-rate reduction — needs an AudioWorklet (see
// effects/dsp-processor.js). Requires ensureWorkletsLoaded(ctx) first.
export function createBitcrusher(ctx) {
  const node = new AudioWorkletNode(ctx, 'bitcrusher-processor');
  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'bitcrusher', name: 'Bitcrusher',
    wetInput: node, wetOutput: node,
    params: { bitDepth: 8, sampleRateReduction: 4 }
  });
  effect._defineParam('bitDepth', (v) => { node.parameters.get('bitDepth').value = v; });
  effect._defineParam('sampleRateReduction', (v) => { node.parameters.get('sampleRateReduction').value = v; });
  effect.presets = { lofi: { bitDepth: 8, sampleRateReduction: 4 }, retroGame: { bitDepth: 4, sampleRateReduction: 12 } };
  return effect;
}
