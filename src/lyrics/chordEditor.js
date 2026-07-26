// Inline chord editor.
//
// This is additive to (and independent of) the original single "chords
// line" field (doc.chordsText / doc.key), which stays exactly as it was.
// The inline editor lets chords be pinned above a specific character
// position within any lyric line — e.g. "G" above the "o" in "row your
// boat" — which is what most chord-chart tools mean by a "chord editor".
//
// Data lives on doc.lineChords = { [lineIdx]: [{ pos, chord }] }, sorted by
// pos. Transposing shifts every placed chord's root using the same
// transpose logic as the whole-song chord strip.
import { transposeChordToken } from './chords.js';

export class ChordEditor {
  constructor(doc) {
    this.doc = doc;
  }

  _list(lineIdx) {
    if (!this.doc.lineChords[lineIdx]) this.doc.lineChords[lineIdx] = [];
    return this.doc.lineChords[lineIdx];
  }

  addChord(lineIdx, pos, chord) {
    const list = this._list(lineIdx);
    const existingAt = list.findIndex((c) => c.pos === pos);
    if (existingAt >= 0) list[existingAt].chord = chord;
    else list.push({ pos, chord });
    list.sort((a, b) => a.pos - b.pos);
  }

  removeChord(lineIdx, pos) {
    const list = this._list(lineIdx);
    const idx = list.findIndex((c) => c.pos === pos);
    if (idx >= 0) list.splice(idx, 1);
  }

  moveChord(lineIdx, oldPos, newPos) {
    const list = this._list(lineIdx);
    const entry = list.find((c) => c.pos === oldPos);
    if (!entry) return;
    entry.pos = newPos;
    list.sort((a, b) => a.pos - b.pos);
  }

  chordsForLine(lineIdx) {
    return this.doc.lineChords[lineIdx] || [];
  }

  hasAnyChords() {
    return Object.values(this.doc.lineChords).some((list) => list && list.length);
  }

  // Shifts every placed chord across the whole document by `semitones`.
  transposeAll(semitones, preferFlat = false) {
    Object.values(this.doc.lineChords).forEach((list) => {
      list.forEach((c) => { c.chord = transposeChordToken(c.chord, semitones, preferFlat); });
    });
  }

  // Builds a two-row HTML block (chord row above lyric row) for one line,
  // aligned by character position using a monospace-safe approach: chords
  // are placed in a CSS grid track that lines up with the character offset
  // in the lyric row below it. escapeHtml is passed in to avoid a circular
  // dependency with app.js's helper.
  renderLineWithChords(lineIdx, text, escapeHtml) {
    const chords = this.chordsForLine(lineIdx);
    if (!chords.length) {
      return `<div class="chordline-lyric">${escapeHtml(text)}</div>`;
    }
    // Build the chord row as a string with chords positioned by padding
    // with non-breaking spaces up to each chord's character offset.
    let chordRow = '';
    let cursor = 0;
    chords.forEach(({ pos, chord }) => {
      const clampedPos = Math.max(cursor, Math.min(pos, text.length));
      chordRow += '&nbsp;'.repeat(Math.max(0, clampedPos - cursor));
      chordRow += `<span class="chordline-chord" data-pos="${pos}">${escapeHtml(chord)}</span>`;
      cursor = clampedPos + chord.length;
    });
    return (
      `<div class="chordline-chords">${chordRow}</div>` +
      `<div class="chordline-lyric" data-line-idx="${lineIdx}">${escapeHtml(text)}</div>`
    );
  }
}
