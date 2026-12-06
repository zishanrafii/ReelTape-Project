// Phase 3 / Prompt 03: lazy, idempotent, crash-safe migration of legacy (inline-audio) records.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, reopenStore, pcm, same, CHUNK, idb, audioStore, store, migration } from './helpers/storageEnv.js';
import { restoreProjectTracks } from '../src/storage/audioAssets.js';
import { summarizeProject } from '../src/storage/projectSummary.js';

let f;
beforeEach(() => { f = freshStore(); });
const quiet = async (fn) => { const w = console.warn; const e = console.error; console.warn = () => {}; console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.error = e; } };
const put = (storeName, rec) => idb.runTx(storeName === 'projects' ? ['projects', 'projectMeta'] : storeName, 'readwrite', async (tx) => {
  await idb.req(tx.objectStore(storeName).put(rec));
  if (storeName === 'projects') await idb.req(tx.objectStore('projectMeta').put(summarizeProject(rec)));
});
const raw = (storeName, key) => idb.runTx(storeName, 'readonly', (tx) => idb.req(tx.objectStore(storeName).get(key)));
const chunkIds = async () => [...new Set((await idb.runTx('audioChunks', 'readonly', (tx) => idb.req(tx.objectStore('audioChunks').getAllKeys()))).map((k) => k[0]))].sort();
const ab = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
const bytesOf = async (id) => new Uint8Array(await audioStore.readAssetBytes(id));

// shape A: Phase 0.6+ (project.audio[] with inline data)
const legacyA = (id, assets, extra = {}) => ({
  id, name: `Legacy ${id}`, createdAt: 10, updatedAt: 20, bpm: 95, favorite: true, savedBy: 'manual',
  lyrics: { lines: [{ text: 'hello', time: 1, words: null }], key: 'C', chordsText: 'C G', lineChords: { 0: [{ pos: 1, chord: 'Am' }] } },
  midi: { clips: [{ id: 'c1', notes: [] }] },
  tracks: assets.map((a, i) => ({ meta: { name: `T${i + 1}`, gain: 0.8 }, audioRef: a.id, mimeType: 'audio/wav' })),
  audio: assets.map((a) => ({ id: a.id, mimeType: 'audio/wav', data: ab(a.bytes) })), ...extra
});
// shape B: before Phase 0.6 (per-track inline blob, no audio table, no audioRef)
const legacyB = (id, byteses) => ({
  id, name: `Old ${id}`, createdAt: 1, updatedAt: 2, bpm: 100,
  tracks: byteses.map((u, i) => ({ meta: { name: `Take ${i + 1}` }, blob: ab(u), mimeType: 'audio/webm' }))
});
const A = (id, len, seed) => ({ id, bytes: pcm(len, seed) });

test('old inline per-track blob project (shape B) migrates with identical audio bytes', async () => {
  const b1 = pcm(2500, 1); const b2 = pcm(1800, 2);
  await put('projects', legacyB('old1', [b1, b2]));
  assert.equal((await migration.migrateAllPending()).migrated, 1);
  const rec = await raw('projects', 'old1');
  assert.equal(rec.storageVersion, 2); assert.equal(JSON.stringify(rec).includes('"blob"'), false);
  assert.deepEqual(rec.tracks.map((t) => t.audioRef), ['legacy-old1-0', 'legacy-old1-1']);
  assert.ok(same(await bytesOf('legacy-old1-0'), b1)); assert.ok(same(await bytesOf('legacy-old1-1'), b2));
  assert.equal(rec.tracks[0].mimeType, 'audio/webm'); assert.equal(rec.tracks[0].meta.name, 'Take 1');
  assert.equal((await audioStore.getAssetMetas(['legacy-old1-0'])).get('legacy-old1-0').mimeType, 'audio/webm');
});

test('Phase 0.6+ project.audio[] project migrates; ids, bytes, lyrics, chords, MIDI and timestamps are preserved', async () => {
  const x = A('rec_1', 5000, 3); const y = A('rec_2', 3000, 4);
  const original = legacyA('p1', [x, y]);
  await put('projects', original);
  const before = await store.listProjectSummaries();
  await migration.migrateAllPending();
  const rec = await raw('projects', 'p1');
  assert.deepEqual(rec.assetIds, ['rec_1', 'rec_2']);
  assert.ok(same(await bytesOf('rec_1'), x.bytes)); assert.ok(same(await bytesOf('rec_2'), y.bytes));
  for (const k of ['id', 'name', 'createdAt', 'updatedAt', 'bpm', 'favorite', 'savedBy', 'lyrics', 'midi']) assert.deepEqual(rec[k], original[k], k);
  assert.deepEqual(rec.tracks, original.tracks);
  assert.deepEqual(await store.listProjectSummaries(), before, 'Hub summary (incl. "edited" time) is unchanged');
  const loaded = await store.loadProject('p1');
  const r = await restoreProjectTracks(loaded, async (b) => ({ len: b.byteLength }));
  assert.equal(r.tracks.length, 2); assert.equal(r.failed.length, 0);
});

test('a legacy project opens and works BEFORE any migration (hydration of inline audio, hub, duplicate)', async () => {
  const x = A('rec_1', 4000, 3);
  await put('projects', legacyA('p1', [x]));
  const loaded = await store.loadProject('p1');
  assert.ok(loaded.audio[0].data && same(loaded.audio[0].data, ab(x.bytes)));
  assert.equal((await store.listProjectSummaries()).length, 1);
  const dup = await store.duplicateProject('p1', 'Copy');            // legacy source => the copy is written in the new format
  assert.equal((await raw('projects', dup)).storageVersion, 2);
  assert.equal((await raw('projects', 'p1')).storageVersion, undefined, 'the original is not touched');
  assert.ok(same(await bytesOf('rec_1'), x.bytes));
  const rep = await audioStore.getStorageReport();
  assert.deepEqual(rep.projects, { total: 2, legacy: 1 });
});

test('legacy VERSION snapshots migrate too, and assets shared with the project are stored once', async () => {
  const x = A('rec_1', 4000, 3); const y = A('rec_2', 3000, 4);
  await put('projects', legacyA('p1', [x, y]));
  await put('versions', { ...legacyA('p1', [x]), versionId: 'p1__100', projectId: 'p1', snapshotAt: 100 });
  await put('versions', { ...legacyA('p1', [x, y]), versionId: 'p1__200', projectId: 'p1', snapshotAt: 200 });
  const status = await migration.migrateAllPending();
  assert.equal(status.migrated, 3); assert.equal(status.state, 'done');
  assert.deepEqual(await chunkIds(), ['rec_1', 'rec_2'], 'three records, two assets: nothing duplicated');
  const versions = await store.listVersionsForProject('p1');
  assert.deepEqual(versions.map((v) => v.versionId), ['p1__200', 'p1__100']);
  assert.ok(same(await (await store.loadVersion('p1__100')).audio[0].read(), x.bytes));
  assert.deepEqual((await audioStore.getStorageReport()).versions, { total: 2, legacy: 0 });
});

test('an asset id that already exists with DIFFERENT bytes is never overwritten: the legacy copy gets its own id and both play correctly', async () => {
  const first = A('shared', 3000, 1); const clash = A('shared', 3000, 2);   // same id, same size, different audio
  await put('projects', legacyA('p1', [first])); await put('projects', legacyA('p2', [clash]));
  await migration.migrateAllPending();
  const p1 = await raw('projects', 'p1'); const p2 = await raw('projects', 'p2');
  const ids = [p1.tracks[0].audioRef, p2.tracks[0].audioRef].sort();
  assert.notEqual(ids[0], ids[1]);
  const bytesFor = async (rec) => bytesOf(rec.tracks[0].audioRef);
  const got = [await bytesFor(p1), await bytesFor(p2)];
  assert.ok(got.some((g) => same(g, first.bytes)) && got.some((g) => same(g, clash.bytes)));
  assert.ok(same(await bytesFor(p1), first.bytes) !== same(await bytesFor(p2), first.bytes));
});

test('the same legacy bytes under the same id are shared, not duplicated', async () => {
  const x = A('rec_1', 3000, 1);
  await put('projects', legacyA('p1', [x])); await put('projects', legacyA('p2', [x]));
  await migration.migrateAllPending();
  assert.deepEqual(await chunkIds(), ['rec_1']);
});

test('INTERRUPTED migration (crash while writing chunks): legacy record intact; next run completes with no duplicates', async () => {
  const x = A('rec_1', CHUNK * 6, 3);
  await put('projects', legacyA('p1', [x]));
  let n = 0;
  f.injectFault({ freeze: true, match: (op) => op.store === 'audioChunks' && op.type === 'put' && ++n === 4, error: () => new DOMException('crashed', 'AbortError') });
  await quiet(() => migration.migrateAllPending());
  reopenStore(f);
  assert.equal((await raw('projects', 'p1')).storageVersion, undefined, 'still the legacy record');
  const loaded = await store.loadProject('p1');
  assert.ok(same(loaded.audio[0].data, ab(x.bytes)), 'the legacy project is fully usable after the crash');
  const status = await migration.migrateAllPending();
  assert.equal(status.state, 'done'); assert.equal(status.migrated, 1);
  assert.ok(same(await bytesOf('rec_1'), x.bytes));
  assert.deepEqual(await chunkIds(), ['rec_1']);
  assert.equal((await audioStore.getStorageReport()).assets.staging, 0);
});

test('INTERRUPTED migration (crash at the final commit): rolled back atomically, rerun reuses the verified staging', async () => {
  const x = A('rec_1', CHUNK * 3, 3);
  await put('projects', legacyA('p1', [x]));
  f.injectFault({ freeze: true, match: (op) => op.store === 'projects' && op.type === 'put' && op.value.storageVersion === 2, error: () => new DOMException('crashed', 'AbortError') });
  await quiet(() => migration.migrateAllPending());
  reopenStore(f);
  assert.equal((await raw('projects', 'p1')).storageVersion, undefined);
  assert.equal((await audioStore.getAssetMetas(['rec_1'])).get('rec_1').state, 'staging');
  let puts = 0; f.injectFault({ match: (op) => { if (op.store === 'audioChunks' && op.type === 'put') puts++; return false; }, error: () => null });
  assert.equal((await migration.migrateAllPending()).migrated, 1);
  assert.equal(puts, 0, 'no bytes rewritten');
  assert.ok(same(await bytesOf('rec_1'), x.bytes));
});

test('REPEATED migration is a no-op; concurrent callers share one run', async () => {
  await put('projects', legacyA('p1', [A('rec_1', 3000, 1)]));
  const [s1, s2] = await Promise.all([migration.migrateAllPending(), migration.migrateAllPending()]);
  assert.equal(s1.migrated, 1); assert.deepEqual(s1, s2);
  const before = JSON.stringify(await raw('projects', 'p1'));
  f.resetCounters();
  const again = await migration.migrateAllPending();
  assert.equal(again.migrated, 0); assert.equal(again.total, 0); assert.equal(again.state, 'done');
  assert.equal(f.puts.audioChunks || 0, 0); assert.equal(JSON.stringify(await raw('projects', 'p1')), before);
  assert.equal(await migration.migrateRecord('projects', 'p1'), 'skipped'); assert.equal(await migration.migrateRecord('projects', 'nope'), 'skipped');
});

test('migration followed by a reload: everything opens from the new format', async () => {
  const x = A('rec_1', 5000, 1);
  await put('projects', legacyA('p1', [x])); await put('projects', legacyB('old', [pcm(2000, 9)]));
  await migration.migrateAllPending();
  reopenStore(f);
  assert.deepEqual((await audioStore.getStorageReport()).projects, { total: 2, legacy: 0 });
  const p = await store.loadProject('p1');
  assert.ok(same(await p.audio[0].read(), x.bytes));
  assert.equal(p.lyrics.lineChords[0][0].chord, 'Am');
  assert.deepEqual(await migration.listLegacyRecords(), { projects: [], versions: [] });
});

test('one failing record never blocks the others; it stays legacy and readable, and is retried next run', async () => {
  await put('projects', legacyA('good1', [A('g1', 2000, 1)])); await put('projects', legacyA('bad', [A('b1', 2000, 2)])); await put('projects', legacyA('good2', [A('g2', 2000, 3)]));
  f.injectFault({ match: (op) => op.store === 'projects' && op.type === 'put' && op.value.id === 'bad' && op.value.storageVersion === 2, error: () => new DOMException('disk error', 'UnknownError') });
  const status = await quiet(() => migration.migrateAllPending());
  assert.equal(status.state, 'failed'); assert.equal(status.migrated, 2);
  assert.deepEqual(status.failed.map((x) => x.key), ['bad']);
  assert.equal((await raw('projects', 'bad')).storageVersion, undefined);
  assert.ok(same((await store.loadProject('bad')).audio[0].data, ab(pcm(2000, 2))));
  f.clearFault();
  const retry = await migration.migrateAllPending();
  assert.equal(retry.state, 'done'); assert.equal(retry.migrated, 1);
});

test('an autosave of an OPEN legacy project migrates it implicitly; the batch migration then skips it', async () => {
  const x = A('rec_1', 4000, 1);
  await put('projects', legacyA('p1', [x]));
  const loaded = await store.loadProject('p1');                            // inline data, as the app opens it
  const puts = []; f.injectFault({ match: (op) => { if (op.store === 'audioChunks' && op.type === 'put') puts.push(1); return false; }, error: () => null });
  await store.saveProject({ ...loaded, updatedAt: 99 });
  assert.equal((await raw('projects', 'p1')).storageVersion, 2);
  const written = puts.length;
  assert.equal((await migration.migrateAllPending()).migrated, 0);
  assert.equal(puts.length, written);
  assert.ok(same(await bytesOf('rec_1'), x.bytes));
});

test('migration and an autosave of the same project run one at a time (project lock) and both land consistently', async () => {
  const x = A('rec_1', CHUNK * 3, 1);
  await put('projects', legacyA('p1', [x]));
  const loaded = await store.loadProject('p1');
  await Promise.all([migration.migrateAllPending(), store.saveProject({ ...loaded, name: 'Renamed while migrating' })]);
  const rec = await raw('projects', 'p1');
  assert.equal(rec.storageVersion, 2); assert.ok(['Renamed while migrating', 'Legacy p1'].includes(rec.name));
  assert.ok(same(await bytesOf('rec_1'), x.bytes));
  assert.deepEqual(await chunkIds(), ['rec_1']);
});

test('legacy inline MIDI sampler audio becomes an asset during migration', async () => {
  const sample = pcm(2000, 8);
  await put('projects', legacyA('p1', [A('rec_1', 2000, 1)], { midi: { clips: [], sampler: { name: 's', rootNote: 60, audio: ab(sample) } } }));
  await migration.migrateAllPending();
  const rec = await raw('projects', 'p1');
  assert.match(rec.midi.sampler.audioRef, /^sampler-/); assert.equal('audio' in rec.midi.sampler, false);
  assert.ok(same((await store.loadProject('p1')).midi.sampler.audio, ab(sample)));
});

test('migration status reports progress', async () => {
  await put('projects', legacyA('p1', [A('a', 1500, 1)])); await put('projects', legacyA('p2', [A('b', 1500, 2)]));
  assert.equal(migration.getMigrationStatus().state, 'idle');
  const seen = [];
  const done = await migration.migrateAllPending({ onProgress: (s) => seen.push([s.done, s.total]) });
  assert.deepEqual(seen, [[1, 2], [2, 2]]); assert.equal(done.state, 'done');
});

test('records without any audio migrate cleanly (nothing to stage)', async () => {
  await put('projects', { id: 'empty', name: 'Lyrics only', createdAt: 1, updatedAt: 2, tracks: [], audio: [] });
  assert.equal((await migration.migrateAllPending()).migrated, 1);
  const rec = await raw('projects', 'empty');
  assert.equal(rec.storageVersion, 2); assert.deepEqual(rec.assetIds, []);
});

test('SCHEMA UPGRADE v3 -> v6 adds storage, sync and account/workspace stores and leaves existing records untouched', async () => {
  const { MemoryIDBFactory } = await import('./helpers/storageEnv.js');
  const factory = new MemoryIDBFactory();
  // build a v3 database exactly as Phase 2 would have
  await new Promise((resolve, reject) => {
    const r = factory.open('reeltape-db', 3);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      db.createObjectStore('versions', { keyPath: 'versionId' }).createIndex('byProject', 'projectId');
      db.createObjectStore('projectMeta', { keyPath: 'id' });
    };
    r.onsuccess = () => { const tx = r.result.transaction(['projects', 'projectMeta'], 'readwrite'); const rec = legacyA('p1', [A('rec_1', 3000, 1)]); tx.objectStore('projects').put(rec); tx.objectStore('projectMeta').put(summarizeProject(rec)); tx.oncomplete = () => { r.result.close(); resolve(); }; };
    r.onerror = () => reject(r.error);
  });
  idb.setIndexedDBForTests(factory); audioStore.resetAudioStoreForTests(); audioStore.setChunkingForTests({ chunkSize: CHUNK, batchBytes: CHUNK * 3 }); store.configureStoreForTests({ autoGc: false });
  const rec = await raw('projects', 'p1');
  assert.equal(rec.audio.length, 1, 'existing record untouched by the upgrade');
  assert.deepEqual([...factory.dbs.get('reeltape-db').stores.keys()].sort(), ['account', 'audioAssets', 'audioChunks', 'devices', 'projectAccess', 'projectMeta', 'projects', 'syncMeta', 'syncQueue', 'versions', 'workspaces']);
  assert.equal(factory.dbs.get('reeltape-db').version, 6);
  const st = factory.dbs.get('reeltape-db').stores;
  assert.ok(st.get('projects').indexes.has('byAsset') && st.get('projects').indexes.has('byStorage') && st.get('versions').indexes.has('byAsset'));
  assert.ok(st.get('syncQueue').indexes.has('byProject') && st.get('syncQueue').indexes.has('byCreatedAt'));
  assert.ok(st.has('syncMeta'));
  assert.ok(st.has('account') && st.has('workspaces') && st.has('devices') && st.has('projectAccess'));
  assert.deepEqual(await migration.listLegacyRecords(), { projects: ['p1'], versions: [] });
  assert.equal((await migration.migrateAllPending()).migrated, 1);
});
