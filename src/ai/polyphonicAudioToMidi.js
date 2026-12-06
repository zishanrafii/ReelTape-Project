// Phase 5 Prompt 04: polyphonic spectral-peak transcription (local DSP).
// This is a bounded FFT peak tracker, not a trained transcription model.
import { fftInPlace } from './fft.js';
import { MidiClip } from '../midi/midiClip.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function validate(buffer) {
  if (!buffer || !Number.isInteger(buffer.numberOfChannels) || !Number.isInteger(buffer.length) || !buffer.sampleRate) throw new TypeError('A valid AudioBuffer is required.');
}
function median(values) { const a = values.slice().sort((x, y) => x - y); return a[Math.floor(a.length / 2)] || 0; }

export function transcribePolyphonicAudioToMidi(buffer, { bpm = 120, minHz = 65, maxHz = 1400, sensitivity = 0.16, minNoteMs = 90, frameSize = 4096 } = {}) {
  validate(buffer);
  if (!Number.isFinite(Number(bpm)) || bpm < 30 || bpm > 300) throw new RangeError('BPM must be between 30 and 300.');
  const sr = buffer.sampleRate;
  const size = clamp(2 ** Math.round(Math.log2(frameSize)), 2048, 16384);
  const hop = Math.floor(size / 4);
  const channel = buffer.getChannelData(0);
  const frames = [];
  const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1)));
  for (let start = 0; start + size <= channel.length; start += hop) {
    const real = new Float64Array(size), imag = new Float64Array(size);
    for (let i = 0; i < size; i++) real[i] = channel[start + i] * window[i];
    fftInPlace(real, imag);
    const mag = new Float64Array(size / 2);
    for (let i = 0; i < mag.length; i++) mag[i] = Math.hypot(real[i], imag[i]);
    let peak = 0;
    for (let i = 2; i < mag.length - 1; i++) if (mag[i] > peak) peak = mag[i];
    const candidates = [];
    if (peak > 1e-7) for (let i = 2; i < mag.length - 1; i++) {
      if (mag[i] < peak * sensitivity || mag[i] < mag[i - 1] || mag[i] <= mag[i + 1]) continue;
      const denom = mag[i - 1] - 2 * mag[i] + mag[i + 1];
      const offset = Math.abs(denom) > 1e-12 ? clamp(0.5 * (mag[i - 1] - mag[i + 1]) / denom, -0.5, 0.5) : 0;
      const hz = (i + offset) * sr / size;
      if (hz < minHz || hz > maxHz) continue;
      const midi = Math.round(69 + 12 * Math.log2(hz / 440));
      candidates.push({ midi, hz, strength: mag[i] / peak });
    }
    // Suppress likely integer harmonics when a stronger subharmonic is present.
    const kept = candidates.filter((c) => !candidates.some((lower) => lower.hz < c.hz && c.hz / lower.hz > 1.92 && c.hz / lower.hz < 2.08 && lower.strength >= c.strength * 0.72));
    const byPitch = new Map();
    kept.forEach((c) => byPitch.set(c.midi, Math.max(byPitch.get(c.midi) || 0, c.strength)));
    frames.push({ timeSec: start / sr, pitches: byPitch });
  }
  const minFrames = Math.max(1, Math.ceil(minNoteMs / 1000 / (hop / sr)));
  const active = new Map(), notes = [];
  const seen = new Set(frames.flatMap((f) => [...f.pitches.keys()]));
  for (const midi of seen) {
    let run = null;
    for (let i = 0; i <= frames.length; i++) {
      const strength = frames[i]?.pitches.get(midi) || 0;
      if (strength >= sensitivity) {
        if (!run) run = { start: frames[i].timeSec, end: frames[i].timeSec + hop / sr, count: 1, strength };
        else { run.end = frames[i].timeSec + hop / sr; run.count++; run.strength += strength; }
      } else if (run) {
        if (run.count >= minFrames) notes.push({ midi, ...run });
        run = null;
      }
    }
  }
  const secondsPerBeat = 60 / Number(bpm);
  const clip = new MidiClip({ name: 'Polyphonic Audio-to-MIDI (DSP)', instrument: 'synth', metadata: { generatedBy: 'ReelTape Polyphonic Audio-to-MIDI', bpm: Number(bpm), method: 'Windowed FFT spectral peak tracking', sourceDurationSec: buffer.length / sr } });
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
  notes.forEach((n) => clip.addNote({ pitch: n.midi, startBeat: n.start / secondsPerBeat, durationBeats: Math.max(0.0625, (n.end - n.start) / secondsPerBeat), velocity: clamp(0.4 + n.strength / n.count * 0.5, 0.35, 0.95), channel: 0 }));
  clip.lengthBeats = Math.max(1, buffer.length / sr / secondsPerBeat);
  return { clip, noteCount: clip.notes.length, bpm: Number(bpm), frameCount: frames.length, method: 'Polyphonic FFT spectral-peak transcription (local DSP). Can estimate simultaneous stable tones; noisy mixes, harmonics, bends and instrument identity can cause errors.' };
}
