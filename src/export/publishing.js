// Publishing Studio helpers: presets, release checks and durable export history.
export const PUBLISH_PRESETS = Object.freeze({
  custom: { label: 'Custom', format: 'wav', sampleRate: 44100, bitDepth: 24, mp3Kbps: 320, channels: 'stereo', targetRmsDb: '', peakCeilingDb: '-1' },
  streaming: { label: 'Streaming master (RMS guide)', format: 'wav', sampleRate: 44100, bitDepth: 24, mp3Kbps: 320, channels: 'stereo', targetRmsDb: '-14', peakCeilingDb: '-1' },
  podcast: { label: 'Podcast', format: 'mp3', sampleRate: 44100, bitDepth: 16, mp3Kbps: 192, channels: 'stereo', targetRmsDb: '-16', peakCeilingDb: '-1.5' },
  social: { label: 'Social video audio', format: 'wav', sampleRate: 48000, bitDepth: 24, mp3Kbps: 320, channels: 'stereo', targetRmsDb: '-14', peakCeilingDb: '-1' },
  archive: { label: 'Lossless archive', format: 'wav', sampleRate: 48000, bitDepth: 32, mp3Kbps: 320, channels: 'source', targetRmsDb: '', peakCeilingDb: '' }
});
export const PUBLISH_HISTORY_KEY = 'reeltape-publishing-history-v1';
export const PUBLISH_HISTORY_LIMIT = 30;

export function getPublishPreset(id) {
  const preset = PUBLISH_PRESETS[id];
  if (!preset) throw new RangeError(`Unknown publishing preset: ${id}`);
  return { ...preset };
}

export function analyzeExportBuffer(buffer) {
  if (!buffer || !Number.isInteger(buffer.numberOfChannels) || buffer.numberOfChannels < 1 || !Number.isInteger(buffer.length) || !Number.isFinite(buffer.sampleRate) || buffer.sampleRate <= 0) throw new TypeError('A valid audio buffer is required for the release check.');
  let sumSquares = 0, count = 0, peak = 0, clipped = 0, nonSilent = 0;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) {
      const value = Number(samples[i]) || 0;
      const abs = Math.abs(value);
      peak = Math.max(peak, abs);
      if (abs >= 0.999) clipped++;
      if (abs > 1e-5) nonSilent++;
      sumSquares += value * value; count++;
    }
  }
  const rms = Math.sqrt(sumSquares / Math.max(1, count));
  const peakDbfs = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
  const rmsDbfs = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
  const duration = buffer.length / buffer.sampleRate;
  const checks = [
    { id: 'duration', status: duration > 0 ? 'pass' : 'fail', message: duration > 0 ? `Duration ${duration.toFixed(2)} seconds` : 'Audio is empty' },
    { id: 'silence', status: nonSilent ? 'pass' : 'warn', message: nonSilent ? 'Audio contains signal' : 'Audio is silent' },
    { id: 'clipping', status: clipped ? 'warn' : 'pass', message: clipped ? `${clipped} sample(s) at or above -0.01 dBFS` : 'No full-scale clipped samples detected' },
    { id: 'peak', status: peakDbfs > -1 ? 'warn' : 'pass', message: Number.isFinite(peakDbfs) ? `Sample peak ${peakDbfs.toFixed(2)} dBFS` : 'No measurable peak' },
    { id: 'channels', status: buffer.numberOfChannels <= 2 ? 'pass' : 'warn', message: `${buffer.numberOfChannels} channel(s)` }
  ];
  return { duration, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels, peak, peakDbfs, rmsDbfs, clippedSamples: clipped, checks, passed: checks.every((x) => x.status !== 'fail'), warnings: checks.filter((x) => x.status === 'warn').length };
}

export function loadPublishHistory(storage) {
  try {
    const target = storage ?? globalThis.localStorage;
    const parsed = JSON.parse(target?.getItem(PUBLISH_HISTORY_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === 'string').slice(0, PUBLISH_HISTORY_LIMIT) : [];
  } catch { return []; }
}
export function savePublishHistory(items, storage) {
  const safe = Array.isArray(items) ? items.slice(0, PUBLISH_HISTORY_LIMIT) : [];
  try { const target = storage ?? globalThis.localStorage; target?.setItem(PUBLISH_HISTORY_KEY, JSON.stringify(safe)); return true; } catch { return false; }
}
export function appendPublishHistory(items, entry) {
  if (!entry || typeof entry.id !== 'string' || !entry.id) throw new TypeError('A history entry needs an id.');
  return [{ ...entry }, ...(Array.isArray(items) ? items.filter((item) => item.id !== entry.id) : [])].slice(0, PUBLISH_HISTORY_LIMIT);
}
