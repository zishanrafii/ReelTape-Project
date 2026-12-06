import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioBufferToWavBlob } from '../src/export/wav.js';
import { prepareAudioBuffer, validateAudioExportOptions } from '../src/export/audioProcessing.js';
import { exportMixdown, EXPORT_FORMATS } from '../src/export/exportManager.js';

function buffer(channels, sampleRate = 44100) {
  const data = channels.map((values) => Float32Array.from(values));
  return { numberOfChannels: data.length, sampleRate, length: data[0].length, duration: data[0].length / sampleRate, getChannelData: (i) => data[i] };
}
const wavInfo = async (blob) => { const b = await blob.arrayBuffer(); const v = new DataView(b); return { channels: v.getUint16(22, true), rate: v.getUint32(24, true), bits: v.getUint16(34, true), dataSize: v.getUint32(40, true), bytes: b.byteLength }; };

test('WAV encoder writes valid 16, 24 and 32-bit PCM headers and payload sizes', async () => {
  const input = buffer([[0, 0.5, -1], [0, -0.5, 1]], 48000);
  for (const bits of [16, 24, 32]) {
    const blob = audioBufferToWavBlob(input, { bitDepth: bits });
    const info = await wavInfo(blob);
    assert.equal(info.channels, 2); assert.equal(info.rate, 48000); assert.equal(info.bits, bits);
    assert.equal(info.dataSize, 3 * 2 * (bits / 8)); assert.equal(info.bytes, 44 + info.dataSize);
    assert.equal(blob.type, 'audio/wav');
  }
});

test('audio preparation resamples, converts stereo to mono and preserves sample count', () => {
  const input = buffer([[1, 0, -1, 0], [-1, 0, 1, 0]], 44100);
  const out = prepareAudioBuffer(input, null, { sampleRate: 22050, channels: 'mono' });
  assert.equal(out.sampleRate, 22050); assert.equal(out.numberOfChannels, 1); assert.equal(out.length, 2);
  assert.ok(Math.abs(out.getChannelData(0)[0]) < 1e-6);
});

test('mono input expands to stereo and source channel mode retains multichannel input', () => {
  const mono = prepareAudioBuffer(buffer([[0.25, -0.25]]), null, { sampleRate: 44100, channels: 'stereo' });
  assert.equal(mono.numberOfChannels, 2); assert.deepEqual([...mono.getChannelData(0)], [...mono.getChannelData(1)]);
  const multi = prepareAudioBuffer(buffer([[0], [0], [0]], 48000), null, { sampleRate: 48000, channels: 'source' });
  assert.equal(multi.numberOfChannels, 3);
});

test('RMS target applies gain and peak ceiling clamps output samples', () => {
  const out = prepareAudioBuffer(buffer([[0.1, -0.1, 0.1, -0.1]]), null, { sampleRate: 44100, channels: 'mono', targetRmsDb: -6, peakCeilingDb: -12 });
  const peak = Math.max(...Array.from(out.getChannelData(0), Math.abs));
  assert.ok(peak <= Math.pow(10, -12 / 20) + 1e-6);
  assert.ok(peak > 0.2);
});

test('invalid export sample rate, bit depth, channel and loudness values are rejected', () => {
  assert.throws(() => validateAudioExportOptions({ sampleRate: 12345 }));
  assert.throws(() => validateAudioExportOptions({ bitDepth: 12 }));
  assert.throws(() => validateAudioExportOptions({ channels: '5.1' }));
  assert.throws(() => validateAudioExportOptions({ targetRmsDb: -99 }));
  assert.throws(() => validateAudioExportOptions({ peakCeilingDb: 2 }));
});

test('mixdown WAV export honors sample rate, channel count and selected PCM bit depth', async () => {
  const blob = await exportMixdown(buffer([[0, 0.5, -0.5], [0, -0.5, 0.5]], 44100), 'wav', null, { sampleRate: 48000, channels: 'mono', bitDepth: 24 });
  const info = await wavInfo(blob);
  assert.equal(info.rate, 48000); assert.equal(info.channels, 1); assert.equal(info.bits, 24);
});

test('MP3 export produces an MPEG audio payload and rejects unsupported rate/bitrate choices', async () => {
  const samples = Float32Array.from({ length: 5000 }, (_, i) => Math.sin(2 * Math.PI * 440 * i / 44100) * 0.2);
  const input = buffer([samples], 44100);
  const mp3 = await exportMixdown(input, 'mp3', null, { sampleRate: 44100, channels: 'mono', mp3Kbps: 192 });
  assert.equal(mp3.type, 'audio/mpeg'); assert.ok(mp3.size > 1000);
  await assert.rejects(() => exportMixdown(input, 'mp3', null, { sampleRate: 96000, channels: 'mono', mp3Kbps: 192 }), /supports sample rates up to 48 kHz/);
  await assert.rejects(() => exportMixdown(input, 'mp3', null, { sampleRate: 44100, channels: 'mono', mp3Kbps: 96 }), /bitrate between 128 and 320/);
});

test('FLAC is explicitly unavailable and never relabeled as another format', async () => {
  assert.equal(EXPORT_FORMATS.find((f) => f.id === 'flac').available, false);
  assert.ok(EXPORT_FORMATS.some((f) => f.id === 'webm'), 'existing WEBM/Opus mixdown option is preserved');
  await assert.rejects(() => exportMixdown(buffer([[0]]), 'flac', null), /FLAC encoding is not bundled/);
});
