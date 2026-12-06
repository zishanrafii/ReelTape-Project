import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const css = read('src/css/phase6-mobile-polish.css');
const html = read('index.html');

test('Phase 6 and final Phase 10 polish stylesheets load after all feature presentation layers', () => {
  const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"\s*\/?\s*>/g)].map((m) => m[1]);
  assert.equal(links.at(-1), './src/css/phase10-ui-polish.css');
  assert.ok(links.indexOf('./src/css/phase6-mobile-polish.css') < links.indexOf('./src/css/phase10-ui-polish.css')); 
  for (const required of ['desktop-workspace.css', 'recording-timeline-studio.css', 'mixer-effects-studio.css', 'midi-lyrics-ai-studio.css']) {
    assert.ok(links.indexOf(`./src/css/${required}`) >= 0, `${required} remains loaded`);
    assert.ok(links.indexOf(`./src/css/${required}`) < links.indexOf('./src/css/phase6-mobile-polish.css'));
  }
});

test('tablet and phone layouts collapse the desktop shell and retain a scrollable tab rail', () => {
  assert.match(css, /@media\s*\(max-width:\s*1199px\)[\s\S]*?\.app-shell\s*\{[\s\S]*?display:\s*flex/);
  assert.match(css, /nav\.tabs\s*\{[\s\S]*?overflow-x:\s*auto/);
  assert.match(css, /nav\.tabs::before\s*\{\s*display:\s*none/);
  assert.match(css, /@media\s*\(min-width:\s*641px\)\s*and\s*\(max-width:\s*1199px\)/);
});

test('mobile transport and page padding account for device safe areas', () => {
  assert.match(css, /\.transport-bar\s*\{[\s\S]*?position:\s*fixed/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /body\s*\{[\s\S]*?padding-bottom:[^;]*safe-area-inset-bottom/);
});

test('timeline, mixer, piano roll and drum surfaces scroll within their own workspaces', () => {
  for (const selector of ['.mixer-console', '#timelineContainer', '.timeline-wrap', '#pianoRollWrap', '#drumGrid']) {
    assert.ok(css.includes(selector), `${selector} has responsive containment rules`);
  }
  assert.match(css, /overscroll-behavior-inline:\s*contain/);
});

test('touch, reduced-motion and forced-colors adaptations are present', () => {
  assert.match(css, /@media\s*\(pointer:\s*coarse\)/);
  assert.match(css, /min-height:\s*var\(--touch-target\)/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /@media\s*\(forced-colors:\s*active\)/);
});

test('Phase 6 keeps the original navigation, views and transport hooks intact', () => {
  const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]);
  const views = [...html.matchAll(/id="view-([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['home', 'record', 'mixer', 'timeline', 'midi', 'effects', 'lyrics', 'ai', 'export', 'projects', 'plugins']);
  assert.deepEqual(views, tabs);
  for (const id of ['recordBtn', 'pauseBtn', 'stopBtn', 'playBtn', 'undoBtn', 'redoBtn', 'transportTimecode']) assert.match(html, new RegExp(`id="${id}"`));
});

test('release metadata and service-worker cache are advanced for Phase 6', () => {
  const pkg = JSON.parse(read('package.json'));
  const info = JSON.parse(read('data/app-info.json'));
  const sw = read('public/service-worker.js');
  assert.equal(pkg.version, '2.8.0');
  assert.equal(info.version, '2.8.0');
  assert.match(sw, /reeltape-v2\.33\.0/);
});
