// Chord transpose: recognizes simple chord tokens (e.g. "Am7", "G#/B", "C")
// inside a chord line and shifts their root (and bass note, if present) by
// a number of semitones. Non-chord tokens pass through untouched.
const NOTES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NOTES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const CHORD_RE = /^([A-G])(#|b)?([^\/\s]*)(\/([A-G])(#|b)?)?$/;

function noteIndex(letter, accidental) {
  const name = letter + (accidental || '');
  let idx = NOTES_SHARP.indexOf(name);
  if (idx === -1) idx = NOTES_FLAT.indexOf(name);
  return idx;
}

function transposeNote(letter, accidental, semitones, preferFlat) {
  const idx = noteIndex(letter, accidental);
  if (idx === -1) return letter + (accidental || '');
  const newIdx = ((idx + semitones) % 12 + 12) % 12;
  return (preferFlat ? NOTES_FLAT : NOTES_SHARP)[newIdx];
}

export function transposeChordToken(token, semitones, preferFlat = false) {
  const m = token.match(CHORD_RE);
  if (!m) return token;
  const [, rootLetter, rootAcc, quality, , bassLetter, bassAcc] = m;
  const newRoot = transposeNote(rootLetter, rootAcc, semitones, preferFlat);
  const newBass = bassLetter ? transposeNote(bassLetter, bassAcc, semitones, preferFlat) : null;
  return newRoot + (quality || '') + (newBass ? '/' + newBass : '');
}

export function transposeChordLine(line, semitones, preferFlat = false) {
  return line
    .split(/(\s+)/)
    .map((tok) => (tok.trim() ? transposeChordToken(tok, semitones, preferFlat) : tok))
    .join('');
}
