// Phase 5 Prompt 02: deterministic, local vocal DSP and analysis.
// These are conventional signal-processing tools, not neural inference.
import { analyzeAudioLevels } from './audioTools.js';

function validate(buffer) {
  if (!buffer || !Number.isInteger(buffer.numberOfChannels) || !Number.isInteger(buffer.length) || !buffer.sampleRate) throw new TypeError('A valid AudioBuffer is required.');
}
function clone(buffer) {
  validate(buffer);
  if (typeof globalThis.AudioBuffer === 'function') {
    const out = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: buffer.length, sampleRate: buffer.sampleRate });
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) out.copyToChannel(new Float32Array(buffer.getChannelData(ch)), ch);
    return out;
  }
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, ch) => new Float32Array(buffer.getChannelData(ch)));
  return { numberOfChannels: channels.length, length: buffer.length, sampleRate: buffer.sampleRate, duration: buffer.length / buffer.sampleRate, getChannelData: (ch) => channels[ch] };
}
const db = (x) => 20 * Math.log10(Math.max(x, 1e-8));
const hzToNote = (hz) => { const midi = Math.round(69 + 12 * Math.log2(hz / 440)); const names = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']; return { midi, note: `${names[(midi % 12 + 12) % 12]}${Math.floor(midi / 12) - 1}`, cents: Math.round((69 + 12 * Math.log2(hz / 440) - midi) * 100) }; };

export function removeDcOffset(buffer) {
  validate(buffer); const out = clone(buffer); const offsets = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch), dst = out.getChannelData(ch); let mean = 0;
    for (let i = 0; i < src.length; i++) mean += src[i]; mean /= Math.max(1, src.length); offsets.push(mean);
    for (let i = 0; i < src.length; i++) dst[i] = src[i] - mean;
  }
  return { buffer: out, offsets, method: 'Per-channel DC mean subtraction (local DSP)' };
}

export function vocalEnhancement(buffer, { highPassHz = 85, presenceDb = 2.5, compressorThresholdDb = -18, ratio = 2.5, outputGainDb = 1 } = {}) {
  validate(buffer); const out = clone(buffer); const sr = buffer.sampleRate;
  const hpHz = Math.max(20, Math.min(highPassHz, sr * 0.4)); const alpha = Math.exp(-2 * Math.PI * hpHz / sr);
  const threshold = 10 ** (compressorThresholdDb / 20); const makeup = 10 ** (outputGainDb / 20); const presence = 10 ** (presenceDb / 20);
  const presenceHz = Math.min(3200, sr * 0.35); const lpA = Math.exp(-2 * Math.PI * presenceHz / sr);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch), dst = out.getChannelData(ch); let prevX = 0, prevY = 0, low = 0, env = 0;
    const attack = Math.exp(-1 / (sr * 0.008)), release = Math.exp(-1 / (sr * 0.085));
    for (let i = 0; i < src.length; i++) {
      const x = src[i]; const hp = alpha * (prevY + x - prevX); prevX = x; prevY = hp;
      low = (1 - lpA) * hp + lpA * low; const presenceBand = hp - low;
      const detector = Math.abs(hp); const coeff = detector > env ? attack : release; env = detector + coeff * (env - detector);
      let gain = 1; if (env > threshold) { const compressed = threshold + (env - threshold) / ratio; gain = compressed / Math.max(env, 1e-8); }
      dst[i] = Math.max(-1, Math.min(1, (hp + presenceBand * (presence - 1)) * gain * makeup));
    }
  }
  return { buffer: out, settings: { highPassHz: hpHz, presenceDb, compressorThresholdDb, ratio, outputGainDb }, method: 'High-pass + presence band emphasis + envelope compressor (local DSP; not neural enhancement)', before: analyzeAudioLevels(buffer), after: analyzeAudioLevels(out) };
}

export function deEss(buffer, { thresholdDb = -25, reductionDb = -6, bandHz = 5500 } = {}) {
  validate(buffer); const out = clone(buffer); const sr = buffer.sampleRate; const cutoff = Math.min(Math.max(1500, bandHz), sr * 0.45);
  const a = Math.exp(-2 * Math.PI * cutoff / sr), threshold = 10 ** (thresholdDb / 20), floor = 10 ** (reductionDb / 20);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch), dst = out.getChannelData(ch); let low = 0, env = 0;
    const attack = Math.exp(-1 / (sr * 0.002)), release = Math.exp(-1 / (sr * 0.04));
    for (let i = 0; i < src.length; i++) { low = (1 - a) * src[i] + a * low; const high = src[i] - low; const c = Math.abs(high) > env ? attack : release; env = Math.abs(high) + c * (env - Math.abs(high)); const over = Math.max(0, Math.min(1, (env - threshold) / Math.max(threshold, 1e-8))); const gain = 1 - over * (1 - floor); dst[i] = low + high * gain; }
  }
  return { buffer: out, settings: { thresholdDb, reductionDb, bandHz: cutoff }, method: 'High-band envelope-controlled de-esser (local DSP; listen for lisping/artifacts)' };
}

export function analyzeVocalPitch(buffer, { frameMs = 40, hopMs = 20, minHz = 70, maxHz = 1000 } = {}) {
  validate(buffer); const mono = new Float32Array(buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) { const d = buffer.getChannelData(ch); for (let i = 0; i < d.length; i++) mono[i] += d[i] / buffer.numberOfChannels; }
  const size = Math.max(64, Math.round(buffer.sampleRate * frameMs / 1000)); const hop = Math.max(1, Math.round(buffer.sampleRate * hopMs / 1000));
  const minLag = Math.max(2, Math.floor(buffer.sampleRate / maxHz)), maxLag = Math.min(size - 2, Math.ceil(buffer.sampleRate / minHz)); const frames = [];
  for (let start = 0; start + size <= mono.length; start += hop) {
    let energy = 0; for (let i = 0; i < size; i++) energy += mono[start + i] ** 2; const rms = Math.sqrt(energy / size);
    if (rms < 0.008) { frames.push({ timeSec: start / buffer.sampleRate, voiced: false, rmsDb: db(rms) }); continue; }
    const correlations = [];
    for (let lag = minLag; lag <= maxLag; lag++) { let corr = 0, e1 = 0, e2 = 0; for (let i = 0; i < size - lag; i++) { const x = mono[start + i], y = mono[start + i + lag]; corr += x * y; e1 += x * x; e2 += y * y; } correlations.push(corr / Math.sqrt(Math.max(1e-12, e1 * e2))); }
    let bestLag = -1, best = -1;
    // Prefer the first strong local maximum to avoid octave/subharmonic errors
    // that occur when selecting only the global maximum of periodic signals.
    for (let j = 1; j < correlations.length - 1; j++) {
      const score = correlations[j];
      if (score >= 0.62 && score >= correlations[j - 1] && score >= correlations[j + 1]) { bestLag = minLag + j; best = score; break; }
      if (score > best) { best = score; bestLag = minLag + j; }
    }
    if (bestLag > 0 && best > 0.55) { const hz = buffer.sampleRate / bestLag; frames.push({ timeSec: start / buffer.sampleRate, voiced: true, frequencyHz: hz, confidence: best, ...hzToNote(hz), rmsDb: db(rms) }); }
    else frames.push({ timeSec: start / buffer.sampleRate, voiced: false, confidence: Math.max(0, best), rmsDb: db(rms) });
  }
  const voiced = frames.filter((f) => f.voiced); const counts = new Map(); for (const f of voiced) counts.set(f.note, (counts.get(f.note) || 0) + 1);
  const noteSummary = [...counts].sort((a,b) => b[1]-a[1]).slice(0, 8).map(([note,count]) => ({ note, frames: count }));
  return { frames, voicedFrames: voiced.length, totalFrames: frames.length, noteSummary, method: 'Windowed normalized autocorrelation pitch tracker (local DSP; monophonic estimates, not polyphonic transcription)' };
}

export function analyzeVocalTiming(buffer, { frameMs = 10, thresholdDb = -38, minGapMs = 90 } = {}) {
  validate(buffer); const mono = new Float32Array(buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) { const d = buffer.getChannelData(ch); for (let i = 0; i < d.length; i++) mono[i] += d[i] / buffer.numberOfChannels; }
  const size = Math.max(1, Math.round(buffer.sampleRate * frameMs / 1000)); const threshold = 10 ** (thresholdDb / 20); const activity = [];
  for (let start = 0; start < mono.length; start += size) { const end = Math.min(mono.length, start + size); let e = 0; for (let i = start; i < end; i++) e += mono[i] ** 2; const rms = Math.sqrt(e / Math.max(1, end-start)); activity.push({ startSec: start / buffer.sampleRate, endSec: end / buffer.sampleRate, active: rms >= threshold, rms }); }
  const phrases = []; let run = null; const minGap = Math.max(1, Math.ceil(minGapMs / frameMs));
  for (let i = 0; i <= activity.length; i++) { const f = activity[i]; if (f?.active) { if (!run) run = { startSec: f.startSec, endSec: f.endSec, lastActive: i }; run.endSec = f.endSec; run.lastActive = i; } else if (run && i - run.lastActive >= minGap) { phrases.push({ startSec: run.startSec, endSec: run.endSec, durationSec: run.endSec-run.startSec }); run = null; } }
  if (run) phrases.push({ startSec: run.startSec, endSec: run.endSec, durationSec: run.endSec-run.startSec });
  return { phrases, phraseCount: phrases.length, method: 'Frame-RMS vocal activity segmentation (local DSP; timing suggestions only, no automatic time-stretch)' };
}

export function detectBreaths(buffer, { thresholdDb = -42, minDurationMs = 60, maxDurationMs = 900, frameMs = 10 } = {}) {
  const timing = analyzeVocalTiming(buffer, { frameMs, thresholdDb, minGapMs: minDurationMs });
  const candidates = timing.phrases.filter((p) => p.durationSec * 1000 >= minDurationMs && p.durationSec * 1000 <= maxDurationMs);
  return { candidates, count: candidates.length, method: 'Low-level short-activity candidate detection (breath candidates require listening confirmation; not semantic breath recognition)' };
}
