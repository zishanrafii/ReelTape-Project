// .lrc import/export.
//
// Standard LRC line tag:      [mm:ss.xx]lyric text
// Enhanced/karaoke LRC also tags individual words within a line:
//   [mm:ss.xx]<mm:ss.xx>word1 <mm:ss.xx>word2 <mm:ss.xx>word3
// This module reads both forms on import (word tags are optional) and can
// write both forms on export, so word-by-word karaoke timing survives a
// round trip through a .lrc file if it was tagged in Phase 6's word tagger.

function formatTime(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return null;
  const mm = Math.floor(seconds / 60);
  const ss = seconds - mm * 60;
  return `${String(mm).padStart(2, '0')}:${ss.toFixed(2).padStart(5, '0')}`;
}

function parseTimeTag(tag) {
  // tag like "01:23.45" or "01:23"
  const m = tag.match(/^(\d+):(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseFloat(m[2]);
}

// Exports a LyricsDoc to an .lrc string.
// includeWords: if true and a line has word-level timestamps, writes the
// enhanced word-tag form for that line.
export function exportLrc(doc, { includeWords = true, title = '', artist = '' } = {}) {
  const out = [];
  if (title) out.push(`[ti:${title}]`);
  if (artist) out.push(`[ar:${artist}]`);
  if (doc.key) out.push(`[key:${doc.key}]`);

  doc.lines.forEach((line) => {
    const lineTag = line.time !== null ? `[${formatTime(line.time)}]` : '';
    const hasWordTimes = includeWords && line.words && line.words.some((w) => !w.isSpace && w.time !== null);
    if (hasWordTimes) {
      const body = line.words.map((w) => {
        if (w.isSpace) return w.text;
        const tag = w.time !== null ? `<${formatTime(w.time)}>` : '';
        return `${tag}${w.text}`;
      }).join('');
      out.push(`${lineTag}${body}`);
    } else {
      out.push(`${lineTag}${line.text}`);
    }
  });
  return out.join('\n');
}

// Parses raw .lrc text into { lines, metadata }. Does not mutate a doc —
// pair with importLrcIntoDoc to actually apply it.
export function parseLrc(text) {
  const metadata = {};
  const lines = [];
  const rawLines = text.split(/\r?\n/);

  const META_RE = /^\[([a-zA-Z]+):(.*)\]$/;
  const LINE_TIME_RE = /^\[(\d+:\d+(?:\.\d+)?)\](.*)$/;
  const WORD_TAG_RE = /<(\d+:\d+(?:\.\d+)?)>/g;

  for (const raw of rawLines) {
    if (raw.trim() === '') continue;
    const metaMatch = raw.match(META_RE);
    if (metaMatch && !LINE_TIME_RE.test(raw)) {
      metadata[metaMatch[1].toLowerCase()] = metaMatch[2];
      continue;
    }
    const lineMatch = raw.match(LINE_TIME_RE);
    if (!lineMatch) {
      // Untimed plain line — still import it so the user doesn't lose text.
      lines.push({ time: null, text: raw, words: null });
      continue;
    }
    const time = parseTimeTag(lineMatch[1]);
    let body = lineMatch[2];

    if (WORD_TAG_RE.test(body)) {
      WORD_TAG_RE.lastIndex = 0;
      const words = [];
      let lastIdx = 0;
      let m;
      let pendingTime = time;
      while ((m = WORD_TAG_RE.exec(body)) !== null) {
        const textBefore = body.slice(lastIdx, m.index);
        if (textBefore) {
          textBefore.split(/(\s+)/).filter(Boolean).forEach((tok) => {
            words.push({ text: tok, time: /^\s+$/.test(tok) ? null : pendingTime, isSpace: /^\s+$/.test(tok) });
          });
        }
        pendingTime = parseTimeTag(m[1]);
        lastIdx = WORD_TAG_RE.lastIndex;
      }
      const tail = body.slice(lastIdx);
      if (tail) {
        tail.split(/(\s+)/).filter(Boolean).forEach((tok) => {
          words.push({ text: tok, time: /^\s+$/.test(tok) ? null : pendingTime, isSpace: /^\s+$/.test(tok) });
        });
      }
      const plainText = words.map((w) => w.text).join('');
      lines.push({ time, text: plainText, words });
    } else {
      lines.push({ time, text: body, words: null });
    }
  }

  return { lines, metadata };
}

// Applies parsed LRC data onto a LyricsDoc in place, replacing its lines.
export function importLrcIntoDoc(doc, text) {
  const { lines, metadata } = parseLrc(text);
  doc.lines = lines;
  doc.lineChords = {};
  if (metadata.key) doc.key = metadata.key;
  return metadata;
}
