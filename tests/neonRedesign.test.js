// Guardrails for the ReelTape Futuristic Neon UI layer.
// These tests verify the redesign remains presentation-only and responsive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

 test('neon visual layer loads after the established responsive and mobile styles', () => {
  const html = read('index.html');
  const mobile = html.indexOf('./src/css/mobile.css');
  const neon = html.indexOf('./src/css/neon-redesign.css');
  assert.ok(mobile >= 0 && neon > mobile, 'neon layer must load after the existing styles');
 });

test('redesign keeps all existing workspace navigation hooks and view ids', () => {
  const html = read('index.html');
  const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]);
  const views = [...html.matchAll(/id="view-([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['home', 'record', 'mixer', 'timeline', 'midi', 'effects', 'lyrics', 'ai', 'export', 'projects', 'plugins']);
  assert.deepEqual(views, tabs);
 });

test('redesign stylesheet only decorates existing app hooks; core IDs remain in the app shell', () => {
  const css = read('src/css/neon-redesign.css');
  for (const selector of ['.app-shell', 'header.app-header', '.tabs', '.panel', '.project-card', '.timeline-wrap', '.transport-inner']) {
    assert.ok(css.includes(selector), `missing visual treatment for ${selector}`);
  }
  const html = read('index.html');
  for (const id of ['recordBtn', 'playBtn', 'stopBtn', 'undoBtn', 'redoBtn', 'mixerConsole', 'timelineContainer', 'pianoRollCanvas', 'homeHub']) {
    assert.ok(html.includes(`id="${id}"`), `existing functional hook ${id} must remain`);
  }
 });

test('responsive redesign includes tablet/mobile rules and reduced-motion fallback', () => {
  const css = read('src/css/neon-redesign.css');
  assert.match(css, /max-width:\s*900px/);
  assert.match(css, /max-width:\s*640px/);
  assert.match(css, /max-width:\s*380px/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
 });

test('service worker cache version advances beyond the Phase 5 app shell', () => {
  assert.match(read('public/service-worker.js'), /reeltape-v2\.33\.0/);
 });
