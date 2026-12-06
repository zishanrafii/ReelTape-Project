import test from 'node:test';
import assert from 'node:assert/strict';
import { MidiClip } from '../src/midi/midiClip.js';
import { MidiRecorder } from '../src/midi/midiEngine.js';
import { DrumPattern } from '../src/midi/drumMachine.js';
import { importStandardMidiFile, exportStandardMidiFile } from '../src/midi/standardMidiFile.js';
import { clipFromJSON, serializeMidiState, deserializeMidiState } from '../src/midi/midiState.js';

 test('MIDI clip supports safe edits, quantize, humanize, transpose, split and duplicate', () => {
  const clip = new MidiClip({ name: 'Test', channel: 2 });
  const a = clip.addNote({ pitch: 60, startBeat: 0.37, durationBeats: 1, velocity: 0.7 });
  clip.addNote({ pitch: 64, startBeat: 1.2, durationBeats: 0.5 });
  clip.quantize(0.25);
  assert.equal(a.startBeat, 0.25);
  clip.humanize({ timing: 0, velocity: 0, random: () => 0.5 });
  clip.transpose(12);
  assert.equal(a.pitch, 72);
  const duplicate = clip.duplicate(4);
  assert.equal(duplicate.notes.length, 2);
  assert.notEqual(duplicate.notes[0].id, a.id);
  const [left, right] = clip.splitAt(1);
  assert.ok(left.notes.length >= 1);
  assert.ok(right.notes.length >= 1);
});

test('recorder preserves repeated overlapping same-pitch note-on/off pairs', () => {
  const clip = new MidiClip();
  const recorder = new MidiRecorder();
  recorder.arm(clip, 120);
  recorder.startTime = performance.now() - 1000;
  recorder.noteOn(60, 0.5);
  recorder.noteOn(60, 0.8);
  recorder.noteOff(60);
  recorder.noteOff(60);
  assert.equal(clip.notes.length, 2);
  assert.deepEqual(clip.notes.map((n) => n.velocity), [0.5, 0.8]);
});

test('Standard MIDI Type 0 roundtrip preserves notes, channels, tempo, meter, program and CC', () => {
  const clip = new MidiClip({ name: 'Lead', channel: 3, metadata: { program: 81, controllers: [{ beat: 0, channel: 3, controller: 1, value: 55 }] } });
  clip.addNote({ pitch: 67, velocity: 0.75, startBeat: 1.25, durationBeats: 0.5, channel: 3 });
  const bytes = exportStandardMidiFile({ clips: [clip], format: 0, bpm: 132, timeSignature: [3, 4] });
  const parsed = importStandardMidiFile(bytes);
  assert.equal(parsed.format, 0);
  assert.ok(Math.abs(parsed.bpm - 132) < 0.001);
  assert.deepEqual(parsed.timeSignature, [3, 4]);
  assert.equal(parsed.clips.length, 1);
  assert.equal(parsed.clips[0].channel, 3);
  assert.equal(parsed.clips[0].notes[0].pitch, 67);
  assert.equal(parsed.clips[0].notes[0].startBeat, 1.25);
  assert.equal(parsed.clips[0].notes[0].durationBeats, 0.5);
  assert.equal(parsed.clips[0].metadata.program, 81);
  assert.equal(parsed.clips[0].metadata.controllers[0].value, 55);
  assert.deepEqual(parsed.warnings, []);
});

test('Standard MIDI Type 1 roundtrip keeps multiple clips on separate tracks', () => {
  const a = new MidiClip({ name: 'A', channel: 0 }); a.addNote({ pitch: 48, startBeat: 0, durationBeats: 2 });
  const b = new MidiClip({ name: 'B', channel: 1 }); b.addNote({ pitch: 72, startBeat: 2, durationBeats: 1 });
  const parsed = importStandardMidiFile(exportStandardMidiFile({ clips: [a, b], format: 1 }));
  assert.equal(parsed.format, 1);
  assert.equal(parsed.clips.length, 2);
  assert.deepEqual(parsed.clips.map((c) => c.notes[0].pitch), [48, 72]);
});

test('SMF rejects malformed and unsupported files with actionable errors', () => {
  assert.throws(() => importStandardMidiFile(new Uint8Array([1, 2, 3])), /Invalid MIDI file/);
  const badFormat = new Uint8Array([77,84,104,100,0,0,0,6,0,2,0,0,1,224]);
  assert.throws(() => importStandardMidiFile(badFormat), /Unsupported MIDI format/);
});

test('MIDI state preserves note channel/expression metadata and remains backward compatible', async () => {
  const clip = clipFromJSON({ id: 'legacy', notes: [{ pitch: 60, startBeat: 1, durationBeats: 0.5, velocity: 0.6, channel: 5, expression: { pressure: 0.4 } }] });
  assert.equal(clip.notes[0].channel, 5);
  assert.equal(clip.notes[0].expression.pressure, 0.4);
  const serialized = await serializeMidiState({ clips: [clip], currentClipId: clip.id, drumPattern: new DrumPattern(), sampler: {} });
  const restored = await deserializeMidiState(serialized);
  assert.equal(restored.clips[0].notes[0].channel, 5);
  assert.equal(restored.clips[0].notes[0].expression.pressure, 0.4);
});

test('drum pattern stores per-step velocity and restores old patterns with defaults', () => {
  const pattern = new DrumPattern({ steps: 16 });
  pattern.toggle('kick', 0);
  pattern.setVelocity('kick', 0, 0.42);
  const restored = DrumPattern.fromJSON(pattern.toJSON());
  assert.equal(restored.velocities.kick[0], 0.42);
  const legacy = DrumPattern.fromJSON({ name: 'Old', steps: 16, tracks: { kick: [1] } });
  assert.equal(legacy.velocities.kick[0], 0.9);
});

test('Standard MIDI roundtrip preserves multiple pitch-bend events instead of collapsing them', () => {
  const clip = new MidiClip({ channel: 4, metadata: { pitchBends: [{ beat: 0.5, channel: 4, value: -2048 }, { beat: 1, channel: 4, value: 4096 }] } });
  clip.addNote({ pitch: 60, startBeat: 0, durationBeats: 2, channel: 4 });
  const parsed = importStandardMidiFile(exportStandardMidiFile({ clips: [clip], format: 0 }));
  assert.deepEqual(parsed.clips[0].metadata.pitchBends.map((b) => [b.beat, b.value]), [[0.5, -2048], [1, 4096]]);
});

test('sampler releases repeated same-pitch voices one at a time and clears all voices', async () => {
  const param = () => ({ value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {} });
  const sources = [];
  const ctx = {
    currentTime: 0,
    createBufferSource() {
      const src = { playbackRate: param(), connect() {}, start() {}, stop(t) { this.stoppedAt = t; }, buffer: null };
      sources.push(src); return src;
    },
    createGain() { return { gain: param(), connect() {} }; }
  };
  const { Sampler } = await import('../src/midi/sampler.js');
  const sampler = new Sampler(ctx, {}); sampler.buffer = {};
  sampler.noteOn(60, 0.5); sampler.noteOn(60, 0.8);
  sampler.noteOff(60, 0.1);
  assert.equal(sources[0].stoppedAt, 0.2);
  assert.equal(sources[1].stoppedAt, undefined);
  sampler.allNotesOff();
  assert.equal(sources[1].stoppedAt, 0.02);
});

test('sampler region is clamped and included in project MIDI serialization', async () => {
  const { Sampler } = await import('../src/midi/sampler.js');
  const sampler = new Sampler({ currentTime: 0 }, {});
  assert.deepEqual(sampler.setRegion(0.25, 0.75), { start: 0.25, end: 0.75 });
  const state = await serializeMidiState({ clips: [], drumPattern: new DrumPattern(), sampler: { buffer: null, rootNote: 48, name: 'Loop', start: sampler.start, end: sampler.end } });
  const restored = await deserializeMidiState(state);
  assert.equal(restored.sampler.start, 0.25);
  assert.equal(restored.sampler.end, 0.75);
});

test('Standard MIDI Type 0 merges multiple clip streams without losing other channels', () => {
  const lead = new MidiClip({ channel: 0 }); lead.addNote({ pitch: 60, startBeat: 0, durationBeats: 1, channel: 0 });
  const bass = new MidiClip({ channel: 1 }); bass.addNote({ pitch: 36, startBeat: 0.5, durationBeats: 1.5, channel: 1 });
  const parsed = importStandardMidiFile(exportStandardMidiFile({ clips: [lead, bass], format: 0 }));
  assert.equal(parsed.clips.length, 2);
  assert.deepEqual(parsed.clips.map((c) => c.channel).sort(), [0, 1]);
  assert.deepEqual(parsed.clips.map((c) => c.notes[0].pitch).sort((a, b) => a - b), [36, 60]);
});

test('synth keeps simultaneous same-pitch voices independently releasable', async () => {
  const param = () => ({ value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {} });
  const oscillators = [];
  const ctx = {
    currentTime: 0,
    createGain() { return { gain: param(), connect() {}, disconnect() {} }; },
    createBiquadFilter() { return { frequency: param(), Q: param(), type: 'lowpass', connect() {}, disconnect() {} }; },
    createOscillator() { const o = { frequency: param(), detune: param(), connect() {}, start() {}, stop(t) { this.stoppedAt = t; }, disconnect() {} }; oscillators.push(o); return o; }
  };
  const { createInstrument } = await import('../src/midi/instruments.js');
  const synth = createInstrument('synth', ctx, {});
  synth.noteOn(60, 0.7); synth.noteOn(60, 0.8);
  synth.noteOff(60, 0.5);
  assert.ok(oscillators[0].stoppedAt !== undefined);
  assert.equal(oscillators[1].stoppedAt, undefined);
  synth.allNotesOff();
  assert.ok(oscillators[1].stoppedAt !== undefined);
});

test('MIDI Studio exposes import/export and persisted instrument controls without a stylesheet redesign', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  for (const id of ['midiImportFile', 'midiImportBtn', 'midiExportFormat', 'midiExportBtn', 'midiWaveSelect', 'midiFilterCutoff', 'midiAttack', 'midiDecay', 'midiSustain', 'midiRelease', 'midiSampleStart', 'midiSampleEnd']) {
    assert.match(html, new RegExp(`id="${id}"`), `${id} control exists`);
  }
  assert.match(app, /importStandardMidiFile/);
  assert.match(app, /exportStandardMidiFile/);
  assert.match(app, /timeSignature: midiTimeSignature/);
});
