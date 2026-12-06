import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pluginManager } from '../src/plugins/pluginManager.js';

function registerTheme(id, overrides = {}) {
  return pluginManager.register({
    id, type: 'theme', name: overrides.name || id, version: overrides.version || '1.0.0',
    category: overrides.category || 'Test Themes', description: overrides.description || 'Manager test plugin',
    author: 'ReelTape Tests', vars: { '--bg': '#111111' }, ...overrides
  }, { enabledByDefault: false });
}

test('Plugin Manager searches plugin id, name, description, author and category', () => {
  const id = 'p7-manager-search-test';
  registerTheme(id, { name: 'Aurora Theme', description: 'Soft ambient colors', category: 'Visual' });
  try {
    assert.equal(pluginManager.list({ query: 'aurora' }).some((p) => p.id === id), true);
    assert.equal(pluginManager.list({ query: 'ambient' }).some((p) => p.id === id), true);
    assert.equal(pluginManager.list({ query: 'visual' }).some((p) => p.id === id), true);
    assert.equal(pluginManager.list({ query: 'no-such-plugin' }).some((p) => p.id === id), false);
  } finally { pluginManager.unregister(id); }
});

test('Plugin Manager filters by type, category and enabled/disabled state', () => {
  const id = 'p7-manager-filter-test';
  registerTheme(id, { category: 'Filter Category' });
  try {
    assert.equal(pluginManager.list({ type: 'theme', category: 'Filter Category', status: 'disabled' }).some((p) => p.id === id), true);
    assert.equal(pluginManager.list({ type: 'effect' }).some((p) => p.id === id), false);
    assert.equal(pluginManager.getCategories().includes('Filter Category'), true);
    assert.equal(pluginManager.list({ status: 'enabled' }).some((p) => p.id === id), false);
  } finally { pluginManager.unregister(id); }
});

test('Plugin Manager exposes semantic version metadata and descending version sort', () => {
  const older = 'p7-manager-version-old'; const newer = 'p7-manager-version-new';
  registerTheme(older, { version: '1.2.0', category: 'Version Tests' });
  registerTheme(newer, { version: '2.0.1', category: 'Version Tests' });
  try {
    const list = pluginManager.list({ category: 'Version Tests', sort: 'version' });
    assert.ok(list.findIndex((p) => p.id === newer) < list.findIndex((p) => p.id === older));
    assert.equal(list.find((p) => p.id === newer).version, '2.0.1');
  } finally { pluginManager.unregister(older); pluginManager.unregister(newer); }
});

test('Plugin Manager compatibility report explains unsupported host API versions', () => {
  const report = pluginManager.checkCompatibility({
    id: 'future-plugin', type: 'theme', name: 'Future', version: '1.0.0',
    apiVersion: '2.0.0', manifestVersion: 1, vars: { '--bg': '#000' }
  });
  assert.equal(report.compatible, false);
  assert.match(report.reason, /requires Plugin API 2.0.0/);
});
