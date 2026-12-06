// Phase 3 / Prompt 02, Tasks 1-3: inline chord persistence, first-chord placement, Reading-mode data loss.
// Uses the real LyricsDoc / ChordEditor / zip code (no mocks of the code under test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LyricsDoc, WordTimestampTagger, sanitizeLyricsState, alignLines } from '../src/lyrics/lyrics.js';
import { ChordEditor } from '../src/lyrics/chordEditor.js';
import { escapeHtml } from '../src/utils/escapeHtml.js';
import { buildProjectZip, readProjectZip } from '../src/export/projectZip.js';
import { stripSnapshotFields } from '../src/storage/versionRestore.js';

const LYRICS = 'Row row row your boat\nGently down the stream\n\nMerrily merrily merrily merrily';

// A document with line times, word times, and several inline chords (incl. 2 on one line).
function richDoc() {
  const doc = new LyricsDoc();
  doc.setFromRawText(LYRICS);
  doc.key = 'C'; doc.chordsText = 'C G Am F';
  const ed = new ChordEditor(doc);
  ed.addChord(0, 0, 'C'); ed.addChord(0, 12, 'G/B'); ed.addChord(1, 7, 'Am7'); ed.addChord(3, 0, 'F');
  // word timestamps through the real tagger
  const tagger = new WordTimestampTagger(doc);
  tagger.start();
  let i = 0;
  while (tagger.active) { const w = tagger.currentWord(); w.time = 1 + i * 0.5; tagger.tap(); i++; }
  doc.lines.forEach((l, idx) => { if (l.text.trim()) l.time = idx + 0.25; });
  return { doc, ed };
}
const chordsOf = (doc) => JSON.parse(JSON.stringify(doc.toJSON().lineChords));
const EXPECTED_CHORDS = { 0: [{ pos: 0, chord: 'C' }, { pos: 12, chord: 'G/B' }], 1: [{ pos: 7, chord: 'Am7' }], 3: [{ pos: 0, chord: 'F' }] };

// ---------------------------------------------------------------- Task 1
test('T1: serialized lyrics contain inline chords, and they reload at the same positions', () => {
  const { doc } = richDoc();
  const stored = structuredClone({ lyrics: doc.toJSON() }); // IndexedDB uses structured clone
  assert.deepEqual(stored.lyrics.lineChords, EXPECTED_CHORDS);
  const reopened = new LyricsDoc();
  const repairs = reopened.loadState(stored.lyrics);
  assert.deepEqual(repairs, []);
  assert.deepEqual(chordsOf(reopened), EXPECTED_CHORDS);
  assert.equal(reopened.key, 'C'); assert.equal(reopened.chordsText, 'C G Am F');
});

test('T1: inline chords count as a change (signature differs after add / move / remove / transpose)', () => {
  const { doc, ed } = richDoc();
  const sig = () => JSON.stringify(doc.toJSON());
  const base = sig();
  ed.addChord(1, 0, 'D'); const added = sig(); assert.notEqual(added, base);
  ed.moveChord(1, 0, 3); const moved = sig(); assert.notEqual(moved, added);
  ed.removeChord(1, 3); assert.equal(sig(), base, 'removing the added chord returns to the original signature (no phantom empty list)');
  ed.transposeAll(2); assert.notEqual(sig(), base);
});

test('T1: chords survive a .rtzip export -> import round trip', async () => {
  const { doc } = richDoc();
  const project = { id: 'p1', name: 'Song', updatedAt: 1, bpm: 90, lyrics: doc.toJSON(), buses: [], lanes: null, loop: null, audio: [], tracks: [] };
  const zip = buildProjectZip(project);
  const back = await readProjectZip(zip);
  assert.deepEqual(back.lyrics.lineChords, EXPECTED_CHORDS);
  const reopened = new LyricsDoc(); reopened.loadState(back.lyrics);
  assert.deepEqual(chordsOf(reopened), EXPECTED_CHORDS);
  assert.equal(reopened.lines[0].words.filter((w) => w.time !== null).length, 5, 'word timestamps also survive');
});

test('T1: chords are preserved in version history snapshots and in restore', () => {
  const { doc } = richDoc();
  const project = { id: 'p1', name: 'Song', lyrics: doc.toJSON() };
  // saveVersionSnapshot stores { ...project, versionId, projectId, snapshotAt } via structured clone
  const snapshot = structuredClone({ ...project, versionId: 'p1__1', projectId: 'p1', snapshotAt: 1 });
  doc.lineChords = {}; // the live project changes afterwards...
  const restored = stripSnapshotFields(snapshot);
  assert.equal(restored.versionId, undefined);
  const reopened = new LyricsDoc(); reopened.loadState(restored.lyrics);
  assert.deepEqual(chordsOf(reopened), EXPECTED_CHORDS, '...but the snapshot still has the original chords');
});

test('T1: projects saved before chords existed (no lineChords key) still open', () => {
  const legacy = { lines: [{ text: 'old song', time: 2, words: null }], key: 'G', chordsText: 'G D' };
  const doc = new LyricsDoc();
  assert.deepEqual(doc.loadState(legacy), []);
  assert.deepEqual(doc.lineChords, {});
  assert.equal(doc.lines[0].time, 2);
  assert.deepEqual(new LyricsDoc().loadState(undefined), []); // no lyrics at all
});

test('T1: damaged chord data is repaired and reported, never thrown or silently kept', () => {
  const doc = new LyricsDoc();
  const repairs = doc.loadState({
    lines: [{ text: 'abc' }, { text: 'de' }],
    lineChords: { 0: [{ pos: 99, chord: 'C' }, { pos: 1, chord: '' }, { pos: 'x', chord: 'G' }, null], 7: [{ pos: 0, chord: 'F' }], bad: 3, 1: 'nope' }
  });
  assert.deepEqual(doc.lineChords, { 0: [{ pos: 3, chord: 'C' }] }, 'pos clamped to line length; blanks, junk and out-of-range lines dropped');
  assert.ok(repairs.length >= 3, `repairs reported: ${repairs.join('; ')}`);
});

// ---------------------------------------------------------------- Task 2
// Minimal stand-in for a DOM node: just what lineIdxFromElement uses (closest + dataset).
function fakeRow(html) {
  const idx = /data-line-idx="(\d+)"/.exec(html);
  const holder = idx ? { dataset: { lineIdx: idx[1] } } : null;
  return { closest: (sel) => (sel === '[data-line-idx]' ? holder : null) };
}

test('T2: a line with NO chords still carries its line index (the original TypeError cause)', () => {
  const doc = new LyricsDoc(); doc.setFromRawText('first line\nsecond line');
  const ed = new ChordEditor(doc);
  const html = ed.renderLineWithChords(1, 'second line', escapeHtml);
  assert.match(html, /class="chordline-lyric" data-line-idx="1"/);
});

test('T2: first chord on a chordless line can be placed, found again, and stacked with more', () => {
  const doc = new LyricsDoc(); doc.setFromRawText('first line\nsecond line');
  const ed = new ChordEditor(doc);
  // what the click handler does, using the REAL rendered markup
  const lyricEl = fakeRow(ed.renderLineWithChords(1, 'second line', escapeHtml));
  const lineIdx = ed.lineIdxFromElement(lyricEl);
  assert.equal(lineIdx, 1);
  const pos = ed.posFromFraction(lineIdx, 0.5);
  assert.equal(pos, 6);
  assert.equal(ed.addChord(lineIdx, pos, ' Am '), true, 'whitespace trimmed');
  assert.equal(ed.addChord(lineIdx, 0, 'C'), true);
  assert.equal(ed.addChord(lineIdx, 9, 'G'), true);
  assert.deepEqual(ed.chordsForLine(1), [{ pos: 0, chord: 'C' }, { pos: 6, chord: 'Am' }, { pos: 9, chord: 'G' }], 'sorted, multiple per line');
  assert.deepEqual(ed.chordsForLine(0), [], 'other lines untouched');
  // re-render with chords still resolves the same line
  assert.equal(ed.lineIdxFromElement(fakeRow(ed.renderLineWithChords(1, 'second line', escapeHtml))), 1);
});

test('T2: bad references fail safely instead of throwing', () => {
  const doc = new LyricsDoc(); doc.setFromRawText('only line');
  const ed = new ChordEditor(doc);
  assert.equal(ed.lineIdxFromElement({ closest: () => null }), -1);
  assert.equal(ed.lineIdxFromElement({ closest: () => ({ dataset: { lineIdx: 'abc' } }) }), -1);
  assert.equal(ed.lineIdxFromElement({ closest: () => ({ dataset: { lineIdx: '5' } }) }), -1, 'index past the last line');
  assert.equal(ed.lineIdxFromElement(null), -1);
  assert.equal(ed.addChord(5, 0, 'C'), false);
  assert.equal(ed.addChord(0, -1, 'C'), false);
  assert.equal(ed.addChord(0, 1.5, 'C'), false);
  assert.equal(ed.addChord(0, 0, '   '), false);
  assert.equal(ed.removeChord(0, 3), false);
  assert.deepEqual(doc.lineChords, {}, 'no empty placeholder lists left behind');
  assert.equal(ed.posFromFraction(0, NaN), 0);
  assert.equal(ed.posFromFraction(0, 7), 'only line'.length, 'clamped');
});

test('T2: existing chord editing still works (replace at same spot, move, remove, transpose)', () => {
  const doc = new LyricsDoc(); doc.setFromRawText('hello world');
  const ed = new ChordEditor(doc);
  ed.addChord(0, 0, 'C'); ed.addChord(0, 0, 'Cmaj7');
  assert.deepEqual(ed.chordsForLine(0), [{ pos: 0, chord: 'Cmaj7' }]);
  ed.addChord(0, 6, 'G');
  assert.equal(ed.moveChord(0, 6, 0), false, 'cannot stack two chords on one position');
  assert.equal(ed.moveChord(0, 6, 8), true);
  ed.transposeAll(2);
  assert.deepEqual(ed.chordsForLine(0).map((c) => c.chord), ['Dmaj7', 'A']);
  assert.equal(ed.removeChord(0, 8), true); assert.equal(ed.removeChord(0, 0), true);
  assert.equal(ed.hasAnyChords(), false);
});

// ---------------------------------------------------------------- Task 3
test('T3: Reading mode on UNCHANGED text keeps line times, word times and chords', () => {
  const { doc } = richDoc();
  const before = JSON.stringify(doc.toJSON());
  const sameRaw = doc.lines.map((l) => l.text).join('\n');
  const r = doc.syncText(sameRaw); // exactly what the Reading button now does
  assert.equal(r.changed, false);
  assert.equal(JSON.stringify(doc.toJSON()), before, 'document is byte-for-byte identical');
  // the editor trims the textarea; surrounding whitespace must not count as a change either
  assert.equal(doc.syncText(`\n  ${sameRaw}\n\n`).changed, false);
  assert.equal(JSON.stringify(doc.toJSON()), before);
});

test('T3: the old destructive behaviour is gone from the Reading path but still available explicitly', () => {
  const { doc } = richDoc();
  doc.setFromRawText(doc.lines.map((l) => l.text).join('\n')); // old behaviour, kept for callers that want a clean slate
  assert.equal(doc.isTagged, false); assert.deepEqual(doc.lineChords, {});
});

test('T3: full workflow - lyrics, word stamps, chords, Reading, Edit, Reading, save, reload', () => {
  const { doc, ed } = richDoc();
  const expectedWords = JSON.stringify(doc.lines.map((l) => l.words));
  const raw = () => doc.lines.map((l) => l.text).join('\n');
  doc.syncText(raw());                          // Reading mode
  /* Edit mode: textarea shows the same text */
  doc.syncText(raw());                          // Reading mode again
  assert.deepEqual(chordsOf(doc), EXPECTED_CHORDS);
  const saved = structuredClone(doc.toJSON());  // save
  const reloaded = new LyricsDoc(); reloaded.loadState(saved); // reload
  assert.deepEqual(chordsOf(reloaded), EXPECTED_CHORDS);
  assert.equal(JSON.stringify(reloaded.lines.map((l) => l.words)), expectedWords, 'every word timestamp intact');
  assert.deepEqual(reloaded.lines.map((l) => l.time), doc.lines.map((l) => l.time));
  assert.ok(reloaded.isTagged && reloaded.isWordTagged);
  assert.equal(new ChordEditor(reloaded).hasAnyChords(), true);
});

test('T3: a genuine edit only remaps the affected lines', () => {
  const { doc } = richDoc();
  const t1 = doc.lines[1].time; const w1 = JSON.stringify(doc.lines[1].words);
  // 1) typo fix inside a word of line 0: line time, word times (same structure) and chords stay
  const t0 = doc.lines[0].time;
  const wordTimes0 = doc.lines[0].words.map((w) => w.time);
  let r = doc.syncText(LYRICS.replace('boat', 'boot'));
  assert.equal(r.changed, true); assert.equal(r.edited, 1);
  assert.equal(doc.lines[0].text, 'Row row row your boot');
  assert.equal(doc.lines[0].time, t0);
  assert.deepEqual(doc.lines[0].words.map((w) => w.time), wordTimes0);
  assert.deepEqual(doc.lineChords[0], EXPECTED_CHORDS[0]);
  assert.equal(JSON.stringify(doc.lines[1].words), w1, 'unrelated line untouched');
  // 2) a new line inserted at the top shifts later lines AND their chords/times with them
  const text = doc.lines.map((l) => l.text);
  r = doc.syncText(['Intro line', ...text].join('\n'));
  assert.equal(r.inserted, 1);
  assert.equal(doc.lines[0].time, null); assert.equal(doc.lines[2].time, t1);
  assert.deepEqual(doc.lineChords[2], EXPECTED_CHORDS[1], 'chord on "Gently down the stream" moved from line 1 to line 2');
  assert.deepEqual(doc.lineChords[1], EXPECTED_CHORDS[0]);
  assert.equal(doc.lineChords[0], undefined);
  // 3) deleting a line removes only its own data
  r = doc.syncText(doc.lines.map((l) => l.text).filter((t) => t !== 'Gently down the stream').join('\n'));
  assert.equal(r.removed, 1);
  assert.ok(!doc.lines.some((l) => l.text === 'Gently down the stream'));
  assert.deepEqual(doc.lineChords[1], EXPECTED_CHORDS[0]);
});

test('T3: editing words in a line drops that line\'s word stamps but keeps its line time and clamped chords', () => {
  const { doc } = richDoc();
  const t0 = doc.lines[0].time;
  doc.syncText(LYRICS.replace('Row row row your boat', 'Go'));
  assert.equal(doc.lines[0].text, 'Go');
  assert.equal(doc.lines[0].time, t0);
  assert.equal(doc.lines[0].words, null, 'structure changed, so word timing cannot be trusted');
  assert.deepEqual(doc.lineChords[0], [{ pos: 0, chord: 'C' }, { pos: 2, chord: 'G/B' }], 'chord position clamped to the new length, not lost');
});

test('T3: alignLines handles empty / identical / fully different inputs', () => {
  assert.equal(alignLines([], ['a']).size, 0);
  assert.equal(alignLines(['a'], []).size, 0);
  assert.equal(alignLines(['a', 'b'], ['a', 'b']).size, 2);
  const m = alignLines(['a', 'b'], ['x', 'y']); // replaced in place
  assert.deepEqual([...m.values()].map((v) => v.exact), [false, false]);
  assert.equal(sanitizeLyricsState(null).lines.length, 0);
});
