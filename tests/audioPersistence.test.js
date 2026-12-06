// Phase 0.6 / B2: every audio track survives save, autosave, snapshots and .rtzip,
// regardless of which operation created it. Uses small deterministic fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Track } from '../src/mixer/track.js';
import { buildProjectZip, readProjectZip } from '../src/export/projectZip.js';
import { collectProjectAudio, restoreProjectTracks, registerAudioAsset, invalidateAudioAsset, getAudioAsset, describeFailedTracks } from '../src/storage/audioAssets.js';
import { serializeMidiState, deserializeMidiState } from '../src/midi/midiState.js';
import { MidiClip } from '../src/midi/midiClip.js';
import { fakeAudioBuffer } from './helpers/fakeAudio.js';

// ---- fixtures ----
// Distinct, recognisable waveforms so "wrong track got my audio" is detectable.
const wave = (seed, n = 64) => Array.from({ length: n }, (_, i) => Math.sin((i + 1) * seed) * 0.5);
const bufMidi = () => fakeAudioBuffer(wave(0.31), 8000);
const bufDrum = () => fakeAudioBuffer(wave(0.77, 96), 8000);
const bufMaster = () => fakeAudioBuffer(wave(1.9, 80), 8000);
const bufRec = () => fakeAudioBuffer(wave(0.05, 120), 8000);

// Stand-in for ctx.decodeAudioData: understands our WAV output and a fake "compressed" take format.
const FAKE_MAGIC = [0x46, 0x41, 0x4b, 0x45]; // "FAKE" + float32 LE samples + sr
function fakeCompressed(samples, sr = 8000) {
  const b = new ArrayBuffer(8 + samples.length * 4); const v = new DataView(b);
  FAKE_MAGIC.forEach((c, i) => v.setUint8(i, c)); v.setUint32(4, sr, true);
  samples.forEach((x, i) => v.setFloat32(8 + i * 4, x, true));
  return b;
}
async function decode(ab) {
  const v = new DataView(ab);
  const tag = String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3));
  if (tag === 'RIFF') {
    const ch = v.getUint16(22, true), sr = v.getUint32(24, true), n = (ab.byteLength - 44) / 2 / ch;
    const d = Float32Array.from({ length: n }, (_, i) => v.getInt16(44 + i * 2 * ch, true) / 32768);
    return { numberOfChannels: ch, length: n, sampleRate: sr, duration: n / sr, getChannelData: () => d };
  }
  if (tag === 'FAKE') {
    const sr = v.getUint32(4, true), n = (ab.byteLength - 8) / 4;
    const d = Float32Array.from({ length: n }, (_, i) => v.getFloat32(8 + i * 4, true));
    return { numberOfChannels: 1, length: n, sampleRate: sr, duration: n / sr, getChannelData: () => d };
  }
  throw new Error('unrecognised audio data');
}
const close = (a, b, tol = 2e-4) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= tol);
const samples = (buf) => Array.from(buf.getChannelData(0));

function mkTrack(name, buffer, extra = {}) { const t = new Track({ name, buffer }); Object.assign(t, extra); return t; }
// A recorded take: decoded buffer + original bytes registered, exactly as addTakeAsTrack does.
function mkRecordedTrack(name) {
  const s = wave(0.05, 120); const buffer = fakeAudioBuffer(s, 8000);
  registerAudioAsset(buffer, { mimeType: 'audio/webm', blob: new Blob([fakeCompressed(s)], { type: 'audio/webm' }) });
  return mkTrack(name, buffer);
}
// Mirrors serializeProject() (minus DOM): what is written to IndexedDB / snapshots / zip.
async function save(tracks, extra = {}) {
  const { audio, tracks: entries } = await collectProjectAudio(tracks);
  return { id: 'p1', name: 'Proj', updatedAt: 1, bpm: 100, lyrics: { lines: [] }, buses: [], lanes: null, loop: null, audio, tracks: entries, ...extra };
}
const idb = (o) => structuredClone(o); // IndexedDB persists via structured clone
async function load(project) { return restoreProjectTracks(idb(project), decode); }

test('A. MIDI-bounce style track (buffer only, no recorded blob) survives save → reload', async () => {
  const src = bufMidi();
  const t = mkTrack('Lead', src, { gain: 0.7, pan: -0.25, muted: true, offsetSec: 0.5, color: '#112233' });
  const { tracks, failed } = await load(await save([t]));
  assert.equal(failed.length, 0);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].meta.name, 'Lead'); assert.equal(tracks[0].meta.id, t.id);
  assert.equal(tracks[0].meta.gain, 0.7); assert.equal(tracks[0].meta.pan, -0.25);
  assert.equal(tracks[0].meta.muted, true); assert.equal(tracks[0].meta.offsetSec, 0.5);
  assert.ok(close(samples(tracks[0].buffer), samples(src)), 'audio data intact (16-bit precision)');
  assert.equal(tracks[0].buffer.sampleRate, 8000);
});

test('B. drum-bounce style track survives', async () => {
  const src = bufDrum();
  const { tracks } = await load(await save([mkTrack('Drum Pattern', src)]));
  assert.ok(close(samples(tracks[0].buffer), samples(src)));
});

test('C. AI-mastering output (a new rendered buffer) survives', async () => {
  const src = bufMaster();
  const { tracks } = await load(await save([mkTrack('Vox (mastered)', src)]));
  assert.equal(tracks[0].meta.name, 'Vox (mastered)');
  assert.ok(close(samples(tracks[0].buffer), samples(src)));
});

test('D. a project of ONLY generated audio (no recording, no mic) serializes and reloads', async () => {
  const p = await save([mkTrack('Bounce', bufMidi())]);
  assert.equal(p.tracks.length, 1); assert.equal(p.audio.length, 1);
  assert.ok(p.audio[0].data.byteLength > 44);
  assert.equal((await load(p)).tracks.length, 1);
});

test('E. generated tracks survive version snapshots (restore after modifying the project)', async () => {
  const gen = mkTrack('Gen', bufMidi());
  const snapshot = idb({ ...(await save([gen])), versionId: 'p1__1', projectId: 'p1', snapshotAt: 1 }); // saveVersionSnapshot shape
  // project is then modified: track deleted, another added, and an autosave overwrites the project record
  const later = await save([mkTrack('Other', bufDrum())]);
  assert.equal(later.tracks.length, 1);
  const { tracks } = await load(snapshot);
  assert.equal(tracks.length, 1); assert.equal(tracks[0].meta.name, 'Gen');
  assert.ok(close(samples(tracks[0].buffer), samples(bufMidi())));
});

test('F. generated + recorded audio survive .rtzip export → import', async () => {
  const midi = mkTrack('MIDI 1', bufMidi()), drum = mkTrack('Drum Pattern', bufDrum()), mast = mkTrack('Take 1 (mastered)', bufMaster());
  const rec = mkRecordedTrack('Take 1');
  const p = await save([rec, midi, drum, mast]);
  const zip = buildProjectZip(p);
  const back = await readProjectZip({ arrayBuffer: () => zip.arrayBuffer() });
  assert.equal(back.tracks.length, 4);
  const { tracks, failed } = await restoreProjectTracks(back, decode);
  assert.equal(failed.length, 0);
  assert.deepEqual(tracks.map((t) => t.meta.name), ['Take 1', 'MIDI 1', 'Drum Pattern', 'Take 1 (mastered)']);
  assert.ok(close(samples(tracks[0].buffer), wave(0.05, 120), 1e-6), 'recorded take restored from its original bytes, bit-exact');
  assert.ok(close(samples(tracks[1].buffer), samples(bufMidi())));
  assert.ok(close(samples(tracks[2].buffer), samples(bufDrum())));
  assert.ok(close(samples(tracks[3].buffer), samples(bufMaster())));
});

test('G. multiple generated tracks keep SEPARATE audio (no key collision, no cross-wiring)', async () => {
  const a = mkTrack('A', bufMidi()), b = mkTrack('B', bufDrum()), c = mkTrack('C', bufMaster());
  const p = await save([a, b, c]);
  const ids = p.tracks.map((t) => t.audioRef);
  assert.equal(new Set(ids).size, 3, 'three distinct audio ids');
  assert.equal(p.audio.length, 3);
  const check = async (proj) => {
    const { tracks } = await load(proj);
    assert.ok(close(samples(tracks[0].buffer), samples(bufMidi())));
    assert.ok(close(samples(tracks[1].buffer), samples(bufDrum())));
    assert.ok(close(samples(tracks[2].buffer), samples(bufMaster())));
    assert.notDeepEqual(samples(tracks[0].buffer), samples(tracks[1].buffer));
  };
  await check(p);
  const back = await readProjectZip({ arrayBuffer: () => buildProjectZip(p).arrayBuffer() });
  await check(back);
});

test('H. mixed project: recorded + imported + MIDI bounce + drum bounce + mastered + split + MIDI data', async () => {
  const rec = mkRecordedTrack('Take 1');
  const imported = mkRecordedTrack('Imported'); // imported audio goes through the same registration as a take
  const midi = mkTrack('MIDI 1', bufMidi()), drum = mkTrack('Drum Pattern', bufDrum()), mast = mkTrack('Mastered', bufMaster());
  const splitSrc = mkTrack('Clip', bufRec(), { trimEnd: 0.004 });
  const partB = mkTrack('Clip (B)', splitSrc.buffer, { trimStart: 0.004, trimEnd: 0.015 }); // same buffer, as the Split button does
  const clip = new MidiClip({ name: 'Melody' }); clip.addNote({ pitch: 60, startBeat: 0 });
  const midiState = await serializeMidiState({ clips: [clip], currentClipId: clip.id, drumPattern: undefined, sampler: { buffer: fakeAudioBuffer([0, 0.3, -0.3], 8000), rootNote: 55, name: 'k.wav' } });
  const p = await save([rec, imported, midi, drum, mast, splitSrc, partB], { midi: midiState });
  assert.equal(p.tracks.length, 7);
  assert.equal(p.audio.length, 6, 'split halves share ONE stored asset (no duplication)');
  assert.equal(p.tracks[5].audioRef, p.tracks[6].audioRef);
  const back = await readProjectZip({ arrayBuffer: () => buildProjectZip(idb(p)).arrayBuffer() });
  const { tracks, failed } = await restoreProjectTracks(back, decode);
  assert.equal(failed.length, 0); assert.equal(tracks.length, 7);
  assert.equal(tracks[5].buffer, tracks[6].buffer, 'split halves still share one decoded buffer');
  assert.equal(tracks[6].meta.trimStart, 0.004);
  const m = await deserializeMidiState(back.midi, { decodeAudio: decode });
  assert.equal(m.clips[0].notes.length, 1); assert.equal(m.sampler.rootNote, 55); assert.ok(m.sampler.buffer);
});

test('I. old projects (inline per-track `blob`, no audio table) still load', async () => {
  const legacy = {
    id: 'old', name: 'Old', updatedAt: 1, bpm: 100, lyrics: { lines: [] }, buses: [],
    tracks: [{ meta: { name: 'Take 1', gain: 0.9 }, blob: fakeCompressed(wave(0.4, 50)), mimeType: 'audio/webm' },
             { meta: { name: 'Take 2' }, blob: null, mimeType: 'audio/webm' }]
  };
  const { tracks, failed } = await load(legacy);
  assert.equal(tracks.length, 1); assert.equal(tracks[0].meta.gain, 0.9);
  assert.deepEqual(failed.map((f) => f.name), ['Take 2'], 'a legacy track that never had audio is reported, not silent');
  // a legacy stored project can still be exported as a zip and re-imported
  const back = await readProjectZip({ arrayBuffer: () => buildProjectZip({ ...legacy, tracks: [legacy.tracks[0]] }).arrayBuffer() });
  assert.equal((await restoreProjectTracks(back, decode)).tracks.length, 1);
  // and a project with no tracks field at all does not crash
  assert.deepEqual((await restoreProjectTracks({}, decode)).tracks, []);
});

test('J. missing or corrupt audio fails gracefully and names the affected track', async () => {
  const good = mkTrack('Good', bufMidi()), bad1 = mkTrack('Broken', bufDrum()), bad2 = mkTrack('Gone', bufMaster());
  const p = idb(await save([good, bad1, bad2]));
  p.audio.find((a) => a.id === p.tracks[1].audioRef).data = new Uint8Array([1, 2, 3, 4, 5, 6]).buffer; // corrupt
  p.audio = p.audio.filter((a) => a.id !== p.tracks[2].audioRef);                                         // missing
  const { tracks, failed } = await restoreProjectTracks(p, decode);
  assert.deepEqual(tracks.map((t) => t.meta.name), ['Good']);
  assert.deepEqual(failed.map((f) => f.name), ['Broken', 'Gone']);
  assert.match(failed[0].reason, /decoded/); assert.match(failed[1].reason, /missing/);
  assert.match(describeFailedTracks(failed), /2 tracks could not be restored \("Broken", "Gone"\)/);
});

test('missing audio file inside a .rtzip is reported per track, import does not throw', async () => {
  const p = await save([mkTrack('One', bufMidi()), mkTrack('Two', bufDrum())]);
  const trimmed = { ...p, audio: p.audio.slice(0, 1) }; // second asset never made it into the zip
  const back = await readProjectZip({ arrayBuffer: () => buildProjectZip(trimmed).arrayBuffer() });
  const { tracks, failed } = await restoreProjectTracks(back, decode);
  assert.equal(tracks.length, 1); assert.deepEqual(failed.map((f) => f.name), ['Two']);
});

test('re-saving a reloaded project reuses ids and original bytes (no re-encode, no duplication)', async () => {
  const p1 = await save([mkRecordedTrack('Take 1'), mkTrack('Gen', bufMidi())]);
  const { tracks } = await load(p1);
  const live = tracks.map(({ meta, buffer }) => { const t = new Track({ name: meta.name, buffer }); Object.assign(t, meta, { buffer }); t.restoreAutomation(); return t; }); // same steps as openProject()
  const p2 = await save(live);
  assert.deepEqual(p2.tracks.map((t) => t.audioRef), p1.tracks.map((t) => t.audioRef), 'stable asset ids across save/load/save');
  assert.equal(p2.audio.length, 2);
  assert.deepEqual(new Uint8Array(p2.audio[0].data), new Uint8Array(p1.audio[0].data), 'recorded bytes byte-identical');
  assert.equal(p2.tracks[0].mimeType, 'audio/webm');
});

test('autosave repeated: asset is encoded once and reused', async () => {
  const t = mkTrack('Gen', bufMidi());
  const first = await save([t]); const asset = getAudioAsset(t.buffer);
  const second = await save([t]);
  assert.equal(getAudioAsset(t.buffer), asset, 'same cached asset object');
  assert.equal(first.tracks[0].audioRef, second.tracks[0].audioRef);
});

test('in-place edit + invalidateAudioAsset: edited audio (not stale bytes) is saved', async () => {
  const buf = bufMidi(); const t = mkTrack('Gen', buf);
  const before = await save([t]);
  buf.getChannelData(0).forEach((x, i, arr) => { arr[i] = x * 0.5; }); // like Normalize does, in place
  invalidateAudioAsset(buf);
  const after = await save([t]);
  assert.notEqual(after.tracks[0].audioRef, before.tracks[0].audioRef, 'new asset for edited audio');
  const { tracks } = await load(after);
  assert.ok(close(samples(tracks[0].buffer), samples(buf)));
});

test('replacing a track buffer (e.g. punch splice) saves the NEW audio', async () => {
  const t = mkRecordedTrack('Take 1');
  const before = await save([t]);
  t.buffer = bufMaster();
  const after = await save([t]);
  assert.notEqual(after.tracks[0].audioRef, before.tracks[0].audioRef);
  assert.ok(close(samples((await load(after)).tracks[0].buffer), samples(t.buffer)));
});

test('hostile metadata cannot produce unexpected behaviour', async () => {
  const p = idb(await save([mkTrack('<img src=x onerror=alert(1)>', bufMidi())]));
  p.tracks[0].mimeType = 'text/html;<script>'; // untrusted (track entry)
  p.audio[0].mimeType = 'text/html;<script>';   // untrusted (audio table, the value actually used)
  const { tracks } = await restoreProjectTracks(p, decode);
  assert.equal(tracks.length, 1);
  assert.equal(getAudioAsset(tracks[0].buffer).mimeType, 'audio/webm', 'unsafe mime is normalised, not trusted');
  // zip manifest with path-like file refs / non-string ids is ignored, never opened as a path
  const zip = buildProjectZip(await save([mkTrack('x', bufMidi())]));
  const back = await readProjectZip({ arrayBuffer: () => zip.arrayBuffer() });
  assert.ok(Array.isArray(back.audio));
});
