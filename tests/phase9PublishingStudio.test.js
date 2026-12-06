import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLISH_PRESETS, getPublishPreset, analyzeExportBuffer, loadPublishHistory, savePublishHistory, appendPublishHistory, PUBLISH_HISTORY_KEY } from '../src/export/publishing.js';

function buffer(channels) { const length = channels[0].length; return { numberOfChannels: channels.length, length, sampleRate: 48000, getChannelData: (i) => Float32Array.from(channels[i]) }; }
test('publishing presets provide validated practical delivery settings', () => {
  assert.deepEqual(getPublishPreset('podcast').format, 'mp3');
  assert.equal(getPublishPreset('social').sampleRate, 48000);
  assert.equal(getPublishPreset('archive').format, 'wav');
  assert.throws(() => getPublishPreset('not-a-preset'), /Unknown publishing preset/);
  assert.ok(Object.keys(PUBLISH_PRESETS).length >= 5);
});
test('release check measures duration, RMS, peak and clean audio', () => {
  const report = analyzeExportBuffer(buffer([[0.25, -0.25, 0.25, -0.25], [0.25, -0.25, 0.25, -0.25]]));
  assert.equal(report.duration, 4 / 48000);
  assert.ok(Math.abs(report.rmsDbfs - 20 * Math.log10(0.25)) < 0.001);
  assert.equal(report.peakDbfs, 20 * Math.log10(0.25));
  assert.equal(report.warnings, 0);
  assert.equal(report.passed, true);
});
test('release check flags clipping, silence and unusual channel counts', () => {
  const clipped = analyzeExportBuffer(buffer([[0, 1, -1], [0, 0.5, -0.5], [0, 0.2, -0.2]]));
  assert.equal(clipped.clippedSamples, 2);
  assert.ok(clipped.warnings >= 2);
  const silent = analyzeExportBuffer(buffer([[0, 0]]));
  assert.ok(silent.checks.some((item) => item.id === 'silence' && item.status === 'warn'));
});
test('release check rejects malformed audio buffers', () => { assert.throws(() => analyzeExportBuffer(null), /valid audio buffer/); });
test('publishing history loads safely, appends newest first and enforces limit', () => {
  const values = new Map([[PUBLISH_HISTORY_KEY, JSON.stringify([{ id: 'old' }])]]);
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  const loaded = loadPublishHistory(storage);
  const next = appendPublishHistory(loaded, { id: 'new', status: 'success' });
  assert.equal(next[0].id, 'new');
  assert.equal(savePublishHistory(next, storage), true);
  assert.equal(loadPublishHistory(storage)[0].id, 'new');
  const capped = appendPublishHistory(Array.from({ length: 30 }, (_, i) => ({ id: String(i) })), { id: 'top' });
  assert.equal(capped.length, 30); assert.equal(capped[0].id, 'top');
});
test('publishing history tolerates corrupt and unavailable storage', () => {
  assert.deepEqual(loadPublishHistory({ getItem: () => '{bad' }), []);
  assert.equal(savePublishHistory([], { setItem: () => { throw new Error('quota'); } }), false);
});
