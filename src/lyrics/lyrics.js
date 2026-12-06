// Owns the parsed lyric lines, their tapped timestamps, and which line is
// "active" for a given playback time (karaoke highlight / auto-scroll target).
export class LyricsDoc {
  constructor() {
    this.lines = []; // { text, time: seconds|null, words: [{text, time: seconds|null}]|null }
    this.key = '';
    this.chordsText = '';
    // Phase 6: per-line inline chord placements, keyed by line index.
    // { [lineIdx]: [{ pos: charOffset, chord: string }] }
    this.lineChords = {};
  }

  // Destructive full re-parse: every line becomes untimed and unchorded. Kept for
  // callers that genuinely want a blank slate (e.g. loading brand-new text).
  // The Reading-mode button must NOT use this on text the user did not change;
  // it uses syncText() below, which preserves timestamps and chords.
  setFromRawText(raw) {
    this.lines = raw.split('\n').map((t) => ({ text: t, time: null, words: null }));
    this.lineChords = {};
  }

  // Non-destructive text update (Phase 3 / Prompt 02, Task 3).
  // - Text unchanged (ignoring the leading/trailing whitespace the editor trims): nothing is touched.
  // - Text changed: lines are aligned old->new (LCS over exact line text). Lines that survive
  //   keep their line time, word timestamps and chords wherever they moved to. A line edited in
  //   place keeps its line time and chords (clamped to the new length); its word timestamps are
  //   kept only when the edit did not change the word/space structure (e.g. a typo fix).
  //   Inserted lines start blank; deleted lines take their data with them.
  // Returns { changed, kept, edited, inserted, removed }.
  syncText(raw) {
    const oldTexts = this.lines.map((l) => l.text);
    if (oldTexts.join('\n').trim() === String(raw).trim()) {
      return { changed: false, kept: this.lines.length, edited: 0, inserted: 0, removed: 0 };
    }
    const newTexts = String(raw).split('\n');
    const pairs = alignLines(oldTexts, newTexts); // newIdx -> { oldIdx, exact }
    const oldChords = this.lineChords || {};
    const nextLines = [];
    const nextChords = {};
    let kept = 0; let edited = 0; let inserted = 0;
    const used = new Set();
    newTexts.forEach((text, newIdx) => {
      const m = pairs.get(newIdx);
      if (!m) { nextLines.push({ text, time: null, words: null }); inserted++; return; }
      used.add(m.oldIdx);
      const old = this.lines[m.oldIdx];
      const chords = Array.isArray(oldChords[m.oldIdx]) ? oldChords[m.oldIdx] : [];
      if (m.exact) {
        nextLines.push(old); kept++;
        if (chords.length) nextChords[newIdx] = chords.map((c) => ({ ...c }));
      } else {
        nextLines.push({ text, time: old.time ?? null, words: remapWords(old.words, text) }); edited++;
        const clamped = chords.map((c) => ({ ...c, pos: Math.min(c.pos, text.length) }));
        if (clamped.length) nextChords[newIdx] = clamped;
      }
    });
    this.lines = nextLines;
    this.lineChords = nextChords;
    return { changed: true, kept, edited, inserted, removed: oldTexts.length - used.size };
  }

  // Plain, structured-clone/JSON-safe form used for storage, versions and .rtzip.
  // `lineChords` is new (Phase 3); older readers simply ignore the extra key.
  toJSON() {
    const lineChords = {};
    Object.entries(this.lineChords || {}).forEach(([idx, list]) => {
      if (Array.isArray(list) && list.length) lineChords[idx] = list.map((c) => ({ pos: c.pos, chord: c.chord }));
    });
    return { lines: this.lines, key: this.key, chordsText: this.chordsText, lineChords };
  }

  // Loads stored/imported lyrics. Missing fields (older projects) become safe defaults and
  // damaged entries are repaired or dropped rather than throwing (see sanitizeLyricsState).
  loadState(raw) {
    const clean = sanitizeLyricsState(raw);
    this.lines = clean.lines;
    this.key = clean.key;
    this.chordsText = clean.chordsText;
    this.lineChords = clean.lineChords;
    return clean.repairs;
  }

  get isTagged() {
    return this.lines.some((l) => l.time !== null);
  }

  clearTags() {
    this.lines.forEach((l) => { l.time = null; l.words = null; });
  }

  nextUntaggedIndex(fromIdx) {
    for (let i = fromIdx; i < this.lines.length; i++) {
      if (this.lines[i].text.trim() !== '') return i;
    }
    return -1;
  }

  // Given elapsed seconds, returns the index of the line that should be
  // highlighted (the last tagged line whose time <= elapsed).
  activeIndexForElapsed(elapsed) {
    let idx = -1;
    for (let i = 0; i < this.lines.length; i++) {
      const t = this.lines[i].time;
      if (t !== null && t <= elapsed) idx = i;
      else if (t !== null && t > elapsed) break;
    }
    return idx;
  }

  // Lazily split a line's text into taggable word objects. Safe to call
  // repeatedly — preserves any timestamps already tapped for that line.
  ensureWords(lineIdx) {
    const line = this.lines[lineIdx];
    if (!line) return [];
    if (!line.words) {
      line.words = line.text.split(/(\s+)/).filter((s) => s !== '').map((tok) => ({
        text: tok,
        time: null,
        isSpace: /^\s+$/.test(tok)
      }));
    }
    return line.words;
  }

  get isWordTagged() {
    return this.lines.some((l) => l.words && l.words.some((w) => !w.isSpace && w.time !== null));
  }

  clearWordTags() {
    this.lines.forEach((l) => { if (l.words) l.words.forEach((w) => { if (!w.isSpace) w.time = null; }); });
  }
}

// ---- helpers (pure, exported for tests) -------------------------------------------------------

const MAX_CHORD_LEN = 32;

// Aligns old line texts to new line texts. Returns Map(newIdx -> { oldIdx, exact }).
// Exact matches come from an LCS over identical text; unmatched old/new lines that sit in the same
// gap between two exact matches are paired in order as "edited in place".
export function alignLines(oldTexts, newTexts) {
  const n = oldTexts.length; const m = newTexts.length;
  const pairs = new Map();
  let lo = 0;
  while (lo < n && lo < m && oldTexts[lo] === newTexts[lo]) { pairs.set(lo, { oldIdx: lo, exact: true }); lo++; }
  let hiOld = n; let hiNew = m;
  while (hiOld > lo && hiNew > lo && oldTexts[hiOld - 1] === newTexts[hiNew - 1]) {
    hiOld--; hiNew--; pairs.set(hiNew, { oldIdx: hiOld, exact: true });
  }
  const a = oldTexts.slice(lo, hiOld); const b = newTexts.slice(lo, hiNew);
  const matches = []; // [aIdx, bIdx]
  if (a.length && b.length && a.length * b.length <= 4e6) {
    const w = b.length + 1;
    const dp = new Uint32Array((a.length + 1) * w);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0; let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { matches.push([i, j]); i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
      else j++;
    }
  }
  matches.push([a.length, b.length]); // sentinel closes the last gap
  let pi = 0; let pj = 0;
  for (const [mi, mj] of matches) {
    const gapOld = mi - pi; const gapNew = mj - pj;
    for (let k = 0; k < Math.min(gapOld, gapNew); k++) pairs.set(lo + pj + k, { oldIdx: lo + pi + k, exact: false });
    if (mi < a.length) pairs.set(lo + mj, { oldIdx: lo + mi, exact: true });
    pi = mi + 1; pj = mj + 1;
  }
  return pairs;
}

// Keeps word timestamps across an edit only if the word/space structure is unchanged
// (same token count and same whitespace positions), e.g. fixing a typo inside a word.
export function remapWords(oldWords, newText) {
  if (!Array.isArray(oldWords) || !oldWords.length) return null;
  const toks = newText.split(/(\s+)/).filter((s) => s !== '');
  if (toks.length !== oldWords.length) return null;
  for (let i = 0; i < toks.length; i++) {
    if (/^\s+$/.test(toks[i]) !== !!oldWords[i].isSpace) return null;
  }
  return toks.map((tok, i) => ({ text: tok, time: oldWords[i].time ?? null, isSpace: !!oldWords[i].isSpace }));
}

const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Validates stored/imported lyrics of any age. Never throws. `repairs` lists what was fixed/dropped
// so callers can warn instead of silently discarding data.
export function sanitizeLyricsState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const repairs = [];
  const lines = (Array.isArray(src.lines) ? src.lines : []).map((l, i) => {
    if (!l || typeof l !== 'object' || typeof l.text !== 'string') {
      repairs.push(`lyrics line ${i + 1} was damaged`);
      return { text: typeof l === 'string' ? l : '', time: null, words: null };
    }
    let words = null;
    if (Array.isArray(l.words)) {
      words = l.words.filter((w) => w && typeof w.text === 'string')
        .map((w) => ({ text: w.text, time: finiteOrNull(w.time), isSpace: w.isSpace === undefined ? /^\s+$/.test(w.text) : !!w.isSpace }));
    }
    return { text: l.text, time: finiteOrNull(l.time), words };
  });
  const lineChords = {};
  const rawChords = src.lineChords && typeof src.lineChords === 'object' && !Array.isArray(src.lineChords) ? src.lineChords : {};
  Object.entries(rawChords).forEach(([k, list]) => {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0 || idx >= lines.length || !Array.isArray(list)) {
      if (Array.isArray(list) && list.length) repairs.push(`chords for missing line ${k} were dropped`);
      return;
    }
    const byPos = new Map();
    list.forEach((c) => {
      const chord = c && typeof c.chord === 'string' ? c.chord.trim() : '';
      if (!chord || chord.length > MAX_CHORD_LEN || !Number.isFinite(c.pos)) { repairs.push(`a chord on line ${idx + 1} was damaged`); return; }
      const pos = Math.max(0, Math.min(Math.round(c.pos), lines[idx].text.length));
      byPos.set(pos, { pos, chord });
    });
    if (byPos.size) lineChords[idx] = [...byPos.values()].sort((x, y) => x.pos - y.pos);
  });
  return {
    lines, lineChords, repairs,
    key: typeof src.key === 'string' ? src.key : '',
    chordsText: typeof src.chordsText === 'string' ? src.chordsText : ''
  };
}

// A small tagging session helper: call start(), then tap() on each beat,
// producing timestamps relative to the moment start() was called.
export class TimestampTagger {
  constructor(doc) {
    this.doc = doc;
    this.active = false;
    this.startedAt = 0;
    this.currentIdx = -1;
  }

  start() {
    if (!this.doc.lines.length) return -1;
    this.active = true;
    this.startedAt = Date.now();
    this.currentIdx = this.doc.nextUntaggedIndex(0);
    return this.currentIdx;
  }

  tap() {
    if (!this.active || this.currentIdx < 0) return { done: true, nextIdx: -1 };
    this.doc.lines[this.currentIdx].time = (Date.now() - this.startedAt) / 1000;
    const next = this.doc.nextUntaggedIndex(this.currentIdx + 1);
    this.currentIdx = next;
    if (next < 0) {
      this.active = false;
      return { done: true, nextIdx: -1 };
    }
    return { done: false, nextIdx: next };
  }

  stop() {
    this.active = false;
    this.currentIdx = -1;
  }
}

// Word-by-word tagging session: flattens all non-empty lines' words into a
// single sequence and lets the user tap through each word, producing the
// fine-grained timestamps that drive the karaoke sweep-highlight animation.
// Independent of TimestampTagger (line-level) — both can coexist; a line
// that has word timestamps automatically renders the animated sweep,
// otherwise it falls back to the simpler whole-line highlight.
export class WordTimestampTagger {
  constructor(doc) {
    this.doc = doc;
    this.active = false;
    this.startedAt = 0;
    this.sequence = []; // [{ lineIdx, wordIdx }]
    this.seqPos = -1;
  }

  _buildSequence() {
    const seq = [];
    this.doc.lines.forEach((line, lineIdx) => {
      if (line.text.trim() === '') return;
      const words = this.doc.ensureWords(lineIdx);
      words.forEach((w, wordIdx) => {
        if (!w.isSpace) seq.push({ lineIdx, wordIdx });
      });
    });
    return seq;
  }

  start() {
    if (!this.doc.lines.length) return null;
    this.sequence = this._buildSequence();
    if (!this.sequence.length) return null;
    this.active = true;
    this.startedAt = Date.now();
    this.seqPos = 0;
    return this.sequence[0];
  }

  currentWord() {
    if (this.seqPos < 0 || this.seqPos >= this.sequence.length) return null;
    const { lineIdx, wordIdx } = this.sequence[this.seqPos];
    return this.doc.lines[lineIdx].words[wordIdx];
  }

  tap() {
    if (!this.active || this.seqPos < 0) return { done: true, next: null };
    const { lineIdx, wordIdx } = this.sequence[this.seqPos];
    const line = this.doc.lines[lineIdx];
    const t = (Date.now() - this.startedAt) / 1000;
    line.words[wordIdx].time = t;
    // The line's own timestamp is set to its first tapped word, so existing
    // line-level auto-scroll/highlight logic keeps working unchanged.
    if (line.time === null) line.time = t;
    this.seqPos++;
    if (this.seqPos >= this.sequence.length) {
      this.active = false;
      return { done: true, next: null };
    }
    return { done: false, next: this.sequence[this.seqPos] };
  }

  stop() {
    this.active = false;
    this.seqPos = -1;
  }
}
