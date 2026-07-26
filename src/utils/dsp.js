// Small shared DSP helpers used across audio/, export/, and ui/.

export function makeImpulseResponse(ctx, duration = 2.5, decay = 2.5) {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * duration);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
}

// Linear fade helper — writes an in-place fade into a Float32Array channel.
export function applyFade(channelData, sampleRate, fadeInSec, fadeOutSec) {
  const len = channelData.length;
  const inSamples = Math.floor(fadeInSec * sampleRate);
  const outSamples = Math.floor(fadeOutSec * sampleRate);
  for (let i = 0; i < inSamples && i < len; i++) {
    channelData[i] *= i / inSamples;
  }
  for (let i = 0; i < outSamples && i < len; i++) {
    const idx = len - 1 - i;
    channelData[idx] *= i / outSamples;
  }
}

// Simple RMS-based silence detector, used by "Remove Silence".
// Returns an array of {start, end} regions (in samples) considered silent.
export function detectSilence(channelData, sampleRate, thresholdDb = -45, minSilenceSec = 0.35) {
  const threshold = Math.pow(10, thresholdDb / 20);
  const windowSize = Math.floor(sampleRate * 0.02); // 20ms windows
  const minSilenceSamples = Math.floor(minSilenceSec * sampleRate);
  const regions = [];
  let silenceStart = null;

  for (let i = 0; i < channelData.length; i += windowSize) {
    let sumSquares = 0;
    const end = Math.min(i + windowSize, channelData.length);
    for (let j = i; j < end; j++) sumSquares += channelData[j] * channelData[j];
    const rms = Math.sqrt(sumSquares / (end - i));

    if (rms < threshold) {
      if (silenceStart === null) silenceStart = i;
    } else if (silenceStart !== null) {
      if (i - silenceStart >= minSilenceSamples) regions.push({ start: silenceStart, end: i });
      silenceStart = null;
    }
  }
  if (silenceStart !== null && channelData.length - silenceStart >= minSilenceSamples) {
    regions.push({ start: silenceStart, end: channelData.length });
  }
  return regions;
}

// Peak-normalize an AudioBuffer in place to a target peak (0-1).
export function normalizeBuffer(audioBuffer, targetPeak = 0.98) {
  let peak = 0;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
  }
  if (peak === 0) return audioBuffer;
  const gain = targetPeak / peak;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) data[i] *= gain;
  }
  return audioBuffer;
}

// Very rough BPM estimator via autocorrelation of an energy envelope.
// Good enough for a "suggested tempo", not a certified detector — flagged
// as such in the UI.
export function estimateBpm(audioBuffer) {
  const data = audioBuffer.getChannelData(0);
  const sampleRate = audioBuffer.sampleRate;
  const hop = Math.floor(sampleRate * 0.01); // 10ms envelope resolution
  const envLen = Math.floor(data.length / hop);
  const envelope = new Float32Array(envLen);
  for (let i = 0; i < envLen; i++) {
    let sum = 0;
    const start = i * hop;
    const end = Math.min(start + hop, data.length);
    for (let j = start; j < end; j++) sum += Math.abs(data[j]);
    envelope[i] = sum / (end - start);
  }
  const minBpm = 60, maxBpm = 180;
  const envRate = sampleRate / hop;
  let bestBpm = 120, bestScore = -Infinity;
  for (let bpm = minBpm; bpm <= maxBpm; bpm++) {
    const lag = Math.round((60 / bpm) * envRate);
    if (lag >= envLen) continue;
    let score = 0;
    for (let i = 0; i + lag < envLen; i++) score += envelope[i] * envelope[i + lag];
    if (score > bestScore) { bestScore = score; bestBpm = bpm; }
  }
  return bestBpm;
}
