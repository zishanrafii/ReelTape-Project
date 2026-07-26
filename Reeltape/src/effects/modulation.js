import { makeEffectShell } from './shell.js';
import { makeId } from '../utils/id.js';

export function createChorus(ctx) {
  const input = ctx.createGain();
  const sum = ctx.createGain();
  // Two voices at slightly different rates/phase for a wider chorus.
  const voices = [0.6, 0.9].map((rateMul, i) => {
    const delay = ctx.createDelay(0.05);
    delay.delayTime.value = 0.015 + i * 0.004;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.8 * rateMul;
    const depth = ctx.createGain();
    depth.gain.value = 0.003;
    lfo.connect(depth).connect(delay.delayTime);
    lfo.start();
    input.connect(delay).connect(sum);
    return { delay, lfo, depth };
  });

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'chorus', name: 'Chorus',
    wetInput: input, wetOutput: sum,
    params: { rate: 0.8, depth: 30 }
  });
  effect._defineParam('rate', (v) => voices.forEach((voice, i) => { voice.lfo.frequency.value = v * (i === 0 ? 0.6 : 0.9); }));
  effect._defineParam('depth', (v) => voices.forEach((voice) => { voice.depth.gain.value = (v / 100) * 0.01; }));
  effect.presets = { subtle: { rate: 0.5, depth: 15 }, lush: { rate: 1.1, depth: 55 } };
  return effect;
}

export function createFlanger(ctx) {
  const input = ctx.createGain();
  const delay = ctx.createDelay(0.02);
  delay.delayTime.value = 0.003;
  const feedback = ctx.createGain();
  feedback.gain.value = 0.5;
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 0.25;
  const depth = ctx.createGain();
  depth.gain.value = 0.002;
  lfo.connect(depth).connect(delay.delayTime);
  lfo.start();
  input.connect(delay);
  delay.connect(feedback).connect(delay);

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'flanger', name: 'Flanger',
    wetInput: input, wetOutput: delay,
    params: { rate: 0.25, depth: 40, feedback: 50 }
  });
  effect._defineParam('rate', (v) => { lfo.frequency.value = v; });
  effect._defineParam('depth', (v) => { depth.gain.value = (v / 100) * 0.004; });
  effect._defineParam('feedback', (v) => { feedback.gain.value = Math.min(0.9, v / 100); });
  effect.presets = { jetSweep: { rate: 0.15, depth: 70, feedback: 75 }, subtle: { rate: 0.4, depth: 20, feedback: 30 } };
  return effect;
}

// Real phaser via a cascade of allpass filters whose center frequency is
// swept together by one LFO, plus feedback for a more resonant sweep.
export function createPhaser(ctx) {
  const input = ctx.createGain();
  const stageCount = 6;
  const stages = Array.from({ length: stageCount }, () => {
    const ap = ctx.createBiquadFilter();
    ap.type = 'allpass';
    ap.frequency.value = 800;
    return ap;
  });
  for (let i = 0; i < stages.length - 1; i++) stages[i].connect(stages[i + 1]);
  input.connect(stages[0]);

  const feedback = ctx.createGain();
  feedback.gain.value = 0.3;
  stages[stages.length - 1].connect(feedback).connect(stages[0]);

  const lfo = ctx.createOscillator();
  lfo.frequency.value = 0.4;
  const depth = ctx.createGain();
  depth.gain.value = 600;
  const center = ctx.createConstantSource();
  center.offset.value = 800;
  lfo.connect(depth);
  stages.forEach((ap) => { depth.connect(ap.frequency); center.connect(ap.frequency); });
  lfo.start(); center.start();

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'phaser', name: 'Phaser',
    wetInput: input, wetOutput: stages[stages.length - 1],
    params: { rate: 0.4, depth: 600, feedback: 30 }
  });
  effect._defineParam('rate', (v) => { lfo.frequency.value = v; });
  effect._defineParam('depth', (v) => { depth.gain.value = v; });
  effect._defineParam('feedback', (v) => { feedback.gain.value = Math.min(0.9, v / 100); });
  effect.presets = { classic: { rate: 0.4, depth: 600, feedback: 30 }, slowSweep: { rate: 0.15, depth: 900, feedback: 45 } };
  return effect;
}

// Vibrato = pure pitch modulation (a 100%-wet modulated delay, no dry mix
// inside the wet chain itself — the shell's own dry/wet is only for bypass).
export function createVibrato(ctx) {
  const delay = ctx.createDelay(0.02);
  delay.delayTime.value = 0.006;
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 5;
  const depth = ctx.createGain();
  depth.gain.value = 0.0015;
  lfo.connect(depth).connect(delay.delayTime);
  lfo.start();

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'vibrato', name: 'Vibrato',
    wetInput: delay, wetOutput: delay,
    params: { rate: 5, depth: 30 }
  });
  effect._defineParam('rate', (v) => { lfo.frequency.value = v; });
  effect._defineParam('depth', (v) => { depth.gain.value = (v / 100) * 0.005; });
  effect.presets = { gentle: { rate: 4, depth: 15 }, wobbly: { rate: 6.5, depth: 60 } };
  return effect;
}

export function createTremolo(ctx) {
  const shaping = ctx.createGain(); // carries the amplitude-modulated signal
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 5;
  const depthGain = ctx.createGain();
  depthGain.gain.value = 0.4; // modulation depth applied around a DC offset below
  const offset = ctx.createConstantSource();
  offset.offset.value = 0.6; // base level so gain oscillates between (0.6-depth) and (0.6+depth)
  lfo.connect(depthGain).connect(shaping.gain);
  offset.connect(shaping.gain);
  lfo.start(); offset.start();

  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'tremolo', name: 'Tremolo',
    wetInput: shaping, wetOutput: shaping,
    params: { rate: 5, depth: 40 }
  });
  effect._defineParam('rate', (v) => { lfo.frequency.value = v; });
  effect._defineParam('depth', (v) => {
    const d = Math.min(0.5, v / 200);
    depthGain.gain.value = d;
    offset.offset.value = 1 - d;
  });
  effect.presets = { subtle: { rate: 4, depth: 20 }, choppy: { rate: 9, depth: 90 } };
  return effect;
}
