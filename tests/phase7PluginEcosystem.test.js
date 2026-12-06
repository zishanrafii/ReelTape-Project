import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectPluginCompatibility, benchmarkPluginTask } from '../src/plugins/diagnostics.js';
import { validateManifest } from '../src/plugins/manifest.js';
import { midiTransposePlugin } from '../src/plugins/examples/midiTransposePlugin.js';
import { peakAnalysisPlugin } from '../src/plugins/examples/peakAnalysisPlugin.js';
import { sunsetThemePlugin } from '../src/plugins/examples/sunsetThemePlugin.js';
import { bellSynthPlugin } from '../src/plugins/examples/bellSynthPlugin.js';
import { inspectorExtensionPlugin } from '../src/plugins/examples/inspectorExtensionPlugin.js';
import { normalizeUtilityPlugin } from '../src/plugins/examples/normalizeUtilityPlugin.js';

const validNotes = [{ pitch: 60, velocity: 0.8, startBeat: 0, durationBeats: 1 }];

test('all Node-loadable bundled example plugins pass the manifest compatibility check', () => {
  for (const plugin of [midiTransposePlugin, peakAnalysisPlugin, normalizeUtilityPlugin, sunsetThemePlugin, bellSynthPlugin, inspectorExtensionPlugin]) {
    assert.equal(validateManifest(plugin), true, plugin.id);
    assert.equal(inspectPluginCompatibility(plugin).compatible, true, plugin.id);
  }
  const workletEffect = { id: 'ecosystem-effect-fixture', type: 'effect', name: 'Effect fixture', version: '1.0.0', category: 'Test', paramSchema: [], worklet: { url: '/fixture.js', processorName: 'fixture' } };
  assert.equal(inspectPluginCompatibility(workletEffect).compatible, true);
  assert.equal(inspectPluginCompatibility(workletEffect, { audioWorklet: false }).compatible, false);
});

test('compatibility diagnostics identify missing required browser capabilities', () => {
  const report = inspectPluginCompatibility(bellSynthPlugin, { worker: false });
  assert.equal(report.compatible, false);
  assert.ok(report.checks.some((check) => check.id === 'worker' && !check.passed));
  assert.match(report.errors.join(' '), /requires Worker support/);
});

test('compatibility diagnostics return a structured manifest failure without throwing', () => {
  const report = inspectPluginCompatibility({ id: 'bad', type: 'unknown', name: 'Bad', version: '1.0.0' });
  assert.equal(report.compatible, false);
  assert.equal(report.checks[0].id, 'manifest');
  assert.ok(report.errors.length > 0);
});

test('sample MIDI processor transforms notes without mutating caller input', () => {
  const input = structuredClone(validNotes);
  const output = midiTransposePlugin.processNotes(input);
  assert.equal(output[0].pitch, 72);
  assert.equal(input[0].pitch, 60);
});

test('benchmark helper reports bounded timing statistics for sync and async workloads', async () => {
  let clock = 0;
  const report = await benchmarkPluginTask(async (value) => value * 2, {
    iterations: 4, warmup: 1, inputFactory: (index) => index,
    now: () => { clock += 2; return clock; }
  });
  assert.equal(report.ok, true);
  assert.equal(report.requestedIterations, 4);
  assert.equal(report.completedIterations, 4);
  assert.equal(report.warmupIterations, 1);
  assert.equal(report.durationMs.average, 2);
  assert.equal(report.durationMs.p95, 2);
  assert.ok(report.throughputPerSecond > 0);
});

test('benchmark helper stops on the first failure and reports the failing iteration', async () => {
  const report = await benchmarkPluginTask((value) => { if (value === 2) throw new Error('fixture failure'); }, {
    iterations: 5, inputFactory: (index) => index, now: (() => { let time = 0; return () => ++time; })()
  });
  assert.equal(report.ok, false);
  assert.equal(report.completedIterations, 2);
  assert.deepEqual(report.failure, { iteration: 2, message: 'fixture failure' });
});

test('benchmark helper clamps excessive iteration requests and rejects non-functions', async () => {
  const report = await benchmarkPluginTask(() => {}, { iterations: 50000, now: (() => { let time = 0; return () => ++time; })() });
  assert.equal(report.requestedIterations, 10000);
  await assert.rejects(() => benchmarkPluginTask(null), /expects a function/);
});
