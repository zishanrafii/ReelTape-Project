import { makeImpulseResponse } from '../utils/dsp.js';

// Builds a reusable send/return-style effects chain:
//   input -> EQ(3-band) -> Compressor -> [dry, reverb send, delay send] -> output
// Returns handles for live parameter control plus input/output nodes to patch
// into any source (mic input, or a track's playback chain).
export function buildEffectsChain(ctx) {
  const eqLow = ctx.createBiquadFilter();
  eqLow.type = 'lowshelf';
  eqLow.frequency.value = 200;

  const eqMid = ctx.createBiquadFilter();
  eqMid.type = 'peaking';
  eqMid.frequency.value = 1200;
  eqMid.Q.value = 0.8;

  const eqHigh = ctx.createBiquadFilter();
  eqHigh.type = 'highshelf';
  eqHigh.frequency.value = 4000;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -24;
  comp.knee.value = 20;
  comp.ratio.value = 6;
  comp.attack.value = 0.003;
  comp.release.value = 0.25;

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.05;

  const preFxOut = ctx.createGain();
  eqLow.connect(eqMid).connect(eqHigh).connect(comp).connect(preFxOut);

  const dryGain = ctx.createGain();
  dryGain.gain.value = 1;
  preFxOut.connect(dryGain);

  const reverbConv = ctx.createConvolver();
  reverbConv.buffer = makeImpulseResponse(ctx, 2.5, 2.5);
  const reverbWetGain = ctx.createGain();
  reverbWetGain.gain.value = 0;
  preFxOut.connect(reverbConv).connect(reverbWetGain);

  const delayNode = ctx.createDelay(2.0);
  delayNode.delayTime.value = 0.28;
  const delayFeedback = ctx.createGain();
  delayFeedback.gain.value = 0.32;
  const delayWetGain = ctx.createGain();
  delayWetGain.gain.value = 0;
  preFxOut.connect(delayNode);
  delayNode.connect(delayFeedback).connect(delayNode);
  delayNode.connect(delayWetGain);

  // Chorus/flanger/phaser: implemented as modulated-delay variants sharing
  // one LFO-driven delay line, switchable so only one is active at a time.
  const modDelay = ctx.createDelay(0.05);
  modDelay.delayTime.value = 0.01;
  const modLfo = ctx.createOscillator();
  modLfo.frequency.value = 0.8;
  const modLfoGain = ctx.createGain();
  modLfoGain.gain.value = 0.003;
  modLfo.connect(modLfoGain).connect(modDelay.delayTime);
  modLfo.start();
  const modWetGain = ctx.createGain();
  modWetGain.gain.value = 0;
  preFxOut.connect(modDelay).connect(modWetGain);

  const stereoWidener = ctx.createStereoPanner(); // subtle placeholder widener stage
  const saturationShaper = ctx.createWaveShaper();
  saturationShaper.curve = makeSaturationCurve(0); // 0 = off
  const saturationGain = ctx.createGain();
  saturationGain.gain.value = 0;
  preFxOut.connect(saturationShaper).connect(saturationGain);

  const output = ctx.createGain();
  dryGain.connect(output);
  reverbWetGain.connect(output);
  delayWetGain.connect(output);
  modWetGain.connect(output);
  saturationGain.connect(output);
  output.connect(stereoWidener);

  return {
    input: eqLow,
    output: stereoWidener,
    nodes: {
      eqLow, eqMid, eqHigh, comp, limiter,
      dryGain, reverbWetGain, delayNode, delayFeedback, delayWetGain,
      modLfo, modLfoGain, modDelay, modWetGain,
      saturationShaper, saturationGain, stereoWidener
    },
    setEq(lowDb, midDb, highDb) {
      eqLow.gain.value = lowDb;
      eqMid.gain.value = midDb;
      eqHigh.gain.value = highDb;
    },
    setCompressorOn(on) {
      comp.threshold.value = on ? -24 : 0;
      comp.ratio.value = on ? 6 : 1;
    },
    setLimiterOn(on) {
      limiter.threshold.value = on ? -1 : 0;
      limiter.ratio.value = on ? 20 : 1;
    },
    setReverb(amount01) {
      reverbWetGain.gain.value = amount01 * 0.9;
      dryGain.gain.value = 1 - Math.min(amount01 * 0.4, 0.35);
    },
    setDelay(amount01) {
      delayWetGain.gain.value = amount01 * 0.6;
    },
    // mode: 'off' | 'chorus' | 'flanger' | 'phaser' (phaser approximated via mod-delay)
    setModulation(mode, amount01) {
      const rates = { chorus: 0.8, flanger: 0.25, phaser: 0.4 };
      const depths = { chorus: 0.003, flanger: 0.006, phaser: 0.004 };
      if (mode === 'off' || !mode) {
        modWetGain.gain.value = 0;
        return;
      }
      modLfo.frequency.value = rates[mode] ?? 0.8;
      modLfoGain.gain.value = depths[mode] ?? 0.003;
      modWetGain.gain.value = amount01 * 0.5;
    },
    setSaturation(amount01) {
      saturationShaper.curve = makeSaturationCurve(amount01);
      saturationGain.gain.value = amount01 * 0.7;
    },
    setStereoWidth(amount) {
      // amount: -1..1, used as a cheap width control via pan on the sum node
      stereoWidener.pan.value = Math.max(-1, Math.min(1, amount));
    }
  };
}

function makeSaturationCurve(amount01) {
  const k = amount01 * 50;
  const n = 44100;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = k === 0 ? x : ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

export const FX_PRESETS = {
  dry: { low: 0, mid: 0, high: 0, reverb: 0, delay: 0, comp: 0, pitch: 0 },
  radio: { low: -8, mid: 8, high: -4, reverb: 0, delay: 0, comp: 1, pitch: 0 },
  hall: { low: 0, mid: 0, high: 1, reverb: 55, delay: 10, comp: 0, pitch: 0 },
  stadium: { low: 0, mid: -1, high: 2, reverb: 85, delay: 25, comp: 0, pitch: 0 },
  doubler: { low: 0, mid: 0, high: 2, reverb: 8, delay: 22, comp: 1, pitch: 0 },
  deep: { low: 3, mid: 0, high: -2, reverb: 10, delay: 0, comp: 1, pitch: -5 },
  chipmunk: { low: -3, mid: 0, high: 3, reverb: 5, delay: 0, comp: 0, pitch: 7 }
};
