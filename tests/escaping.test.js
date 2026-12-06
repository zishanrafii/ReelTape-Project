import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml } from '../src/utils/escapeHtml.js';
import { midiClipOptionsHtml } from '../src/midi/clipOptions.js';
import { buildTrackOptionsHtml } from '../src/ui/aiStudio.js';
import { ChordEditor } from '../src/lyrics/chordEditor.js';
import { renderKaraokeLineHtml } from '../src/lyrics/karaoke.js';

const EVIL = '<img src=x onerror=alert(1)>';
const ATTR = '"><script>alert(1)</script>';
// Any real tag start from user text would show up as "<img" / "<script"; after
// escaping, the only '<' characters left must belong to our own markup.
const noInjectedTags = (html) => assert.doesNotMatch(html, /<(img|script)\b/i);

test('escapeHtml neutralizes markup, quotes and backticks', () => {
  assert.equal(escapeHtml(EVIL), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(escapeHtml(`a"b'c\`d&e`), 'a&quot;b&#39;c&#96;d&amp;e');
  assert.equal(escapeHtml(null), ''); assert.equal(escapeHtml(undefined), ''); assert.equal(escapeHtml(5), '5');
});

test('MIDI clip name renders as text, not HTML (the audited vulnerability)', () => {
  const html = midiClipOptionsHtml([{ id: 'c1', name: EVIL }, { id: ATTR, name: 'ok' }]);
  noInjectedTags(html);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.equal((html.match(/<option /g) || []).length, 2, 'attribute injection cannot create extra elements');
  assert.doesNotMatch(html, /value=""><script/);
});

test('AI Studio track picker escapes track names and ids', () => {
  const html = buildTrackOptionsHtml([{ id: ATTR, name: EVIL }]);
  noInjectedTags(html);
  assert.equal((html.match(/<option /g) || []).length, 1);
});

test('lyric and chord renderers escape user text (through shared escapeHtml)', () => {
  noInjectedTags(renderKaraokeLineHtml([{ text: EVIL, isSpace: false }, { text: ' ', isSpace: true }], escapeHtml));
  const ce = new ChordEditor({ lineChords: {} });
  noInjectedTags(ce.renderLineWithChords(0, EVIL, escapeHtml)); // no chords
  ce.addChord(0, 2, EVIL);
  const withChord = ce.renderLineWithChords(0, EVIL, escapeHtml);
  noInjectedTags(withChord);
  assert.match(withChord, /&lt;img/);
});
