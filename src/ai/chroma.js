// Chroma (12-bin pitch-class) feature extraction. This is classic MIR
// (music information retrieval) DSP — folding a magnitude spectrum's
// energy into the 12 semitone classes (C, C#, D, ... B) regardless of
// octave — and is what both the key detector and chord detector are
// built on. Real math, no neural network involved.
import { magnitudeSpectrum } from './fft.js';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export { NOTE_NAMES };

function hannWindow(size) {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  return w;
}

// Downmix to mono (average channels) — chroma only needs pitch content.
function toMono(audioBuffer) {
  const ch = audioBuffer.numberOfChannels;
  const len = audioBuffer.length;
  const out = new Float32Array(len);
  for (let c = 0; c < ch; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < len; i++) out[i] += data[i] / ch;
  }
  return out;
}

// Computes one 12-bin chroma vector (normalized, sums to 1) for a given
// mono Float32Array frame at the given sample rate.
function frameChroma(frame, sampleRate, window) {
  const windowed = new Float32Array(frame.length);
  for (let i = 0; i < frame.length; i++) windowed[i] = frame[i] * window[i];
  const mags = magnitudeSpectrum(windowed);
  const fftSize = mags.length * 2;
  const chroma = new Float32Array(12);
  // Only look at ~55 Hz (A1) to ~5000 Hz — covers the musically useful
  // range for key/chord content and avoids sub-bass rumble + hiss.
  const minBin = Math.max(1, Math.floor((55 * fftSize) / sampleRate));
  const maxBin = Math.min(mags.length - 1, Math.floor((5000 * fftSize) / sampleRate));
  for (let bin = minBin; bin <= maxBin; bin++) {
    const freq = (bin * sampleRate) / fftSize;
    const midi = 69 + 12 * Math.log2(freq / 440);
    const pitchClass = ((Math.round(midi) % 12) + 12) % 12;
    chroma[pitchClass] += mags[bin] * mags[bin]; // energy, not amplitude
  }
  const sum = chroma.reduce((a, b) => a + b, 0);
  if (sum > 0) for (let i = 0; i < 12; i++) chroma[i] /= sum;
  return chroma;
}

// Computes a chroma vector per time window across the whole buffer.
// Returns { times, vectors, frameSec } — frameSec is the actual duration
// each window covers (the FFT frame size is rounded to the nearest power
// of two of windowSec, so callers needing precise start/end spans should
// use frameSec rather than re-deriving it from the requested windowSec).
export function computeChromaFrames(audioBuffer, windowSec = 0.5) {
  const mono = toMono(audioBuffer);
  const sr = audioBuffer.sampleRate;
  const frameSize = Math.max(2048, Math.pow(2, Math.round(Math.log2(sr * windowSec))));
  const frameSec = frameSize / sr;
  const window = hannWindow(frameSize);
  const hop = frameSize; // non-overlapping windows keep this fast + simple
  const vectors = [];
  const times = [];
  for (let start = 0; start + frameSize <= mono.length; start += hop) {
    const frame = mono.subarray(start, start + frameSize);
    vectors.push(frameChroma(frame, sr, window));
    times.push(start / sr);
  }
  if (vectors.length === 0 && mono.length > 0) {
    // Buffer shorter than one window: pad and analyze as a single frame.
    const frame = new Float32Array(frameSize);
    frame.set(mono);
    vectors.push(frameChroma(frame, sr, window));
    times.push(0);
  }
  return { times, vectors, frameSec };
}

// Sums all frame chroma vectors into one overall normalized vector
// (used by key detection, which wants the whole song's pitch-class profile).
export function aggregateChroma(vectors) {
  const total = new Float32Array(12);
  for (const v of vectors) for (let i = 0; i < 12; i++) total[i] += v[i];
  const sum = total.reduce((a, b) => a + b, 0);
  if (sum > 0) for (let i = 0; i < 12; i++) total[i] /= sum;
  return total;
}
