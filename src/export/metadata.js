const text = (v, max) => String(v ?? '').trim().slice(0, max);
export function normalizeReleaseMetadata(input = {}) {
  const yearText = text(input.year, 4);
  const year = yearText ? Number(yearText) : null;
  if (yearText && (!/^\d{4}$/.test(yearText) || year < 1000 || year > 9999)) throw new RangeError('Year must be a four-digit year.');
  const artwork = input.artwork || null;
  if (artwork && (!/^data:image\/(png|jpeg|webp);base64,/i.test(artwork) || artwork.length > 2_800_000)) throw new TypeError('Artwork must be PNG, JPEG, or WebP and no larger than 2 MB.');
  return { title: text(input.title, 120), artist: text(input.artist, 120), album: text(input.album, 120), genre: text(input.genre, 60), year, artwork };
}
const enc = new TextEncoder();
function synchsafe(n) { return [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]; }
function frame(id, payload) { const size = payload.length; return [...enc.encode(id), (size >>> 24) & 255, (size >>> 16) & 255, (size >>> 8) & 255, size & 255, 0, 0, ...payload]; }
function utf16le(value) { const out = [255,254]; for (let i = 0; i < value.length; i++) { const code = value.charCodeAt(i); out.push(code & 255, code >>> 8); } return out; }
function textFrame(id, value) { return value ? frame(id, [1, ...utf16le(value)]) : []; }
function decodeArtwork(dataUrl) { const [head, body] = dataUrl.split(','); const mime = head.match(/^data:(image\/(?:png|jpeg|webp));base64$/i)?.[1]; if (!mime) throw new TypeError('Unsupported cover artwork format.'); const raw = atob(body); return { mime, bytes: Uint8Array.from(raw, c => c.charCodeAt(0)) }; }
export async function tagMp3Blob(blob, metadata = {}) {
  const m = normalizeReleaseMetadata(metadata); const frames = [];
  frames.push(...textFrame('TIT2', m.title), ...textFrame('TPE1', m.artist), ...textFrame('TALB', m.album), ...textFrame('TCON', m.genre), ...textFrame('TYER', m.year ? String(m.year) : ''));
  if (m.artwork) { const art = decodeArtwork(m.artwork); const description = utf16le('Cover'); const payload = [1, ...enc.encode(art.mime), 0, 3, ...description, 0, 0, ...art.bytes]; frames.push(...frame('APIC', payload)); }
  if (!frames.length) return blob;
  const body = new Uint8Array(frames); const header = new Uint8Array([73,68,51,3,0,0,...synchsafe(body.length)]);
  return new Blob([header, body, blob], { type: 'audio/mpeg' });
}
export async function tagWavBlob(blob, metadata = {}) {
  const m = normalizeReleaseMetadata(metadata); const fields = [['INAM',m.title],['IART',m.artist],['IPRD',m.album],['IGNR',m.genre],['ICRD',m.year ? String(m.year) : '']].filter(([,v])=>v);
  if (!fields.length) return blob;
  const chunks = [];
  for (const [id,value] of fields) { const bytes = enc.encode(`${value}\0`); chunks.push([...enc.encode(id), bytes.length&255,(bytes.length>>8)&255,0,0,...bytes,...(bytes.length%2?[0]:[])]); }
  const listBody = [...enc.encode('INFO'), ...chunks.flat()]; const list = [...enc.encode('LIST'), listBody.length&255,(listBody.length>>8)&255,(listBody.length>>16)&255,(listBody.length>>24)&255,...listBody];
  const source = new Uint8Array(await blob.arrayBuffer()); if (source.length < 12 || String.fromCharCode(...source.slice(0,4)) !== 'RIFF' || String.fromCharCode(...source.slice(8,12)) !== 'WAVE') throw new TypeError('WAV metadata tagging requires a valid RIFF/WAVE file.');
  const out = new Uint8Array(source.length + list.length); out.set(source.slice(0, source.length)); out.set(list, source.length); const size = out.length - 8; new DataView(out.buffer).setUint32(4,size,true); return new Blob([out],{type:'audio/wav'});
}
export async function applyAudioMetadata(blob, format, metadata) { const m = normalizeReleaseMetadata(metadata); if (format === 'mp3') return tagMp3Blob(blob,m); if (format === 'wav') return tagWavBlob(blob,m); return blob; }
