import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePluginPermissions, getPluginRuntimeTrust, validateRuntimeMessage } from '../src/plugins/security.js';
import { validateManifest, PluginValidationError } from '../src/plugins/manifest.js';
import { pluginManager } from '../src/plugins/pluginManager.js';

const theme = (id, overrides = {}) => ({
  id, type: 'theme', name: 'Permission Test Theme', version: '1.0.0',
  vars: { '--bg': '#111111' }, ...overrides
});

test('plugin permissions are allowlisted, deduplicated and reject unknown capabilities', () => {
  assert.deepEqual(normalizePluginPermissions(['network.fetch', 'network.fetch']), ['network.fetch']);
  assert.throws(() => normalizePluginPermissions(['filesystem.write']), /Unsupported plugin permission/);
});

test('manifest validates requested runtime permissions', () => {
  assert.equal(validateManifest({ id: 'p7-runtime-permission-valid', type: 'instrument', name: 'Worker Instrument', version: '1.0.0', permissions: ['storage.indexeddb'], sandboxedPatch: { workerSource: 'function run(){return {}}', build() {} } }), true);
  assert.throws(() => validateManifest(theme('p7-runtime-permission-invalid', { permissions: ['device.root'] })), PluginValidationError);
  assert.throws(() => validateManifest(theme('p7-runtime-theme-permission', { permissions: ['network.fetch'] })), /only for Worker-compute instrument plugins/);
});

test('runtime trust labels distinguish Worklet, Worker-compute and main-thread code', () => {
  assert.equal(getPluginRuntimeTrust({ worklet: {} }), 'audio-worklet-isolated-thread-not-security-boundary');
  assert.equal(getPluginRuntimeTrust({ sandboxedPatch: {} }), 'worker-compute-with-main-thread-factory');
  assert.equal(getPluginRuntimeTrust({ create() {} }), 'trusted-main-thread-code');
});

test('runtime message validation enforces a UTF-8 byte budget', () => {
  assert.equal(validateRuntimeMessage({ value: 'ok' }, 16).valid, true);
  assert.equal(validateRuntimeMessage({ value: 'বাংলা'.repeat(20) }, 16).valid, false);
  assert.equal(validateRuntimeMessage(undefined).valid, false);
});

test('Plugin Manager only grants declared permissions and reports effective grants', () => {
  const id = 'p7-runtime-grant-test';
  pluginManager.register({ id, type: 'instrument', name: id, version: '1.0.0', permissions: ['network.fetch', 'storage.indexeddb'], sandboxedPatch: { workerSource: 'function run(){return {}}', build() {} } }, { enabledByDefault: false });
  try {
    assert.deepEqual(pluginManager.setGrantedPermissions(id, ['network.fetch']), ['network.fetch']);
    const item = pluginManager.list().find((plugin) => plugin.id === id);
    assert.deepEqual(item.requestedPermissions, ['network.fetch', 'storage.indexeddb']);
    assert.deepEqual(item.grantedPermissions, ['network.fetch']);
    assert.throws(() => pluginManager.setGrantedPermissions(id, ['filesystem.write']), /Unsupported plugin permission/);
  } finally { pluginManager.unregister(id); }
});

test('runtime failure disables plugin and emits an error state without crashing manager', () => {
  const id = 'p7-runtime-failure-test';
  pluginManager.registerAdapter('theme', { activate() {}, deactivate() {} });
  pluginManager.register(theme(id), { enabledByDefault: false });
  try {
    const result = pluginManager.reportRuntimeError(id, new Error('simulated processor failure'));
    assert.equal(result.status, 'error');
    assert.match(result.error.message, /simulated processor failure/);
    assert.equal(pluginManager.isActive(id), false);
  } finally { pluginManager.unregister(id); }
});

test('Worker runtime terminates hung computations at the configured deadline', async () => {
  const originalWorker = globalThis.Worker;
  let terminated = false;
  class FakeWorker {
    postMessage() {}
    terminate() { terminated = true; }
  }
  globalThis.Worker = FakeWorker;
  try {
    const { createWorkerSandbox } = await import('../src/plugins/sandbox/workerSandbox.js');
    const runtime = createWorkerSandbox('function run() { return 1; }', { timeoutMs: 50 });
    await assert.rejects(runtime.run({ value: 1 }), /exceeded 50 ms/);
    assert.equal(runtime.terminated, true);
    assert.equal(terminated, true);
  } finally {
    if (originalWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = originalWorker;
  }
});

test('Worker runtime caps pending work and rejects it cleanly when terminated', async () => {
  const originalWorker = globalThis.Worker;
  class FakeWorker { postMessage() {} terminate() {} }
  globalThis.Worker = FakeWorker;
  try {
    const { createWorkerSandbox } = await import('../src/plugins/sandbox/workerSandbox.js');
    const runtime = createWorkerSandbox('function run() { return 1; }', { maxPending: 1, timeoutMs: 5000 });
    const first = runtime.run({ first: true });
    await assert.rejects(runtime.run({ second: true }), /pending-task limit/);
    runtime.terminate();
    await assert.rejects(first, /terminated/);
    assert.equal(runtime.pendingCount, 0);
  } finally {
    if (originalWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = originalWorker;
  }
});

test('Worker runtime preserves plugin-reported computation errors', async () => {
  const originalWorker = globalThis.Worker;
  class FakeWorker {
    postMessage(message) { queueMicrotask(() => this.onmessage?.({ data: { id: message.id, ok: false, error: 'plugin rejected input' } })); }
    terminate() {}
  }
  globalThis.Worker = FakeWorker;
  try {
    const { createWorkerSandbox } = await import('../src/plugins/sandbox/workerSandbox.js');
    const runtime = createWorkerSandbox('function run() { throw new Error("unreachable"); }');
    await assert.rejects(runtime.run({}), /plugin rejected input/);
    runtime.terminate();
  } finally {
    if (originalWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = originalWorker;
  }
});
