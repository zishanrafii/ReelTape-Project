import { makeEffectShell } from './shell.js';
import { makeId } from '../utils/id.js';

// Real mid/side stereo widener: split L/R, derive Mid=(L+R)/2 and
// Side=(L-R)/2, scale Side by `width`, recombine as L'=Mid+Side',
// R'=Mid-Side'. width=0 collapses to mono, width=1 is unity, width>1 widens.
export function createStereoWidener(ctx) {
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);

  const midFromL = ctx.createGain(); midFromL.gain.value = 0.5;
  const midFromR = ctx.createGain(); midFromR.gain.value = 0.5;
  const midSum = ctx.createGain();
  splitter.connect(midFromL, 0); splitter.connect(midFromR, 1);
  midFromL.connect(midSum); midFromR.connect(midSum);

  const sideFromL = ctx.createGain(); sideFromL.gain.value = 0.5;
  const sideFromRNeg = ctx.createGain(); sideFromRNeg.gain.value = -0.5;
  const sideSum = ctx.createGain();
  splitter.connect(sideFromL, 0); splitter.connect(sideFromRNeg, 1);
  sideFromL.connect(sideSum); sideFromRNeg.connect(sideSum);

  const sideScaled = ctx.createGain(); sideScaled.gain.value = 1; // = width
  sideSum.connect(sideScaled);
  const sideNeg = ctx.createGain(); sideNeg.gain.value = -1;
  sideScaled.connect(sideNeg);

  const outL = ctx.createGain();
  midSum.connect(outL); sideScaled.connect(outL);
  const outR = ctx.createGain();
  midSum.connect(outR); sideNeg.connect(outR);

  outL.connect(merger, 0, 0);
  outR.connect(merger, 0, 1);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'stereoWidener', name: 'Stereo Widener',
    wetInput: splitter, wetOutput: merger,
    params: { width: 100 }
  });
  effect._defineParam('width', (v) => { sideScaled.gain.value = v / 100; });
  effect.presets = { mono: { width: 0 }, natural: { width: 100 }, wide: { width: 160 }, extraWide: { width: 200 } };
  return effect;
}
