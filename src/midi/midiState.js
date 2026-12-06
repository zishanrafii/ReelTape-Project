// src/midi/midiState.js
// Serialization for everything the MIDI Studio owns, so it is saved with the
// project (IndexedDB record, autosave, version snapshots and .rtzip export)
// instead of living only in memory:
//   - MIDI clips (notes, instrument, colour, length)
//   - the drum-machine step pattern
//   - sampler configuration (root note, name, and the loaded sample audio)
//
// Shape stored on the project as `project.midi` (an OPTIONAL field):
//   { version: 1,
//     clips: [MidiClip JSON], currentClipId: string|null,
//     drumPattern: DrumPattern JSON|null,
//     sampler: { name, rootNote, audio: ArrayBuffer(WAV)|null } }
//
// Projects saved before this existed simply have no `midi` field; loading
// them yields safe empty defaults (see EMPTY_MIDI / deserializeMidiState).

import { MidiClip } from './midiClip.js';
import { DrumPattern, DRUM_PADS } from './drumMachine.js';
import { audioBufferToWavBlob } from '../export/wav.js';

export const MIDI_STATE_VERSION = 1;
const MAX_STEPS = 64;

function num(v, fallback, min, max) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function str(v, fallback) {
  return typeof v === 'string' && v.length ? v : fallback;
}

// Defensive copy of one note; drops entries that are not usable notes.
function cleanNote(n, i) {
  if (!n || typeof n !== 'object') return null;
  const pitch = Math.round(num(n.pitch, NaN, 0, 127));
  const startBeat = num(n.startBeat, NaN, 0, Number.MAX_SAFE_INTEGER);
  if (!Number.isFinite(pitch) || !Number.isFinite(startBeat)) return null;
  return {
    id: str(n.id, `note_restored_${i}`),
    pitch,
    velocity: num(n.velocity, 0.9, 0, 1),
    startBeat,
    durationBeats: num(n.durationBeats, 0.5, 0.015625, 4096),
    channel: Math.round(num(n.channel, 0, 0, 15)),
    ...(n.expression && typeof n.expression === 'object' ? { expression: { ...n.expression } } : {})
  };
}

export function clipFromJSON(json) {
  const src = json && typeof json === 'object' ? json : {};
  const clip = MidiClip.fromJSON({
    id: str(src.id, undefined),
    name: str(src.name, 'MIDI Clip'),
    instrument: str(src.instrument, 'synth'),
    color: str(src.color, '#6FA8DC'),
    notes: [],
    lengthBeats: num(src.lengthBeats, 16, 1, 4096),
    channel: num(src.channel, 0, 0, 15), metadata: src.metadata
  });
  clip.notes = (Array.isArray(src.notes) ? src.notes : []).map(cleanNote).filter(Boolean);
  return clip;
}

export function drumPatternFromJSON(json, fallbackBpm = 100) {
  const src = json && typeof json === 'object' ? json : {};
  const steps = Math.round(num(src.steps, 16, 1, MAX_STEPS));
  const p = new DrumPattern({ name: str(src.name, 'Pattern 1'), steps, bpm: num(src.bpm, fallbackBpm, 20, 400) });
  if (typeof src.id === 'string' && src.id) p.id = src.id;
  const tracks = src.tracks && typeof src.tracks === 'object' ? src.tracks : {};
  DRUM_PADS.forEach((pad) => {
    const arr = Array.isArray(tracks[pad]) ? tracks[pad] : [];
    p.tracks[pad] = Array.from({ length: steps }, (_, i) => (arr[i] ? 1 : 0));
    const velocities = src.velocities && Array.isArray(src.velocities[pad]) ? src.velocities[pad] : [];
    p.velocities[pad] = Array.from({ length: steps }, (_, i) => num(velocities[i], 0.9, 0, 1));
  });
  return p;
}

export function emptyMidiState() {
  return { clips: [], currentClipId: null, drumPattern: new DrumPattern(), timeSignature: [4, 4], sampler: { name: '', rootNote: 60, start: 0, end: 1, buffer: null } };
}

// Does this in-memory state hold anything worth saving? Used so a project that
// contains only MIDI is still autosaved.
export function hasMidiContent(state) {
  if (!state) return false;
  if ((state.clips || []).some((c) => c.notes && c.notes.length)) return true;
  if (state.drumPattern && DRUM_PADS.some((p) => (state.drumPattern.tracks[p] || []).some(Boolean))) return true;
  return !!(state.sampler && state.sampler.buffer);
}

// state: { clips: MidiClip[], currentClipId, drumPattern: DrumPattern,
//          sampler: { buffer: AudioBuffer|null, rootNote, name } }
export async function serializeMidiState(state) {
  const s = state || emptyMidiState();
  let audio = null;
  if (s.sampler && s.sampler.buffer) {
    audio = await audioBufferToWavBlob(s.sampler.buffer).arrayBuffer();
  }
  return {
    version: MIDI_STATE_VERSION,
    clips: (s.clips || []).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c))
      .map((c) => JSON.parse(JSON.stringify(c))),
    currentClipId: s.currentClipId || null,
    timeSignature: Array.isArray(s.timeSignature) ? [Math.max(1, Math.min(32, Math.round(num(s.timeSignature[0], 4, 1, 32)))), Math.max(1, Math.min(32, Math.round(num(s.timeSignature[1], 4, 1, 32))))] : [4, 4],
    drumPattern: s.drumPattern ? JSON.parse(JSON.stringify(s.drumPattern)) : null,
    sampler: {
      name: (s.sampler && s.sampler.name) || '',
      rootNote: (s.sampler && s.sampler.rootNote) ?? 60,
      start: (s.sampler && s.sampler.start) ?? 0,
      end: (s.sampler && s.sampler.end) ?? 1,
      audio
    }
  };
}

// raw: project.midi (or undefined for older projects).
// options.decodeAudio: async (ArrayBuffer) => AudioBuffer  (ctx.decodeAudioData)
// Never throws for bad/missing data: returns safe defaults plus `warnings`.
export async function deserializeMidiState(raw, { decodeAudio, bpm = 100 } = {}) {
  const state = emptyMidiState();
  state.warnings = [];
  if (!raw || typeof raw !== 'object') return state; // older project: safe defaults

  state.clips = (Array.isArray(raw.clips) ? raw.clips : []).map(clipFromJSON);
  state.currentClipId = state.clips.some((c) => c.id === raw.currentClipId)
    ? raw.currentClipId
    : (state.clips[0] ? state.clips[0].id : null);
  if (Array.isArray(raw.timeSignature) && raw.timeSignature.length >= 2) {
    state.timeSignature = [Math.round(num(raw.timeSignature[0], 4, 1, 32)), Math.round(num(raw.timeSignature[1], 4, 1, 32))];
  }
  if (raw.drumPattern) state.drumPattern = drumPatternFromJSON(raw.drumPattern, bpm);

  const smp = raw.sampler && typeof raw.sampler === 'object' ? raw.sampler : {};
  state.sampler.name = typeof smp.name === 'string' ? smp.name : '';
  state.sampler.rootNote = Math.round(num(smp.rootNote, 60, 0, 127));
  state.sampler.start = num(smp.start, 0, 0, 0.999);
  state.sampler.end = num(smp.end, 1, state.sampler.start + 0.001, 1);
  if (smp.audio && decodeAudio) {
    try {
      state.sampler.buffer = await decodeAudio(smp.audio.slice ? smp.audio.slice(0) : smp.audio);
    } catch (e) {
      state.warnings.push(`Sampler audio could not be restored (${e && e.message ? e.message : 'decode failed'}); the rest of your MIDI data was kept.`);
      state.sampler.buffer = null;
    }
  }
  return state;
}
