import { makeEffectShell } from './shell.js';
import { makeId } from '../utils/id.js';

// 4-band fully parametric EQ (peaking bands) with independent low-cut/
// high-cut, plus a fixed 10-band ISO-ish graphic EQ. Both are pure native
// BiquadFilterNode chains — non-destructive, real-time adjustable.

export function createParametricEQ(ctx) {
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 20; hp.Q.value = 0.7;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.7;
  const bands = [
    { freq: 100, gain: 0, q: 1 },
    { freq: 500, gain: 0, q: 1 },
    { freq: 2500, gain: 0, q: 1 },
    { freq: 8000, gain: 0, q: 1 }
  ].map((b) => {
    const node = ctx.createBiquadFilter();
    node.type = 'peaking';
    node.frequency.value = b.freq;
    node.gain.value = b.gain;
    node.Q.value = b.q;
    return node;
  });

  hp.connect(bands[0]).connect(bands[1]).connect(bands[2]).connect(bands[3]).connect(lp);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'parametricEq', name: 'Parametric EQ',
    wetInput: hp, wetOutput: lp,
    params: {
      hpFreq: 20, lpFreq: 20000,
      band1Freq: 100, band1Gain: 0, band1Q: 1,
      band2Freq: 500, band2Gain: 0, band2Q: 1,
      band3Freq: 2500, band3Gain: 0, band3Q: 1,
      band4Freq: 8000, band4Gain: 0, band4Q: 1
    }
  });
  effect._defineParam('hpFreq', (v) => { hp.frequency.value = v; });
  effect._defineParam('lpFreq', (v) => { lp.frequency.value = v; });
  bands.forEach((node, i) => {
    const n = i + 1;
    effect._defineParam(`band${n}Freq`, (v) => { node.frequency.value = v; });
    effect._defineParam(`band${n}Gain`, (v) => { node.gain.value = v; });
    effect._defineParam(`band${n}Q`, (v) => { node.Q.value = v; });
  });
  effect.presets = {
    flat: { band1Gain: 0, band2Gain: 0, band3Gain: 0, band4Gain: 0, hpFreq: 20, lpFreq: 20000 },
    vocalPresence: { band1Gain: -1, band2Gain: 1, band3Gain: 3, band4Gain: 1.5, hpFreq: 90, lpFreq: 18000 },
    warmth: { band1Gain: 2.5, band2Gain: 0.5, band3Gain: -1, band4Gain: -1, hpFreq: 30, lpFreq: 15000 },
    airy: { band1Gain: 0, band2Gain: -0.5, band3Gain: 1, band4Gain: 3, hpFreq: 60, lpFreq: 20000 },
    telephone: { band1Gain: -12, band2Gain: 4, band3Gain: 2, band4Gain: -12, hpFreq: 400, lpFreq: 3400 }
  };
  return effect;
}

export const GRAPHIC_EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export function createGraphicEQ(ctx) {
  const nodes = GRAPHIC_EQ_FREQS.map((freq) => {
    const node = ctx.createBiquadFilter();
    node.type = 'peaking';
    node.frequency.value = freq;
    node.Q.value = 1.4;
    node.gain.value = 0;
    return node;
  });
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);

  const params = {};
  GRAPHIC_EQ_FREQS.forEach((f, i) => { params[`band${i}`] = 0; });

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'graphicEq', name: 'Graphic EQ',
    wetInput: nodes[0], wetOutput: nodes[nodes.length - 1],
    params
  });
  nodes.forEach((node, i) => effect._defineParam(`band${i}`, (v) => { node.gain.value = v; }));
  effect.presets = {
    flat: Object.fromEntries(GRAPHIC_EQ_FREQS.map((_, i) => [`band${i}`, 0])),
    vShape: { band0: 4, band1: 3, band2: 1, band3: -1, band4: -3, band5: -3, band6: -1, band7: 1, band8: 3, band9: 4 },
    bassBoost: { band0: 6, band1: 5, band2: 3, band3: 1, band4: 0, band5: 0, band6: 0, band7: 0, band8: 0, band9: 0 },
    trebleBoost: { band0: 0, band1: 0, band2: 0, band3: 0, band4: 0, band5: 1, band6: 2, band7: 4, band8: 5, band9: 6 }
  };
  return effect;
}
