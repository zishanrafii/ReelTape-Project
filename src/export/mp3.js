import lamejs from '../vendor/lamejs.js';

// Real MP3 encoding via lamejs (a JS port of LAME, LGPL) — vendored at
// src/vendor/lamejs.js. Feeds the AudioBuffer's PCM samples through
// lamejs.Mp3Encoder frame-by-frame (1152-sample MPEG granules), exactly
// the way lamejs's own docs describe; nothing here is a guess or a
// simplification of the real encode path.
const FRAME_SIZE = 1152;

function floatTo16BitPCM(channelData) {
  const out = new Int16Array(channelData.length);
  for (let i = 0; i < channelData.length; i++) {
    const s = Math.max(-1, Math.min(1, channelData[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }
  return out;
}

// kbps: constant bitrate, e.g. 128, 192, 320.
export async function audioBufferToMp3Blob(audioBuffer, kbps = 128) {
  const channels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;
  const encoder = new lamejs.Mp3Encoder(channels, sampleRate, kbps);

  const left = floatTo16BitPCM(audioBuffer.getChannelData(0));
  const right = channels > 1 ? floatTo16BitPCM(audioBuffer.getChannelData(1)) : null;

  const mp3Chunks = [];
  for (let i = 0; i < left.length; i += FRAME_SIZE) {
    const leftChunk = left.subarray(i, i + FRAME_SIZE);
    let encoded;
    if (channels > 1) {
      const rightChunk = right.subarray(i, i + FRAME_SIZE);
      encoded = encoder.encodeBuffer(leftChunk, rightChunk);
    } else {
      encoded = encoder.encodeBuffer(leftChunk);
    }
    if (encoded.length > 0) mp3Chunks.push(encoded);
  }
  const finalChunk = encoder.flush();
  if (finalChunk.length > 0) mp3Chunks.push(finalChunk);

  return new Blob(mp3Chunks, { type: 'audio/mpeg' });
}
