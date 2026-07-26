// Connects src/ai/chordDetection.js (existing chroma/triad-template chord
// detection) to the inline chord editor. This is a genuine integration
// hook, not a new detector: it reuses the same detectChords() the AI
// Studio tab already exposes, and simply maps its time-stamped chord
// spans onto whichever lyric lines have been timestamp-tagged.
//
// Because detection needs *some* time reference to align to, this only
// works on lines that already have a tapped `time` (see TimestampTagger /
// WordTimestampTagger). If nothing is tagged yet, it returns a warning
// instead of guessing — matching the "no fake output" rule.
import { detectChords } from '../ai/chordDetection.js';

export async function applyDetectedChordsToLyrics(doc, chordEditor, audioBuffer, opts = {}) {
  if (!doc.isTagged) {
    return {
      applied: 0,
      warning: 'No lyric lines are timestamp-tagged yet. Tag timestamps first (Lyrics → Tag timestamps), then run chord detection so results have something to align to.'
    };
  }

  const { progression, method } = await detectChords(audioBuffer, opts);
  if (!progression.length) {
    return { applied: 0, warning: 'Chord detection returned no chords for this audio.' };
  }

  // For each tagged line, find the detected chord span whose window
  // contains (or is closest to) that line's timestamp, and pin it at the
  // start of the line (position 0). The user can drag/re-place it with
  // the inline editor afterward.
  let applied = 0;
  doc.lines.forEach((line, idx) => {
    if (line.time === null) return;
    let best = null;
    let bestDist = Infinity;
    for (const span of progression) {
      if (line.time >= span.startSec && line.time < span.endSec) { best = span; break; }
      const dist = Math.min(Math.abs(line.time - span.startSec), Math.abs(line.time - span.endSec));
      if (dist < bestDist) { bestDist = dist; best = span; }
    }
    if (best && best.chord !== 'N') {
      chordEditor.addChord(idx, 0, best.chord);
      applied++;
    }
  });

  return {
    applied,
    method,
    warning: applied === 0
      ? 'Detection ran but found no confident chords to place — the algorithmic detector works best on simple triadic material (see AI Studio tab notes).'
      : null
  };
}
