import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correctVocalPitch, pitchShiftVocal, createVocalDoubler, createVocalHarmony } from '../../src/ai/vocalPitchCorrection.js';
import { analyzeVocalPitch } from '../../src/ai/vocalStudio.js';
import { AI_REGISTRY, runAiTool } from '../../src/ai/index.js';

function makeBuffer(data, sampleRate = 16000) {
  const channels = data.map((channel) => Float32Array.from(channel));
  return { numberOfChannels: channels.length, length: channels[0].length, sampleRate, duration: channels[0].length / sampleRate, getChannelData: (ch) => channels[ch] };
}
function tone(freq, seconds = 1, sampleRate = 16000) {
  return Array.from({ length: Math.floor(seconds * sampleRate) }, (_, i) => 0.3 * Math.sin(2 * Math.PI * freq * i / sampleRate));
}
function medianPitch(buffer) {
  const values = analyzeVocalPitch(buffer).frames.filter((frame) => frame.voiced).map((frame) => frame.frequencyHz).sort((a,b) => a-b);
  return values[Math.floor(values.length / 2)];
}

test('local phase-vocoder pitch correction snaps a sustained out-of-scale note toward the selected scale', () => {
  const source = makeBuffer([tone(233.08)]); // A#3 is outside C major; nearest is A3.
  const result = correctVocalPitch(source, { key: 'C', scale: 'major', amount: 1 });
  assert.ok(result.correctedFrames > 20);
  assert.ok(Math.abs(medianPitch(result.buffer) - 220) < 8, `expected corrected pitch near 220 Hz, got ${medianPitch(result.buffer)}`);
  assert.equal(result.buffer.length, source.length);
  assert.match(result.method, /phase-vocoder/);
  assert.match(result.method, /local DSP/);
});

test('pitch correction preserves source and rejects invalid strength or scale', () => {
  const source = makeBuffer([tone(220, 0.5)]);
  const original = source.getChannelData(0)[100];
  assert.throws(() => correctVocalPitch(source, { amount: 1.5 }), /between 0 and 1/);
  assert.throws(() => correctVocalPitch(source, { scale: 'unknown' }), /Unsupported scale/);
  assert.equal(source.getChannelData(0)[100], original);
});

test('fixed interval pitch shift changes pitch while preserving clip duration', () => {
  const source = makeBuffer([tone(220)]);
  const result = pitchShiftVocal(source, 3);
  assert.ok(Math.abs(medianPitch(result.buffer) - 261.63) < 12);
  assert.equal(result.buffer.length, source.length);
});

test('vocal doubler creates a stereo-width buffer and harmony creates a separate layer', () => {
  const source = makeBuffer([tone(220)]);
  const doubled = createVocalDoubler(source);
  const harmony = createVocalHarmony(source, { semitones: 4 });
  assert.equal(doubled.buffer.numberOfChannels, 2);
  assert.equal(doubled.buffer.length, source.length);
  assert.equal(harmony.harmonyBuffer.length, source.length);
  assert.equal(harmony.semitones, 4);
  for (const result of [doubled, harmony]) for (let ch = 0; ch < result.buffer.numberOfChannels; ch++) for (const sample of result.buffer.getChannelData(ch)) assert.ok(Number.isFinite(sample));
});

test('AI registry exposes local pitch correction, doubler and harmony as real processing tools', async () => {
  for (const key of ['vocalPitchCorrection', 'vocalDoublerLocal', 'vocalHarmonyLocal']) assert.equal(AI_REGISTRY[key].status, 'ready');
  const source = makeBuffer([tone(220, 0.5)]);
  const result = await runAiTool('vocalDoublerLocal', source);
  assert.equal(result.buffer.numberOfChannels, 2);
});
