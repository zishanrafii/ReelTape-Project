import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transcribePolyphonicAudioToMidi } from '../../src/ai/polyphonicAudioToMidi.js';
import { AI_REGISTRY, runAiTool } from '../../src/ai/index.js';

function makeBuffer(samples, sampleRate = 8000) {
  const data = Float32Array.from(samples);
  return { numberOfChannels: 1, length: data.length, sampleRate, duration: data.length / sampleRate, getChannelData() { return data; } };
}
function chord(seconds = 0.8, sr = 8000) {
  const freqs = [220, 277.18, 329.63];
  return Array.from({ length: Math.floor(seconds * sr) }, (_, i) => freqs.reduce((sum, f) => sum + 0.18 * Math.sin(2 * Math.PI * f * i / sr), 0));
}

test('polyphonic FFT transcription detects simultaneous notes in a synthetic triad', () => {
  const result = transcribePolyphonicAudioToMidi(makeBuffer(chord()), { bpm: 120, frameSize: 4096, minNoteMs: 100 });
  const pitches = new Set(result.clip.notes.map((n) => n.pitch));
  assert.ok(pitches.has(57), `expected A3, got ${[...pitches]}`);
  assert.ok(pitches.has(61), `expected C#4, got ${[...pitches]}`);
  assert.ok(pitches.has(64), `expected E4, got ${[...pitches]}`);
  assert.ok(result.noteCount >= 3);
  assert.match(result.method, /FFT/);
});

test('polyphonic transcription validates tempo and handles silence', () => {
  assert.equal(transcribePolyphonicAudioToMidi(makeBuffer(Array(8000).fill(0))).noteCount, 0);
  assert.throws(() => transcribePolyphonicAudioToMidi(makeBuffer(chord()), { bpm: 400 }), /BPM/);
});

test('AI registry exposes polyphonic transcription as a real local DSP tool', async () => {
  assert.equal(AI_REGISTRY.polyphonicAudioToMidi.status, 'ready');
  const result = await runAiTool('polyphonicAudioToMidi', makeBuffer(chord()));
  assert.ok(result.clip && result.clip.notes.length >= 3);
  assert.equal(AI_REGISTRY.stemSeparation.status, 'ready');
  assert.match(AI_REGISTRY.stemSeparation.description, /ElevenLabs/);
});
