// Phase 5 presentation guardrails for MIDI, Drum Machine, Lyrics and AI Studio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/css/midi-lyrics-ai-studio.css', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const ai = fs.readFileSync(new URL('../src/ui/aiStudio.js', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../public/service-worker.js', import.meta.url), 'utf8');

test('Phase 5 stylesheet loads after the Phase 1–4 presentation layers', () => {
  const previous = html.indexOf('./src/css/mixer-effects-studio.css');
  const phase5 = html.indexOf('./src/css/midi-lyrics-ai-studio.css');
  assert.ok(previous >= 0 && phase5 > previous);
});

test('MIDI Studio keeps existing clip, instrument, piano-roll and keyboard hooks', () => {
  assert.match(html, /class="view midi-studio-view" id="view-midi"/);
  for (const id of ['midiClipSelect', 'midiNewClipBtn', 'midiDeleteClipBtn', 'midiInstrumentSelect', 'midiSamplerFile', 'midiPlayBtn', 'midiStopBtn', 'midiLoopToggle', 'midiSnapSelect', 'midiToolSelect', 'midiClearBtn', 'midiBounceBtn', 'pianoRollWrap', 'pianoRollCanvas', 'pianoRollVelocity', 'pianoKeyboard', 'midiRecordArmToggle', 'midiHardwareStatus']) {
    assert.ok(html.includes(`id="${id}"`), `MIDI hook ${id} must remain`);
  }
  for (const hook of ['bindMidiStudioControls', 'renderMidiClipSelect', 'selectMidiClip', 'renderDrumGrid', 'highlightDrumStep']) assert.ok(app.includes(hook));
  assert.match(css, /\.piano-roll-surface/);
});

test('Drum Machine retains sequencing, playback, clear and bounce controls', () => {
  for (const id of ['drumPlayBtn', 'drumStopBtn', 'drumStepsSelect', 'drumClearBtn', 'drumBounceBtn', 'drumGrid']) assert.ok(html.includes(`id="${id}"`));
  assert.match(app, /drumPattern\.toggle\(pad, i\)/);
  assert.match(app, /stepSequencer\.pattern = drumPattern/);
  assert.match(css, /\.drum-step\.playing/);
  assert.match(css, /max-width:\s*480px/);
});

test('Lyrics editor and reading/teleprompter/timing/chord controls remain intact', () => {
  assert.match(html, /class="view lyrics-studio-view" id="view-lyrics"/);
  for (const id of ['lyricsInput', 'keyInput', 'chordsInput', 'lyricsShowBtn', 'lyricsClearBtn', 'lrcImportBtn', 'lyricsDisplayView', 'lyricsEditBtn', 'lyricsBox', 'lyricsText', 'lyricsSizeSlider', 'scrollSpeedSlider', 'scrollToggleBtn', 'tagStartBtn', 'tapBtn', 'tagStopBtn', 'wordTagStartBtn', 'wordTapBtn', 'wordTagStopBtn', 'chordEditorToggleBtn', 'chordDetectFillBtn', 'chordEditorPanel']) assert.ok(html.includes(`id="${id}"`), `Lyrics hook ${id} must remain`);
  for (const hook of ['lyricsInput', 'transposeUpBtn', 'teleprompterBtn', 'singerModeBtn', 'wordTagStartBtn', 'chordEditorToggleBtn']) assert.ok(app.includes(hook));
  assert.match(css, /#lyricsBox/);
});

test('AI Studio preserves real analysis and honest placeholder execution paths', () => {
  assert.match(html, /class="view ai-studio-view" id="view-ai"/);
  assert.match(html, /id="aiStudioContainer"/);
  for (const hook of ['AI_REGISTRY', 'function runTool', 'tool.status === \'ready\'', 'tool.status === \'placeholder\'']) assert.ok(ai.includes(hook), `AI behavior ${hook} must remain`);
  assert.match(css, /#aiStudioContainer \.ai-card/);
  assert.match(css, /\.badge-placeholder/);
  assert.match(css, /\.ai-result-slot/);
});

test('Phase 5 MIDI, Lyrics and AI layouts include responsive and reduced-motion rules', () => {
  assert.match(css, /max-width:\s*760px/);
  assert.match(css, /max-width:\s*480px/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /var\(--touch-target\)/);
  assert.match(css, /overscroll-behavior-inline:\s*contain/);
});

test('Phase 5 invalidates cached assets and aligns package/app metadata', () => {
  assert.match(sw, /reeltape-v2\.33\.0/);
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const info = JSON.parse(fs.readFileSync(new URL('../data/app-info.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, '2.8.0');
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(info.version, pkg.version);
});
