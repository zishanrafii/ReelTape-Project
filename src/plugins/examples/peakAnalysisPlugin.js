export const peakAnalysisPlugin = {
  id: 'peak-analysis-plugin', type: 'analysis', name: 'Peak & RMS Inspector', version: '1.0.0',
  author: 'ReelTape examples', category: 'Analysis', builtin: true,
  description: 'Measures sample peak and RMS for each channel of an AudioBuffer.',
  input: 'AudioBuffer', output: '{ channels: [{ peak, rms }] }',
  run(buffer) {
    if (!buffer || typeof buffer.getChannelData !== 'function') throw new TypeError('Peak & RMS Inspector requires an AudioBuffer');
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => {
      const data = buffer.getChannelData(channel);
      let peak = 0; let sumSquares = 0;
      for (let i = 0; i < data.length; i += 1) { const value = data[i]; peak = Math.max(peak, Math.abs(value)); sumSquares += value * value; }
      return { peak, rms: data.length ? Math.sqrt(sumSquares / data.length) : 0 };
    });
    return { channels, method: 'Per-channel sample peak and RMS scan' };
  }
};
