// Helpers that run INSIDE the browser page for tests/browser/phase3-prompt03.browser.mjs (real IndexedDB).
import { crc32Blob } from '../../src/storage/crc32.js';

// Deterministic synthetic "audio": xorshift noise in 4 MiB parts, assembled as a Blob (never one big array).
export function synth(length, seed = 1) {
  const PART = 4 * 1024 * 1024; const parts = [];
  let x = (seed * 2654435761) >>> 0 || 1;
  for (let off = 0; off < length; off += PART) {
    const n = Math.min(PART, length - off); const u = new Uint8Array(n);
    for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; u[i] = x & 255; }
    parts.push(u);
  }
  return new Blob(parts, { type: 'audio/wav' });
}

// Equal if same size + CRC-32 + 8 random 256 KiB windows compared byte for byte.
export async function blobsEqual(a, b) {
  if (a.size !== b.size) return { ok: false, why: `size ${a.size} vs ${b.size}` };
  const [ca, cb] = [await crc32Blob(a), await crc32Blob(b)];
  if (ca !== cb) return { ok: false, why: `crc ${ca} vs ${cb}` };
  const W = 256 * 1024;
  for (let i = 0; i < 8; i++) {
    const start = Math.floor(((i * 2654435761) % Math.max(1, a.size - W)) );
    const [x, y] = [new Uint8Array(await a.slice(start, start + W).arrayBuffer()), new Uint8Array(await b.slice(start, start + W).arrayBuffer())];
    for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return { ok: false, why: `byte ${start + k}` };
  }
  return { ok: true, crc: ca };
}

// ---- fault injection on the REAL IndexedDB (prototype patching) ----
const orig = { put: IDBObjectStore.prototype.put, del: IDBObjectStore.prototype.delete, tx: IDBDatabase.prototype.transaction };
export const counters = { chunkPuts: 0, assetPuts: 0, projectPuts: 0 };
let fault = null; let frozen = false;
IDBObjectStore.prototype.put = function (...a) {
  if (this.name === 'audioChunks') counters.chunkPuts++;
  if (this.name === 'audioAssets') counters.assetPuts++;
  if (this.name === 'projects') counters.projectPuts++;
  if (fault && fault.type === 'put' && this.name === fault.store && fault.match(a[0], ++fault.seen)) {
    if (fault.once) { const f = fault; fault = null; if (f.freeze) frozen = true; throw new DOMException(f.message || 'injected', f.errorName); }
    if (fault.freeze) frozen = true;
    throw new DOMException(fault.message || 'injected', fault.errorName);
  }
  return orig.put.apply(this, a);
};
IDBObjectStore.prototype.delete = function (...a) {
  if (fault && fault.type === 'delete' && this.name === fault.store && ++fault.seen) {
    const f = fault; if (f.once) fault = null; throw new DOMException(f.message || 'injected', f.errorName);
  }
  return orig.del.apply(this, a);
};
IDBDatabase.prototype.transaction = function (...a) {
  if (frozen) throw new DOMException('The database connection is closing.', 'InvalidStateError');
  return orig.tx.apply(this, a);
};
export function injectFault(f) { fault = { seen: 0, match: () => true, errorName: 'QuotaExceededError', ...f }; }
export function clearFaults() { fault = null; frozen = false; }
export function resetCounters() { counters.chunkPuts = counters.assetPuts = counters.projectPuts = 0; }

export const rawGet = (db, storeName, key) => new Promise((res, rej) => { const r = db.transaction(storeName, 'readonly').objectStore(storeName).get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
export const rawPut = (db, storeName, value) => new Promise((res, rej) => { const tx = db.transaction(storeName, 'readwrite'); tx.objectStore(storeName).put(value); tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
export const rawKeys = (db, storeName) => new Promise((res, rej) => { const r = db.transaction(storeName, 'readonly').objectStore(storeName).getAllKeys(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
export const deleteDatabase = (name) => new Promise((res, rej) => { const r = indexedDB.deleteDatabase(name); r.onsuccess = () => res(); r.onerror = () => rej(r.error); r.onblocked = () => res(); });
export const toB64 = async (blob) => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
