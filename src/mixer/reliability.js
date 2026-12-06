// Phase 6 Prompt 05: deterministic diagnostics shared by the mixer and tests.
// These helpers report measurements; they never alter source audio or project data.

export function analyzeBufferClipping(buffer, threshold = 0.999) {
  if (!buffer || !Number.isInteger(buffer.numberOfChannels) || !Number.isInteger(buffer.length) || typeof buffer.getChannelData !== 'function' || buffer.length < 1) {
    throw new TypeError('A non-empty AudioBuffer is required');
  }
  const limit = Math.min(1, Math.max(0.5, Number(threshold) || 0.999));
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch));
  let peak = 0, clippedSamples = 0, clippedFrames = 0;
  const channelPeaks = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = channels[ch];
    let channelPeak = 0;
    for (let i = 0; i < data.length; i++) {
      const value = Math.abs(data[i]);
      if (value > channelPeak) channelPeak = value;
      if (value >= limit) clippedSamples++;
    }
    channelPeaks.push(channelPeak);
    peak = Math.max(peak, channelPeak);
  }
  // Count frames with at least one clipped channel (not per-channel samples).
  for (let i = 0; i < buffer.length; i++) {
    let hit = false;
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) if (Math.abs(channels[ch][i]) >= limit) { hit = true; break; }
    if (hit) clippedFrames++;
  }
  return { clipping: clippedSamples > 0, threshold: limit, peak, peakDb: peak > 0 ? 20 * Math.log10(peak) : -Infinity, clippedSamples, clippedFrames, channelPeaks };
}

export function getAudioLatencyInfo(context) {
  if (!context) throw new TypeError('An AudioContext is required');
  const sampleRate = Number(context.sampleRate) || 0;
  const baseLatency = Number.isFinite(context.baseLatency) ? Math.max(0, context.baseLatency) : null;
  const outputLatency = Number.isFinite(context.outputLatency) ? Math.max(0, context.outputLatency) : null;
  const known = [baseLatency, outputLatency].filter((v) => v !== null);
  return {
    sampleRate,
    baseLatency,
    outputLatency,
    estimatedOutputLatency: known.length ? known.reduce((sum, value) => sum + value, 0) : null,
    latencyMs: known.length ? known.reduce((sum, value) => sum + value, 0) * 1000 : null,
    state: context.state || 'unknown',
    supported: known.length > 0
  };
}

export function estimateSessionLoad({ tracks = [], buses = [] } = {}) {
  const validTracks = Array.isArray(tracks) ? tracks : [];
  const validBuses = Array.isArray(buses) ? buses : [];
  const activeTracks = validTracks.filter((track) => track?.buffer && !track.muted).length;
  const activeBuses = validBuses.filter((bus) => !bus?.muted).length;
  const inserts = [...validTracks, ...validBuses].reduce((sum, item) => sum + (Array.isArray(item?.inserts) ? item.inserts.filter((fx) => fx && !fx.bypassed).length : 0), 0);
  const durationSeconds = validTracks.reduce((max, track) => Math.max(max, (Number(track?.offsetSec) || 0) + (Number(track?.duration) || 0)), 0);
  const estimatedGraphNodes = activeTracks * 7 + activeBuses * 5 + inserts * 6 + 2;
  const level = activeTracks > 64 || inserts > 160 || estimatedGraphNodes > 1400 ? 'high' : activeTracks > 32 || inserts > 80 || estimatedGraphNodes > 700 ? 'moderate' : 'normal';
  return { trackCount: validTracks.length, activeTracks, busCount: validBuses.length, activeBuses, activeInsertCount: inserts, durationSeconds, estimatedGraphNodes, level };
}

export function compareAudioBuffers(a, b, tolerance = 1e-6) {
  if (!a || !b || a.length !== b.length || a.numberOfChannels !== b.numberOfChannels || a.sampleRate !== b.sampleRate) {
    return { consistent: false, reason: 'format-mismatch', maxAbsDifference: Infinity, differingSamples: null };
  }
  const allowed = Math.max(0, Number(tolerance) || 0);
  let maxAbsDifference = 0, differingSamples = 0;
  for (let ch = 0; ch < a.numberOfChannels; ch++) {
    const left = a.getChannelData(ch), right = b.getChannelData(ch);
    for (let i = 0; i < a.length; i++) {
      const difference = Math.abs(left[i] - right[i]);
      if (difference > maxAbsDifference) maxAbsDifference = difference;
      if (difference > allowed) differingSamples++;
    }
  }
  return { consistent: differingSamples === 0, reason: null, maxAbsDifference, differingSamples, tolerance: allowed };
}
