// Lazy, per-record migration of legacy (inline-audio) records to the chunked asset format.
//
// Why lazy and not inside the IndexedDB upgrade transaction: the upgrade to v4 runs once, cannot be
// resumed, and would have to rewrite every project in a single transaction (the thing that cannot be
// done for large audio). Instead the v4 upgrade only adds empty stores/indexes; each legacy record is
// converted on its own, later, with the normal commit protocol:
//   1. read the legacy record (inside the project lock, so autosave cannot interleave)
//   2. stage its audio as assets (deterministic ids => re-running is idempotent) and verify
//   3. ONE transaction: flip assets to committed + replace the record with the converted one
// The legacy record is the authority until step 3 commits. Interrupted at any point => the legacy record
// is still intact and the next run continues (leftover staging assets are reused or garbage collected).
// Original audio bytes are copied byte-for-byte; nothing is re-encoded. Summaries and `updatedAt`
// are untouched, so migration is invisible in the Hub.
import { runTx, req, withLock, keyRange, STORE_PROJECTS, STORE_VERSIONS } from './idb.js';
import { getAssetMetas, collectGarbage } from './audioStore.js';
import { commitRecord, stageForRecord, isStoredFormat } from './projectStore.js';
import { summarizeProject } from './projectSummary.js';
import { crc32 } from './crc32.js';

const u8 = (x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : new Uint8Array(x.buffer, x.byteOffset, x.byteLength));

// Normalises BOTH legacy shapes into the current in-memory shape:
//   A. project.audio[] with inline `data`   (Phase 0.6+)
//   B. tracks[i].blob with no audioRef      (older)
// Case B gets a deterministic id `legacy-<recordKey>-<trackIndex>`.
export function normalizeLegacyAudio(record, key) {
  const audio = []; const seen = new Set();
  for (const a of Array.isArray(record.audio) ? record.audio : []) {
    if (a && typeof a.id === 'string' && a.data && a.data.byteLength > 0 && !seen.has(a.id)) {
      seen.add(a.id); audio.push({ id: a.id, mimeType: a.mimeType || 'audio/wav', data: a.data });
    }
  }
  const tracks = (Array.isArray(record.tracks) ? record.tracks : []).map((t, i) => {
    if (t && typeof t.audioRef !== 'string' && t.blob && t.blob.byteLength > 0) {
      const id = `legacy-${key}-${i}`;
      if (!seen.has(id)) { seen.add(id); audio.push({ id, mimeType: t.mimeType || 'audio/wav', data: t.blob }); }
      const { blob: _moved, ...rest } = t;
      return { ...rest, audioRef: id };
    }
    return t;
  });
  return { audio, tracks };
}

// Assets are immutable and identified by id, so a legacy asset whose id already exists in the store
// with DIFFERENT bytes must not overwrite it: it gets a content-derived id and its references follow.
async function reconcileIds(project) {
  const metas = await getAssetMetas(project.audio.map((a) => a.id));
  const remap = new Map();
  for (const a of project.audio) {
    const m = metas.get(a.id);
    if (!m || m.state !== 'committed') continue;
    const crc = crc32(u8(a.data));
    if (m.byteLength === a.data.byteLength && (m.crc32 >>> 0) === crc) continue; // identical bytes: share the existing asset
    remap.set(a.id, `${a.id}~${crc.toString(16)}`);
  }
  if (!remap.size) return project;
  return {
    ...project,
    audio: project.audio.map((a) => (remap.has(a.id) ? { ...a, id: remap.get(a.id) } : a)),
    tracks: project.tracks.map((t) => (t && remap.has(t.audioRef) ? { ...t, audioRef: remap.get(t.audioRef) } : t))
  };
}

// Converts ONE legacy record. Returns 'migrated' | 'skipped' (already converted / gone).
export async function migrateRecord(storeName, key) {
  const peek = await runTx(storeName, 'readonly', (tx) => req(tx.objectStore(storeName).get(key)));
  if (!peek) return 'skipped';
  const projectId = storeName === STORE_VERSIONS ? peek.projectId : peek.id;
  return withLock(`project:${projectId}`, async () => {
    const record = await runTx(storeName, 'readonly', (tx) => req(tx.objectStore(storeName).get(key)));
    if (!record || isStoredFormat(record)) return 'skipped'; // converted meanwhile (e.g. by an autosave) or deleted
    const { audio, tracks } = normalizeLegacyAudio(record, String(key));
    const project = await reconcileIds({ ...record, audio, tracks });
    const stored = await stageForRecord(project);
    const summary = storeName === STORE_PROJECTS
      ? summarizeProject(stored, { peaks: stored.summary && stored.summary.peaks, durationSec: stored.summary && stored.summary.durationSec })
      : undefined;
    await commitRecord(storeName, stored, summary);
    return 'migrated';
  });
}

// ---- discovery ----
// Legacy = a record without `storageVersion` (the byStorage index only contains converted ones).
export async function listLegacyRecords() {
  return runTx([STORE_PROJECTS, STORE_VERSIONS], 'readonly', async (tx) => {
    const out = {};
    for (const [label, name] of [['projects', STORE_PROJECTS], ['versions', STORE_VERSIONS]]) {
      const store = tx.objectStore(name);
      const [all, done] = await Promise.all([req(store.getAllKeys()), req(store.index('byStorage').getAllKeys())]);
      const converted = new Set(done);
      out[label] = all.filter((k) => !converted.has(k));
    }
    return out;
  });
}

// ---- status (for the UI) ----
let status = { state: 'idle', total: 0, done: 0, migrated: 0, failed: [], startedAt: null, finishedAt: null };
export const getMigrationStatus = () => ({ ...status, failed: [...status.failed] });
export function resetMigrationForTests() { status = { state: 'idle', total: 0, done: 0, migrated: 0, failed: [], startedAt: null, finishedAt: null }; running = null; }

let running = null;
// Converts every legacy project and version, one record at a time (never two in parallel, never inside
// one giant transaction). Failures are recorded per record and never stop the others; failed records
// simply stay legacy (fully readable) and are retried on the next run.
export function migrateAllPending({ onProgress, shouldWait } = {}) {
  if (running) return running;
  running = (async () => {
    status = { state: 'running', total: 0, done: 0, migrated: 0, failed: [], startedAt: Date.now(), finishedAt: null };
    try {
      const legacy = await listLegacyRecords();
      // Projects first (their versions share assets with them), then versions.
      const work = [...legacy.projects.map((k) => [STORE_PROJECTS, k]), ...legacy.versions.map((k) => [STORE_VERSIONS, k])];
      status.total = work.length;
      for (const [store, key] of work) {
        // Heavy disk work must not compete with a live recording: wait (checking once a second) until it ends.
        while (shouldWait && shouldWait()) await new Promise((r) => setTimeout(r, 1000));
        try { if ((await migrateRecord(store, key)) === 'migrated') status.migrated++; }
        catch (err) {
          console.warn(`Could not migrate ${store} record "${key}" (it stays readable in the old format):`, err);
          status.failed.push({ store, key: String(key), error: String(err && err.message || err), code: err && err.code });
        }
        status.done++;
        if (onProgress) { try { onProgress(getMigrationStatus()); } catch (_) { /* UI hook */ } }
      }
      status.state = status.failed.length ? 'failed' : 'done';
      if (status.migrated) await collectGarbage().catch((e) => console.warn('Cleanup after migration failed:', e));
    } catch (err) {
      status.state = 'failed'; status.failed.push({ store: '*', key: '*', error: String(err && err.message || err) });
    } finally { status.finishedAt = Date.now(); running = null; }
    return getMigrationStatus();
  })();
  return running;
}
