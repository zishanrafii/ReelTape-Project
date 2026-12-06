// Phase 3 presentation guardrails for Recording Studio and Timeline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/css/recording-timeline-studio.css', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../public/service-worker.js', import.meta.url), 'utf8');

test('Phase 3 presentation layer loads after Phase 1 and Phase 2 styles', () => {
  const neon = html.indexOf('./src/css/neon-redesign.css');
  const desktop = html.indexOf('./src/css/desktop-workspace.css');
  const phase3 = html.indexOf('./src/css/recording-timeline-studio.css');
  assert.ok(neon >= 0 && desktop > neon && phase3 > desktop);
});

test('recording console keeps existing capture and monitoring hooks', () => {
  assert.match(html, /class="view recording-studio-view" id="view-record"/);
  for (const id of ['liveCanvas', 'recordBtn', 'gainSlider', 'gateSlider', 'monitorBtn', 'metroBtn', 'takesList', 'permNote', 'timecode']) {
    assert.ok(html.includes(`id="${id}"`), `recording hook ${id} must remain`);
  }
  assert.match(css, /\.recording-console-panel/);
  assert.match(css, /\.live-recording-waveform/);
});

test('timeline redesign preserves every editing, loop, punch and selection control', () => {
  assert.match(html, /class="view timeline-studio-view" id="view-timeline"/);
  for (const id of ['timelineContainer', 'zoomInBtn', 'zoomOutBtn', 'waveZoomSlider', 'snapToggleBtn', 'rippleToggleBtn', 'splitBtn', 'mergeBtn', 'copyClipBtn', 'pasteClipBtn', 'duplicateClipBtn', 'deleteClipBtn', 'quantizeBtn', 'groupClipsBtn', 'selectionCount', 'loopToggleBtn', 'loopFromSelectionBtn', 'punchRecordBtn']) {
    assert.ok(html.includes(`id="${id}"`), `timeline hook ${id} must remain`);
  }
  assert.match(css, /\.timeline-primary-toolbar/);
  assert.match(css, /\.timeline-edit-toolbar/);
  assert.match(css, /\.timeline-record-toolbar/);
});

test('timeline track labels, clips and ruler receive desktop editing affordances', () => {
  for (const selector of ['#timelineContainer > .timeline-ruler', '#timelineContainer .timeline-track-label', '#timelineContainer .timeline-lane', '#timelineContainer .clip', '#timelineContainer .clip-handle']) {
    assert.ok(css.includes(selector), `missing timeline treatment ${selector}`);
  }
  assert.match(css, /position:\s*sticky/);
  assert.match(css, /max-height:\s*min\(68vh, 760px\)/);
});

test('recording and timeline layouts adapt to compact screens and reduced motion', () => {
  assert.match(css, /max-width:\s*760px/);
  assert.match(css, /max-width:\s*420px/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /var\(--touch-target\)/);
});

test('service worker cache advances through Phase 6', () => {
  assert.match(sw, /reeltape-v2\.33\.0/);
});
