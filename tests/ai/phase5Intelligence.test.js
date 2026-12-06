import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSilence, adaptiveNoiseGate, repairClicks, analyzeAudioLevels, suggestMixImprovements } from '../../src/ai/audioTools.js';
import { generateComposition, parseMusicCommand } from '../../src/ai/composition.js';
import { AI_REGISTRY, runAiTool } from '../../src/ai/index.js';

function makeBuffer(channels, sampleRate = 1000) {
  const data = channels.map((x) => Float32Array.from(x));
  return { numberOfChannels: data.length, length: data[0].length, sampleRate, duration: data[0].length / sampleRate, getChannelData(ch) { return data[ch]; } };
}

test('silence detector returns time-aligned regions and ignores short gaps', () => {
  const b = makeBuffer([[...Array(400).fill(0.2), ...Array(500).fill(0), ...Array(100).fill(0.2)]]);
  const result = detectSilence(b, { thresholdDb: -40, minSilenceSec: 0.3, frameMs: 50 });
  assert.equal(result.regions.length, 1);
  assert.equal(result.regions[0].startSec, 0.4);
  assert.equal(result.regions[0].endSec, 0.9);
});

test('adaptive noise gate creates a separate buffer and attenuates quiet material', () => {
  const b = makeBuffer([[...Array(500).fill(0.001), ...Array(500).fill(0.4)]]);
  const result = adaptiveNoiseGate(b, { thresholdDb: -35, reductionDb: -24 });
  assert.notEqual(result.buffer, b);
  assert.ok(Math.abs(result.buffer.getChannelData(0)[100]) < 0.001);
  assert.ok(result.buffer.getChannelData(0)[800] > 0.3);
  assert.ok(Math.abs(b.getChannelData(0)[100] - 0.001) < 1e-7, 'source audio must remain untouched');
});

test('click repair fixes an isolated impulse without changing source data', () => {
  const data = Array(40).fill(0.02); data[20] = 0.95;
  const b = makeBuffer([data]);
  const result = repairClicks(b);
  assert.equal(result.repairedSamples, 1);
  assert.ok(Math.abs(result.buffer.getChannelData(0)[20] - 0.02) < 1e-6);
  assert.ok(Math.abs(b.getChannelData(0)[20] - 0.95) < 1e-6);
});

test('mix assistant reports clipping and useful recommendations from measured audio', () => {
  const b = makeBuffer([[0.1, 0.2, 1, -1, 0.1, 0.1]]);
  const result = suggestMixImprovements(b);
  assert.equal(result.metrics.clippedSamples, 2);
  assert.ok(result.suggestions.some((s) => s.id === 'clipping'));
  assert.equal(analyzeAudioLevels(b).channels, 1);
});

test('composition assistant generates deterministic, valid MIDI notes in selected scale', () => {
  const a = generateComposition({ key: 'C', scale: 'major', genre: 'romantic', bars: 4, seed: 42 });
  const b = generateComposition({ key: 'C', scale: 'major', genre: 'romantic', bars: 4, seed: 42 });
  assert.equal(a.clip.notes.length, b.clip.notes.length);
  assert.deepEqual(a.clip.notes.map((n) => [n.pitch, n.startBeat, n.durationBeats]), b.clip.notes.map((n) => [n.pitch, n.startBeat, n.durationBeats]));
  assert.equal(a.clip.lengthBeats, 16);
  assert.ok(a.clip.notes.every((n) => n.pitch >= 0 && n.pitch <= 127 && n.startBeat >= 0 && n.durationBeats > 0));
  assert.equal(a.clip.metadata.generatedBy, 'ReelTape Local Composition Assistant');
});

test('natural-language music command produces a proposal and never mutates a project', () => {
  const result = parseMusicCommand('Create a romantic melody in C minor, 8 bars, 92 BPM');
  assert.equal(result.supported, true);
  assert.deepEqual(result.proposal, { key: 'C', scale: 'minor', genre: 'romantic', bars: 8, tempo: 92 });
  assert.equal(result.requiresApproval, true);
  assert.equal(parseMusicCommand('hello').supported, false);
});

test('AI registry exposes real local DSP paths and the configured hosted stem integration', async () => {
  for (const key of ['silenceDetection', 'adaptiveNoiseGate', 'clickRepair', 'mixAssistant']) assert.equal(AI_REGISTRY[key].status, 'ready');
  assert.equal(AI_REGISTRY.stemSeparation.status, 'ready');
  assert.match(AI_REGISTRY.stemSeparation.description, /ElevenLabs/);
  assert.equal(typeof AI_REGISTRY.stemSeparation.run, 'function');
});

test('AI Studio exposes user-approved MIDI insertion and undo wiring', async () => {
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../../src/app.js', import.meta.url), 'utf8');
  const ui = fs.readFileSync(new URL('../../src/ui/aiStudio.js', import.meta.url), 'utf8');
  assert.match(ui, /Apply to Piano Roll/);
  assert.match(ui, /Undo AI MIDI insertion/);
  assert.match(app, /addMidiClip: \(clip\) =>/);
  assert.match(app, /return \(\) =>/);
});
