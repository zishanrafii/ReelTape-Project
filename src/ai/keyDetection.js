// Musical key detection using the Krumhansl-Schmuckler key-finding
// algorithm: correlate the song's overall chroma (pitch-class) profile
// against the 24 major/minor key profiles and pick the best match.
// This is a well-established music-theory algorithm (Krumhansl & Kessler,
// 1982) — it is real analysis of the actual audio, not a trained model
// and not a fake/random result. Accuracy is reasonable for tonal,
// harmonically simple material and weaker for atonal or heavily
// percussive material, which is noted in the UI.
import { computeChromaFrames, aggregateChroma, NOTE_NAMES } from './chroma.js';

// Krumhansl-Kessler key profiles (relative perceived stability of each
// pitch class within a major/minor key), rotated per root note below.
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlate(a, b) {
  const meanA = a.reduce((x, y) => x + y, 0) / a.length;
  const meanB = b.reduce((x, y) => x + y, 0) / b.length;
  let num = 0, denA = 0, denB = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - meanA, db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den === 0 ? 0 : num / den;
}

function rotate(arr, n) {
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[(i + n) % arr.length] = arr[i];
  return out;
}

export async function detectKey(audioBuffer) {
  const { vectors } = computeChromaFrames(audioBuffer, 0.5);
  const chroma = aggregateChroma(vectors);

  let best = { score: -Infinity, root: 0, mode: 'major' };
  for (let root = 0; root < 12; root++) {
    const majorScore = correlate(chroma, rotate(MAJOR_PROFILE, root));
    const minorScore = correlate(chroma, rotate(MINOR_PROFILE, root));
    if (majorScore > best.score) best = { score: majorScore, root, mode: 'major' };
    if (minorScore > best.score) best = { score: minorScore, root, mode: 'minor' };
  }

  // Report the runner-up too, since KS correlation on real songs is
  // frequently close between relative major/minor pairs.
  const ranked = [];
  for (let root = 0; root < 12; root++) {
    ranked.push({ label: `${NOTE_NAMES[root]} major`, score: correlate(chroma, rotate(MAJOR_PROFILE, root)) });
    ranked.push({ label: `${NOTE_NAMES[root]} minor`, score: correlate(chroma, rotate(MINOR_PROFILE, root)) });
  }
  ranked.sort((a, b) => b.score - a.score);

  return {
    key: `${NOTE_NAMES[best.root]} ${best.mode}`,
    confidence: Math.max(0, Math.min(1, (best.score + 1) / 2)), // correlation -1..1 -> 0..1
    alternatives: ranked.slice(1, 4).map((r) => r.label),
    method: 'Krumhansl-Schmuckler key profile correlation (algorithmic, not ML)'
  };
}
