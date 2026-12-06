import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transcribeAudioToMidi } from '../../src/ai/audioToMidi.js';
import { AI_REGISTRY, runAiTool } from '../../src/ai/index.js';

function makeBuffer(samples, sampleRate = 8000) {
  const data = Float32Array.from(samples);
  return { numberOfChannels: 1, length: data.length, sampleRate, duration: data.length / sampleRate, getChannelData() { return data; } };
}
function tone(freq, seconds, sr = 8000, amp = 0.3) {
  return Array.from({ length: Math.floor(seconds * sr) }, (_, i) => amp * Math.sin(2 * Math.PI * freq * i / sr));
}

test('audio-to-MIDI converts an isolated 220 Hz melody to editable A3 MIDI notes', () => {
  const silence = Array(1600).fill(0);
  const audio = [...silence, ...tone(220, 0.55), ...silence];
  const result = transcribeAudioToMidi(makeBuffer(audio), { bpm: 120, minNoteMs: 60 });
  assert.ok(result.noteCount >= 1);
  assert.ok(result.clip.notes.every((n) => n.pitch === 57));
  assert.ok(result.clip.notes.every((n) => n.durationBeats > 0));
  assert.equal(result.clip.metadata.bpm, 120);
  assert.match(result.method, /Monophonic/);
});

test('audio-to-MIDI preserves silence as gaps and validates tempo', () => {
  const audio = [...tone(220, 0.25), ...Array(4000).fill(0), ...tone(330, 0.25)];
  const result = transcribeAudioToMidi(makeBuffer(audio), { bpm: 100, minNoteMs: 50 });
  assert.ok(result.noteCount >= 2);
  assert.throws(() => transcribeAudioToMidi(makeBuffer(tone(220, 0.2)), { bpm: 0 }), /BPM/);
});

test('AI registry exposes audio-to-MIDI as a real local analysis tool', async () => {
  assert.equal(AI_REGISTRY.audioToMidi.status, 'ready');
  const result = await runAiTool('audioToMidi', makeBuffer(tone(220, 0.3)));
  assert.ok(result.clip && Array.isArray(result.clip.notes));
  assert.equal(AI_REGISTRY.stemSeparation.status, 'ready');
  assert.match(AI_REGISTRY.stemSeparation.description, /ElevenLabs/);
});
