// Shared IndexedDB plumbing for every storage module: ONE cached connection (the old code opened a
// new connection on every call and never closed it), the schema + its upgrade path, a promise-based
// transaction helper, and per-name locks.
//
// Schema history
//   v1  projects
//   v2  + versions (index byProject), projects.favorite
//   v3  + projectMeta (derived Hub summaries; backfilled once)
//   v4  + audioAssets (one small metadata row per audio asset)
//       + audioChunks (the audio bytes, split into <= 8 MiB chunks, keyed [assetId, index])
//       + projects/versions index `byAsset` (multiEntry on the derived `assetIds` array) so "is this
//         asset still referenced?" is an index lookup instead of a scan of large records
//       + projects/versions index `byStorage` (records that carry `storageVersion`) so legacy
//         (inline-audio) records can be counted/listed without loading them
//     v4 deliberately migrates NO data inside the upgrade transaction: existing project records are
//     left untouched and are converted lazily, one record at a time (see migration.js)
//   v5  + syncQueue and syncMeta
//   v6  + account/workspaces/devices/projectAccess metadata (no credentials).
import { summarizeProject } from './projectSummary.js';

export const DB_NAME = 'reeltape-db';
export const DB_VERSION = 6;
export const STORE_PROJECTS = 'projects';
export const STORE_VERSIONS = 'versions';
export const STORE_META = 'projectMeta';
export const STORE_ASSETS = 'audioAssets';
export const STORE_CHUNKS = 'audioChunks';
export const STORE_SYNC_QUEUE = 'syncQueue';
export const STORE_SYNC_META = 'syncMeta';
export const STORE_ACCOUNT = 'account';
export const STORE_WORKSPACES = 'workspaces';
export const STORE_DEVICES = 'devices';
export const STORE_PROJECT_ACCESS = 'projectAccess';

let idbFactory = null;          // tests inject a fake
let dbPromise = null;

export function setIndexedDBForTests(factory) { idbFactory = factory; resetConnection(); }
export function keyRange() { return globalThis.IDBKeyRange; }

export function resetConnection() {
  const p = dbPromise;
  dbPromise = null;
  if (p) p.then((db) => { try { db.close(); } catch (_) { /* already closed */ } }, () => {});
}

function ensureIndex(store, name, keyPath, options) {
  if (!store.indexNames.contains(name)) store.createIndex(name, keyPath, options);
}

function upgrade(db, tx, oldVersion) {
  if (!db.objectStoreNames.contains(STORE_PROJECTS)) db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
  if (!db.objectStoreNames.contains(STORE_VERSIONS)) {
    const vs = db.createObjectStore(STORE_VERSIONS, { keyPath: 'versionId' });
    vs.createIndex('byProject', 'projectId', { unique: false });
  }
  if (!db.objectStoreNames.contains(STORE_META)) {
    const meta = db.createObjectStore(STORE_META, { keyPath: 'id' });
    // One-time backfill for projects saved before v3 (cheap summary: no peaks/duration).
    if (oldVersion >= 1) {
      tx.objectStore(STORE_PROJECTS).openCursor().onsuccess = (ev) => {
        const cursor = ev.target.result;
        if (!cursor) return;
        try { meta.put(summarizeProject(cursor.value)); } catch (err) { console.warn('Summary backfill skipped a record', err); }
        cursor.continue();
      };
    }
  }
  if (!db.objectStoreNames.contains(STORE_ASSETS)) {
    const assets = db.createObjectStore(STORE_ASSETS, { keyPath: 'id' });
    assets.createIndex('byState', 'state', { unique: false });
  }
  if (!db.objectStoreNames.contains(STORE_CHUNKS)) db.createObjectStore(STORE_CHUNKS, { keyPath: ['assetId', 'index'] });
  // Phase 8: durable, small sync intents and per-project remote revision metadata.
  if (!db.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
    const queue = db.createObjectStore(STORE_SYNC_QUEUE, { keyPath: 'id' });
    queue.createIndex('byProject', 'projectId', { unique: false });
    queue.createIndex('byCreatedAt', 'createdAt', { unique: false });
  }
  if (!db.objectStoreNames.contains(STORE_SYNC_META)) db.createObjectStore(STORE_SYNC_META, { keyPath: 'projectId' });
  // Phase 8 Prompt 03: local account/workspace metadata. Credentials and provider tokens are NEVER stored here.
  if (!db.objectStoreNames.contains(STORE_ACCOUNT)) db.createObjectStore(STORE_ACCOUNT, { keyPath: 'id' });
  if (!db.objectStoreNames.contains(STORE_WORKSPACES)) { const ws = db.createObjectStore(STORE_WORKSPACES, { keyPath: 'id' }); ws.createIndex('byOwner', 'ownerId', { unique: false }); }
  if (!db.objectStoreNames.contains(STORE_DEVICES)) { const devices = db.createObjectStore(STORE_DEVICES, { keyPath: 'id' }); devices.createIndex('byAccount', 'accountId', { unique: false }); }
  if (!db.objectStoreNames.contains(STORE_PROJECT_ACCESS)) { const access = db.createObjectStore(STORE_PROJECT_ACCESS, { keyPath: 'projectId' }); access.createIndex('byWorkspace', 'workspaceId', { unique: false }); }
  for (const name of [STORE_PROJECTS, STORE_VERSIONS]) {
    const store = tx.objectStore(name);
    ensureIndex(store, 'byAsset', 'assetIds', { multiEntry: true });
    ensureIndex(store, 'byStorage', 'storageVersion', { unique: false });
  }
}

function openDb() {
  const factory = idbFactory || globalThis.indexedDB;
  if (!factory) return Promise.reject(Object.assign(new Error('IndexedDB is not available in this browser or mode.'), { name: 'SecurityError', unavailable: true }));
  return new Promise((resolve, reject) => {
    let req;
    try { req = factory.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
    req.onupgradeneeded = (e) => upgrade(req.result, req.transaction, e.oldVersion);
    req.onsuccess = () => {
      const db = req.result;
      // Let another tab upgrade the schema instead of blocking it, and forget a connection the browser closed.
      db.onversionchange = () => { try { db.close(); } catch (_) { /* ignore */ } dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => console.warn('IndexedDB upgrade is waiting for other ReelTape tabs to close.');
  });
}

export function getDb() {
  if (!dbPromise) dbPromise = openDb().catch((err) => { dbPromise = null; throw err; });
  return dbPromise;
}

// IDBRequest -> Promise
export function req(r) {
  const p = new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  // A request that nobody awaits (e.g. an earlier put() of a batch when a later put() throws synchronously)
  // would otherwise reject with "the transaction was aborted" as an UNHANDLED rejection. Awaiting callers
  // still receive the rejection normally; this only marks the orphan as observed.
  p.catch(() => {});
  return p;
}

// Runs `work(tx)` inside one transaction and resolves with its result once the transaction has
// COMMITTED (oncomplete). Any error thrown by `work` aborts the transaction (nothing is written)
// and rejects with that error. `durability: 'strict'` asks the browser to flush to disk before
// reporting completion (ignored where unsupported); we use it for commit points.
export async function runTx(storeNames, mode, work, { durability } = {}) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      try { tx = durability ? db.transaction(storeNames, mode, { durability }) : db.transaction(storeNames, mode); }
      catch (e) { if (durability && e && e.name === 'TypeError') tx = db.transaction(storeNames, mode); else throw e; }
    } catch (e) { reject(e); return; }
    let result; let failure = null;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || tx.error || Object.assign(new Error('The storage transaction was aborted.'), { name: 'AbortError' }));
    const fail = (e) => { failure = failure || e; try { tx.abort(); } catch (_) { /* already finished */ } };
    try { Promise.resolve(work(tx)).then((v) => { result = v; }, fail); } catch (e) { fail(e); }
  });
}

// Mutual exclusion by name: always in-process; also across tabs when the Web Locks API exists.
const chains = new Map();
export async function withLock(name, fn) {
  const prev = chains.get(name) || Promise.resolve();
  let release;
  const gate = new Promise((r) => { release = r; });
  const mine = prev.then(() => gate);
  chains.set(name, mine);
  await prev;
  try {
    const locks = globalThis.navigator && globalThis.navigator.locks;
    if (locks && typeof locks.request === 'function') return await locks.request(`reeltape:${name}`, () => fn());
    return await fn();
  } finally {
    release();
    if (chains.get(name) === mine) chains.delete(name);
  }
}
