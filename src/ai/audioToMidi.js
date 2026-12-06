// Phase 5 Prompt 03: monophonic audio-to-MIDI transcription.
// Uses the existing normalized-autocorrelation pitch tracker; it is not
// polyphonic transcription and does not claim instrument/source recognition.
import { analyzeVocalPitch } from './vocalStudio.js';
import { MidiClip } from '../midi/midiClip.js';

export function transcribeAudioToMidi(buffer, { bpm = 120, minNoteMs = 70, maxGapMs = 55, minConfidence = 0.58, minHz = 70, maxHz = 1000 } = {}) {
  if (!Number.isFinite(Number(bpm)) || Number(bpm) < 30 || Number(bpm) > 300) throw new RangeError('BPM must be between 30 and 300.');
  const analysis = analyzeVocalPitch(buffer, { minHz, maxHz });
  const frames = analysis.frames;
  const hopSec = frames.length > 1 ? Math.max(0.001, frames[1].timeSec - frames[0].timeSec) : 0.02;
  const maxGapFrames = Math.max(0, Math.floor(maxGapMs / 1000 / hopSec));
  const minFrames = Math.max(1, Math.ceil(minNoteMs / 1000 / hopSec));
  const groups = [];
  let active = null;
  const flush = () => {
    if (active && active.voicedCount >= minFrames) groups.push(active);
    active = null;
  };
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const valid = frame.voiced && frame.confidence >= minConfidence;
    if (!valid) {
      if (active) {
        active.gap += 1;
        if (active.gap > maxGapFrames) flush();
        else active.endSec = frame.timeSec + hopSec;
      }
      continue;
    }
    if (active && frame.midi === active.midi && active.gap <= maxGapFrames) {
      active.endSec = frame.timeSec + hopSec;
      active.voicedCount += 1;
      active.confidenceSum += frame.confidence;
      active.gap = 0;
    } else {
      flush();
      active = { midi: frame.midi, startSec: frame.timeSec, endSec: frame.timeSec + hopSec, voicedCount: 1, confidenceSum: frame.confidence, gap: 0 };
    }
  }
  flush();
  const secondsPerBeat = 60 / Number(bpm);
  const clip = new MidiClip({ name: 'Audio-to-MIDI transcription', instrument: 'synth', metadata: { generatedBy: 'ReelTape Audio-to-MIDI', bpm: Number(bpm), method: 'Monophonic autocorrelation pitch tracking', sourceDurationSec: buffer.length / buffer.sampleRate } });
  for (const note of groups) {
    const startBeat = note.startSec / secondsPerBeat;
    const endBeat = note.endSec / secondsPerBeat;
    clip.addNote({ pitch: note.midi, startBeat, durationBeats: Math.max(0.0625, endBeat - startBeat), velocity: Math.min(0.95, Math.max(0.35, 0.55 + (note.confidenceSum / note.voicedCount - 0.6) * 0.7)), channel: 0 });
  }
  clip.notes.sort((a, b) => a.startBeat - b.startBeat);
  clip.lengthBeats = Math.max(1, buffer.length / buffer.sampleRate / secondsPerBeat);
  return { clip, noteCount: clip.notes.length, bpm: Number(bpm), voicedFrames: analysis.voicedFrames, totalFrames: analysis.totalFrames, method: 'Monophonic normalized-autocorrelation transcription (local DSP). Best for isolated melody/vocal/bass; polyphonic chords and instrument identity are not separated.' };
}
