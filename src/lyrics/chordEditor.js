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

  // True if `lineIdx` is a real line. A bare doc without a `lines` array (used by some callers and
  // tests) is accepted as-is, so validation never rejects previously valid usage.
  _hasLine(lineIdx) {
    return !Array.isArray(this.doc.lines) || !!this.doc.lines[lineIdx];
  }

  _list(lineIdx) {
    if (!this.doc.lineChords[lineIdx]) this.doc.lineChords[lineIdx] = [];
    return this.doc.lineChords[lineIdx];
  }

  // Resolves the lyrics-line index for any element inside the chord editor from the nearest
  // ancestor carrying data-line-idx (every row has one, with or without chords), then checks it
  // against the document. Returns an integer index or -1. (Phase 3: the old code read the
  // attribute off the lyric div itself, which chordless lines did not have -> TypeError.)
  lineIdxFromElement(el) {
    const holder = el && typeof el.closest === 'function' ? el.closest('[data-line-idx]') : null;
    const idx = holder ? Number.parseInt(holder.dataset.lineIdx, 10) : NaN;
    return Number.isInteger(idx) && idx >= 0 && this._hasLine(idx) ? idx : -1;
  }

  // Maps a click position (0..1 across the lyric row) to a character offset in that line.
  posFromFraction(lineIdx, fraction) {
    const line = Array.isArray(this.doc.lines) ? this.doc.lines[lineIdx] : null;
    if (!line) return 0;
    const f = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
    return Math.max(0, Math.min(line.text.length, Math.round(f * line.text.length)));
  }

  // Returns true if the chord was stored. Rejects a line that doesn't exist, a non-integer
  // position, or a blank chord, instead of corrupting doc.lineChords.
  addChord(lineIdx, pos, chord) {
    const name = typeof chord === 'string' ? chord.trim() : '';
    if (!this._hasLine(lineIdx) || !Number.isInteger(pos) || pos < 0 || !name) return false;
    const list = this._list(lineIdx);
    const existingAt = list.findIndex((c) => c.pos === pos);
    if (existingAt >= 0) list[existingAt].chord = name;
    else list.push({ pos, chord: name });
    list.sort((a, b) => a.pos - b.pos);
    return true;
  }

  removeChord(lineIdx, pos) {
    const list = this.doc.lineChords[lineIdx];
    if (!list) return false;
    const idx = list.findIndex((c) => c.pos === pos);
    if (idx < 0) return false;
    list.splice(idx, 1);
    if (!list.length) delete this.doc.lineChords[lineIdx]; // no empty placeholder lists
    return true;
  }

  moveChord(lineIdx, oldPos, newPos) {
    const list = this.doc.lineChords[lineIdx];
    const entry = list && list.find((c) => c.pos === oldPos);
    if (!entry || !Number.isInteger(newPos) || newPos < 0) return false;
    if (list.some((c) => c !== entry && c.pos === newPos)) return false; // never stack two chords on one spot
    entry.pos = newPos;
    list.sort((a, b) => a.pos - b.pos);
    return true;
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
      return `<div class="chordline-lyric" data-line-idx="${lineIdx}">${escapeHtml(text)}</div>`;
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
