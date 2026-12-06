// src/midi/sampler.js
//
// Real sample-playback instrument: decodes a user-loaded audio file once,
// then plays it back per note by adjusting AudioBufferSourceNode.playbackRate
// relative to a configurable root note. This is genuine recorded audio (not
// synthesized), which is the "real sampled realism" option mentioned in
// instruments.js — load your own one-shot or multi-sample here.

import { midiToFreq } from './instruments.js';

export class Sampler {
  constructor(ctx, dest) {
    this.ctx = ctx;
    this.dest = dest;
    this.buffer = null;
    this.rootNote = 60; // C4
    this.name = 'Empty Sampler';
    this.start = 0; // normalized [0, 1] sample-region start
    this.end = 1;   // normalized [0, 1] sample-region end
    this._active = new Map();
  }

  async loadFile(file) {
    const arr = await file.arrayBuffer();
    this.buffer = await this.ctx.decodeAudioData(arr);
    this.name = file.name;
    return this.buffer;
  }

  setRootNote(note) { this.rootNote = Math.max(0, Math.min(127, Math.round(note))); }

  setRegion(start = this.start, end = this.end) {
    const a = Math.max(0, Math.min(0.999, Number(start) || 0));
    const b = Math.max(a + 0.001, Math.min(1, Number(end) || 1));
    this.start = a; this.end = b;
    return { start: this.start, end: this.end };
  }

  noteOn(note, velocity = 0.9, atTime = null) {
    if (!this.buffer) return;
    const t0 = atTime ?? this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = midiToFreq(note) / midiToFreq(this.rootNote);
    const g = this.ctx.createGain();
    g.gain.value = 0.0001;
    src.connect(g);
    g.connect(this.dest);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.05, Math.min(1, Number(velocity) || 0.05)), t0 + 0.005);
    const duration = this.buffer.duration || 0;
    const startOffset = duration * this.start;
    const regionDuration = Math.max(0.001, duration * (this.end - this.start));
    src.start(t0, startOffset, regionDuration);
    if (!this._active.has(note)) this._active.set(note, []);
    this._active.get(note).push({ src, g, peak: Math.max(0.05, Math.min(1, Number(velocity) || 0.05)) });
  }

  noteOff(note, tRelease) {
    const voices = this._active.get(note);
    if (!voices || !voices.length) return;
    const v = voices.shift();
    const t = tRelease ?? this.ctx.currentTime;
    v.g.gain.cancelScheduledValues(t);
    v.g.gain.setValueAtTime(Math.max(v.peak, 0.0001), t);
    v.g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
    try { v.src.stop(t + 0.1); } catch (e) { /* already stopped */ }
    if (!voices.length) this._active.delete(note);
  }

  allNotesOff() {
    for (const voices of this._active.values()) {
      for (const v of voices) {
        const t = this.ctx.currentTime;
        try {
          v.g.gain.cancelScheduledValues(t);
          v.g.gain.setValueAtTime(Math.max(v.peak, 0.0001), t);
          v.g.gain.exponentialRampToValueAtTime(0.0001, t + 0.01);
          v.src.stop(t + 0.02);
        } catch (e) { /* source may already have ended */ }
      }
    }
    this._active.clear();
  }
}
