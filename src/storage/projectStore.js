import { summarizeProject, normalizeSummary } from './projectSummary.js';
import { makeId } from '../utils/id.js';
import {
  runTx, req, keyRange, withLock,
  STORE_PROJECTS as STORE, STORE_VERSIONS as VERSIONS_STORE, STORE_META as META_STORE, STORE_ASSETS
} from './idb.js';
import { stageAsset, getAssetMetas, readAssetBytes, readAssetBlob, collectGarbage, AssetError } from './audioStore.js';
import { crc32, crc32Blob } from './crc32.js';
import { fingerprintOf, rememberFingerprint } from './fingerprint.js';
import { isQuotaError } from './saveErrors.js';

// ---------------------------------------------------------------------------------------------
// Storage format
//
// STORAGE_VERSION 2 (Phase 3 / Prompt 03): a stored project/version record holds NO audio bytes.
//   record.audioAssets = [{ id, mimeType, byteLength }]   references to rows in `audioAssets`
//   record.assetIds    = [id, ...]                        derived; feeds the `byAsset` index (GC / refs)
//   record.storageVersion = 2
// Records written before that ("legacy") carry `audio: [{id, mimeType, data: ArrayBuffer}]` (Phase 0.6+)
// or, before that, `tracks[i].blob`. They stay readable as they are and are converted lazily
// (migration.js). In MEMORY a project always looks the same as before: `project.audio` entries; they
// just may be lazy ({ read(), readBlob() } instead of `data`), so opening a project never loads
// every asset at once.
//
// COMMIT PROTOCOL (saveProject / saveVersionSnapshot)
//   1. gather the audio the record needs (project.audio + MIDI sampler sample)
//   2. for every asset that is not already COMMITTED: write it as STAGING (chunked, many small
//      transactions) and verify it by reading it back (audioStore.stageAsset)
//   3. ONE small transaction ("commit"): re-check that every referenced asset exists, flip the staging
//      ones to committed, and put the record (+ Hub summary). All or nothing.
//   4. obsolete assets are only ever removed later, by reference-counted garbage collection
// Until step 3 commits, the previously saved record and its assets are untouched and fully usable.
// ---------------------------------------------------------------------------------------------
export const STORAGE_VERSION = 2;

// Obsolete audio (replaced by edits) is reclaimed in the background, at most once a minute, after a
// save. Tests switch this off so they control exactly when cleanup runs.
let autoGc = true; let lastAutoGc = 0;
export function configureStoreForTests({ autoGc: on = true } = {}) { autoGc = on; lastAutoGc = 0; }
function maybeCollectGarbage() {
  if (!autoGc || Date.now() - lastAutoGc < 60000) return;
  lastAutoGc = Date.now();
  collectGarbage().catch((e) => console.warn('Background audio cleanup failed (will retry later):', e));
}
export const MAX_VERSIONS_PER_PROJECT = 20;

const hasBytes = (x) => !!x && (x.byteLength > 0 || x.size > 0);
const isBlob = (x) => typeof Blob !== 'undefined' && x instanceof Blob;
export const isStoredFormat = (rec) => !!rec && rec.storageVersion === STORAGE_VERSION;

async function sourceSize(s) {
  if (s.blob) return s.blob.size;
  if (s.data) return s.data.byteLength;
  return Number.isFinite(s.byteLength) ? s.byteLength : null;
}

// Content-derived id for the MIDI sampler sample so unchanged samples are never rewritten.
async function samplerSource(audio) {
  if (!hasBytes(audio)) return null;
  const blobby = isBlob(audio);
  const size = blobby ? audio.size : audio.byteLength;
  const crc = blobby ? await crc32Blob(audio) : crc32(audio instanceof ArrayBuffer ? new Uint8Array(audio) : new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength));
  const id = `sampler-${crc.toString(16)}-${size}`;
  return { id, mimeType: 'application/octet-stream', ...(blobby ? { blob: audio } : { data: audio }) };
}

// Pre-Phase-0.6 shape: audio inline in the track (`tracks[i].blob`, no audioRef). Such a project can
// still arrive from an old .rtzip import. Its bytes become assets (id `legacy-<key>-<i>`, deterministic,
// so repeating the import/migration reuses them) and the track gets an audioRef. Existing `audio`
// entries (data/blob/lazy) are kept untouched.
export function externalizeTrackBlobs(project, key) {
  const inline = (t) => t && typeof t.audioRef !== 'string' && t.blob && t.blob.byteLength > 0;
  if (!Array.isArray(project.tracks) || !project.tracks.some(inline)) return project;
  const audio = [...(Array.isArray(project.audio) ? project.audio : [])];
  const seen = new Set(audio.map((a) => a && a.id));
  const tracks = project.tracks.map((t, i) => {
    if (!inline(t)) return t;
    const id = `legacy-${key}-${i}`;
    if (!seen.has(id)) { seen.add(id); audio.push({ id, mimeType: t.mimeType || 'audio/wav', data: t.blob }); }
    const { blob: _moved, ...rest } = t;
    return { ...rest, audioRef: id };
  });
  return { ...project, audio, tracks };
}

// Everything the record needs: asset sources (deduplicated by id) and the stored-record builder.
async function gatherSources(project) {
  const sources = []; const seen = new Set();
  for (const a of Array.isArray(project.audio) ? project.audio : []) {
    if (!a || typeof a.id !== 'string' || seen.has(a.id)) continue;
    const size = await sourceSize(a);
    if (!size) { console.warn(`Audio asset "${a.id}" has no data and was not saved.`); continue; }
    seen.add(a.id);
    sources.push({ id: a.id, mimeType: a.mimeType, blob: a.blob, data: a.data, read: a.read, readBlob: a.readBlob, byteLength: size, crc32: a.crc32 });
  }
  let sampler = null;
  const sm = project.midi && project.midi.sampler;
  if (sm && hasBytes(sm.audio)) {
    sampler = await samplerSource(sm.audio);
    if (!seen.has(sampler.id)) { seen.add(sampler.id); sources.push({ ...sampler, byteLength: await sourceSize(sampler) }); }
  }
  return { sources, sampler };
}

function buildStoredRecord(project, sources, sampler, crcById = new Map()) {
  const { audio: _inlineAudio, ...rest } = project; // bytes never go into the record
  const refs = sources.map((s) => ({ id: s.id, mimeType: s.mimeType || 'audio/wav', byteLength: s.byteLength, crc32: crcById.get(s.id) }));
  const record = { ...rest, storageVersion: STORAGE_VERSION, audioAssets: refs, assetIds: refs.map((r) => r.id) };
  if (record.midi && record.midi.sampler) {
    const { audio: _drop, ...samplerRest } = record.midi.sampler;
    record.midi = { ...record.midi, sampler: sampler ? { ...samplerRest, audioRef: sampler.id } : samplerRest };
  }
  return record;
}

// The only place a record becomes visible. Runs as ONE transaction: verify + flip assets, put record.
export function commitRecord(storeName, record, summaryRow) {
  const stores = [storeName, STORE_ASSETS].concat(summaryRow ? [META_STORE] : []);
  return runTx(stores, 'readwrite', async (tx) => {
    const assets = tx.objectStore(STORE_ASSETS);
    const metas = await Promise.all(record.assetIds.map((id) => req(assets.get(id))));
    for (let i = 0; i < metas.length; i++) {
      const m = metas[i]; const id = record.assetIds[i];
      if (!m) throw new AssetError('missing-asset', `Audio asset "${id}" disappeared before the project could be saved.`, { assetId: id, atCommit: true });
      if (m.state === 'staging') {
        if (!m.complete) throw new AssetError('not-committed', `Audio asset "${id}" was not completely written.`, { assetId: id, atCommit: true });
        await req(assets.put({ ...m, state: 'committed', committedAt: Date.now() }));
      }
    }
    await req(tx.objectStore(storeName).put(record));
    if (summaryRow) await req(tx.objectStore(META_STORE).put(summaryRow));
    return record;
  }, { durability: 'strict' });
}

// ---- identity of already-committed assets -------------------------------------------------------
// A committed asset is immutable: its id means exactly the bytes stored under it. Before anything is
// staged, EVERY source whose id is already committed is compared by (size, CRC-32) with the stored
// asset. Same id + same fingerprint = the same audio: reuse it, write nothing. Anything else is a
// conflict, and a conflict is never resolved by silently keeping the old bytes.
function findConflicts(sources, metas, fingerprints) {
  const conflicts = [];
  for (const s of sources) {
    const m = metas.get(s.id);
    if (!m || m.state !== 'committed') continue;
    const fp = fingerprints.get(s.id);
    if (fp.size !== m.byteLength) conflicts.push({ source: s, meta: m, fp, kind: 'size-conflict' });
    else if (fp.crc32 !== (m.crc32 >>> 0)) conflicts.push({ source: s, meta: m, fp, kind: 'content-conflict' });
  }
  return conflicts;
}

function conflictError(c, all) {
  const what = c.kind === 'size-conflict'
    ? `with different content (${c.meta.byteLength} bytes stored vs ${c.fp.size} bytes now)`
    : `with different audio of the same length (${c.fp.size} bytes; checksums ${(c.meta.crc32 >>> 0).toString(16)} stored vs ${c.fp.crc32.toString(16)} now)`;
  const more = all.length > 1 ? ` (${all.length} audio files conflict in total)` : '';
  return new AssetError(c.kind, `Audio asset "${c.source.id}" is already stored ${what}${more}. ReelTape never overwrites stored audio, so nothing was saved or changed and your last saved project is intact. If this project came from an imported file, import it again (imports give clashing audio a new identity automatically); otherwise export a .rtzip backup of the open project and reopen it.`, { assetId: c.source.id, conflicts: all.map((x) => ({ assetId: x.source.id, kind: x.kind })) });
}

// New content-derived id for a conflicting asset (deterministic: importing the same file twice reuses it).
async function remapTarget(c) {
  const base = `${c.source.id}~${c.fp.crc32.toString(16)}`;
  for (let n = 0; ; n++) {
    const candidate = n === 0 ? base : `${base}-${n}`;
    const m = (await getAssetMetas([candidate])).get(candidate);
    if (!m || m.state !== 'committed' || (m.byteLength === c.fp.size && (m.crc32 >>> 0) === c.fp.crc32)) return candidate;
  }
}

function applyRemap(project, remap) {
  return {
    ...project,
    audio: (project.audio || []).map((a) => (a && remap.has(a.id) ? { ...a, id: remap.get(a.id) } : a)),
    tracks: (project.tracks || []).map((t) => (t && remap.has(t.audioRef) ? { ...t, audioRef: remap.get(t.audioRef) } : t))
  };
}

// Stages whatever is not yet committed; returns the stored-record shape (not yet committed).
//   onConflict: 'reject' (default) throws an AssetError and writes NOTHING; 'remap' stores the clashing
//   audio under a new content-derived id and updates every reference (opt-in, used for imports/restores).
//   report: optional { remapped: [] } filled with { assetId, newId, reason } for each remap.
export async function stageForRecord(original, { onProgress, onConflict = 'reject', report } = {}) {
  let project = externalizeTrackBlobs(original, original.versionId || original.id);
  let { sources, sampler } = await gatherSources(project);
  let metas = await getAssetMetas(sources.map((s) => s.id));
  const fingerprints = new Map();
  const fingerprintAll = async () => {
    for (const s of sources) {
      const m = metas.get(s.id);
      if (m && m.state === 'committed' && !fingerprints.has(s.id)) fingerprints.set(s.id, await fingerprintOf(s));
    }
  };

  // PHASE 1: identity check of everything already committed. Nothing is staged or written yet, so a
  // rejected save cannot leave half-written assets behind.
  await fingerprintAll();
  let conflicts = findConflicts(sources, metas, fingerprints);
  if (conflicts.length) {
    if (onConflict !== 'remap') throw conflictError(conflicts[0], conflicts);
    const remap = new Map();
    for (const c of conflicts) {
      const newId = await remapTarget(c);
      remap.set(c.source.id, newId);
      console.warn(`Audio asset "${c.source.id}" clashes with different stored audio (${c.kind}); stored under the new id "${newId}" instead.`);
      if (report && Array.isArray(report.remapped)) report.remapped.push({ assetId: c.source.id, newId, reason: c.kind });
    }
    project = applyRemap(project, remap);
    ({ sources, sampler } = await gatherSources(project));
    metas = await getAssetMetas(sources.map((s) => s.id));
    fingerprints.clear();
    await fingerprintAll();
    conflicts = findConflicts(sources, metas, fingerprints);
    if (conflicts.length) throw conflictError(conflicts[0], conflicts); // a freshly derived id clashed too: refuse
  }

  // PHASE 2: stage what is not committed yet; reuse (write nothing for) what is.
  const crcById = new Map();
  for (const s of sources) {
    const m = metas.get(s.id);
    if (m && m.state === 'committed') { crcById.set(s.id, m.crc32); continue; }
    const staged = await stageAsset(s, { onProgress, expectedCrc32: s.crc32 });
    crcById.set(s.id, staged.crc32);
    if (s.blob) rememberFingerprint(s.blob, { size: staged.byteLength, crc32: staged.crc32 }); // later saves hash nothing
  }
  return buildStoredRecord(project, sources, sampler, crcById);
}

const needsRetry = (err) => !!err && ((err.name === 'AssetError' && err.atCommit && err.code === 'missing-asset') || isQuotaError(err));

// The project record and its Hub summary are written in ONE transaction, so the
// list can never show a project that was not saved (or the reverse).
export async function saveProject(project, opts = {}) {
  if (!project || typeof project.id !== 'string' || !project.id) throw new Error('A project id is required.');
  return withLock(`project:${project.id}`, async () => {
    const attemptSave = async () => {
      const record = await stageForRecord(project, opts);
      const extra = project.summary && typeof project.summary === 'object' ? project.summary : {};
      await commitRecord(STORE, record, summarizeProject(project, { peaks: extra.peaks, durationSec: extra.durationSec }));
      maybeCollectGarbage();
      return project.id;
    };
    try { return await attemptSave(); } catch (err) {
      // One automatic second attempt for the two recoverable cases: an asset that garbage collection
      // removed between staging and commit, or a full disk where leftovers from earlier crashes can be reclaimed.
      if (!needsRetry(err)) throw err;
      if (isQuotaError(err)) await collectGarbage().catch((e) => console.warn('Cleanup after a storage-full error failed:', e));
      return attemptSave();
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------
export function loadProjectRecord(id) {
  return runTx(STORE, 'readonly', (tx) => req(tx.objectStore(STORE).get(id))).then((r) => r || null);
}

// Turns a stored record back into the in-memory project shape. Stored-format records get LAZY audio
// entries; legacy records already carry their bytes. `eager` also loads every asset's bytes into `data`.
export async function hydrateRecord(rec, { eager = false } = {}) {
  if (!rec || !isStoredFormat(rec)) return rec;
  const { audioAssets = [], assetIds, storageVersion, ...out } = rec;
  // The MIDI sampler sample is stored as an asset too (so GC counts it) but travels as midi.sampler.audio,
  // never as a track asset: leaving it in `audio` would leak it into .rtzip exports as a stray audio file.
  const samplerRef = out.midi && out.midi.sampler && out.midi.sampler.audioRef;
  out.audio = audioAssets.filter((a) => a.id !== samplerRef).map((a) => ({
    id: a.id, mimeType: a.mimeType, byteLength: a.byteLength, crc32: a.crc32,
    read: () => readAssetBytes(a.id), readBlob: () => readAssetBlob(a.id)
  }));
  const sampler = out.midi && out.midi.sampler;
  if (sampler && sampler.audioRef) {
    try { out.midi = { ...out.midi, sampler: { ...sampler, audio: await readAssetBytes(sampler.audioRef) } }; }
    catch (e) { console.warn('The sampler sample could not be loaded:', e); out.midi = { ...out.midi, sampler: { ...sampler, audio: null } }; }
  }
  if (eager) for (const a of out.audio) a.data = await a.read();
  return out;
}

export async function loadProject(id, opts) {
  const rec = await loadProjectRecord(id);
  return rec ? hydrateRecord(rec, opts) : null;
}

// Raw stored records, newest first. Light for stored-format projects; legacy records still carry
// their audio (use listProjectSummaries for the Hub, which never loads records).
export async function listProjects() {
  const rows = await runTx(STORE, 'readonly', (tx) => req(tx.objectStore(STORE).getAll()));
  return (rows || []).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function listRecentProjects(limit = 5) {
  const all = await listProjects();
  return all.slice(0, limit);
}

export async function listFavoriteProjects() {
  const all = await listProjects();
  return all.filter((p) => !!p.favorite);
}

// Edits fields of a STORED record in place (no audio is read, hydrated or rewritten) and refreshes its Hub summary.
function updateStoredRecord(id, mutate) {
  return withLock(`project:${id}`, () => runTx([STORE, META_STORE], 'readwrite', async (tx) => {
    const store = tx.objectStore(STORE);
    const rec = await req(store.get(id));
    if (!rec) throw new Error('That project no longer exists.');
    mutate(rec);
    await req(store.put(rec));
    await req(tx.objectStore(META_STORE).put(summarizeProject(rec, { peaks: rec.summary && rec.summary.peaks, durationSec: rec.summary && rec.summary.durationSec })));
    return id;
  }));
}

export async function setFavorite(id, favorite) {
  try { return await updateStoredRecord(id, (rec) => { rec.favorite = !!favorite; }); }
  catch (e) { if (e && e.message === 'That project no longer exists.') return null; throw e; }
}

// Renames a STORED project. Does not touch updatedAt: "last edited" keeps
// meaning "the music changed". (If the project is open in the workspace the app
// renames through the live state instead, so autosave cannot undo it.)
export function renameProject(id, name) {
  return updateStoredRecord(id, (rec) => { rec.name = name; }).then(() => undefined);
}

// Deletes the project, its Hub summary and its whole version history in ONE transaction: either
// everything goes or nothing does. Its audio is then removed by reference-counted garbage collection:
// assets still used by another project or version (e.g. a duplicate) are kept.
export async function deleteProject(id) {
  if (typeof id !== 'string' || !id) throw new Error('A project id is required.');
  await withLock(`project:${id}`, () => runTx([STORE, META_STORE, VERSIONS_STORE], 'readwrite', async (tx) => {
    const versions = tx.objectStore(VERSIONS_STORE);
    const keys = await req(versions.index('byProject').getAllKeys(keyRange().only(id)));
    await Promise.all([
      req(tx.objectStore(STORE).delete(id)),
      req(tx.objectStore(META_STORE).delete(id)),
      ...keys.map((k) => req(versions.delete(k)))
    ]);
  }));
  // Cleanup failing must never make the delete look failed: the project IS gone; leftovers are retried at next startup.
  const gc = await collectGarbage().catch((e) => { console.warn('Audio cleanup after delete failed:', e); return { errors: [String(e && e.message || e)] }; });
  return { gc };
}

// ---------- Project Hub (Phase 2) ----------
// Cheap listing: reads only the small summary rows (no audio). If the summary
// table and the project table disagree (interrupted write, restored backup,
// older build), it is repaired from the records before returning.
export async function listProjectSummaries() {
  const [metaRows, projectIds] = await Promise.all([
    runTx(META_STORE, 'readonly', (tx) => req(tx.objectStore(META_STORE).getAll())),
    runTx(STORE, 'readonly', (tx) => req(tx.objectStore(STORE).getAllKeys()))
  ]);
  const metaIds = new Set(metaRows.map((m) => m.id));
  const projectIdSet = new Set(projectIds);
  const missing = projectIds.filter((id) => !metaIds.has(id));
  const orphaned = metaRows.filter((m) => !projectIdSet.has(m.id)).map((m) => m.id);
  if (missing.length || orphaned.length) {
    for (const id of missing) {
      try { const rec = await loadProjectRecord(id); if (rec) await putSummary(summarizeProject(rec)); }
      catch (err) { console.warn('Could not summarize project', id, err); }
    }
    for (const id of orphaned) await deleteSummary(id);
    return listProjectSummaries();
  }
  return metaRows.map(normalizeSummary).sort((a, b) => b.updatedAt - a.updatedAt);
}

const putSummary = (summary) => runTx(META_STORE, 'readwrite', (tx) => req(tx.objectStore(META_STORE).put(summary)));
const deleteSummary = (id) => runTx(META_STORE, 'readwrite', (tx) => req(tx.objectStore(META_STORE).delete(id)));

// Copies a stored project under a new id. Version history is NOT copied: a duplicate starts with a
// fresh history. Stored-format audio is SHARED (same immutable assets, zero bytes copied); the
// reference-counted GC keeps an asset until every project/version using it is gone.
export async function duplicateProject(id, name) {
  const rec = await loadProjectRecord(id);
  if (!rec) throw new Error('That project no longer exists.');
  const now = Date.now();
  const copy = { ...rec, id: makeId('project'), name, createdAt: now, updatedAt: now, favorite: false, savedBy: 'manual' };
  delete copy.versionId; delete copy.projectId; delete copy.snapshotAt;
  if (isStoredFormat(rec)) {
    const extra = copy.summary && typeof copy.summary === 'object' ? copy.summary : {};
    await withLock(`project:${copy.id}`, () => commitRecord(STORE, copy, summarizeProject(copy, { peaks: extra.peaks, durationSec: extra.durationSec })));
  } else {
    await saveProject(copy); // legacy source: the copy is written in the new format
  }
  return copy.id;
}

// ---------- Version history (Phase 8) ----------
// A snapshot references the SAME immutable assets as the project (nothing is duplicated). Deleting or
// pruning a version never deletes audio directly; GC decides, by counting references.
export async function saveVersionSnapshot(project, opts = {}) {
  if (!project || typeof project.id !== 'string' || !project.id) throw new Error('A project id is required.');
  const versionId = `${project.id}__${Date.now()}`;
  const snapshotAt = Date.now();
  await withLock(`project:${project.id}`, async () => {
    const attempt = async () => commitRecord(VERSIONS_STORE, { ...(await stageForRecord(project, opts)), versionId, projectId: project.id, snapshotAt });
    try { await attempt(); } catch (err) {
      if (!needsRetry(err)) throw err;
      if (isQuotaError(err)) await collectGarbage().catch((e) => console.warn('Cleanup after a storage-full error failed:', e));
      await attempt();
    }
  });
  await pruneOldVersions(project.id);
  return versionId;
}

export async function listVersionsForProject(projectId) {
  const rows = await runTx(VERSIONS_STORE, 'readonly', (tx) => req(tx.objectStore(VERSIONS_STORE).index('byProject').getAll(keyRange().only(projectId))));
  return (rows || []).sort((a, b) => b.snapshotAt - a.snapshotAt);
}

export async function loadVersion(versionId, opts) {
  const rec = await runTx(VERSIONS_STORE, 'readonly', (tx) => req(tx.objectStore(VERSIONS_STORE).get(versionId)));
  return rec ? hydrateRecord(rec, opts) : null;
}

export async function deleteVersion(versionId) {
  await runTx(VERSIONS_STORE, 'readwrite', (tx) => req(tx.objectStore(VERSIONS_STORE).delete(versionId)));
  return collectGarbage().catch((e) => { console.warn('Audio cleanup after deleting a version failed:', e); return { errors: [String(e && e.message || e)] }; });
}

// Keeps the newest MAX_VERSIONS_PER_PROJECT versions. Only the version ROWS are removed here; the
// audio they referenced is reclaimed by GC if (and only if) nothing else still references it.
async function pruneOldVersions(projectId) {
  const versions = await listVersionsForProject(projectId);
  const overflow = versions.slice(MAX_VERSIONS_PER_PROJECT);
  if (!overflow.length) return;
  await runTx(VERSIONS_STORE, 'readwrite', (tx) => Promise.all(overflow.map((v) => req(tx.objectStore(VERSIONS_STORE).delete(v.versionId)))));
  if (autoGc) collectGarbage().catch((e) => console.warn('Audio cleanup after pruning versions failed:', e));
}
