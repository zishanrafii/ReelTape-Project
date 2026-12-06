// src/midi/midiEngine.js
//
// Ties instruments.js / sampler.js / drumMachine.js note-triggering to
// actual timing, in two modes:
//
// 1. Live: on-screen keyboard clicks or hardware MIDI (midiInput.js) call
//    liveNoteOn/liveNoteOff directly against a real-time AudioContext
//    instrument for immediate monitoring, and (if `recorder.isArmed`) get
//    appended to the clip currently being recorded into.
//
// 2. Playback/bounce: MidiClip notes are either (a) scheduled in real time
//    against the live AudioContext for in-app preview, using the same
//    lookahead-scheduler pattern as drumMachine.js's StepSequencer, or
//    (b) rendered through an OfflineAudioContext into a plain AudioBuffer
//    via bounceClipToBuffer() — that buffer is then wrapped in a normal
//    mixer Track (see app.js), which is how MIDI instruments "plug into
//    the Mixer's Track/Bus routing" for real: they become audio, and from
//    that point on go through the exact same inserts/bus/automation chain
//    as a recorded take.

import { createInstrument } from './instruments.js';
import { processMidiNotes } from '../plugins/typeRegistry.js';

export class MidiRecorder {
  constructor() {
    this.armed = false;
    this.clip = null;
    this.startTime = 0;
    this.bpm = 100;
    this._open = new Map(); // pitch -> FIFO queue; repeated same-pitch notes may overlap
  }

  arm(clip, bpm) {
    this.clip = clip;
    this.bpm = bpm;
    this.armed = true;
    this.startTime = performance.now();
    this._open.clear();
  }

  disarm() { this.armed = false; this._open.clear(); }

  _beatsNow() {
    const elapsedSec = (performance.now() - this.startTime) / 1000;
    return elapsedSec * (this.bpm / 60);
  }

  noteOn(pitch, velocity) {
    if (!this.armed || !this.clip) return;
    if (!this._open.has(pitch)) this._open.set(pitch, []);
    this._open.get(pitch).push({ startBeat: this._beatsNow(), velocity });
  }

  noteOff(pitch) {
    if (!this.armed || !this.clip) return;
    const queue = this._open.get(pitch);
    const open = queue && queue.shift();
    if (!open) return;
    const durationBeats = Math.max(0.05, this._beatsNow() - open.startBeat);
    this.clip.addNote({ pitch, velocity: open.velocity, startBeat: open.startBeat, durationBeats });
    if (!queue.length) this._open.delete(pitch);
  }
}

// Real-time lookahead playback of a MidiClip (loops for preview if `loop`).
export class MidiClipPlayer {
  constructor(ctx, dest) {
    this.ctx = ctx;
    this.dest = dest;
    this.clip = null;
    this.instrument = null;
    this._processedNotes = [];
    this.bpm = 100;
    this.playing = false;
    this.loop = true;
    this._nextEvents = [];
    this._timer = null;
    this._noteOffTimers = new Set();
    this._playStartCtxTime = 0;
    this.onPosition = null; // callback(beatPosition) for UI playhead
  }

  load(clip, instrumentId) {
    this.clip = clip;
    this._processedNotes = processMidiNotes(clip.notes, { bpm: this.bpm, clipId: clip.id || null });
    if (this.instrument) this.instrument.allNotesOff?.();
    this.instrument = createInstrument(instrumentId || clip.instrument, this.ctx, this.dest, clip.metadata?.synthOptions || {});
  }

  _secPerBeat() { return 60 / this.bpm; }

  start(bpm) {
    if (!this.clip || !this.instrument) return;
    this.bpm = bpm || this.bpm;
    this.stop();
    this.playing = true;
    this._playStartCtxTime = this.ctx.currentTime + 0.05;
    this._scheduleAll();
    this._tick();
  }

  _scheduleAll() {
    const spb = this._secPerBeat();
    this._processedNotes.forEach((n) => {
      const t0 = this._playStartCtxTime + n.startBeat * spb;
      const t1 = t0 + n.durationBeats * spb;
      this.instrument.noteOn(n.pitch, n.velocity, t0);
      // noteOn's ADSR only reaches its release stage once noteOff runs, so
      // schedule that too — a setTimeout keyed off the real wall-clock
      // delay until t1, the same precision the metronome/step-sequencer
      // already rely on elsewhere in Reeltape.
      const delayMs = Math.max(0, (t1 - this.ctx.currentTime) * 1000);
      const instrument = this.instrument;
      const timer = setTimeout(() => {
        this._noteOffTimers.delete(timer);
        if (this.instrument === instrument && instrument.noteOff) instrument.noteOff(n.pitch, t1);
      }, delayMs);
      this._noteOffTimers.add(timer);
    });
  }

  _tick = () => {
    if (!this.playing) return;
    const spb = this._secPerBeat();
    const elapsedBeats = (this.ctx.currentTime - this._playStartCtxTime) / spb;
    if (this.onPosition) this.onPosition(Math.max(0, elapsedBeats));
    if (elapsedBeats >= this.clip.durationBeatsTotal) {
      if (this.loop) { this._playStartCtxTime = this.ctx.currentTime; this._scheduleAll(); }
      else { this.stop(); return; }
    }
    this._timer = requestAnimationFrame(this._tick);
  };

  stop() {
    this.playing = false;
    if (this._timer && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._timer);
    this._timer = null;
    this._noteOffTimers.forEach((timer) => clearTimeout(timer));
    this._noteOffTimers.clear();
    if (this.instrument) this.instrument.allNotesOff?.();
  }
}

// Renders a MidiClip through an instrument into a plain AudioBuffer using
// OfflineAudioContext — real, sample-accurate offline rendering (the same
// technique export/exportManager.js already uses for track mixdown), which
// is what lets a MIDI performance become a normal Track in the Mixer.
export async function bounceClipToBuffer(clip, bpm, { sampleRate = 44100, tailSeconds = 2, samplerBuffer, samplerRoot } = {}) {
  const spb = 60 / bpm;
  const totalBeats = clip.durationBeatsTotal;
  const totalSeconds = totalBeats * spb + tailSeconds;
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const offline = new OfflineCtx(2, Math.ceil(totalSeconds * sampleRate), sampleRate);
  const dest = offline.createGain();
  dest.gain.value = 1;
  dest.connect(offline.destination);

  let instrument;
  if (clip.instrument === 'sampler') {
    const { Sampler } = await import('./sampler.js');
    const s = new Sampler(offline, dest);
    s.buffer = samplerBuffer || null;
    s.rootNote = samplerRoot ?? 60;
    instrument = s;
  } else {
    instrument = createInstrument(clip.instrument, offline, dest, clip.metadata?.synthOptions || {});
  }

  // Schedule every note by delaying the actual noteOn call using
  // offline's own currentTime advancement — OfflineAudioContext runs
  // node.start()/stop() at real AudioContext-time coordinates, so we can
  // call noteOn/noteOff synchronously up front with target times computed
  // from beats, exactly like _scheduleAll above (no wall-clock wait needed
  // since rendering isn't real-time).
  // OfflineAudioContext never advances ctx.currentTime during this
  // synchronous setup phase (it only advances once startRendering() runs
  // the graph) — so every noteOn/noteOff below is called with its target
  // time passed EXPLICITLY as the 3rd argument, which instruments.js and
  // sampler.js schedule their envelopes against instead of ctx.currentTime.
  processMidiNotes(clip.notes, { bpm, clipId: clip.id || null }).sort((a, b) => a.startBeat - b.startBeat).forEach((n) => {
    const t0 = n.startBeat * spb;
    const t1 = t0 + n.durationBeats * spb;
    instrument.noteOn(n.pitch, n.velocity, t0);
    if (instrument.noteOff) instrument.noteOff(n.pitch, t1);
  });

  return offline.startRendering();
}
