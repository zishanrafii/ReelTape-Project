import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiClip } from '../src/midi/midiClip.js';
import { DrumPattern, DRUM_PADS } from '../src/midi/drumMachine.js';
import { serializeMidiState, deserializeMidiState, hasMidiContent, emptyMidiState } from '../src/midi/midiState.js';
import { buildProjectZip, readProjectZip } from '../src/export/projectZip.js';
import { fakeAudioBuffer } from './helpers/fakeAudio.js';

function sampleState() {
  const a = new MidiClip({ name: 'Melody', instrument: 'synth', color: '#ff0000' });
  a.addNote({ pitch: 60, velocity: 0.8, startBeat: 0, durationBeats: 1, channel: 2, expression: { pressure: 0.4 } });
  a.addNote({ pitch: 64, velocity: 0.5, startBeat: 1.5, durationBeats: 0.25 });
  a.metadata.synthOptions = { wave: 'triangle', filterHz: 2400, envelope: { attack: 0.2, decay: 0.3, sustain: 0.6, release: 0.4 } };
  a.lengthBeats = 32;
  const b = new MidiClip({ name: 'Bass', instrument: 'sampler' });
  b.addNote({ pitch: 36, startBeat: 2 });
  const drums = new DrumPattern({ name: 'Groove', steps: 32, bpm: 120 });
  drums.toggle('kick', 0); drums.toggle('kick', 16); drums.toggle('snare', 8); drums.toggle('closedHat', 31);
  drums.setVelocity('kick', 0, 0.37);
  return {
    clips: [a, b], currentClipId: b.id, drumPattern: drums, timeSignature: [3, 4],
    sampler: { name: 'hit.wav', rootNote: 48, start: 0.15, end: 0.85, buffer: fakeAudioBuffer([0, 0.5, -0.5, 0.25, -0.25, 0], 8000) }
  };
}
// Stand-in for ctx.decodeAudioData: parses the WAV we wrote, checking it is real audio.
async function decodeWav(ab) {
  const v = new DataView(ab);
  const tag = String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3));
  assert.equal(tag, 'RIFF');
  const sampleRate = v.getUint32(24, true);
  const n = (ab.byteLength - 44) / 2;
  const data = Float32Array.from({ length: n }, (_, i) => v.getInt16(44 + i * 2, true) / 32768);
  return { numberOfChannels: 1, length: n, sampleRate, getChannelData: () => data };
}
// IndexedDB stores via structured clone; JSON is what the zip manifest uses.
const idbRoundTrip = (o) => structuredClone(o);

test('create MIDI → serialize → deserialize → MIDI is intact', async () => {
  const st = sampleState();
  const restored = await deserializeMidiState(idbRoundTrip(await serializeMidiState(st)), { decodeAudio: decodeWav });
  assert.equal(restored.clips.length, 2);
  const [a, b] = restored.clips;
  assert.ok(a instanceof MidiClip, 'restored as real MidiClip instances (methods work)');
  assert.equal(a.name, 'Melody'); assert.equal(a.color, '#ff0000'); assert.equal(a.lengthBeats, 32);
  assert.deepEqual(a.notes.map(({ pitch, velocity, startBeat, durationBeats }) => ({ pitch, velocity, startBeat, durationBeats })),
    [{ pitch: 60, velocity: 0.8, startBeat: 0, durationBeats: 1 }, { pitch: 64, velocity: 0.5, startBeat: 1.5, durationBeats: 0.25 }]);
  assert.equal(a.id, st.clips[0].id);
  assert.equal(a.notes[0].channel, 2);
  assert.equal(a.notes[0].expression.pressure, 0.4);
  assert.equal(a.metadata.synthOptions.wave, 'triangle');
  assert.equal(b.instrument, 'sampler');
  assert.equal(restored.currentClipId, st.currentClipId);
  assert.deepEqual(restored.timeSignature, [3, 4]);
  a.addNote({ pitch: 72, startBeat: 4 }); // still editable after load
  assert.equal(a.notes.length, 3);
});

test('create drum pattern → serialize → deserialize → pattern is intact', async () => {
  const st = sampleState();
  const restored = await deserializeMidiState(idbRoundTrip(await serializeMidiState(st)), { decodeAudio: decodeWav });
  const p = restored.drumPattern;
  assert.ok(p instanceof DrumPattern);
  assert.equal(p.steps, 32); assert.equal(p.bpm, 120); assert.equal(p.name, 'Groove');
  DRUM_PADS.forEach((pad) => assert.deepEqual(p.tracks[pad], st.drumPattern.tracks[pad], `pad ${pad}`));
  assert.equal(p.tracks.kick[16], 1);
  assert.equal(p.velocities.kick[0], 0.37);
  p.toggle('kick', 1); // still usable
  assert.equal(p.tracks.kick[1], 1);
});

test('sampler configuration and audio survive a round trip', async () => {
  const st = sampleState();
  const restored = await deserializeMidiState(idbRoundTrip(await serializeMidiState(st)), { decodeAudio: decodeWav });
  assert.equal(restored.sampler.name, 'hit.wav');
  assert.equal(restored.sampler.rootNote, 48);
  assert.equal(restored.sampler.start, 0.15);
  assert.equal(restored.sampler.end, 0.85);
  assert.ok(restored.sampler.buffer);
  assert.equal(restored.sampler.buffer.sampleRate, 8000);
  assert.equal(restored.sampler.buffer.length, 6);
  const d = restored.sampler.buffer.getChannelData(0);
  assert.ok(Math.abs(d[1] - 0.5) < 1e-3 && Math.abs(d[2] + 0.5) < 1e-3, 'samples preserved (16-bit precision)');
});

test('backward compatibility: project without a midi field loads with safe defaults', async () => {
  for (const legacy of [undefined, null, {}, 'garbage', 42]) {
    const s = await deserializeMidiState(legacy, { decodeAudio: decodeWav });
    assert.deepEqual(s.clips, []);
    assert.equal(s.currentClipId, null);
    assert.ok(s.drumPattern instanceof DrumPattern);
    assert.equal(s.drumPattern.steps, 16);
    assert.equal(s.sampler.buffer, null);
    assert.equal(s.sampler.rootNote, 60);
    assert.equal(hasMidiContent(s), false);
  }
});

test('corrupt / partial midi data is sanitized instead of crashing', async () => {
  const s = await deserializeMidiState({
    clips: [null, { name: 42, notes: [{ pitch: 999, startBeat: 1 }, { pitch: 'x' }, null, { pitch: 60, startBeat: -3, velocity: 7 }] }],
    currentClipId: 'missing',
    drumPattern: { steps: 'abc', tracks: { kick: 'nope', snare: [1, 0, 1] } },
    sampler: { rootNote: 500, audio: new ArrayBuffer(4) }
  }, { decodeAudio: async () => { throw new Error('bad audio'); } });
  assert.equal(s.clips.length, 2);
  const notes = s.clips[1].notes;
  assert.equal(notes.length, 2);
  assert.equal(notes[0].pitch, 127, 'pitch clamped');
  assert.equal(notes[1].velocity, 1); assert.equal(notes[1].startBeat, 0);
  assert.equal(s.currentClipId, s.clips[0].id, 'falls back to the first clip');
  assert.equal(s.drumPattern.steps, 16);
  assert.deepEqual(s.drumPattern.tracks.snare.slice(0, 4), [1, 0, 1, 0]);
  assert.equal(s.drumPattern.tracks.kick.length, 16);
  assert.equal(s.sampler.rootNote, 127);
  assert.equal(s.sampler.buffer, null);
  assert.equal(s.warnings.length, 1, 'sampler failure reported, MIDI kept');
});

test('hasMidiContent detects notes, drum steps and sampler audio', () => {
  assert.equal(hasMidiContent(emptyMidiState()), false);
  assert.equal(hasMidiContent(sampleState()), true);
  const drumsOnly = emptyMidiState(); drumsOnly.drumPattern.toggle('kick', 0);
  assert.equal(hasMidiContent(drumsOnly), true);
  const c = new MidiClip(); const notesOnly = { ...emptyMidiState(), clips: [c] };
  assert.equal(hasMidiContent(notesOnly), false, 'an empty clip alone is not content');
  c.addNote({ pitch: 60, startBeat: 0 });
  assert.equal(hasMidiContent(notesOnly), true);
});

test('project .rtzip export → import preserves MIDI, drums, sampler and track audio', async () => {
  const midi = await serializeMidiState(sampleState());
  const trackBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
  const project = {
    id: 'p1', name: 'Zip test', updatedAt: 1, bpm: 120, lyrics: { lines: [] }, buses: [], lanes: null, loop: null,
    tracks: [{ meta: { name: 'Vox' }, blob: trackBytes, mimeType: 'audio/webm' }], midi
  };
  const zipBlob = buildProjectZip(project);
  const back = await readProjectZip({ arrayBuffer: () => zipBlob.arrayBuffer() });
  assert.equal(back.tracks[0].blob.byteLength, 8, 'track audio is its own bytes, not the whole zip');
  assert.deepEqual([...new Uint8Array(back.tracks[0].blob)], [1, 2, 3, 4, 5, 6, 7, 8]);
  const restored = await deserializeMidiState(back.midi, { decodeAudio: decodeWav });
  assert.equal(restored.clips.length, 2);
  assert.equal(restored.clips[0].notes.length, 2);
  assert.equal(restored.drumPattern.tracks.kick[16], 1);
  assert.equal(restored.sampler.rootNote, 48);
  assert.equal(restored.sampler.start, 0.15);
  assert.equal(restored.sampler.end, 0.85);
  assert.equal(restored.drumPattern.velocities.kick[0], 0.37);
  assert.deepEqual(restored.timeSignature, [3, 4]);
  assert.equal(restored.clips[0].notes[0].channel, 2);
  assert.equal(restored.clips[0].metadata.synthOptions.wave, 'triangle');
  assert.equal(restored.sampler.buffer.length, 6);
});

test('legacy .rtzip without midi imports cleanly', async () => {
  const project = { id: 'p0', name: 'Old', updatedAt: 1, bpm: 100, lyrics: { lines: [] }, buses: [], lanes: null, loop: null, tracks: [] };
  const zipBlob = buildProjectZip(project);
  const back = await readProjectZip({ arrayBuffer: () => zipBlob.arrayBuffer() });
  assert.equal('midi' in back, false);
  const s = await deserializeMidiState(back.midi, { decodeAudio: decodeWav });
  assert.deepEqual(s.clips, []);
});
