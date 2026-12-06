import { ZipWriter } from './zipWriter.js';
import { asBlob, readZipEntries, entryBlob, verifyEntry, ZipFormatError } from './zipReader.js';

// Packs a serialized project (the same shape produced by app.js's
// serializeProject(), which already carries each track's raw audio as an
// ArrayBuffer) into one portable .rtzip file: project.json with all
// metadata, plus tracks/<n>-<name>.<ext> with the real per-track audio
// bytes exactly as recorded/imported (no re-encoding, no data loss).
const MIDI_SAMPLER_FILE = 'midi/sampler.wav';

function validArchivePath(path) {
  return typeof path === 'string' && path.length > 0 && !path.includes('\0') &&
    !path.startsWith('/') && !path.startsWith('\\') && !path.includes('\\') &&
    !/^[a-z]:/i.test(path) && path.split('/').every((part, i, parts) => part !== '..' && part !== '.' && (part !== '' || i === parts.length - 1));
}

function validateProjectManifest(manifest) {
  const fail = (message) => { throw new ZipFormatError('invalid-project-manifest', `This is not a valid ReelTape project export: ${message}`); };
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail('project.json must contain an object.');
  if (typeof manifest.id !== 'string' || !manifest.id.trim() || manifest.id.includes('/') || manifest.id.includes('\\') || manifest.id.includes('\0') || manifest.id === '.' || manifest.id === '..') fail('the project id is missing or unsafe.');
  if (!Array.isArray(manifest.tracks)) fail('the track list is missing or invalid.');
  if (manifest.tracks.length > 10000) fail('the track list exceeds the 10,000-track safety limit.');
  if (manifest.audio !== undefined && !Array.isArray(manifest.audio)) fail('the audio asset list is invalid.');
  if (manifest.midi !== undefined && (!manifest.midi || typeof manifest.midi !== 'object' || Array.isArray(manifest.midi))) fail('the MIDI project data is invalid.');
  if (manifest.formatVersion !== undefined && (!Number.isInteger(manifest.formatVersion) || ![1, 2].includes(manifest.formatVersion))) {
    fail(`format version ${String(manifest.formatVersion)} is not supported.`);
  }
  const audioIds = new Set(); const audioFiles = new Set();
  for (const [i, asset] of (Array.isArray(manifest.audio) ? manifest.audio : []).entries()) {
    if (!asset || typeof asset !== 'object' || typeof asset.id !== 'string' || !asset.id || !validArchivePath(asset.file) || !asset.file.startsWith('audio/')) fail(`audio asset ${i + 1} has invalid metadata.`);
    if (audioIds.has(asset.id) || audioFiles.has(asset.file)) fail(`audio asset ${i + 1} duplicates an id or file path.`);
    audioIds.add(asset.id); audioFiles.add(asset.file);
  }
  for (const [i, track] of manifest.tracks.entries()) {
    if (!track || typeof track !== 'object' || Array.isArray(track)) fail(`track ${i + 1} is invalid.`);
    if (track.audioRef !== undefined && typeof track.audioRef !== 'string') fail(`track ${i + 1} has an invalid audio reference.`);
    if (track.file !== undefined && track.file !== null && (!validArchivePath(track.file) || !track.file.startsWith('tracks/'))) fail(`track ${i + 1} has an unsafe audio path.`);
    if (track.meta !== undefined && (!track.meta || typeof track.meta !== 'object' || Array.isArray(track.meta))) fail(`track ${i + 1} has invalid metadata.`);
  }
  const samplerFile = manifest.midi && manifest.midi.sampler && manifest.midi.sampler.file;
  if (samplerFile !== undefined && samplerFile !== null && (!validArchivePath(samplerFile) || samplerFile !== MIDI_SAMPLER_FILE)) fail('the MIDI sampler path is unsafe.');
  return manifest;
}

const README_TEXT =
  'Reeltape project export.\n' +
  'project.json holds all mix/timeline/lyrics metadata.\n' +
  'tracks/ holds each track\'s original recorded/imported audio, byte-for-byte.\n' +
  'Re-import this .rtzip from the Projects panel to fully restore the project.\n';

// project.json. Shared by the sync and async builders so the format cannot drift between them.
function buildManifest(project, audioFiles) {
  return {
    formatVersion: audioFiles.length ? 2 : 1,
    id: project.id,
    name: project.name,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    savedBy: project.savedBy,
    favorite: !!project.favorite,
    summary: project.summary,
    bpm: project.bpm,
    lyrics: project.lyrics,
    buses: project.buses,
    lanes: project.lanes,
    loop: project.loop,
    // MIDI Studio state (optional). The sampler's audio is stored as its own
    // file; the JSON only references it.
    midi: project.midi ? {
      ...project.midi,
      sampler: { name: project.midi.sampler?.name || '', rootNote: project.midi.sampler?.rootNote ?? 60,
        start: project.midi.sampler?.start ?? 0, end: project.midi.sampler?.end ?? 1,
        file: project.midi.sampler?.audio ? MIDI_SAMPLER_FILE : null }
    } : undefined,
    audio: audioFiles.map(({ id, mimeType, file }) => ({ id, mimeType, file })),
    tracks: project.tracks.map((t, i) => ({
      meta: t.meta,
      mimeType: t.mimeType,
      ...(t.audioRef ? { audioRef: t.audioRef } : {}),
      // legacy inline audio (stored projects from before Phase 0.6)
      file: !t.audioRef && t.blob ? `tracks/${i}-${sanitize(t.meta.name)}.${extFor(t.mimeType)}` : null
    }))
  };
}

// Synchronous builder for projects whose audio is already in memory as ArrayBuffers (`data`).
// For projects loaded from storage or holding Blobs use buildProjectZipAsync.
export function buildProjectZip(project) {
  const zip = new ZipWriter();
  const audioList = Array.isArray(project.audio) ? project.audio : [];
  const audioFiles = audioList.map((a, i) => ({ id: a.id, mimeType: a.mimeType, data: a.data, file: `audio/${i}.${extFor(a.mimeType)}` }));
  zip.addFile('project.json', JSON.stringify(buildManifest(project, audioFiles), null, 2));
  audioFiles.forEach((a) => { if (a.data) zip.addFile(a.file, a.data); });
  project.tracks.forEach((t, i) => {
    if (t.audioRef || !t.blob) return;
    zip.addFile(`tracks/${i}-${sanitize(t.meta.name)}.${extFor(t.mimeType)}`, t.blob);
  });
  if (project.midi && project.midi.sampler && project.midi.sampler.audio) {
    zip.addFile(MIDI_SAMPLER_FILE, project.midi.sampler.audio);
  }
  zip.addFile('README.txt', README_TEXT);
  return zip.toBlob();
}

// Streams a project into a .rtzip WITHOUT first turning every asset into an ArrayBuffer. Audio entries
// may carry inline `data`, a `blob` (live project), or be LAZY (`readBlob()`/`read()`, a project loaded
// from storage); blobs are added to the archive as Blob parts and their CRC-32 is taken from storage
// when known (`crc32`) or streamed. The on-disk layout is identical to buildProjectZip, so every
// reader of the format (old or new) opens the result.
//
// Missing/damaged audio: with onMissingAudio 'throw' (default) the export fails with the asset's error;
// with 'skip' the asset is left out and described in `warnings`, so a project with one bad asset can
// still be rescued. Skipped assets are not listed in the manifest (the importer reports their tracks).
export async function buildProjectZipAsync(project, { onMissingAudio = 'throw', warnings = [] } = {}) {
  const zip = new ZipWriter();
  const audioList = Array.isArray(project.audio) ? project.audio : [];
  const resolved = [];
  for (const a of audioList) {
    if (!a || typeof a.id !== 'string') continue;
    try {
      let blob = null; let data = null;
      if (a.data && a.data.byteLength > 0) data = a.data;
      else if (a.blob && a.blob.size > 0) blob = a.blob;
      else if (typeof a.readBlob === 'function') blob = await a.readBlob();
      else if (typeof a.read === 'function') data = await a.read();
      if (!data && !blob) throw new Error(`Audio asset "${a.id}" has no data.`);
      resolved.push({ id: a.id, mimeType: a.mimeType, data, blob, crc32: a.crc32 });
    } catch (err) {
      if (onMissingAudio !== 'skip') throw err;
      warnings.push({ id: a.id, error: String(err && err.message || err) });
    }
  }
  const audioFiles = resolved.map((a, i) => ({ ...a, file: `audio/${i}.${extFor(a.mimeType)}` }));
  zip.addFile('project.json', JSON.stringify(buildManifest(project, audioFiles), null, 2));
  for (const a of audioFiles) {
    if (a.data) zip.addFile(a.file, a.data);
    else await zip.addBlob(a.file, a.blob, { crc32: a.crc32 });
  }
  project.tracks.forEach((t, i) => {
    if (t.audioRef || !t.blob) return;
    zip.addFile(`tracks/${i}-${sanitize(t.meta.name)}.${extFor(t.mimeType)}`, t.blob);
  });
  if (project.midi && project.midi.sampler && project.midi.sampler.audio) {
    const sa = project.midi.sampler.audio;
    if (sa.size !== undefined && typeof sa.slice === 'function' && !(sa instanceof ArrayBuffer)) await zip.addBlob(MIDI_SAMPLER_FILE, sa);
    else zip.addFile(MIDI_SAMPLER_FILE, sa);
  }
  zip.addFile('README.txt', README_TEXT);
  return zip.toBlob();
}

// Reads a .rtzip (or plain STORE-method .zip made the same way) into the shape saveProject() expects.
// Works on the file as a Blob: only the directory and the small entries are read here.
//  - default (lazy:false): audio comes back as ArrayBuffers in `data`, each verified against its CRC-32.
//  - lazy:true: audio comes back as Blob slices (`blob`, `byteLength`, `crc32`) with no byte read at all;
//    the store streams them chunk by chunk and verifies the checksum while writing (a damaged archive
//    fails the import instead of storing corrupt audio).
export async function readProjectZip(input, { lazy = false } = {}) {
  const file = await asBlob(input);
  const entries = await readZipEntries(file);
  const manifestEntry = entries.find((e) => e.name === 'project.json');
  if (!manifestEntry) throw new Error('Not a valid Reeltape project export (missing project.json).');
  if (manifestEntry.size > 16 * 1024 * 1024) throw new ZipFormatError('manifest-limit', 'This project manifest is too large to import safely (limit 16 MB).');
  let manifest;
  try { manifest = JSON.parse(new TextDecoder().decode(await verifyBytes(file, manifestEntry))); }
  catch (err) {
    if (err && err.name === 'ZipFormatError') throw err;
    throw new Error('This file is not a valid Reeltape project export (project.json is unreadable).');
  }
  validateProjectManifest(manifest);

  // Audio assets (format 2). Entries are only ever looked up by exact name in the zip's own
  // directory - manifest values are never used as file paths. An asset whose file is missing is simply
  // left out; the loader then reports the affected tracks instead of failing the whole import.
  const audio = [];
  for (const a of Array.isArray(manifest.audio) ? manifest.audio : []) {
    if (!a || typeof a.id !== 'string' || typeof a.file !== 'string') continue;
    const entry = entries.find((e) => e.name === a.file);
    if (!entry) continue;
    if (lazy) audio.push({ id: a.id, mimeType: a.mimeType, blob: await entryBlob(file, entry), byteLength: entry.size, crc32: entry.crc32 >>> 0 });
    else audio.push({ id: a.id, mimeType: a.mimeType, data: await (await verifyEntry(file, entry)).arrayBuffer() });
  }

  const tracks = [];
  for (const t of Array.isArray(manifest.tracks) ? manifest.tracks : []) {
    if (typeof t.audioRef === 'string') {
      tracks.push({ meta: t.meta, audioRef: t.audioRef, mimeType: t.mimeType });
      continue;
    }
    let blob = null; // legacy format 1: per-track file
    if (t.file) {
      const entry = entries.find((e) => e.name === t.file);
      if (entry) blob = await (await verifyEntry(file, entry)).arrayBuffer();
    }
    tracks.push({ meta: t.meta, blob, mimeType: t.mimeType });
  }

  // Older exports have no `midi` entry: leave it undefined (safe defaults on load).
  let midi;
  if (manifest.midi && typeof manifest.midi === 'object') {
    const { file: samplerFile, ...samplerRest } = manifest.midi.sampler || {};
    let samplerAudio = null;
    if (samplerFile) {
      const entry = entries.find((e) => e.name === samplerFile);
      if (entry) samplerAudio = await (await verifyEntry(file, entry)).arrayBuffer();
    }
    midi = { ...manifest.midi, sampler: { ...samplerRest, audio: samplerAudio } };
  }

  return {
    id: manifest.id, name: manifest.name, updatedAt: manifest.updatedAt, bpm: manifest.bpm,
    ...(Number.isFinite(manifest.createdAt) ? { createdAt: manifest.createdAt } : {}),
    ...(manifest.savedBy === 'auto' || manifest.savedBy === 'manual' ? { savedBy: manifest.savedBy } : {}),
    ...(manifest.favorite ? { favorite: true } : {}),
    ...(manifest.summary && typeof manifest.summary === 'object' && !Array.isArray(manifest.summary) ? { summary: manifest.summary } : {}),
    lyrics: manifest.lyrics, buses: manifest.buses, lanes: manifest.lanes, loop: manifest.loop,
    ...(midi ? { midi } : {}),
    ...(audio.length ? { audio } : {}),
    tracks
  };
}

async function verifyBytes(file, entry) { return new Uint8Array(await (await verifyEntry(file, entry)).arrayBuffer()); }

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
