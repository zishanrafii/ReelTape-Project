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
    this._active = new Map();
  }

  async loadFile(file) {
    const arr = await file.arrayBuffer();
    this.buffer = await this.ctx.decodeAudioData(arr);
    this.name = file.name;
    return this.buffer;
  }

  setRootNote(note) {
    this.rootNote = note;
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
    g.gain.exponentialRampToValueAtTime(Math.max(0.05, velocity), t0 + 0.005);
    src.start(t0);
    this._active.set(note, { src, g });
  }

  noteOff(note, tRelease) {
    const v = this._active.get(note);
    if (!v) return;
    const t = tRelease ?? this.ctx.currentTime;
    v.g.gain.cancelScheduledValues(t);
    v.g.gain.setValueAtTime(Math.max(v.g.gain.value, 0.0001), t);
    v.g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
    try { v.src.stop(t + 0.1); } catch (e) { /* already stopped */ }
    this._active.delete(note);
  }

  allNotesOff() {
    this._active.forEach((v, note) => this.noteOff(note));
  }
}
