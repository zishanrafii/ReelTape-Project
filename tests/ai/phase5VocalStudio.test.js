import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeDcOffset, vocalEnhancement, deEss, analyzeVocalPitch, analyzeVocalTiming, detectBreaths } from '../../src/ai/vocalStudio.js';
import { AI_REGISTRY, runAiTool } from '../../src/ai/index.js';

function makeBuffer(channels, sampleRate = 8000) {
  const data = channels.map((x) => Float32Array.from(x));
  return { numberOfChannels: data.length, length: data[0].length, sampleRate, duration: data[0].length / sampleRate, getChannelData(ch) { return data[ch]; } };
}
function sine(freq, seconds = 1, sampleRate = 8000, amp = 0.3) {
  return Array.from({ length: Math.floor(seconds * sampleRate) }, (_, i) => amp * Math.sin(2 * Math.PI * freq * i / sampleRate));
}

test('DC offset removal subtracts per-channel mean and preserves source', () => {
  const src = makeBuffer([[0.11, 0.12, 0.09, 0.08]]);
  const result = removeDcOffset(src);
  assert.ok(Math.abs(result.offsets[0] - 0.1) < 1e-6);
  const mean = result.buffer.getChannelData(0).reduce((a,b) => a+b, 0) / 4;
  assert.ok(Math.abs(mean) < 1e-6);
  assert.ok(Math.abs(src.getChannelData(0)[0] - 0.11) < 1e-7);
});

test('local vocal enhancement and de-esser return separate, finite processed buffers', () => {
  const source = makeBuffer([sine(220, 0.5).map((x, i) => x + 0.015 * Math.sin(2 * Math.PI * 4000 * i / 8000))]);
  const enhanced = vocalEnhancement(source);
  const deessed = deEss(source);
  assert.notEqual(enhanced.buffer, source);
  assert.notEqual(deessed.buffer, source);
  for (const result of [enhanced, deessed]) for (const sample of result.buffer.getChannelData(0)) assert.ok(Number.isFinite(sample) && Math.abs(sample) <= 1);
  assert.match(enhanced.method, /local DSP/);
});

test('vocal pitch analysis estimates a steady 220 Hz tone near A3', () => {
  const result = analyzeVocalPitch(makeBuffer([sine(220, 0.7)]));
  assert.ok(result.voicedFrames > 10);
  const voiced = result.frames.filter((f) => f.voiced);
  const median = voiced.map((f) => f.frequencyHz).sort((a,b) => a-b)[Math.floor(voiced.length/2)];
  assert.ok(Math.abs(median - 220) < 8, `expected ~220 Hz, got ${median}`);
  assert.ok(result.noteSummary.some((n) => n.note === 'A3'));
});

test('vocal timing finds phrase activity and breath detector reports review candidates', () => {
  const audio = [...Array(1600).fill(0), ...sine(180, 0.4, 8000, 0.08), ...Array(1600).fill(0)];
  const buffer = makeBuffer([audio]);
  const timing = analyzeVocalTiming(buffer, { thresholdDb: -45, minGapMs: 40 });
  assert.equal(timing.phraseCount, 1);
  assert.ok(timing.phrases[0].startSec >= 0.19 && timing.phrases[0].startSec <= 0.21);
  const breaths = detectBreaths(buffer, { thresholdDb: -45, minDurationMs: 50, maxDurationMs: 700 });
  assert.equal(breaths.count, 1);
});

test('AI registry exposes real local vocal processing and analysis tools', async () => {
  for (const key of ['dcOffsetRemoval','vocalEnhancementLocal','deEsser','vocalPitchAnalysis','vocalTimingAnalysis','breathDetection']) assert.equal(AI_REGISTRY[key].status, 'ready');
  const result = await runAiTool('vocalPitchAnalysis', makeBuffer([sine(220, 0.3)]));
  assert.ok(result.voicedFrames > 0);
});
