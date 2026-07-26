// Chord detection: for each time window, build a chroma vector and match
// it against 24 triad templates (12 major + 12 minor). This is a real,
// long-standing MIR technique (template/pattern matching on chroma) —
// it will reasonably track simple triadic material (acoustic guitar/piano,
// clear vocal harmony) but will not reliably detect 7th/extended chords,
// heavy distortion, or dense mixes. That limitation is surfaced in the
// result rather than hidden.
import { computeChromaFrames, NOTE_NAMES } from './chroma.js';

function triadTemplate(root, isMinor) {
  const t = new Array(12).fill(0);
  t[root] = 1;
  t[(root + (isMinor ? 3 : 4)) % 12] = 1;
  t[(root + 7) % 12] = 1;
  return t;
}

const TEMPLATES = [];
for (let root = 0; root < 12; root++) {
  TEMPLATES.push({ label: `${NOTE_NAMES[root]}`, vec: triadTemplate(root, false) });
  TEMPLATES.push({ label: `${NOTE_NAMES[root]}m`, vec: triadTemplate(root, true) });
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export async function detectChords(audioBuffer, { windowSec = 0.5 } = {}) {
  const { times, vectors, frameSec } = computeChromaFrames(audioBuffer, windowSec);
  const progression = [];
  let last = null;

  vectors.forEach((chroma, i) => {
    let best = { label: 'N', score: -Infinity };
    for (const tpl of TEMPLATES) {
      const score = dot(chroma, tpl.vec);
      if (score > best.score) best = { label: tpl.label, score };
    }
    const time = times[i];
    // Collapse consecutive identical detections into one span, so the
    // result reads like a chord chart rather than one entry per window.
    if (last && last.chord === best.label) {
      last.endSec = time + frameSec;
    } else {
      last = { chord: best.label, startSec: time, endSec: time + frameSec };
      progression.push(last);
    }
  });

  return {
    progression,
    method: 'Chroma triad template matching (algorithmic, not ML) — best on simple triadic material'
  };
}
