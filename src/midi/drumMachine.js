// src/midi/drumMachine.js
//
// Drum Pads + step-sequencer Drum Machine. Every pad sound is synthesized
// in real time from native Web Audio nodes (oscillator pitch-sweeps +
// filtered noise), the same honest-synthesis approach as instruments.js —
// no drum sample library is bundled. Swap any pad for a real recorded hit
// by loading it into a Sampler (sampler.js) instead, if you want that.

const noiseBufferCache = new WeakMap();
function noiseBuffer(ctx, seconds = 0.5) {
  let cache = noiseBufferCache.get(ctx);
  if (!cache) { cache = new Map(); noiseBufferCache.set(ctx, cache); }
  const key = String(seconds);
  if (cache.has(key)) return cache.get(key);
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  cache.set(key, buf);
  return buf;
}

export const DRUM_PADS = ['kick', 'snare', 'clap', 'closedHat', 'openHat', 'tom', 'rim', 'crash'];

// Synthesizes and plays one drum hit at AudioContext time `t` into `dest`.
export function playDrumSound(ctx, dest, pad, velocity = 1, t = ctx.currentTime) {
  const vol = Math.max(0, Math.min(1, velocity));
  switch (pad) {
    case 'kick': {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(150, t);
      osc.frequency.exponentialRampToValueAtTime(45, t + 0.14);
      g.gain.setValueAtTime(0.9 * vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      osc.connect(g).connect(dest);
      osc.start(t); osc.stop(t + 0.4);
      break;
    }
    case 'snare': {
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer(ctx, 0.3);
      const nf = ctx.createBiquadFilter();
      nf.type = 'highpass'; nf.frequency.value = 1200;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.55 * vol, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      noise.connect(nf).connect(ng).connect(dest);
      const osc = ctx.createOscillator();
      const og = ctx.createGain();
      osc.type = 'triangle'; osc.frequency.value = 180;
      og.gain.setValueAtTime(0.35 * vol, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      osc.connect(og).connect(dest);
      noise.start(t); noise.stop(t + 0.3);
      osc.start(t); osc.stop(t + 0.15);
      break;
    }
    case 'clap': {
      for (let i = 0; i < 3; i++) {
        const tt = t + i * 0.012;
        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuffer(ctx, 0.2);
        const nf = ctx.createBiquadFilter();
        nf.type = 'bandpass'; nf.frequency.value = 1500; nf.Q.value = 1.2;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.4 * vol, tt);
        ng.gain.exponentialRampToValueAtTime(0.001, tt + 0.15);
        noise.connect(nf).connect(ng).connect(dest);
        noise.start(tt); noise.stop(tt + 0.2);
      }
      break;
    }
    case 'closedHat':
    case 'openHat': {
      const noise = ctx.createBufferSource();
      const dur = pad === 'openHat' ? 0.35 : 0.06;
      noise.buffer = noiseBuffer(ctx, dur);
      const hf = ctx.createBiquadFilter();
      hf.type = 'highpass'; hf.frequency.value = 7000;
      const hg = ctx.createGain();
      hg.gain.setValueAtTime(0.3 * vol, t);
      hg.gain.exponentialRampToValueAtTime(0.001, t + dur);
      noise.connect(hf).connect(hg).connect(dest);
      noise.start(t); noise.stop(t + dur + 0.02);
      break;
    }
    case 'tom': {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(200, t);
      osc.frequency.exponentialRampToValueAtTime(90, t + 0.2);
      g.gain.setValueAtTime(0.7 * vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      osc.connect(g).connect(dest);
      osc.start(t); osc.stop(t + 0.32);
      break;
    }
    case 'rim': {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'square'; osc.frequency.value = 900;
      g.gain.setValueAtTime(0.3 * vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
      osc.connect(g).connect(dest);
      osc.start(t); osc.stop(t + 0.05);
      break;
    }
    case 'crash': {
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer(ctx, 1.2);
      const hf = ctx.createBiquadFilter();
      hf.type = 'highpass'; hf.frequency.value = 5000;
      const hg = ctx.createGain();
      hg.gain.setValueAtTime(0.35 * vol, t);
      hg.gain.exponentialRampToValueAtTime(0.001, t + 1.1);
      noise.connect(hf).connect(hg).connect(dest);
      noise.start(t); noise.stop(t + 1.2);
      break;
    }
    default: break;
  }
}

// A pattern is { steps: 16, tracks: { kick: [bool x steps], ... }, bpm }
export class DrumPattern {
  constructor({ name = 'Pattern 1', steps = 16, bpm = 100 } = {}) {
    this.id = `pat_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
    this.name = name;
    this.steps = steps;
    this.bpm = bpm;
    this.tracks = {};
    this.velocities = {};
    DRUM_PADS.forEach((p) => { this.tracks[p] = new Array(steps).fill(0); this.velocities[p] = new Array(steps).fill(0.9); });
  }

  toggle(pad, stepIndex) {
    if (!this.tracks[pad] || stepIndex < 0 || stepIndex >= this.steps) return false;
    this.tracks[pad][stepIndex] = this.tracks[pad][stepIndex] ? 0 : 1;
    return !!this.tracks[pad][stepIndex];
  }

  setVelocity(pad, stepIndex, velocity) {
    if (!this.velocities[pad] || stepIndex < 0 || stepIndex >= this.steps) return false;
    this.velocities[pad][stepIndex] = Math.max(0, Math.min(1, Number(velocity) || 0));
    return true;
  }

  setSteps(n) {
    this.steps = n;
    DRUM_PADS.forEach((p) => {
      const arr = this.tracks[p];
      if (arr.length < n) this.tracks[p] = arr.concat(new Array(n - arr.length).fill(0));
      else this.tracks[p] = arr.slice(0, n);
      const velocity = this.velocities[p] || [];
      this.velocities[p] = (velocity.length < n ? velocity.concat(new Array(n - velocity.length).fill(0.9)) : velocity.slice(0, n));
    });
  }

  toJSON() { return { id: this.id, name: this.name, steps: this.steps, bpm: this.bpm, tracks: this.tracks, velocities: this.velocities }; }
  static fromJSON(json) {
    const p = new DrumPattern({ name: json.name, steps: json.steps, bpm: json.bpm });
    p.id = json.id;
    const incomingTracks = json.tracks && typeof json.tracks === 'object' ? json.tracks : {};
    const incomingVelocities = json.velocities && typeof json.velocities === 'object' ? json.velocities : {};
    DRUM_PADS.forEach((pad) => {
      p.tracks[pad] = Array.isArray(incomingTracks[pad]) ? incomingTracks[pad].slice() : new Array(p.steps).fill(0);
      p.velocities[pad] = Array.isArray(incomingVelocities[pad]) ? incomingVelocities[pad].slice() : new Array(p.steps).fill(0.9);
    });
    p.setSteps(p.steps);
    return p;
  }
}

// Lookahead scheduler (the standard "Tale of Two Clocks" pattern) so
// 16th-note steps stay sample-accurate even though the UI timer is coarse.
export class StepSequencer {
  constructor(ctx, dest) {
    this.ctx = ctx;
    this.dest = dest;
    this.pattern = new DrumPattern();
    this.playing = false;
    this.currentStep = 0;
    this.lookahead = 25; // ms
    this.scheduleAheadTime = 0.1; // seconds
    this._nextStepTime = 0;
    this._timer = null;
    this.onStep = null; // callback(stepIndex) for UI playhead highlight
  }

  setPattern(pattern) { this.pattern = pattern; }

  _stepDuration() {
    return (60 / this.pattern.bpm) / 4; // 16th notes
  }

  _scheduleStep(stepIndex, time) {
    DRUM_PADS.forEach((pad) => {
      if (this.pattern.tracks[pad][stepIndex]) {
        playDrumSound(this.ctx, this.dest, pad, this.pattern.velocities?.[pad]?.[stepIndex] ?? 0.9, time);
      }
    });
    if (this.onStep) {
      const delayMs = Math.max(0, (time - this.ctx.currentTime) * 1000);
      setTimeout(() => this.onStep(stepIndex), delayMs);
    }
  }

  _scheduler = () => {
    while (this._nextStepTime < this.ctx.currentTime + this.scheduleAheadTime) {
      this._scheduleStep(this.currentStep, this._nextStepTime);
      this._nextStepTime += this._stepDuration();
      this.currentStep = (this.currentStep + 1) % this.pattern.steps;
    }
    this._timer = setTimeout(this._scheduler, this.lookahead);
  };

  start() {
    if (this.playing) return;
    this.playing = true;
    this.currentStep = 0;
    this._nextStepTime = this.ctx.currentTime + 0.05;
    this._scheduler();
  }

  stop() {
    this.playing = false;
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    this.currentStep = 0;
  }
}
