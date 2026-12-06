// Phase 5 local audio intelligence. These are transparent DSP utilities,
// not neural-network inference. Each operation returns a new AudioBuffer.
function assertBuffer(buffer) {
  if (!buffer || !Number.isInteger(buffer.numberOfChannels) || !Number.isInteger(buffer.length) || !buffer.sampleRate) {
    throw new TypeError('A valid AudioBuffer is required.');
  }
}

function cloneBuffer(buffer) {
  assertBuffer(buffer);
  const Ctor = globalThis.AudioBuffer;
  if (typeof Ctor === 'function') {
    const copy = new Ctor({ numberOfChannels: buffer.numberOfChannels, length: buffer.length, sampleRate: buffer.sampleRate });
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) copy.copyToChannel(new Float32Array(buffer.getChannelData(ch)), ch);
    return copy;
  }
  // Test/runtime fallback; browser production always uses AudioBuffer.
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, ch) => new Float32Array(buffer.getChannelData(ch)));
  return {
    numberOfChannels: buffer.numberOfChannels, length: buffer.length, sampleRate: buffer.sampleRate,
    duration: buffer.length / buffer.sampleRate,
    getChannelData(ch) { return channels[ch]; },
    copyToChannel(data, ch) { channels[ch].set(data); }
  };
}

function frameRms(data, start, end) {
  let sum = 0;
  for (let i = start; i < end; i++) sum += data[i] * data[i];
  return Math.sqrt(sum / Math.max(1, end - start));
}

export function detectSilence(audioBuffer, { thresholdDb = -48, minSilenceSec = 0.25, frameMs = 20 } = {}) {
  assertBuffer(audioBuffer);
  const frameSize = Math.max(1, Math.round(audioBuffer.sampleRate * frameMs / 1000));
  const threshold = 10 ** (thresholdDb / 20);
  const frames = [];
  for (let start = 0; start < audioBuffer.length; start += frameSize) {
    const end = Math.min(audioBuffer.length, start + frameSize);
    let sum = 0;
    for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) sum += frameRms(audioBuffer.getChannelData(ch), start, end) ** 2;
    frames.push({ start, end, silent: Math.sqrt(sum / audioBuffer.numberOfChannels) <= threshold });
  }
  const minFrames = Math.max(1, Math.ceil(minSilenceSec * audioBuffer.sampleRate / frameSize));
  const regions = [];
  let run = null;
  for (let i = 0; i <= frames.length; i++) {
    const f = frames[i];
    if (f?.silent) { if (!run) run = { start: f.start, end: f.end, count: 0 }; run.end = f.end; run.count++; }
    else if (run) { if (run.count >= minFrames) regions.push({ startSec: run.start / audioBuffer.sampleRate, endSec: run.end / audioBuffer.sampleRate, durationSec: (run.end - run.start) / audioBuffer.sampleRate }); run = null; }
  }
  return { regions, thresholdDb, method: 'Frame-RMS silence detection (local DSP)' };
}

// A conservative adaptive downward expander. It attenuates low-level material
// without hard-zeroing it; this is not a trained spectral denoiser.
export function adaptiveNoiseGate(audioBuffer, { thresholdDb = -52, reductionDb = -18, attackMs = 8, releaseMs = 90 } = {}) {
  assertBuffer(audioBuffer);
  const out = cloneBuffer(audioBuffer);
  const threshold = 10 ** (thresholdDb / 20);
  const floorGain = 10 ** (reductionDb / 20);
  const attack = Math.exp(-1 / Math.max(1, audioBuffer.sampleRate * attackMs / 1000));
  const release = Math.exp(-1 / Math.max(1, audioBuffer.sampleRate * releaseMs / 1000));
  const detectorWindow = Math.max(1, Math.round(audioBuffer.sampleRate * 0.008));
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const src = audioBuffer.getChannelData(ch), dst = out.getChannelData(ch);
    let gain = 1;
    for (let start = 0; start < src.length; start += detectorWindow) {
      const end = Math.min(src.length, start + detectorWindow);
      const rms = frameRms(src, start, end);
      const target = rms < threshold ? floorGain : 1;
      const coeff = target < gain ? release : attack;
      for (let i = start; i < end; i++) { gain = target + coeff * (gain - target); dst[i] = src[i] * gain; }
    }
  }
  return { buffer: out, method: 'Adaptive RMS downward expander (local DSP; not neural noise removal)', settings: { thresholdDb, reductionDb, attackMs, releaseMs } };
}

// Repairs isolated one-sample impulses using a local median when the sample
// strongly disagrees with both neighbors. Sustained transients are preserved.
export function repairClicks(audioBuffer, { sensitivity = 0.72, maxRepairs = 100000 } = {}) {
  assertBuffer(audioBuffer);
  const out = cloneBuffer(audioBuffer);
  let repaired = 0;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const src = audioBuffer.getChannelData(ch), dst = out.getChannelData(ch);
    for (let i = 1; i < src.length - 1 && repaired < maxRepairs; i++) {
      const a = src[i - 1], b = src[i], c = src[i + 1];
      const neighbor = (a + c) / 2;
      const local = Math.max(0.015, Math.abs(a), Math.abs(c));
      if (Math.abs(b - neighbor) > local * (1 + sensitivity * 8) && Math.abs(a - c) < local * 0.35) {
        dst[i] = neighbor; repaired++;
      }
    }
  }
  return { buffer: out, repairedSamples: repaired, method: 'Isolated impulse detection + neighbor interpolation (local DSP)' };
}

export function analyzeAudioLevels(audioBuffer) {
  assertBuffer(audioBuffer);
  let peak = 0, sumSq = 0, count = 0, clipped = 0, dcSum = 0;
  const channelPeaks = [];
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch); let cp = 0;
    for (let i = 0; i < data.length; i++) {
      const x = data[i]; const a = Math.abs(x);
      peak = Math.max(peak, a); cp = Math.max(cp, a); sumSq += x * x; dcSum += x;
      if (a >= 0.999) clipped++;
      count++;
    }
    channelPeaks.push(cp);
  }
  const rms = Math.sqrt(sumSq / Math.max(1, count));
  const toDb = (x) => x > 0 ? 20 * Math.log10(x) : -120;
  return { peak, rms, peakDb: toDb(peak), rmsDb: toDb(rms), clippedSamples: clipped, clippedPercent: count ? clipped / count * 100 : 0, dcOffset: dcSum / Math.max(1, count), channelPeaks, durationSec: audioBuffer.length / audioBuffer.sampleRate, sampleRate: audioBuffer.sampleRate, channels: audioBuffer.numberOfChannels };
}

export function suggestMixImprovements(audioBuffer) {
  const m = analyzeAudioLevels(audioBuffer);
  const suggestions = [];
  if (m.clippedSamples) suggestions.push({ id: 'clipping', severity: 'high', title: 'Clipping detected', detail: `${m.clippedSamples} samples reach the digital ceiling. Reduce clip/track gain before adding compression.`, action: { type: 'gain', value: Math.max(-6, -1 - m.peakDb) } });
  if (m.peakDb > -1) suggestions.push({ id: 'peak', severity: 'medium', title: 'Low headroom', detail: `Peak is ${m.peakDb.toFixed(1)} dBFS. Leave roughly 1–3 dB of peak headroom.`, action: { type: 'gain', value: -1.5 - m.peakDb } });
  if (m.rmsDb < -30 && m.peakDb < -6) suggestions.push({ id: 'level', severity: 'medium', title: 'Low average level', detail: 'Average level is quiet relative to the peak. Check recording gain and compression rather than normalizing blindly.' });
  if (m.dcOffset > 0.01 || m.dcOffset < -0.01) suggestions.push({ id: 'dc', severity: 'medium', title: 'DC offset detected', detail: `Measured mean offset: ${m.dcOffset.toFixed(4)}. Apply a high-pass/DC-block filter before mastering.` });
  if (!suggestions.length) suggestions.push({ id: 'healthy', severity: 'info', title: 'No obvious level issues', detail: 'Peak, average level and DC offset look reasonable. Listen in context before changing EQ or compression.' });
  return { metrics: m, suggestions, method: 'Measured peak/RMS/clipping/DC analysis with rule-based recommendations (not ML)' };
}
