import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/css/phase10-ui-polish.css', import.meta.url), 'utf8');

test('Phase 10 UI polish stylesheet is loaded after the existing design layers', () => {
  const previous = html.indexOf('./src/css/phase6-mobile-polish.css');
  const current = html.indexOf('./src/css/phase10-ui-polish.css');
  assert.notEqual(previous, -1);
  assert.ok(current > previous);
});

test('UI polish preserves responsive tab navigation and touch scrolling', () => {
  assert.match(css, /nav\.tabs\s*\{[^}]*overscroll-behavior-x:\s*contain/s);
  assert.match(css, /-webkit-overflow-scrolling:\s*touch/);
  assert.match(css, /white-space:\s*nowrap/);
});

test('UI polish handles long content, safe-area dialogs and reduced motion', () => {
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});
