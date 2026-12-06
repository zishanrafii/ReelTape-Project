import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateManifest, PluginValidationError, normalizeManifest, PLUGIN_API_VERSION } from '../src/plugins/manifest.js';
import { definePlugin, createPluginManifest, validatePluginParams, PLUGIN_MANIFEST_VERSION } from '../src/plugins/sdk.js';
import { pluginManager } from '../src/plugins/pluginManager.js';

const gainPlugin = (overrides = {}) => ({
  id: 'test-gain-sdk', type: 'effect', name: 'Test Gain', version: '1.2.3', category: 'Utility',
  paramSchema: [{ name: 'gain', min: 0, max: 2, step: 0.01, default: 1 }],
  create(ctx) { return { input: ctx.createGain(), output: ctx.createGain() }; },
  ...overrides
});

test('legacy manifests are normalized to the current API and manifest versions', () => {
  const legacy = normalizeManifest(gainPlugin());
  assert.equal(legacy.apiVersion, PLUGIN_API_VERSION);
  assert.equal(legacy.manifestVersion, PLUGIN_MANIFEST_VERSION);
  assert.equal(validateManifest(gainPlugin()), true);
});

test('SDK definePlugin and createPluginManifest return validated normalized manifests', () => {
  assert.equal(definePlugin(gainPlugin()).apiVersion, '1.0.0');
  assert.equal(createPluginManifest(gainPlugin()).manifestVersion, 1);
});

test('manifest rejects invalid semver, unsupported API major, and unsupported manifest version', () => {
  assert.throws(() => definePlugin(gainPlugin({ version: 'v1' })), PluginValidationError);
  assert.throws(() => definePlugin(gainPlugin({ apiVersion: '2.0.0' })), /requires Plugin API/);
  assert.throws(() => definePlugin(gainPlugin({ manifestVersion: 2 })), /unsupported manifest version/);
});

test('manifest requires exactly one effect or instrument implementation path', () => {
  assert.throws(() => definePlugin(gainPlugin({ create: undefined })), /invalid or missing/);
  assert.throws(() => definePlugin(gainPlugin({ worklet: { url: '/fx.js', processorName: 'fx' } })), /invalid or missing/);
  assert.throws(() => definePlugin({ id: 'bad-instrument', type: 'instrument', name: 'Bad', version: '1.0.0', make() {}, sandboxedPatch: { workerSource: 'function run(){}', build() {} } }), /invalid or missing/);
});

test('manifest rejects duplicate and malformed effect parameter schemas', () => {
  assert.throws(() => definePlugin(gainPlugin({ paramSchema: [{ name: 'gain' }, { name: 'gain' }] })), /duplicate parameter/);
  assert.throws(() => definePlugin(gainPlugin({ paramSchema: [{ name: 'gain', min: 4, max: 2 }] })), /min greater than max/);
  assert.throws(() => definePlugin(gainPlugin({ paramSchema: [{ name: 'gain', min: 0, max: 1, default: 2 }] })), /default is outside/);
});

test('parameter validation enforces declared numeric ranges and unknown-key policy', () => {
  const manifest = definePlugin(gainPlugin());
  assert.equal(validatePluginParams(manifest, { gain: 1.5 }), true);
  assert.throws(() => validatePluginParams(manifest, { gain: 3 }), /above its maximum/);
  assert.throws(() => validatePluginParams(manifest, { gain: NaN }), /finite number/);
  assert.throws(() => validatePluginParams(manifest, { gain: 1, hidden: 2 }), /Unknown parameter/);
  assert.equal(validatePluginParams(manifest, { gain: 1, hidden: 2 }, { allowUnknown: true }), true);
});

test('theme manifests reject CSS rule injection delimiters', () => {
  const theme = { id: 'sdk-theme', type: 'theme', name: 'SDK Theme', version: '1.0.0', vars: { '--bg': '#111111' } };
  assert.equal(definePlugin(theme).type, 'theme');
  assert.throws(() => definePlugin({ ...theme, vars: { '--bg': 'red; body { display:none' } }), /unsafe theme variable/);
});

test('plugin manager advertises its public API contract', () => {
  const info = pluginManager.getApiInfo();
  assert.deepEqual(info, { apiVersion: '1.0.0', manifestVersion: 1, supportedTypes: ['effect', 'instrument', 'theme', 'midiProcessor', 'analysis', 'utility', 'uiExtension'], runtime: 'browser-web-audio' });
});

test('plugin manager stores normalized API metadata while preserving existing lifecycle', () => {
  const id = 'sdk-manager-test';
  pluginManager.registerAdapter('theme', { activate() {}, deactivate() {} });
  const entry = pluginManager.register({ id, type: 'theme', name: 'SDK Manager Test', version: '1.0.0', vars: { '--bg': '#101010' } }, { enabledByDefault: false });
  try {
    assert.equal(entry.manifest.apiVersion, '1.0.0');
    assert.equal(pluginManager.get(id).manifest.manifestVersion, 1);
    assert.equal(pluginManager.list().find((item) => item.id === id).apiVersion, '1.0.0');
  } finally { pluginManager.unregister(id); }
});
