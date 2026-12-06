// ReelTape Vocal Pitch Engine — deterministic local DSP (no external API/model).
// Frame-wise autocorrelation + overlap-add resampling. Intended for monophonic
// lead vocals; it is not a polyphonic pitch editor or neural model.
import { analyzeAudioLevels } from './audioTools.js';
import { fftInPlace } from './fft.js';

const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const SCALES = {
  major: [0,2,4,5,7,9,11],
  minor: [0,2,3,5,7,8,10],
  dorian: [0,2,3,5,7,9,10],
  pentatonic: [0,2,4,7,9],
  chromatic: [0,1,2,3,4,5,6,7,8,9,10,11]
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const midiForFrequency = (hz) => 69 + 12 * Math.log2(hz / 440);

function validate(buffer) {
  if (!buffer || !Number.isInteger(buffer.numberOfChannels) || !Number.isInteger(buffer.length) || !buffer.sampleRate) throw new TypeError('A valid AudioBuffer is required.');
}
function makeBufferLike(source, channels) {
  if (typeof globalThis.AudioBuffer === 'function') {
    const out = new AudioBuffer({ numberOfChannels: channels.length, length: source.length, sampleRate: source.sampleRate });
    channels.forEach((data, ch) => out.copyToChannel(data, ch));
    return out;
  }
  return { numberOfChannels: channels.length, length: source.length, sampleRate: source.sampleRate, duration: source.length / source.sampleRate, getChannelData: (ch) => channels[ch] };
}
function monoFrame(buffer, start, size) {
  const frame = new Float32Array(size);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < size; i++) if (start + i < data.length) frame[i] += data[start + i] / buffer.numberOfChannels;
  }
  return frame;
}
function estimatePitch(frame, sampleRate, minHz, maxHz) {
  let energy = 0;
  for (let i = 0; i < frame.length; i++) energy += frame[i] * frame[i];
  const rms = Math.sqrt(energy / frame.length);
  if (rms < 0.006) return { voiced: false, rms };
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(frame.length - 2, Math.ceil(sampleRate / minHz));
  let bestLag = -1, best = -1;
  const scores = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0, a = 0, b = 0;
    for (let i = 0; i < frame.length - lag; i++) {
      const x = frame[i], y = frame[i + lag]; corr += x * y; a += x * x; b += y * y;
    }
    scores[lag] = corr / Math.sqrt(Math.max(1e-12, a * b));
  }
  // Select first convincing local maximum to reduce octave/subharmonic errors.
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    const score = scores[lag];
    if (score >= 0.60 && score >= scores[lag - 1] && score >= scores[lag + 1]) { bestLag = lag; best = score; break; }
    if (score > best) { bestLag = lag; best = score; }
  }
  return bestLag > 0 && best >= 0.55 ? { voiced: true, hz: sampleRate / bestLag, confidence: best, rms } : { voiced: false, confidence: Math.max(0, best), rms };
}
function parseRoot(root) {
  const idx = NOTE_NAMES.indexOf(root);
  if (idx < 0) throw new RangeError(`Unsupported key: ${root}`);
  return idx;
}
function nearestScaleMidi(midi, root, scale) {
  const rootPc = parseRoot(root);
  const allowed = SCALES[scale];
  if (!allowed) throw new RangeError(`Unsupported scale: ${scale}`);
  let best = Math.round(midi), bestDistance = Infinity;
  for (let candidate = Math.round(midi) - 12; candidate <= Math.round(midi) + 12; candidate++) {
    const pc = ((candidate % 12) + 12) % 12;
    if (!allowed.includes((pc - rootPc + 12) % 12)) continue;
    const distance = Math.abs(candidate - midi);
    if (distance < bestDistance) { best = candidate; bestDistance = distance; }
  }
  return best;
}
function readLinear(data, position) {
  const i = Math.floor(position), frac = position - i;
  if (i < 0 || i >= data.length) return 0;
  const a = data[i], b = data[Math.min(data.length - 1, i + 1)];
  return a + (b - a) * frac;
}

function phaseVocoderPitchShift(input, sampleRate, semitones) {
  const ratio = 2 ** (semitones / 12);
  if (Math.abs(semitones) < 0.01) return new Float32Array(input);
  const n = 2048, analysisHop = 512, synthesisHop = Math.max(64, Math.round(analysisHop * ratio));
  const frames = Math.ceil(input.length / analysisHop) + 2;
  const stretchedLength = Math.ceil((frames - 1) * synthesisHop + n);
  const output = new Float64Array(stretchedLength), norm = new Float64Array(stretchedLength);
  const previousPhase = new Float64Array(n / 2 + 1), synthesisPhase = new Float64Array(n / 2 + 1);
  const window = new Float64Array(n);
  for (let i = 0; i < n; i++) window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
  for (let frame = 0, inStart = 0, outStart = 0; frame < frames && inStart < input.length; frame++, inStart += analysisHop, outStart += synthesisHop) {
    const real = new Float64Array(n), imag = new Float64Array(n);
    for (let i = 0; i < n; i++) real[i] = (input[inStart + i] || 0) * window[i];
    fftInPlace(real, imag);
    const outReal = new Float64Array(n), outImag = new Float64Array(n);
    for (let k = 0; k <= n / 2; k++) {
      const phase = Math.atan2(imag[k], real[k]);
      const expected = 2 * Math.PI * k * analysisHop / n;
      let delta = phase - previousPhase[k] - expected;
      delta -= 2 * Math.PI * Math.round(delta / (2 * Math.PI));
      const trueAdvance = expected + delta;
      if (frame === 0) synthesisPhase[k] = phase;
      else synthesisPhase[k] += trueAdvance * synthesisHop / analysisHop;
      previousPhase[k] = phase;
      const mag = Math.hypot(real[k], imag[k]);
      outReal[k] = mag * Math.cos(synthesisPhase[k]);
      outImag[k] = mag * Math.sin(synthesisPhase[k]);
      if (k > 0 && k < n / 2) { outReal[n-k] = outReal[k]; outImag[n-k] = -outImag[k]; }
    }
    // Inverse FFT: conjugate, forward transform, conjugate and normalize.
    for (let i = 0; i < n; i++) outImag[i] = -outImag[i];
    fftInPlace(outReal, outImag);
    for (let i = 0; i < n; i++) {
      const sample = outReal[i] / n * window[i];
      const at = outStart + i;
      if (at < stretchedLength) { output[at] += sample; norm[at] += window[i] * window[i]; }
    }
  }
  const stretched = new Float32Array(stretchedLength);
  for (let i = 0; i < stretchedLength; i++) stretched[i] = norm[i] > 1e-8 ? output[i] / norm[i] : 0;
  const result = new Float32Array(input.length);
  for (let i = 0; i < result.length; i++) result[i] = readLinear(stretched, i * ratio);
  return result;
}

/** Correct a monophonic lead vocal toward the nearest note in a musical scale. */
export function correctVocalPitch(buffer, {
  key = 'C', scale = 'major', amount = 0.9, frameMs = 48, hopMs = 12,
  minHz = 75, maxHz = 700, maxShiftSemitones = 5
} = {}) {
  validate(buffer);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1) throw new RangeError('Correction amount must be between 0 and 1.');
  const frameSize = Math.max(128, Math.round(buffer.sampleRate * frameMs / 1000));
  const hop = Math.max(32, Math.round(buffer.sampleRate * hopMs / 1000));
  if (frameSize > buffer.length) throw new RangeError('Audio is shorter than one pitch-correction frame.');
  const frames = [];
  for (let start = 0; start + frameSize <= buffer.length; start += hop) {
    const pitch = estimatePitch(monoFrame(buffer, start, frameSize), buffer.sampleRate, minHz, maxHz);
    if (!pitch.voiced) { frames.push({ start, voiced: false }); continue; }
    const midi = midiForFrequency(pitch.hz);
    const targetMidi = nearestScaleMidi(midi, key, scale);
    const shift = clamp((targetMidi - midi) * amount, -maxShiftSemitones, maxShiftSemitones);
    frames.push({ start, voiced: true, midi, targetMidi, shift, confidence: pitch.confidence });
  }
  // Group adjacent voiced frames with the same scale target into stable note regions.
  const regions = [];
  for (const frame of frames) {
    if (!frame.voiced || Math.abs(frame.shift) < 0.08) continue;
    const last = regions[regions.length - 1];
    if (last && last.targetMidi === frame.targetMidi && frame.start - last.lastStart <= hop * 1.6) {
      last.end = frame.start + frameSize; last.lastStart = frame.start; last.shifts.push(frame.shift);
    } else regions.push({ start: frame.start, end: frame.start + frameSize, lastStart: frame.start, targetMidi: frame.targetMidi, shifts: [frame.shift] });
  }
  const output = Array.from({ length: buffer.numberOfChannels }, (_, ch) => new Float32Array(buffer.getChannelData(ch)));
  const processed = Array.from({ length: buffer.numberOfChannels }, () => new Float64Array(buffer.length));
  const weights = new Float64Array(buffer.length);
  const padding = Math.round(buffer.sampleRate * 0.09);
  let correctedFrames = 0, absoluteCents = 0;
  for (const region of regions) {
    if (region.end - region.start < Math.round(buffer.sampleRate * 0.11)) continue;
    const shift = region.shifts.reduce((a,b) => a+b, 0) / region.shifts.length;
    if (Math.abs(shift) < 0.08) continue;
    const start = Math.max(0, region.start - padding), end = Math.min(buffer.length, region.end + padding);
    const fade = Math.min(Math.round(buffer.sampleRate * 0.025), Math.floor((end-start)/4));
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const source = buffer.getChannelData(ch).slice(start, end);
      const shifted = phaseVocoderPitchShift(source, buffer.sampleRate, shift);
      for (let i = 0; i < shifted.length; i++) {
        const edge = Math.min(i + 1, shifted.length - i, fade || 1);
        const blend = fade ? Math.sin(Math.min(1, edge / fade) * Math.PI / 2) ** 2 : 1;
        const at = start + i;
        processed[ch][at] += shifted[i] * blend;
        if (ch === 0) weights[at] += blend;
      }
    }
    correctedFrames += region.shifts.length;
    absoluteCents += Math.abs(shift) * 100 * region.shifts.length;
  }
  for (let ch = 0; ch < output.length; ch++) {
    const source = buffer.getChannelData(ch);
    for (let i = 0; i < buffer.length; i++) if (weights[i] > 0) output[ch][i] = clamp(processed[ch][i] / weights[i] * Math.min(1, weights[i]) + source[i] * (1 - Math.min(1, weights[i])), -1, 1);
  }
  const out = makeBufferLike(buffer, output);
  const voicedFrames = frames.filter((f) => f.voiced).length;
  return {
    buffer: out, key, scale, amount, analyzedFrames: frames.length, voicedFrames,
    correctedFrames, averageCorrectionCents: correctedFrames ? Math.round(absoluteCents / correctedFrames) : 0,
    before: analyzeAudioLevels(buffer), after: analyzeAudioLevels(out),
    method: 'Monophonic autocorrelation-guided phase-vocoder pitch correction with scale snapping and crossfaded note regions (local DSP; not neural AI). Best for isolated lead vocals; polyphonic mixes are not supported.'
  };
}

/** Pitch-shift a monophonic source by a fixed interval while retaining clip duration. */
export function pitchShiftVocal(buffer, semitones = 3) {
  validate(buffer);
  const shift = clamp(Number(semitones), -12, 12);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, ch) => phaseVocoderPitchShift(buffer.getChannelData(ch), buffer.sampleRate, shift));
  return { buffer: makeBufferLike(buffer, channels), semitones: shift, method: 'Phase-vocoder pitch shift with duration preservation (local DSP; monophonic source recommended).' };
}

/** Create a stereo vocal doubler using short, modulated delay taps. */
export function createVocalDoubler(buffer, { mix = 0.28, delayMs = 22, modulationMs = 2.2, rateHz = 0.23, width = 0.85 } = {}) {
  validate(buffer);
  const outChannels = Math.max(2, buffer.numberOfChannels);
  const output = Array.from({ length: outChannels }, () => new Float32Array(buffer.length));
  for (let i = 0; i < buffer.length; i++) {
    const t = i / buffer.sampleRate;
    const leftDelay = (delayMs + Math.sin(2 * Math.PI * rateHz * t) * modulationMs) * buffer.sampleRate / 1000;
    const rightDelay = (delayMs + Math.sin(2 * Math.PI * rateHz * t + 1.7) * modulationMs) * buffer.sampleRate / 1000;
    const mono = buffer.numberOfChannels === 1;
    const dryL = buffer.getChannelData(0)[i];
    const dryR = mono ? dryL : buffer.getChannelData(1)[i];
    const sourceL = buffer.getChannelData(0), sourceR = mono ? sourceL : buffer.getChannelData(1);
    const wetL = readLinear(sourceL, i - leftDelay), wetR = readLinear(sourceR, i - rightDelay);
    output[0][i] = clamp(dryL * (1 - mix * 0.45) + wetL * mix * width, -1, 1);
    output[1][i] = clamp(dryR * (1 - mix * 0.45) + wetR * mix * width, -1, 1);
    for (let ch = 2; ch < outChannels; ch++) output[ch][i] = buffer.getChannelData(Math.min(ch, buffer.numberOfChannels - 1))[i];
  }
  return { buffer: makeBufferLike(buffer, output), settings: { mix, delayMs, modulationMs, rateHz, width }, method: 'Modulated short-delay stereo doubling/chorus (local DSP; creates width, not a separately performed human double).' };
}

/** Build an interval harmony layer by pitch-shifting an isolated monophonic vocal. */
export function createVocalHarmony(buffer, { semitones = 3, mix = 0.32 } = {}) {
  const shifted = pitchShiftVocal(buffer, semitones);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, ch) => {
    const dry = buffer.getChannelData(ch), wet = shifted.buffer.getChannelData(ch), out = new Float32Array(buffer.length);
    for (let i = 0; i < out.length; i++) out[i] = clamp(dry[i] * (1 - mix) + wet[i] * mix, -1, 1);
    return out;
  });
  return { buffer: makeBufferLike(buffer, channels), harmonyBuffer: shifted.buffer, semitones, mix, method: 'Fixed-interval vocal harmony layer using local DSP pitch shifting; best for isolated monophonic vocals, not voice synthesis.' };
}
