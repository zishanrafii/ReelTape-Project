// Shared setup for storage tests: a fresh in-memory IndexedDB, small chunks (so multi-chunk logic runs
// on KB-sized data), background GC switched off (tests decide when cleanup runs), and deterministic data.
import { MemoryIDBFactory, FakeKeyRange } from './memoryIdb.js';
import * as idb from '../../src/storage/idb.js';
import * as audioStore from '../../src/storage/audioStore.js';
import * as store from '../../src/storage/projectStore.js';
import * as migration from '../../src/storage/migration.js';

export const CHUNK = 1024;
globalThis.IDBKeyRange = FakeKeyRange;

function configure(chunkSize, batchBytes) {
  audioStore.resetAudioStoreForTests();
  audioStore.setChunkingForTests({ chunkSize, batchBytes });
  store.configureStoreForTests({ autoGc: false });
  migration.resetMigrationForTests();
}
export function freshStore({ chunkSize = CHUNK, batchBytes = CHUNK * 3 } = {}) {
  const factory = new MemoryIDBFactory();
  idb.setIndexedDBForTests(factory);
  configure(chunkSize, batchBytes);
  return factory;
}
// "The tab was closed / the browser crashed and the app was reopened": same data, all in-memory state gone.
export function reopenStore(factory, { chunkSize = CHUNK, batchBytes = CHUNK * 3 } = {}) {
  factory.thaw();
  idb.setIndexedDBForTests(factory);
  configure(chunkSize, batchBytes);
}
// Deterministic pseudo-audio bytes.
export function pcm(length, seed = 1) {
  const u = new Uint8Array(length); let x = (seed * 2654435761) >>> 0;
  for (let i = 0; i < length; i++) { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; u[i] = x >>> 24; }
  return u;
}
export const blobOf = (u8, type = 'audio/wav') => new Blob([u8], { type });
export const same = (a, b) => a.byteLength === b.byteLength && new Uint8Array(a).every((v, i) => v === new Uint8Array(b)[i]);
export { idb, audioStore, store, migration, MemoryIDBFactory };
