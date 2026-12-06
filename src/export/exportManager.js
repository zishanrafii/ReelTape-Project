import { audioBufferToWavBlob } from './wav.js';
import { audioBufferToMp3Blob } from './mp3.js';
import { prepareAudioBuffer, validateAudioExportOptions } from './audioProcessing.js';

function pickMime(prefix) {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = prefix === 'audio/mp4' ? ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4'] : [`${prefix};codecs=opus`, prefix];
  return candidates.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || null;
}
export const EXPORT_FORMATS = [
  { id: 'wav', label: 'WAV (PCM)', available: true, lossless: true },
  { id: 'mp3', label: 'MP3', available: true, lossless: false },
  { id: 'flac', label: 'FLAC', available: false, roadmap: true, lossless: true },
  { id: 'ogg', label: 'OGG (Opus)', available: () => !!pickMime('audio/ogg'), lossless: false },
  { id: 'webm', label: 'WEBM (Opus)', available: () => !!pickMime('audio/webm'), lossless: false },
  { id: 'aac', label: 'AAC (native)', available: () => !!pickMime('audio/mp4'), lossless: false }
];

export async function exportMixdown(audioBuffer, formatId, ctx, options = {}) {
  const settings = validateAudioExportOptions(options, audioBuffer);
  const prepared = prepareAudioBuffer(audioBuffer, ctx, settings);
  if (formatId === 'wav') return audioBufferToWavBlob(prepared, { bitDepth: settings.bitDepth });
  if (formatId === 'mp3') {
    if (![8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000].includes(settings.sampleRate)) throw new RangeError('MP3 encoding supports sample rates up to 48 kHz. Choose 44.1 or 48 kHz for standard delivery.');
    if (prepared.numberOfChannels > 2) throw new RangeError('MP3 supports mono or stereo only. Choose Mono or Stereo channel output.');
    const kbps = Number(options.mp3Kbps ?? 192);
    if (![128, 160, 192, 224, 256, 320].includes(kbps)) throw new RangeError('Choose an MP3 bitrate between 128 and 320 kbps.');
    return audioBufferToMp3Blob(prepared, kbps);
  }
  if (formatId === 'ogg' || formatId === 'webm' || formatId === 'aac') {
    const prefix = formatId === 'ogg' ? 'audio/ogg' : formatId === 'webm' ? 'audio/webm' : 'audio/mp4';
    return recordBufferViaMediaRecorder(prepared, prefix, ctx);
  }
  if (formatId === 'flac') throw new Error('FLAC encoding is not bundled yet. Choose WAV for lossless PCM export.');
  throw new Error(`Unsupported export format: ${formatId}`);
}

export function recordBufferViaMediaRecorder(audioBuffer, mimePrefix, ctx) {
  return new Promise((resolve, reject) => {
    const mime = pickMime(mimePrefix);
    if (!mime) return reject(new Error(`No ${mimePrefix} encoder available in this browser.`));
    if (!ctx?.createMediaStreamDestination || typeof MediaRecorder === 'undefined') return reject(new Error('MediaRecorder audio export is unavailable in this browser.'));
    const dest = ctx.createMediaStreamDestination();
    const source = ctx.createBufferSource(); source.buffer = audioBuffer; source.connect(dest);
    let recorder;
    try { recorder = new MediaRecorder(dest.stream, { mimeType: mime }); } catch (error) { source.disconnect?.(); reject(error); return; }
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data?.size > 0) chunks.push(e.data); };
    recorder.onerror = (event) => reject(event.error || new Error('Audio encoding failed.'));
    recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
    recorder.start(); source.start();
    source.onended = () => { if (recorder.state !== 'inactive') recorder.stop(); };
  });
}
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob); const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
