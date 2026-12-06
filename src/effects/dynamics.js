import { makeEffectShell } from './shell.js';
import { makeId } from '../utils/id.js';

export function createCompressor(ctx) {
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -24; comp.knee.value = 20; comp.ratio.value = 4;
  comp.attack.value = 0.006; comp.release.value = 0.2;
  const makeup = ctx.createGain(); makeup.gain.value = 1;
  comp.connect(makeup);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'compressor', name: 'Compressor',
    wetInput: comp, wetOutput: makeup,
    params: { threshold: -24, ratio: 4, attack: 6, release: 200, knee: 20, makeupDb: 0 }
  });
  effect._defineParam('threshold', (v) => { comp.threshold.value = v; });
  effect._defineParam('ratio', (v) => { comp.ratio.value = v; });
  effect._defineParam('attack', (v) => { comp.attack.value = v / 1000; });
  effect._defineParam('release', (v) => { comp.release.value = v / 1000; });
  effect._defineParam('knee', (v) => { comp.knee.value = v; });
  effect._defineParam('makeupDb', (v) => { makeup.gain.value = Math.pow(10, v / 20); });
  effect.presets = {
    vocalGlue: { threshold: -20, ratio: 3, attack: 8, release: 180, knee: 18, makeupDb: 3 },
    drumPunch: { threshold: -16, ratio: 6, attack: 2, release: 120, knee: 6, makeupDb: 2 },
    gentle: { threshold: -18, ratio: 2, attack: 15, release: 250, knee: 24, makeupDb: 1 }
  };
  return effect;
}

// 3-band multiband compressor: complementary crossover filters split the
// signal into low/mid/high, each band gets its own DynamicsCompressor,
// bands are summed back together.
export function createMultibandCompressor(ctx) {
  const input = ctx.createGain();

  const lowLP = ctx.createBiquadFilter(); lowLP.type = 'lowpass'; lowLP.frequency.value = 200; lowLP.Q.value = 0.7;
  const lowComp = ctx.createDynamicsCompressor(); lowComp.threshold.value = -22; lowComp.ratio.value = 3; lowComp.attack.value = 0.01; lowComp.release.value = 0.2;

  const midHP = ctx.createBiquadFilter(); midHP.type = 'highpass'; midHP.frequency.value = 200; midHP.Q.value = 0.7;
  const midLP = ctx.createBiquadFilter(); midLP.type = 'lowpass'; midLP.frequency.value = 3000; midLP.Q.value = 0.7;
  const midComp = ctx.createDynamicsCompressor(); midComp.threshold.value = -22; midComp.ratio.value = 3; midComp.attack.value = 0.008; midComp.release.value = 0.18;

  const highHP = ctx.createBiquadFilter(); highHP.type = 'highpass'; highHP.frequency.value = 3000; highHP.Q.value = 0.7;
  const highComp = ctx.createDynamicsCompressor(); highComp.threshold.value = -22; highComp.ratio.value = 3; highComp.attack.value = 0.004; highComp.release.value = 0.15;

  const sum = ctx.createGain();
  input.connect(lowLP).connect(lowComp).connect(sum);
  input.connect(midHP).connect(midLP).connect(midComp).connect(sum);
  input.connect(highHP).connect(highComp).connect(sum);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'multibandCompressor', name: 'Multiband Compressor',
    wetInput: input, wetOutput: sum,
    params: {
      lowXover: 200, highXover: 3000,
      lowThreshold: -22, lowRatio: 3,
      midThreshold: -22, midRatio: 3,
      highThreshold: -22, highRatio: 3
    }
  });
  effect._defineParam('lowXover', (v) => { lowLP.frequency.value = v; midHP.frequency.value = v; });
  effect._defineParam('highXover', (v) => { midLP.frequency.value = v; highHP.frequency.value = v; });
  effect._defineParam('lowThreshold', (v) => { lowComp.threshold.value = v; });
  effect._defineParam('lowRatio', (v) => { lowComp.ratio.value = v; });
  effect._defineParam('midThreshold', (v) => { midComp.threshold.value = v; });
  effect._defineParam('midRatio', (v) => { midComp.ratio.value = v; });
  effect._defineParam('highThreshold', (v) => { highComp.threshold.value = v; });
  effect._defineParam('highRatio', (v) => { highComp.ratio.value = v; });
  effect.presets = {
    masterBus: { lowThreshold: -18, lowRatio: 2.5, midThreshold: -20, midRatio: 2, highThreshold: -22, highRatio: 2.5 },
    tightLow: { lowThreshold: -24, lowRatio: 4, midThreshold: -18, midRatio: 1.8, highThreshold: -18, highRatio: 1.8 }
  };
  return effect;
}

export function createLimiter(ctx) {
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1; limiter.knee.value = 0; limiter.ratio.value = 20;
  limiter.attack.value = 0.001; limiter.release.value = 0.05;
  const ceiling = ctx.createGain(); ceiling.gain.value = 1;
  limiter.connect(ceiling);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'limiter', name: 'Limiter',
    wetInput: limiter, wetOutput: ceiling,
    params: { ceilingDb: -1, release: 50, inputDriveDb: 0 }
  });
  effect._defineParam('ceilingDb', (v) => { limiter.threshold.value = v; });
  effect._defineParam('release', (v) => { limiter.release.value = v / 1000; });
  effect._defineParam('inputDriveDb', (v) => { ceiling.gain.value = Math.pow(10, v / 20); });
  effect.presets = {
    transparent: { ceilingDb: -0.3, release: 80, inputDriveDb: 0 },
    loud: { ceilingDb: -0.1, release: 30, inputDriveDb: 4 }
  };
  return effect;
}

// True level-following noise gate — needs an AudioWorklet (see
// effects/dsp-processor.js) since native nodes can't express a per-sample
// gain-follower. Requires ensureWorkletsLoaded(ctx) to have resolved first.
export function createNoiseGate(ctx) {
  const node = new AudioWorkletNode(ctx, 'noise-gate-processor');
  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'noiseGate', name: 'Noise Gate',
    wetInput: node, wetOutput: node,
    params: { thresholdDb: -50, attack: 5, release: 150, range: 1 }
  });
  effect._defineParam('thresholdDb', (v) => { node.parameters.get('thresholdDb').value = v; });
  effect._defineParam('attack', (v) => { node.parameters.get('attack').value = v / 1000; });
  effect._defineParam('release', (v) => { node.parameters.get('release').value = v / 1000; });
  effect._defineParam('range', (v) => { node.parameters.get('range').value = v; });
  effect.presets = {
    vocalBooth: { thresholdDb: -45, attack: 3, release: 120, range: 1 },
    drumRoom: { thresholdDb: -35, attack: 1, release: 80, range: 0.9 }
  };
  return effect;
}


// Downward expander: attenuates signals below threshold with a controllable
// expansion ratio. AudioWorklet keeps the detector sample-accurate.
export function createExpander(ctx) {
  const node = new AudioWorkletNode(ctx, 'expander-processor');
  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'expander', name: 'Expander', wetInput: node, wetOutput: node,
    params: { thresholdDb: -42, ratio: 2, attack: 8, release: 180, rangeDb: 36 }
  });
  effect._defineParam('thresholdDb', (v) => { node.parameters.get('thresholdDb').value = v; });
  effect._defineParam('ratio', (v) => { node.parameters.get('ratio').value = v; });
  effect._defineParam('attack', (v) => { node.parameters.get('attack').value = v / 1000; });
  effect._defineParam('release', (v) => { node.parameters.get('release').value = v / 1000; });
  effect._defineParam('rangeDb', (v) => { node.parameters.get('rangeDb').value = v; });
  effect.presets = {
    gentle: { thresholdDb: -48, ratio: 1.5, attack: 12, release: 220, rangeDb: 18 },
    vocalCleanup: { thresholdDb: -40, ratio: 2.5, attack: 5, release: 140, rangeDb: 30 },
    tightDrums: { thresholdDb: -34, ratio: 4, attack: 2, release: 90, rangeDb: 36 }
  };
  return effect;
}

// External-key compressor. Mixer connects the selected source track to input 1
// through setSidechainSource(); the main signal remains on input 0.
export function createSidechainCompressor(ctx) {
  const node = new AudioWorkletNode(ctx, 'sidechain-compressor-processor', {
    numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2,
    channelCountMode: 'max'
  });
  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'sidechainCompressor', name: 'Sidechain Compressor', wetInput: node, wetOutput: node,
    params: { thresholdDb: -24, ratio: 6, attack: 3, release: 180, makeupDb: 0 }
  });
  effect.sidechainInput = node;
  let connectedSidechainSource = null;
  effect.setSidechainSource = (source) => {
    if (connectedSidechainSource) {
      try { connectedSidechainSource.disconnect(node, 0, 1); } catch (_) { /* source may already be disconnected */ }
    }
    connectedSidechainSource = source || null;
    if (connectedSidechainSource) connectedSidechainSource.connect(node, 0, 1);
  };
  effect._defineParam('thresholdDb', (v) => { node.parameters.get('thresholdDb').value = v; });
  effect._defineParam('ratio', (v) => { node.parameters.get('ratio').value = v; });
  effect._defineParam('attack', (v) => { node.parameters.get('attack').value = v / 1000; });
  effect._defineParam('release', (v) => { node.parameters.get('release').value = v / 1000; });
  effect._defineParam('makeupDb', (v) => { node.parameters.get('makeupDb').value = v; });
  effect.presets = {
    pump: { thresholdDb: -28, ratio: 8, attack: 1, release: 220, makeupDb: 0 },
    gentleDuck: { thresholdDb: -30, ratio: 3, attack: 8, release: 320, makeupDb: 0 },
    bassDuck: { thresholdDb: -24, ratio: 10, attack: 2, release: 120, makeupDb: 0 }
  };
  return effect;
}

// De-esser: splits into a sibilance band (high shelf region) and the rest;
// the sibilance band gets its own fast compressor (self-triggered — no
// external sidechain input exists in Web Audio, but a single-band
// compressor on just the sibilant range is how most simple de-essers work
// in practice), then the bands are summed back together.
export function createDeEsser(ctx) {
  const input = ctx.createGain();
  const lowLP = ctx.createBiquadFilter(); lowLP.type = 'lowpass'; lowLP.frequency.value = 6000; lowLP.Q.value = 0.7;
  const highHP = ctx.createBiquadFilter(); highHP.type = 'highpass'; highHP.frequency.value = 6000; highHP.Q.value = 0.7;
  const sComp = ctx.createDynamicsCompressor();
  sComp.threshold.value = -32; sComp.ratio.value = 8; sComp.attack.value = 0.001; sComp.release.value = 0.06; sComp.knee.value = 6;
  const sum = ctx.createGain();
  input.connect(lowLP).connect(sum);
  input.connect(highHP).connect(sComp).connect(sum);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'deEsser', name: 'De-Esser',
    wetInput: input, wetOutput: sum,
    params: { freq: 6000, thresholdDb: -32, ratio: 8 }
  });
  effect._defineParam('freq', (v) => { lowLP.frequency.value = v; highHP.frequency.value = v; });
  effect._defineParam('thresholdDb', (v) => { sComp.threshold.value = v; });
  effect._defineParam('ratio', (v) => { sComp.ratio.value = v; });
  effect.presets = {
    gentle: { freq: 6500, thresholdDb: -28, ratio: 5 },
    aggressive: { freq: 5000, thresholdDb: -38, ratio: 12 }
  };
  return effect;
}
