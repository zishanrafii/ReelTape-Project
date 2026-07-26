// Word-by-word karaoke rendering. Given a tagged line (line.words with
// per-word timestamps) and the current elapsed playback time, computes
// which word is active and how far through that word we are (0..1), so the
// UI can drive an animated sweep-fill highlight (like a bouncing-ball
// karaoke bar) via a CSS custom property rather than re-rendering per frame.

// Returns { activeWordIdx, progress } for a single line's words array.
// progress is 0..1: how far we are between this word's tap-time and the
// next word's tap-time (or a short fixed duration if there's no next word).
export function wordProgressForLine(words, elapsed) {
  if (!words || !words.length) return { activeWordIdx: -1, progress: 0 };
  let activeIdx = -1;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.isSpace) continue;
    if (w.time !== null && w.time <= elapsed) activeIdx = i;
    else if (w.time !== null && w.time > elapsed) break;
  }
  if (activeIdx === -1) return { activeWordIdx: -1, progress: 0 };

  const activeTime = words[activeIdx].time;
  // Find next tapped, non-space word to interpolate toward.
  let nextTime = null;
  for (let i = activeIdx + 1; i < words.length; i++) {
    if (!words[i].isSpace && words[i].time !== null) { nextTime = words[i].time; break; }
  }
  const FALLBACK_WORD_DURATION = 0.45; // seconds, used when no next timestamp exists
  const duration = nextTime !== null ? Math.max(0.05, nextTime - activeTime) : FALLBACK_WORD_DURATION;
  const progress = Math.min(1, Math.max(0, (elapsed - activeTime) / duration));
  return { activeWordIdx: activeIdx, progress };
}

// Builds the inner HTML for one lyric line with word spans, so the caller
// can toggle `.karaoke-active` / set the `--word-progress` CSS variable on
// the currently active word each frame without rebuilding the whole line.
export function renderKaraokeLineHtml(words, escapeHtml) {
  return words.map((w, idx) => {
    if (w.isSpace) return escapeHtml(w.text);
    return `<span class="karaoke-word" data-word-idx="${idx}">${escapeHtml(w.text)}</span>`;
  }).join('');
}

// Applies the active/progress state to already-rendered word spans within
// a single line container. Cheap enough to call every animation frame.
export function applyKaraokeProgress(lineEl, activeWordIdx, progress) {
  const spans = lineEl.querySelectorAll('.karaoke-word');
  spans.forEach((span) => {
    const idx = Number(span.dataset.wordIdx);
    if (idx < activeWordIdx) {
      span.classList.add('karaoke-done');
      span.classList.remove('karaoke-active');
      span.style.removeProperty('--word-progress');
    } else if (idx === activeWordIdx) {
      span.classList.add('karaoke-active');
      span.classList.remove('karaoke-done');
      span.style.setProperty('--word-progress', progress.toFixed(3));
    } else {
      span.classList.remove('karaoke-active', 'karaoke-done');
      span.style.removeProperty('--word-progress');
    }
  });
}
