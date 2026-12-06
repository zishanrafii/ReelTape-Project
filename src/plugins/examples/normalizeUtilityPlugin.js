export const normalizeUtilityPlugin = {
  id: 'peak-normalize-utility', type: 'utility', name: 'Peak Normalize Utility', version: '1.0.0',
  author: 'ReelTape examples', category: 'Audio Utility', builtin: true,
  description: 'Creates a normalized copy of an AudioBuffer without modifying the source.',
  run(buffer, { targetPeak = 0.95 } = {}) {
    if (!buffer || typeof buffer.getChannelData !== 'function' || typeof AudioBuffer === 'undefined') throw new TypeError('Peak Normalize requires an AudioBuffer in a browser runtime');
    const peakTarget = Math.max(0.01, Math.min(1, Number(targetPeak) || 0.95));
    let peak = 0;
    for (let c = 0; c < buffer.numberOfChannels; c += 1) for (const sample of buffer.getChannelData(c)) peak = Math.max(peak, Math.abs(sample));
    const gain = peak > 0 ? peakTarget / peak : 1;
    const output = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: buffer.length, sampleRate: buffer.sampleRate });
    for (let c = 0; c < buffer.numberOfChannels; c += 1) {
      const source = buffer.getChannelData(c); const target = output.getChannelData(c);
      for (let i = 0; i < source.length; i += 1) target[i] = source[i] * gain;
    }
    return { buffer: output, gain, sourcePeak: peak, targetPeak: peakTarget };
  }
};
