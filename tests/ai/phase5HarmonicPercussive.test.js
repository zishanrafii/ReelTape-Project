import { test } from 'node:test';
import assert from 'node:assert/strict';
import { separateHarmonicPercussive } from '../../src/ai/harmonicPercussive.js';
import { AI_REGISTRY, runAiTool } from '../../src/ai/index.js';

function makeBuffer(samples, sampleRate = 8000) {
  const data = Float32Array.from(samples);
  return { numberOfChannels: 1, length: data.length, sampleRate, duration: data.length / sampleRate, getChannelData() { return data; } };
}

test('HPSS returns same-length harmonic and percussive audio components', () => {
  const sr = 8000, samples = Array.from({ length: sr }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 220 * i / sr) + (i % 800 < 8 ? 0.4 : 0));
  const input = makeBuffer(samples);
  const result = separateHarmonicPercussive(input, { frameSize: 1024 });
  assert.equal(result.harmonic.length, input.length);
  assert.equal(result.percussive.sampleRate, input.sampleRate);
  assert.match(result.method, /HPSS/);
  let finite = true;
  for (const x of result.harmonic.getChannelData(0)) if (!Number.isFinite(x)) finite = false;
  for (const x of result.percussive.getChannelData(0)) if (!Number.isFinite(x)) finite = false;
  assert.ok(finite);
});

test('HPSS is registered as local DSP while neural six-way separation remains model-required', async () => {
  assert.equal(AI_REGISTRY.harmonicPercussiveSplit.status, 'ready');
  assert.equal(AI_REGISTRY.stemSeparation.status, 'ready');
  assert.match(AI_REGISTRY.stemSeparation.description, /ElevenLabs/);
  const result = await runAiTool('harmonicPercussiveSplit', makeBuffer(Array(4000).fill(0)));
  assert.ok(result.harmonic && result.percussive);
});
