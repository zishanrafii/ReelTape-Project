import { MidiClip } from '../midi/midiClip.js';

const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  pentatonic: [0, 2, 4, 7, 9]
};
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PROGRESSIONS = {
  pop: [0, 4, 5, 3], romantic: [0, 5, 3, 4], cinematic: [0, 3, 5, 4],
  rock: [0, 5, 3, 4], ambient: [0, 3, 4, 0], jazz: [1, 4, 0, 5]
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function generateComposition({ key = 'C', scale = 'major', genre = 'pop', bars = 4, tempo = 100, seed = 17, includeMelody = true, includeBass = true } = {}) {
  const root = NOTE_NAMES.indexOf(key);
  if (root < 0) throw new Error(`Unsupported key: ${key}`);
  if (!SCALES[scale]) throw new Error(`Unsupported scale: ${scale}`);
  const barCount = clamp(Math.round(Number(bars) || 4), 1, 32);
  const scaleSteps = SCALES[scale];
  const progression = PROGRESSIONS[genre] || PROGRESSIONS.pop;
  let randomState = (Number(seed) >>> 0) || 1;
  const random = () => { randomState = (randomState * 1664525 + 1013904223) >>> 0; return randomState / 4294967296; };
  const clip = new MidiClip({ name: `AI ${genre} ${key} ${scale}`, instrument: 'synth', metadata: { generatedBy: 'ReelTape Local Composition Assistant', key, scale, genre, tempo, algorithm: 'diatonic rule-based composition' } });
  clip.lengthBeats = barCount * 4;
  const chordNames = [];
  for (let bar = 0; bar < barCount; bar++) {
    const degree = progression[bar % progression.length] % scaleSteps.length;
    const thirdDegree = (degree + 2) % scaleSteps.length;
    const fifthDegree = (degree + 4) % scaleSteps.length;
    const chordPitches = [degree, thirdDegree, fifthDegree].map((d) => 48 + root + scaleSteps[d] + (d < degree ? 12 : 0));
    const normalized = chordPitches.map((p) => ((p - 48 - root + 120) % 12) + root);
    const chordName = `${NOTE_NAMES[((normalized[0] % 12) + 12) % 12]}${scale === 'minor' || scale === 'dorian' ? 'm' : ''}`;
    chordNames.push(chordName);
    chordPitches.forEach((pitch, i) => clip.addNote({ pitch: clamp(pitch, 36, 84), startBeat: bar * 4, durationBeats: 3.8, velocity: i === 0 ? 0.68 : 0.55, channel: 0 }));
    if (includeBass) clip.addNote({ pitch: clamp(chordPitches[0] - 24, 28, 55), startBeat: bar * 4, durationBeats: 1.8, velocity: 0.78, channel: 1 });
    if (includeMelody) {
      for (let beat = 0; beat < 4; beat++) {
        if (random() < 0.18 && beat !== 0) continue;
        const degreePick = scaleSteps[Math.floor(random() * scaleSteps.length)];
        const octave = random() > 0.72 ? 1 : 0;
        const pitch = clamp(60 + root + degreePick + octave * 12, 60, 88);
        clip.addNote({ pitch, startBeat: bar * 4 + beat + (random() > 0.82 ? 0.5 : 0), durationBeats: random() > 0.7 ? 0.75 : 0.45, velocity: 0.62 + random() * 0.2, channel: 0 });
      }
    }
  }
  clip.notes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  return { clip, chordNames, tempo: clamp(Number(tempo) || 100, 40, 240), key, scale, genre, bars: barCount, method: 'Diatonic chord/scale rules with seeded variation; algorithmic composition, not a generative neural model' };
}

export function parseMusicCommand(command = '') {
  const text = String(command).trim().toLowerCase();
  if (!text) return { supported: false, reason: 'Enter a music instruction first.' };
  const keyMatch = text.match(/\b(in|key of)\s+(c#?|d#?|e|f#?|g#?|a#?|b)\b/i);
  const barsMatch = text.match(/\b(\d{1,2})\s*bars?\b/);
  const tempoMatch = text.match(/\b(\d{2,3})\s*bpm\b/);
  const genre = ['romantic', 'pop', 'rock', 'cinematic', 'ambient', 'jazz'].find((g) => text.includes(g)) || 'pop';
  const scale = /\bminor\b/.test(text) ? 'minor' : /\bdorian\b/.test(text) ? 'dorian' : 'major';
  return { supported: /melody|chord|progression|composition|song|music|track|bassline/i.test(text), proposal: { key: keyMatch ? keyMatch[2].toUpperCase() : 'C', scale, genre, bars: barsMatch ? Number(barsMatch[1]) : 4, tempo: tempoMatch ? Number(tempoMatch[1]) : 100 }, requiresApproval: true, note: 'This parser prepares a local composition proposal. It never edits the project until the user applies it.' };
}
