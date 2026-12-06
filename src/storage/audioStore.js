// Persistent audio storage: audio bytes live OUTSIDE project records, as immutable "assets" split
// into chunks. (Not to be confused with audioAssets.js, which is the in-memory AudioBuffer <-> asset
// registry used when serializing a project.)
//
//   audioAssets  { id, mimeType, byteLength, chunkSize, chunkCount, crc32, state, complete, ... }
//   audioChunks  { assetId, index, data: ArrayBuffer (<= chunkSize), crc }      key = [assetId, index]
//
// Asset life cycle
//   staging    written chunk by chunk (several small transactions), then fully read back and verified.
//              A staging asset is NEVER treated as valid: readers refuse it and a project record may not
//              reference it until the commit transaction flips it to `committed`.
//   committed  immutable. Flipped ONLY inside the transaction that writes the project/version record
//              that references it (see projectStore.commitRecord), so "record exists" implies "all its
//              assets are complete".
// Assets are immutable and identified by id: the same id always means the same bytes. That is what lets
// unchanged audio be skipped on every autosave, shared by version snapshots and duplicated projects,
// and migrated idempotently.
//
// Deletion is by reference counting through the `byAsset` indexes (projects + versions), re-checked
// inside the delete transaction itself so it cannot race with a commit that re-references an asset.
import {
  runTx, req, keyRange, withLock,
  STORE_PROJECTS, STORE_VERSIONS, STORE_ASSETS, STORE_CHUNKS
} from './idb.js';
import { CRC_INIT, crc32Update, crc32Final } from './crc32.js';

export const CHUNK_SIZE = 8 * 1024 * 1024;           // per-chunk size for new assets (recorded per asset)
export const STAGING_BATCH_BYTES = 32 * 1024 * 1024;  // chunks written per transaction
export const STAGING_TTL_MS = 30 * 60 * 1000;         // staging assets older than this (no heartbeat) are abandoned

let chunkSize = CHUNK_SIZE;
let batchBytes = STAGING_BATCH_BYTES;
const inFlight = new Set();                            // asset ids this tab is writing right now (GC skips them)

export function setChunkingForTests({ chunkSize: c, batchBytes: b } = {}) {
  chunkSize = c || CHUNK_SIZE; batchBytes = b || STAGING_BATCH_BYTES;
}
export function resetAudioStoreForTests() { inFlight.clear(); chunkSize = CHUNK_SIZE; batchBytes = STAGING_BATCH_BYTES; }
export const isAssetInFlight = (id) => inFlight.has(id);

export class AssetError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'AssetError';
    this.code = code; // missing-asset | not-committed | missing-chunk | corrupt-chunk | size-mismatch | checksum-mismatch | verify-failed | empty-asset | short-read | bad-source
    Object.assign(this, extra);
  }
}

const chunkRange = (id) => keyRange().bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
const now = () => Date.now();

// ---------------------------------------------------------------- source handling
// A source describes bytes to store: { id, mimeType, blob | data | readBlob() | read() }.
// Blobs are sliced chunk by chunk (never converted to one big ArrayBuffer).
async function resolveSource(source) {
  if (!source || typeof source.id !== 'string' || !source.id) throw new AssetError('bad-source', 'Audio asset has no id.');
  let blob = source.blob;
  let data = source.data;
  if (!blob && !data) {
    if (typeof source.readBlob === 'function') blob = await source.readBlob();
    else if (typeof source.read === 'function') data = await source.read();
  }
  if (blob && typeof blob.slice === 'function') {
    return { id: source.id, mimeType: source.mimeType || blob.type || 'application/octet-stream', size: blob.size, read: (s, e) => blob.slice(s, e).arrayBuffer() };
  }
  if (data) {
    const u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return { id: source.id, mimeType: source.mimeType || 'application/octet-stream', size: u8.byteLength, read: async (s, e) => u8.slice(s, e).buffer };
  }
  throw new AssetError('bad-source', `Audio asset "${source.id}" has no bytes.`);
}

async function crcOfReader(reader, size) {
  let state = CRC_INIT;
  for (let off = 0; off < size; off += chunkSize) state = crc32Update(state, new Uint8Array(await reader.read(off, Math.min(size, off + chunkSize))));
  return crc32Final(state);
}

// ---------------------------------------------------------------- metadata helpers
export function getAssetMetas(ids) {
  return runTx(STORE_ASSETS, 'readonly', async (tx) => {
    const store = tx.objectStore(STORE_ASSETS);
    const out = new Map();
    const rows = await Promise.all(ids.map((id) => req(store.get(id))));
    rows.forEach((m) => { if (m) out.set(m.id, m); });
    return out;
  });
}
const putMeta = (meta) => runTx(STORE_ASSETS, 'readwrite', (tx) => req(tx.objectStore(STORE_ASSETS).put(meta)));

export function deleteAssetData(id) {
  return runTx([STORE_ASSETS, STORE_CHUNKS], 'readwrite', (tx) => Promise.all([
    req(tx.objectStore(STORE_CHUNKS).delete(chunkRange(id))),
    req(tx.objectStore(STORE_ASSETS).delete(id))
  ]));
}

// ---------------------------------------------------------------- scanning (verify / read)
// Walks every chunk of an asset in order, checking index continuity, size, per-chunk CRC and the
// whole-asset CRC. Optionally collects the bytes as Blob parts.
function scanAsset(meta, { collect = false } = {}) {
  return runTx(STORE_CHUNKS, 'readonly', (tx) => new Promise((resolve, reject) => {
    const problems = []; const parts = [];
    let expect = 0; let whole = CRC_INIT; let wholeValid = true;
    const r = tx.objectStore(STORE_CHUNKS).openCursor(chunkRange(meta.id));
    r.onerror = () => reject(r.error);
    r.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor) {
        for (; expect < meta.chunkCount; expect++) { problems.push({ code: 'missing-chunk', index: expect }); wholeValid = false; }
        if (wholeValid && meta.crc32 !== null && meta.crc32 !== undefined && crc32Final(whole) !== (meta.crc32 >>> 0)) problems.push({ code: 'checksum-mismatch' });
        resolve({ problems, parts });
        return;
      }
      const c = cursor.value; const idx = c.index;
      if (idx >= meta.chunkCount) problems.push({ code: 'extra-chunk', index: idx });
      else {
        for (; expect < idx; expect++) { problems.push({ code: 'missing-chunk', index: expect }); wholeValid = false; }
        expect = idx + 1;
        const bytes = c.data instanceof ArrayBuffer ? new Uint8Array(c.data) : null;
        const want = idx === meta.chunkCount - 1 ? meta.byteLength - idx * meta.chunkSize : meta.chunkSize;
        if (!bytes || bytes.byteLength !== want) { problems.push({ code: 'size-mismatch', index: idx, expected: want, actual: bytes ? bytes.byteLength : null }); wholeValid = false; }
        else {
          const cc = crc32Final(crc32Update(CRC_INIT, bytes));
          if (cc !== (c.crc >>> 0)) { problems.push({ code: 'corrupt-chunk', index: idx }); wholeValid = false; }
          else { whole = crc32Update(whole, bytes); if (collect) parts.push(new Blob([c.data])); }
        }
      }
      cursor.continue();
    };
  }));
}

// full=false: only checks that every chunk row exists (cheap). full=true: reads everything back.
export async function verifyAsset(id, { full = true, expected = null } = {}) {
  const meta = expected || (await getAssetMetas([id])).get(id);
  if (!meta) return { ok: false, problems: [{ code: 'missing-asset' }] };
  if (!full) {
    const keys = await runTx(STORE_CHUNKS, 'readonly', (tx) => req(tx.objectStore(STORE_CHUNKS).getAllKeys(chunkRange(id))));
    const have = new Set(keys.map((k) => k[1]));
    const problems = [];
    for (let i = 0; i < meta.chunkCount; i++) if (!have.has(i)) problems.push({ code: 'missing-chunk', index: i });
    return { ok: problems.length === 0, problems };
  }
  const { problems } = await scanAsset(meta);
  return { ok: problems.length === 0, problems };
}

// Reads a committed asset back as a Blob (chunk by chunk) and throws AssetError on ANY inconsistency.
export async function readAssetBlob(id, { verify = true } = {}) {
  const meta = (await getAssetMetas([id])).get(id);
  if (!meta) throw new AssetError('missing-asset', `Audio asset "${id}" is not in storage.`, { assetId: id });
  if (meta.state !== 'committed') throw new AssetError('not-committed', `Audio asset "${id}" was never completely saved.`, { assetId: id });
  const { problems, parts } = await scanAsset(meta, { collect: true });
  if (problems.length && verify) {
    const first = problems[0];
    throw new AssetError(first.code, `Audio asset "${id}" is damaged (${problems.map((p) => p.code + (p.index !== undefined ? ' #' + p.index : '')).slice(0, 4).join(', ')}).`, { assetId: id, problems });
  }
  return new Blob(parts, { type: meta.mimeType });
}
export async function readAssetBytes(id) { return (await readAssetBlob(id)).arrayBuffer(); }

// ---------------------------------------------------------------- staging (write)
// Writes `source` as a STAGING asset and verifies it by reading it back. Never touches a committed
// asset: if `id` is already committed it is returned unchanged (assets are immutable).
export async function stageAsset(source, { expectedCrc32, onProgress } = {}) {
  const src = await resolveSource(source);
  const { id, mimeType, size, read } = src;
  if (!size) throw new AssetError('empty-asset', `Audio asset "${id}" is empty.`, { assetId: id });
  inFlight.add(id);
  try {
    const existing = (await getAssetMetas([id])).get(id);
    if (existing && existing.state === 'committed') {
      // Immutable: never overwritten. If the caller knows the checksum of what it wants stored and it
      // differs, this is a different asset under a taken id, not a duplicate.
      if (existing.byteLength !== size || (expectedCrc32 !== undefined && (expectedCrc32 >>> 0) !== (existing.crc32 >>> 0))) {
        throw new AssetError(existing.byteLength !== size ? 'size-conflict' : 'content-conflict', `Audio asset "${id}" is already stored with different content and is never overwritten.`, { assetId: id });
      }
      return existing;
    }
    const count = Math.ceil(size / chunkSize);

    // An earlier attempt may have staged and verified this asset and then failed only at the commit
    // step (e.g. quota). Reuse it if the bytes are provably the same, instead of rewriting them.
    if (existing && existing.state === 'staging' && existing.complete && existing.byteLength === size
        && existing.chunkSize === chunkSize && existing.chunkCount === count) {
      const crc = await crcOfReader(src, size);
      if (crc === existing.crc32 && (expectedCrc32 === undefined || (expectedCrc32 >>> 0) === crc) && (await verifyAsset(id, { full: false })).ok) {
        const touched = { ...existing, stagedAt: now() };
        await putMeta(touched);
        return touched;
      }
    }
    if (existing) await deleteAssetData(id);

    const t0 = now();
    let meta = { id, mimeType, byteLength: size, chunkSize, chunkCount: count, crc32: null, state: 'staging', complete: false, createdAt: t0, stagedAt: t0, schema: 1 };
    try {
      await putMeta(meta);
      let whole = CRC_INIT; let index = 0;
      while (index < count) {
        const batch = []; let bytes = 0;
        while (index < count && (batch.length === 0 || bytes < batchBytes)) {
          const start = index * chunkSize; const end = Math.min(size, start + chunkSize);
          const ab = await read(start, end);
          if (ab.byteLength !== end - start) throw new AssetError('short-read', `Could not read all of "${id}" (expected ${end - start} bytes, got ${ab.byteLength}).`, { assetId: id });
          const u8 = new Uint8Array(ab);
          whole = crc32Update(whole, u8);
          batch.push({ assetId: id, index, data: ab, crc: crc32Final(crc32Update(CRC_INIT, u8)) });
          bytes += ab.byteLength; index++;
        }
        meta = { ...meta, stagedAt: now() }; // heartbeat: tells other tabs/GC this write is alive
        await runTx([STORE_ASSETS, STORE_CHUNKS], 'readwrite', (tx) => {
          const cs = tx.objectStore(STORE_CHUNKS);
          return Promise.all([...batch.map((c) => req(cs.put(c))), req(tx.objectStore(STORE_ASSETS).put(meta))]);
        });
        if (onProgress) { try { onProgress({ id, written: Math.min(size, index * chunkSize), total: size }); } catch (_) { /* UI hook must not break saving */ } }
      }
      const crc = crc32Final(whole);
      if (expectedCrc32 !== undefined && (expectedCrc32 >>> 0) !== crc) {
        throw new AssetError('checksum-mismatch', `Audio asset "${id}" does not match its checksum; the source data is damaged.`, { assetId: id });
      }
      meta = { ...meta, crc32: crc };
      const v = await verifyAsset(id, { full: true, expected: meta });
      if (!v.ok) throw new AssetError('verify-failed', `Audio asset "${id}" could not be read back correctly after writing.`, { assetId: id, problems: v.problems });
      meta = { ...meta, complete: true, verifiedAt: now(), stagedAt: now() };
      await putMeta(meta);
      return meta;
    } catch (err) {
      // Free the space this failed attempt used (important when the failure was a quota error).
      // Best effort: if even this fails, the stale-staging sweep reclaims it later.
      await deleteAssetData(id).catch((e) => console.warn(`Could not clean up partial asset "${id}":`, e));
      throw err;
    }
  } finally { inFlight.delete(id); }
}

// ---------------------------------------------------------------- reference counting / garbage collection
export async function referenceCount(tx, id) {
  const q = keyRange().only(id);
  const [a, b] = await Promise.all([
    req(tx.objectStore(STORE_PROJECTS).index('byAsset').count(q)),
    req(tx.objectStore(STORE_VERSIONS).index('byAsset').count(q))
  ]);
  return a + b;
}

// Removes (1) committed assets no project or version references, (2) abandoned staging assets
// (no heartbeat for `stagingTtlMs`, and not being written by this tab), (3) orphan chunks with no
// asset row. The reference check is repeated INSIDE each delete transaction, so an asset that a
// concurrent commit just re-referenced (e.g. via undo) is never deleted.
export function collectGarbage({ stagingTtlMs = STAGING_TTL_MS, batch = 8, nowMs = now() } = {}) {
  return withLock('gc', async () => {
    const stats = { deletedAssets: 0, deletedBytes: 0, abandonedStaging: 0, orphanChunkAssets: 0, keptReferenced: 0, skippedInFlight: 0, errors: [] };
    const metas = await runTx(STORE_ASSETS, 'readonly', (tx) => req(tx.objectStore(STORE_ASSETS).getAll()));
    const candidates = metas.filter((m) => m.state === 'committed' || nowMs - (m.stagedAt || m.createdAt || 0) > stagingTtlMs);
    for (let i = 0; i < candidates.length; i += batch) {
      const slice = candidates.slice(i, i + batch);
      try {
        const r = await runTx([STORE_PROJECTS, STORE_VERSIONS, STORE_ASSETS, STORE_CHUNKS], 'readwrite', async (tx) => {
          const res = { deleted: 0, bytes: 0, staging: 0, kept: 0, inflight: 0 };
          for (const c of slice) {
            if (inFlight.has(c.id)) { res.inflight++; continue; }
            const cur = await req(tx.objectStore(STORE_ASSETS).get(c.id));
            if (!cur) continue;
            if (cur.state === 'committed') {
              if ((await referenceCount(tx, cur.id)) > 0) { res.kept++; continue; }
            } else if (nowMs - (cur.stagedAt || cur.createdAt || 0) <= stagingTtlMs) continue;
            await Promise.all([req(tx.objectStore(STORE_CHUNKS).delete(chunkRange(cur.id))), req(tx.objectStore(STORE_ASSETS).delete(cur.id))]);
            if (cur.state === 'committed') { res.deleted++; res.bytes += cur.byteLength || 0; } else res.staging++;
          }
          return res;
        });
        stats.deletedAssets += r.deleted; stats.deletedBytes += r.bytes; stats.abandonedStaging += r.staging;
        stats.keptReferenced += r.kept; stats.skippedInFlight += r.inflight;
      } catch (e) { console.warn('Storage cleanup batch failed (will retry next time):', e); stats.errors.push(String(e && e.message || e)); }
    }
    try {
      const keys = await runTx(STORE_CHUNKS, 'readonly', (tx) => req(tx.objectStore(STORE_CHUNKS).getAllKeys()));
      const owners = [...new Set(keys.map((k) => k[0]))];
      if (owners.length) {
        const have = new Set((await runTx(STORE_ASSETS, 'readonly', (tx) => req(tx.objectStore(STORE_ASSETS).getAllKeys()))));
        for (const id of owners.filter((o) => !have.has(o) && !inFlight.has(o))) {
          const removed = await runTx([STORE_ASSETS, STORE_CHUNKS], 'readwrite', async (tx) => {
            if (await req(tx.objectStore(STORE_ASSETS).get(id))) return false; // an asset row appeared meanwhile
            await req(tx.objectStore(STORE_CHUNKS).delete(chunkRange(id)));
            return true;
          });
          if (removed) stats.orphanChunkAssets++;
        }
      }
    } catch (e) { console.warn('Orphan chunk cleanup failed:', e); stats.errors.push(String(e && e.message || e)); }
    return stats;
  });
}

// Run at startup: reclaims leftovers of a crashed/aborted save or migration.
export const recoverStorage = (opts) => collectGarbage(opts);

// ---------------------------------------------------------------- reporting
export async function getStorageReport() {
  const data = await runTx([STORE_PROJECTS, STORE_VERSIONS, STORE_ASSETS], 'readonly', async (tx) => {
    const metas = await req(tx.objectStore(STORE_ASSETS).getAll());
    const rep = { assets: { count: metas.length, bytes: 0, committed: 0, staging: 0, stagingBytes: 0 }, referencedBytes: 0, unreferencedBytes: 0, projects: {}, versions: {} };
    for (const m of metas) {
      if (m.state === 'committed') {
        rep.assets.committed++; rep.assets.bytes += m.byteLength || 0;
        if ((await referenceCount(tx, m.id)) > 0) rep.referencedBytes += m.byteLength || 0; else rep.unreferencedBytes += m.byteLength || 0;
      } else { rep.assets.staging++; rep.assets.stagingBytes += m.byteLength || 0; }
    }
    for (const [key, name] of [['projects', STORE_PROJECTS], ['versions', STORE_VERSIONS]]) {
      const store = tx.objectStore(name);
      const [total, migrated] = await Promise.all([req(store.count()), req(store.index('byStorage').count())]);
      rep[key] = { total, legacy: total - migrated };
    }
    return rep;
  });
  let estimate = null;
  try {
    const s = globalThis.navigator && globalThis.navigator.storage;
    if (s && s.estimate) { const e = await s.estimate(); estimate = { usage: e.usage, quota: e.quota, persisted: s.persisted ? await s.persisted() : null }; }
  } catch (_) { /* estimate is optional */ }
  return { ...data, estimate };
}

// ---------------------------------------------------------------- user-facing integrity tools
// Which projects/versions reference an asset (cheap: index lookups, no record bodies are loaded).
export function findAssetOwners(id) {
  return runTx([STORE_PROJECTS, STORE_VERSIONS], 'readonly', async (tx) => {
    const q = keyRange().only(id);
    const [projects, versions] = await Promise.all([
      req(tx.objectStore(STORE_PROJECTS).index('byAsset').getAllKeys(q)),
      req(tx.objectStore(STORE_VERSIONS).index('byAsset').getAllKeys(q))
    ]);
    return { projects, versions };
  });
}

// Reads every committed asset back and checks it (sizes, per-chunk CRC, whole-asset CRC).
// Sequential on purpose: one chunk in memory at a time. Returns { checked, damaged: [{ id, byteLength, problems }] }.
export async function verifyAllAssets({ onProgress } = {}) {
  const metas = (await runTx(STORE_ASSETS, 'readonly', (tx) => req(tx.objectStore(STORE_ASSETS).getAll()))).filter((m) => m.state === 'committed');
  const damaged = [];
  for (let i = 0; i < metas.length; i++) {
    const v = await verifyAsset(metas[i].id, { full: true, expected: metas[i] });
    if (!v.ok) damaged.push({ id: metas[i].id, byteLength: metas[i].byteLength, problems: v.problems });
    if (onProgress) { try { onProgress({ done: i + 1, total: metas.length }); } catch (_) { /* UI hook */ } }
  }
  return { checked: metas.length, damaged };
}
