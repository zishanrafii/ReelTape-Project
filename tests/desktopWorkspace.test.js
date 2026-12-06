// Phase 2 desktop workspace layout guardrails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/css/desktop-workspace.css', import.meta.url), 'utf8');

test('desktop workspace layer loads after the Phase 1 visual foundation', () => {
  const neon = html.indexOf('./src/css/neon-redesign.css');
  const desktop = html.indexOf('./src/css/desktop-workspace.css');
  assert.ok(neon >= 0 && desktop > neon);
});

test('desktop sidebar reuses existing navigation and main content hooks', () => {
  assert.match(css, /\.app-shell\s*\{[\s\S]*grid-template-columns/);
  assert.match(css, /nav\.tabs\s*\{[\s\S]*flex-direction:\s*column/);
  assert.match(css, /main#main\s*\{[\s\S]*grid-column:\s*2/);
  const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]);
  const views = [...html.matchAll(/id="view-([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, views);
  assert.equal(tabs.length, 11);
});

test('sidebar is desktop-only; compact screens retain the existing horizontal navigation', () => {
  assert.match(css, /@media\s*\(min-width:\s*1200px\)/);
  assert.doesNotMatch(css, /@media\s*\(max-width:/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test('wide-screen Project Hub uses a denser template and project-card grid', () => {
  assert.match(css, /\.template-list\s*\{[\s\S]*repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.project-grid\s*\{[\s\S]*minmax\(245px, 1fr\)/);
  assert.match(css, /\.hero-card\s*\{[\s\S]*grid-template-columns/);
});
