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

  setFromRawText(raw) {
    this.lines = raw.split('\n').map((t) => ({ text: t, time: null, words: null }));
    this.lineChords = {};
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
