import { makeEffectShell } from './shell.js';
import { makeId } from '../utils/id.js';

function makeImpulse(ctx, decaySeconds, dampingHz) {
  const length = Math.max(1, Math.floor(ctx.sampleRate * decaySeconds));
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    let low = 0;
    const damping = Math.min(0.9999, Math.max(0, 1 - dampingHz / ctx.sampleRate));
    for (let i = 0; i < length; i++) {
      const seed = Math.sin((i + 1) * (channel + 1) * 12.9898) * 43758.5453;
      const noise = (seed - Math.floor(seed)) * 2 - 1;
      low += (noise - low) * (1 - damping);
      const envelope = Math.pow(1 - i / length, 2.2);
      data[i] = low * envelope;
    }
  }
  return impulse;
}

export function createReverb(ctx) {
  const input = ctx.createGain();
  const convolver = ctx.createConvolver();
  const wet = ctx.createGain();
  const dry = ctx.createGain();
  const sum = ctx.createGain();
  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = 9000;
  convolver.connect(tone).connect(wet).connect(sum);
  input.connect(convolver);
  input.connect(dry).connect(sum);
  convolver.normalize = true;

  const defaults = { decay: 2.4, damping: 9000, mix: 28 };
  convolver.buffer = makeImpulse(ctx, defaults.decay, defaults.damping);
  dry.gain.value = 1 - defaults.mix / 100;
  wet.gain.value = defaults.mix / 100;
  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'reverb', name: 'Reverb', wetInput: input, wetOutput: sum, params: defaults
  });
  effect._defineParam('decay', (v, state) => { convolver.buffer = makeImpulse(ctx, v, state.damping); });
  effect._defineParam('damping', (v, state) => { tone.frequency.value = v; convolver.buffer = makeImpulse(ctx, state.decay, v); });
  effect._defineParam('mix', (v) => { wet.gain.value = v / 100; dry.gain.value = 1 - v / 100; });
  effect.presets = {
    room: { decay: 0.8, damping: 11000, mix: 18 },
    plate: { decay: 2.2, damping: 8500, mix: 24 },
    hall: { decay: 4.5, damping: 6500, mix: 30 },
    vocal: { decay: 1.6, damping: 10000, mix: 20 }
  };
  return effect;
}

export function createDelay(ctx) {
  const input = ctx.createGain();
  const delay = ctx.createDelay(4);
  const feedback = ctx.createGain();
  const tone = ctx.createBiquadFilter();
  const wet = ctx.createGain();
  const dry = ctx.createGain();
  const sum = ctx.createGain();
  tone.type = 'lowpass';
  delay.delayTime.value = 0.32;
  feedback.gain.value = 0.32;
  tone.frequency.value = 7000;
  wet.gain.value = 0.25;
  dry.gain.value = 0.75;
  input.connect(delay).connect(tone).connect(wet).connect(sum);
  tone.connect(feedback).connect(delay);
  input.connect(dry).connect(sum);
  const effect = makeEffectShell(ctx, {
    id: makeId('fx'), type: 'delay', name: 'Delay', wetInput: input, wetOutput: sum,
    params: { time: 320, feedback: 32, tone: 7000, mix: 25 }
  });
  effect._defineParam('time', (v) => { delay.delayTime.value = Math.max(5, v) / 1000; });
  effect._defineParam('feedback', (v) => { feedback.gain.value = Math.min(0.9, Math.max(0, v / 100)); });
  effect._defineParam('tone', (v) => { tone.frequency.value = v; });
  effect._defineParam('mix', (v) => { wet.gain.value = v / 100; dry.gain.value = 1 - v / 100; });
  effect.presets = {
    slapback: { time: 110, feedback: 12, tone: 9000, mix: 18 },
    eighth: { time: 250, feedback: 28, tone: 7500, mix: 22 },
    quarter: { time: 500, feedback: 35, tone: 6500, mix: 25 },
    ambient: { time: 720, feedback: 58, tone: 5000, mix: 35 }
  };
  return effect;
}
