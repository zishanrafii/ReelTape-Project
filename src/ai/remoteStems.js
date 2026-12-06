import { audioBufferToWavBlob } from '../export/wav.js';

const STEM_NAMES = ['vocals', 'drums', 'bass', 'piano', 'guitar', 'other'];

export async function getAiProviderStatus(fetchImpl = fetch) {
  const response = await fetchImpl('/api/ai/status', { cache: 'no-store' });
  if (!response.ok) throw new Error(`AI provider status unavailable (${response.status}).`);
  return response.json();
}

function findEndOfCentralDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) return i;
  }
  throw new Error('Provider returned an invalid ZIP archive.');
}

async function extractZipEntries(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const eocd = findEndOfCentralDirectory(bytes);
  const count = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('Invalid ZIP directory entry.');
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = new TextDecoder().decode(bytes.slice(cursor + 46, cursor + 46 + nameLength));
    cursor += 46 + nameLength + extraLength + commentLength;
    if (!/\.(wav|mp3|flac|ogg)$/i.test(name) || name.endsWith('/')) continue;
    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('Invalid ZIP local file header.');
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.slice(start, start + compressedSize);
    let data;
    if (method === 0) data = compressed;
    else if (method === 8 && typeof DecompressionStream !== 'undefined') {
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw new Error(`Unsupported ZIP compression method ${method}.`);
    entries.push({ name, data });
  }
  return entries;
}

export async function separateStemsRemote(audioBuffer, { fetchImpl = fetch, audioContext = null } = {}) {
  const form = new FormData();
  form.append('file', audioBufferToWavBlob(audioBuffer), 'reeltape-mix.wav');
  const response = await fetchImpl('/api/ai/stems', { method: 'POST', body: form });
  if (!response.ok) {
    let message = `Stem separation failed (${response.status}).`;
    try { const detail = await response.json(); message = detail.error || message; if (detail.detail) message += ` ${detail.detail}`; } catch {}
    throw new Error(message);
  }
  const entries = await extractZipEntries(await response.arrayBuffer());
  const context = audioContext || new AudioContext();
  const stems = {};
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    const key = STEM_NAMES.find((stem) => new RegExp(`(^|[/_-])${stem}([._/-]|$)`, 'i').test(lower));
    if (!key) continue;
    stems[key] = await context.decodeAudioData(entry.data.buffer.slice(entry.data.byteOffset, entry.data.byteOffset + entry.data.byteLength));
  }
  const found = STEM_NAMES.filter((name) => stems[name]);
  if (found.length < 2) throw new Error(`Provider archive did not contain recognizable stem WAVs (found: ${found.join(', ') || 'none'}).`);
  return { available: true, stems, stemNames: found, provider: 'ElevenLabs', method: 'ElevenLabs six_stems_v1 hosted source-separation model' };
}

export async function isolateVoiceRemote(audioBuffer, { fetchImpl = fetch, audioContext = null } = {}) {
  const form = new FormData();
  form.append('audio', audioBufferToWavBlob(audioBuffer), 'reeltape-vocal.wav');
  const response = await fetchImpl('/api/ai/isolate', { method: 'POST', body: form });
  if (!response.ok) {
    let message = `AI voice isolation failed (${response.status}).`;
    try { const detail = await response.json(); message = detail.error || message; if (detail.detail) message += ` ${detail.detail}`; } catch {}
    throw new Error(message);
  }
  const context = audioContext || new AudioContext();
  const decoded = await context.decodeAudioData(await response.arrayBuffer());
  return { buffer: decoded, method: 'ElevenLabs Audio Isolation hosted model (speech/vocal noise isolation)' };
}
