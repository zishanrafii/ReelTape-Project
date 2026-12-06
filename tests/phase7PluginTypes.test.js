import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateManifest, PluginValidationError } from '../src/plugins/manifest.js';
import { pluginManager } from '../src/plugins/pluginManager.js';
import { midiProcessorPluginAdapter } from '../src/plugins/adapters/midiProcessorPluginAdapter.js';
import { analysisPluginAdapter } from '../src/plugins/adapters/analysisPluginAdapter.js';
import { utilityPluginAdapter } from '../src/plugins/adapters/utilityPluginAdapter.js';
import { uiExtensionPluginAdapter } from '../src/plugins/adapters/uiExtensionPluginAdapter.js';
import { AI_REGISTRY } from '../src/ai/index.js';
import { MIDI_PROCESSOR_REGISTRY, UTILITY_PLUGIN_REGISTRY, UI_EXTENSION_REGISTRY, processMidiNotes, runUtilityPlugin, mountUiExtensions } from '../src/plugins/typeRegistry.js';

const base = (id, type, fields = {}) => ({ id, type, name: id, version: '1.0.0', ...fields });

test('manifest accepts all new plugin type contracts and rejects missing implementations', () => {
  assert.equal(validateManifest(base('midi-type-test', 'midiProcessor', { processNotes: (notes) => notes })), true);
  assert.equal(validateManifest(base('analysis-type-test', 'analysis', { run: () => ({ ok: true }) })), true);
  assert.equal(validateManifest(base('utility-type-test', 'utility', { run: (value) => value })), true);
  assert.equal(validateManifest(base('ui-type-test', 'uiExtension', { slot: 'plugin-manager-footer', mount() {} })), true);
  assert.throws(() => validateManifest(base('bad-midi-type', 'midiProcessor')), PluginValidationError);
  assert.throws(() => validateManifest(base('bad-ui-type', 'uiExtension', { slot: '../unsafe', mount() {} })), /invalid or missing "slot"/);
});

test('MIDI processor registry transforms copied note events and isolates invalid plugin output', () => {
  const id = 'test-midi-transpose';
  const original = [{ pitch: 60, velocity: 0.8, startBeat: 1, durationBeats: 0.5 }];
  MIDI_PROCESSOR_REGISTRY.set(id, { processNotes: (notes) => notes.map((note) => ({ ...note, pitch: note.pitch + 12 })) });
  try {
    const result = processMidiNotes(original, { bpm: 120 });
    assert.equal(result[0].pitch, 72);
    assert.equal(original[0].pitch, 60);
  } finally { MIDI_PROCESSOR_REGISTRY.delete(id); }
  let reported = false;
  MIDI_PROCESSOR_REGISTRY.set(id, { processNotes: () => [{ pitch: 200, velocity: 1, startBeat: 0, durationBeats: 1 }], onError: () => { reported = true; } });
  try {
    assert.equal(processMidiNotes(original)[0].pitch, 60);
    assert.equal(reported, true);
  } finally { MIDI_PROCESSOR_REGISTRY.delete(id); }
});

test('analysis adapter exposes a plugin through the existing AI registry and removes it on disable', () => {
  const manifest = base('test-analysis-plugin', 'analysis', { run: (buffer) => ({ frames: buffer.length }), category: 'Test Analysis' });
  analysisPluginAdapter.activate(manifest);
  try {
    assert.equal(AI_REGISTRY[manifest.id].category, 'Test Analysis');
    assert.deepEqual(AI_REGISTRY[manifest.id].run({ length: 12 }), { frames: 12 });
  } finally { analysisPluginAdapter.deactivate(manifest); }
  assert.equal(AI_REGISTRY[manifest.id], undefined);
});

test('utility adapter exposes a callable utility and rejects unknown or disabled IDs', async () => {
  const manifest = base('test-utility-plugin', 'utility', { run: (value, context) => value + context.offset });
  utilityPluginAdapter.activate(manifest);
  try { assert.equal(await runUtilityPlugin(manifest.id, 5, { offset: 3 }), 8); }
  finally { utilityPluginAdapter.deactivate(manifest); }
  await assert.rejects(() => runUtilityPlugin(manifest.id, 5), /Unknown or disabled/);
});

test('UI extension adapter mounts only matching slots and invokes cleanup', () => {
  const manifest = base('test-ui-extension', 'uiExtension', { slot: 'plugin-manager-footer', mount(container) { container.count += 1; return () => { container.count -= 1; }; } });
  uiExtensionPluginAdapter.activate(manifest);
  const container = { count: 0 };
  try {
    const cleanup = mountUiExtensions('plugin-manager-footer', container);
    assert.equal(container.count, 1);
    cleanup();
    assert.equal(container.count, 0);
  } finally { uiExtensionPluginAdapter.deactivate(manifest); }
});

test('plugin manager advertises all seven supported plugin types', () => {
  assert.deepEqual(pluginManager.getApiInfo().supportedTypes, ['effect', 'instrument', 'theme', 'midiProcessor', 'analysis', 'utility', 'uiExtension']);
});
