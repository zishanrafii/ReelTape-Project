import { audioBufferToWavBlob } from './wav.js';
import { audioBufferToMp3Blob } from './mp3.js';

// Format support matrix. WAV is always real (hand-rolled encoder above).
// OGG/WEBM/AAC go through MediaRecorder re-encoding the mixdown in real
// time (so they take ~as long as the song) — a genuine native encode,
// never a relabeled file.
//
// MP3 is real too, via the vendored lamejs encoder (src/vendor/lamejs.js,
// src/export/mp3.js) — a genuine LAME-derived encode, not a relabeled WAV.
//
// FLAC remains NOT implemented, on purpose: no browser exposes a FLAC
// encoder natively, and there's no equivalent small, verified pure-JS FLAC
// encoder vendored into this project (unlike MP3, where lamejs was
// supplied). Wiring one in later follows the exact same pattern as mp3.js.
// See README "Adding FLAC export" for details.
//
// AAC is different again: some browsers (Safari in particular) ship a
// genuine native AAC encoder reachable through MediaRecorder's 'audio/mp4'
// mime type. We feature-detect that at runtime and only enable the AAC
// button where it's actually real — never fall back to relabeling
// something else.
export const EXPORT_FORMATS = [
  { id: 'wav', label: 'WAV', available: true },
  { id: 'ogg', label: 'OGG (Opus)', available: () => !!pickMime('audio/ogg') },
  { id: 'webm', label: 'WEBM (Opus)', available: () => !!pickMime('audio/webm') },
  { id: 'aac', label: 'AAC (native)', available: () => !!pickMime('audio/mp4') },
  { id: 'mp3', label: 'MP3', available: true },
  { id: 'flac', label: 'FLAC', available: false, roadmap: true }
];

function pickMime(prefix) {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = prefix === 'audio/mp4'
    ? ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4']
    : [`${prefix};codecs=opus`, prefix];
  return candidates.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || null;
}

export async function exportMixdown(audioBuffer, formatId, ctx, options = {}) {
  if (formatId === 'wav') {
    return audioBufferToWavBlob(audioBuffer);
  }
  if (formatId === 'mp3') {
    return audioBufferToMp3Blob(audioBuffer, options.mp3Kbps || 128);
  }
  if (formatId === 'ogg' || formatId === 'webm' || formatId === 'aac') {
    const prefix = formatId === 'ogg' ? 'audio/ogg' : formatId === 'webm' ? 'audio/webm' : 'audio/mp4';
    return recordBufferViaMediaRecorder(audioBuffer, prefix, ctx);
  }
  throw new Error(`${formatId.toUpperCase()} export isn't available in-browser yet — see README "Adding FLAC export".`);
}

// Plays the rendered AudioBuffer through a MediaStreamDestination in
// real time and captures it with MediaRecorder — a genuine encode, not a
// relabeled file, but it does take as long as the audio's duration.
export function recordBufferViaMediaRecorder(audioBuffer, mimePrefix, ctx) {
  return new Promise((resolve, reject) => {
    const mime = pickMime(mimePrefix);
    if (!mime) return reject(new Error(`No ${mimePrefix} encoder available in this browser.`));

    const dest = ctx.createMediaStreamDestination();
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(dest);

    const recorder = new MediaRecorder(dest.stream, { mimeType: mime });
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
    recorder.onerror = reject;

    recorder.start();
    source.start();
    source.onended = () => setTimeout(() => recorder.stop(), 150);
  });
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
