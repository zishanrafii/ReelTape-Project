// src/storage/audioAssets.js
// ONE persistence contract for track audio (Phase 0.6, fixes B2):
//
//   Every persisted audio track references an "audio asset" by id, and the
//   project stores each distinct asset exactly once:
//
//     project.audio  = [{ id, mimeType, data: ArrayBuffer }]
//     project.tracks = [{ meta, audioRef: <asset id>|null, mimeType }]
//
// Why: before this, only tracks created from a recorded take carried their
// source bytes (a `_takeBlob` side-channel set in one place). Every other
// way of producing a track - MIDI bounce, drum bounce, AI mastering, clip
// split, merge, copy/paste, punch splice - had only a decoded AudioBuffer,
// was saved with `blob: null`, and was silently skipped on load.
//
// How: assets are keyed by the AudioBuffer object itself (WeakMap), not by
// the track, so it does not matter which code path made the track:
//   - recorded/imported/reloaded audio registers its ORIGINAL bytes (no
//     re-encode, no quality change, same as before);
//   - any other buffer is encoded to WAV lazily, once, the first time a
//     save needs it, and cached;
//   - tracks sharing one buffer (split, copy) share one asset (stored once);
//   - replacing a track's buffer (punch splice, setBuffer) automatically
//     yields a new asset, so a stale copy of the old audio can never be saved.
//
// Nothing here persists object URLs or other runtime-only references.

import { makeId } from '../utils/id.js';
import { audioBufferToWavBlob } from '../export/wav.js';
import { rememberFingerprint } from './fingerprint.js';

const registry = new WeakMap(); // AudioBuffer -> { id, mimeType, blob }

const SAFE_MIME = /^audio\/[a-z0-9.+-]+$/i;
export function normalizeMime(m) {
  return typeof m === 'string' && SAFE_MIME.test(m) ? m.toLowerCase() : 'audio/webm';
}

// Remember the true source bytes of a decoded buffer (recorded take, imported
// file, or audio loaded from a saved project) so saves reuse them verbatim.
export function registerAudioAsset(buffer, { id, mimeType, blob }) {
  if (!buffer || !blob) return null;
  const asset = { id: id || makeId('audio'), mimeType: normalizeMime(mimeType || blob.type), blob };
  registry.set(buffer, asset);
  return asset;
}

export function getAudioAsset(buffer) {
  return buffer ? registry.get(buffer) || null : null;
}

// MUST be called by any code that edits a buffer's samples IN PLACE (e.g. the
// Normalize button), so the next save re-encodes the edited audio instead of
// writing the stale cached/original bytes. Code that makes a NEW AudioBuffer
// needs nothing: a new buffer has no asset yet.
export function invalidateAudioAsset(buffer) {
  if (buffer) registry.delete(buffer);
}

// Existing asset for this buffer, or a new WAV-encoded one (cached).
export function ensureAudioAsset(buffer) {
  let asset = registry.get(buffer);
  if (asset) return asset;
  asset = { id: makeId('audio'), mimeType: 'audio/wav', blob: audioBufferToWavBlob(buffer) };
  registry.set(buffer, asset);
  return asset;
}

// Builds the persistable audio table + per-track references for a list of
// live Track objects. Each distinct asset's bytes are read once per save.
// Returns { audio, tracks } ready to spread onto the project record.
export async function collectProjectAudio(liveTracks) {
  const audio = [];
  const seen = new Set();
  const tracks = [];
  for (const t of liveTracks) {
    let audioRef = null;
    let mimeType = 'audio/wav';
    if (t.buffer) {
      const asset = ensureAudioAsset(t.buffer);
      audioRef = asset.id;
      mimeType = asset.mimeType;
      if (!seen.has(asset.id)) {
        seen.add(asset.id);
        audio.push({ id: asset.id, mimeType: asset.mimeType, data: await asset.blob.arrayBuffer() });
      }
    }
    tracks.push({ meta: t.toJSON(), audioRef, mimeType });
  }
  return { audio, tracks };
}

// Locates the raw bytes for one saved track entry. Supports both formats:
//   new    : entry.audioRef -> project.audio[]
//   legacy : entry.blob (inline ArrayBuffer, pre-Phase-0.6 saves)
// Returns { id|null, mimeType, data } or null when there is nothing usable.
// Same as collectProjectAudio, but WITHOUT turning audio into ArrayBuffers: each entry carries the
// asset's Blob, which the store slices chunk by chunk. Unchanged assets are never even read: the store
// recognises their ids as already committed. (Prompt 03)
export function collectProjectAudioRefs(liveTracks) {
  const audio = [];
  const seen = new Set();
  const tracks = [];
  for (const t of liveTracks) {
    let audioRef = null;
    let mimeType = 'audio/wav';
    if (t.buffer) {
      const asset = ensureAudioAsset(t.buffer);
      audioRef = asset.id;
      mimeType = asset.mimeType;
      if (!seen.has(asset.id)) {
        seen.add(asset.id);
        audio.push({ id: asset.id, mimeType: asset.mimeType, blob: asset.blob, byteLength: asset.blob.size });
      }
    }
    tracks.push({ meta: t.toJSON(), audioRef, mimeType });
  }
  return { audio, tracks };
}

export function findTrackAudio(project, entry) {
  if (entry && typeof entry.audioRef === 'string') {
    const a = Array.isArray(project.audio) ? project.audio.find((x) => x && x.id === entry.audioRef) : null;
    if (a && a.data && a.data.byteLength > 0) return { id: a.id, mimeType: a.mimeType, data: a.data };
    return null;
  }
  if (entry && entry.blob && entry.blob.byteLength > 0) {
    return { id: null, mimeType: entry.mimeType, data: entry.blob };
  }
  return null;
}

// Decodes every track of a saved project. NEVER throws for one bad track:
// tracks whose audio is missing/corrupt are reported in `failed` (with the
// track name) and the rest of the project still loads. Tracks that share an
// asset are decoded once and share one AudioBuffer (as they do after a split).
// Returns { tracks: [{ meta, buffer }], failed: [{ index, name, reason }] }.
// Async twin of findTrackAudio that also understands LAZY entries (stored-format projects):
// { id, mimeType, read(), readBlob() }. Returns { id, mimeType, data } or { id, mimeType, blob }, or
// null when the track has no audio. A lazy read that fails (missing/damaged asset) throws.
export async function resolveTrackAudio(project, entry) {
  if (entry && typeof entry.audioRef === 'string') {
    const a = Array.isArray(project.audio) ? project.audio.find((x) => x && x.id === entry.audioRef) : null;
    if (!a) return null;
    if (a.data && a.data.byteLength > 0) return { id: a.id, mimeType: a.mimeType, data: a.data };
    if (typeof a.readBlob === 'function') return { id: a.id, mimeType: a.mimeType, blob: await a.readBlob(), crc32: a.crc32 }; // readBlob() verified every chunk, so the stored CRC describes exactly these bytes
    if (typeof a.read === 'function') return { id: a.id, mimeType: a.mimeType, data: await a.read() };
    return null;
  }
  return findTrackAudio(project, entry);
}

export async function restoreProjectTracks(project, decodeAudio) {
  const restored = [];
  const failed = [];
  const decoded = new Map(); // asset id -> AudioBuffer
  const entries = Array.isArray(project.tracks) ? project.tracks : [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] || {};
    const meta = entry.meta && typeof entry.meta === 'object' ? entry.meta : {};
    const name = typeof meta.name === 'string' && meta.name ? meta.name : `Track ${index + 1}`;
    let found;
    try { found = await resolveTrackAudio(project, entry); }
    catch (e) { failed.push({ index, name, reason: `audio data damaged${e && e.message ? ` (${e.message})` : ''}` }); continue; }
    if (!found || (found.data && !(found.data.byteLength > 0)) || (found.blob && !(found.blob.size > 0))) {
      failed.push({ index, name, reason: 'audio data missing' });
      continue;
    }
    try {
      let buffer = found.id ? decoded.get(found.id) : null;
      if (!buffer) {
        const mimeType = normalizeMime(found.mimeType);
        if (found.blob) {
          // Lazy asset: ONE ArrayBuffer at a time; the Blob (kept for later saves) is not copied.
          buffer = await decodeAudio(await found.blob.arrayBuffer());
          const regBlob = found.blob.type === mimeType ? found.blob : new Blob([found.blob], { type: mimeType });
          registerAudioAsset(buffer, { id: found.id || undefined, mimeType, blob: regBlob });
          // Remember what these bytes are, so later saves can recognise the asset without hashing it again.
          if (Number.isFinite(found.crc32)) rememberFingerprint(regBlob, { size: regBlob.size, crc32: found.crc32 });
        } else {
          buffer = await decodeAudio(found.data.slice(0));
          registerAudioAsset(buffer, { id: found.id || undefined, mimeType, blob: new Blob([found.data], { type: mimeType }) });
        }
        if (found.id) decoded.set(found.id, buffer);
      }
      restored.push({ meta, buffer });
    } catch (e) {
      failed.push({ index, name, reason: `audio could not be decoded${e && e.message ? ` (${e.message})` : ''}` });
    }
  }
  return { tracks: restored, failed };
}

export function describeFailedTracks(failed) {
  if (!failed.length) return '';
  const names = failed.slice(0, 3).map((f) => `"${f.name}"`).join(', ');
  const more = failed.length > 3 ? ` and ${failed.length - 3} more` : '';
  return `${failed.length} track${failed.length > 1 ? 's' : ''} could not be restored (${names}${more}): ${failed[0].reason}. The rest of the project loaded.`;
}
