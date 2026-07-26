import { ZipWriter } from './zipWriter.js';

// Packs a serialized project (the same shape produced by app.js's
// serializeProject(), which already carries each track's raw audio as an
// ArrayBuffer) into one portable .rtzip file: project.json with all
// metadata, plus tracks/<n>-<name>.<ext> with the real per-track audio
// bytes exactly as recorded/imported (no re-encoding, no data loss).
export function buildProjectZip(project) {
  const zip = new ZipWriter();
  const manifest = {
    formatVersion: 1,
    id: project.id,
    name: project.name,
    updatedAt: project.updatedAt,
    bpm: project.bpm,
    lyrics: project.lyrics,
    buses: project.buses,
    lanes: project.lanes,
    loop: project.loop,
    tracks: project.tracks.map((t, i) => ({
      meta: t.meta,
      mimeType: t.mimeType,
      file: t.blob ? `tracks/${i}-${sanitize(t.meta.name)}.${extFor(t.mimeType)}` : null
    }))
  };

  zip.addFile('project.json', JSON.stringify(manifest, null, 2));
  project.tracks.forEach((t, i) => {
    if (!t.blob) return;
    zip.addFile(`tracks/${i}-${sanitize(t.meta.name)}.${extFor(t.mimeType)}`, t.blob);
  });
  zip.addFile('README.txt',
    'Reeltape project export.\n' +
    'project.json holds all mix/timeline/lyrics metadata.\n' +
    'tracks/ holds each track\'s original recorded/imported audio, byte-for-byte.\n' +
    'Re-import this .rtzip from the Projects panel to fully restore the project.\n'
  );

  return zip.toBlob();
}

// Reads a .rtzip (or plain .zip made the same way) back into the same
// project shape serializeProject()/saveProject() expect. Uses a minimal
// real ZIP *reader* (central directory walk) — no library — matched to
// what our own writer produces (STORE method only).
export async function readProjectZip(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const entries = readCentralDirectory(buf);
  const manifestEntry = entries.find((e) => e.name === 'project.json');
  if (!manifestEntry) throw new Error('Not a valid Reeltape project export (missing project.json).');
  const manifest = JSON.parse(new TextDecoder().decode(extractEntry(buf, manifestEntry)));

  const tracks = [];
  for (const t of manifest.tracks) {
    let blob = null;
    if (t.file) {
      const entry = entries.find((e) => e.name === t.file);
      if (entry) blob = extractEntry(buf, entry).buffer;
    }
    tracks.push({ meta: t.meta, blob, mimeType: t.mimeType });
  }

  return {
    id: manifest.id, name: manifest.name, updatedAt: manifest.updatedAt, bpm: manifest.bpm,
    lyrics: manifest.lyrics, buses: manifest.buses, lanes: manifest.lanes, loop: manifest.loop,
    tracks
  };
}

function sanitize(name) {
  return (name || 'track').replace(/[^a-z0-9_\- ]/gi, '').trim().replace(/\s+/g, '_') || 'track';
}

function extFor(mimeType) {
  if (!mimeType) return 'bin';
  if (mimeType.includes('webm')) return 'webm';
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('mp4')) return 'aac';
  return 'bin';
}

// --- minimal ZIP reader, matched to zipWriter.js's STORE-only output ---
function readU32(buf, off) { return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0; }
function readU16(buf, off) { return buf[off] | (buf[off + 1] << 8); }

function readCentralDirectory(buf) {
  // Find End Of Central Directory record (search from the end; no zip comment expected).
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (readU32(buf, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('Not a valid ZIP file (no end-of-central-directory record).');
  const entryCount = readU16(buf, eocd + 10);
  const centralOffset = readU32(buf, eocd + 16);

  const entries = [];
  let off = centralOffset;
  for (let i = 0; i < entryCount; i++) {
    if (readU32(buf, off) !== 0x02014b50) break;
    const compSize = readU32(buf, off + 20);
    const nameLen = readU16(buf, off + 28);
    const extraLen = readU16(buf, off + 30);
    const commentLen = readU16(buf, off + 32);
    const localOffset = readU32(buf, off + 42);
    const name = new TextDecoder().decode(buf.subarray(off + 46, off + 46 + nameLen));
    entries.push({ name, compSize, localOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractEntry(buf, entry) {
  const off = entry.localOffset;
  const nameLen = readU16(buf, off + 26);
  const extraLen = readU16(buf, off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  return buf.subarray(dataStart, dataStart + entry.compSize);
}
