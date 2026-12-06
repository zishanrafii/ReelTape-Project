// Genuine PCM RIFF/WAVE encoder (16/24/32-bit integer PCM).
export function audioBufferToWavBlob(audioBuffer, options = {}) {
  const numChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const numFrames = audioBuffer.length;
  const bitDepth = Number(options.bitDepth ?? 16);
  if (![16, 24, 32].includes(bitDepth)) throw new RangeError('WAV bit depth must be 16, 24 or 32-bit PCM.');
  if (!Number.isInteger(numChannels) || numChannels < 1 || numChannels > 8 || !Number.isInteger(sampleRate) || sampleRate <= 0) throw new TypeError('Invalid audio buffer format.');
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  if (dataSize > 0xFFFFFFFF - 36) throw new RangeError('WAV export exceeds the 4 GB RIFF file limit.');
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeString(view, 0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true); view.setUint16(32, blockAlign, true); view.setUint16(34, bitDepth, true);
  writeString(view, 36, 'data'); view.setUint32(40, dataSize, true);
  const channelData = Array.from({ length: numChannels }, (_, ch) => audioBuffer.getChannelData(ch));
  let offset = 44;
  for (let i = 0; i < numFrames; i++) for (let ch = 0; ch < numChannels; ch++) {
    const sample = Math.max(-1, Math.min(1, channelData[ch][i]));
    if (bitDepth === 16) { view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true); offset += 2; }
    else if (bitDepth === 24) {
      const value = Math.round(sample < 0 ? sample * 0x800000 : sample * 0x7fffff);
      view.setUint8(offset, value & 255); view.setUint8(offset + 1, (value >> 8) & 255); view.setUint8(offset + 2, (value >> 16) & 255); offset += 3;
    } else { view.setInt32(offset, Math.round(sample < 0 ? sample * 0x80000000 : sample * 0x7fffffff), true); offset += 4; }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
function writeString(view, offset, str) { for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i)); }
