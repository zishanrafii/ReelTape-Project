// Phase 3 / Prompt 03: chunked audio storage, integrity, commit protocol, crash safety, garbage collection.
// Runs the REAL store code on an in-memory IndexedDB (tests/helpers/memoryIdb.js). The same protocol is
// run against real IndexedDB in Chromium by tests/browser/phase3-prompt03.browser.mjs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, reopenStore, pcm, blobOf, same, CHUNK, idb, audioStore, store } from './helpers/storageEnv.js';
import { restoreProjectTracks } from '../src/storage/audioAssets.js';
import { restoreVersionSafely } from '../src/storage/versionRestore.js';
import { validateProjectRecord } from '../src/storage/projectSummary.js';

let f;
beforeEach(() => { f = freshStore(); });
const quiet = async (fn) => { const w = console.warn; const e = console.error; console.warn = () => {}; console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.error = e; } };

const proj = (id, assets, extra = {}) => ({
  id, name: id, createdAt: 1, updatedAt: 2, bpm: 100,
  tracks: assets.map((a, i) => ({ meta: { name: `T${i + 1}` }, audioRef: a.id, mimeType: 'audio/wav' })),
  audio: assets.map((a) => ({ id: a.id, mimeType: 'audio/wav', ...(a.data ? { data: a.data } : { blob: blobOf(a.bytes) }) })),
  ...extra
});
const asset = (id, len, seed = 1) => ({ id, bytes: pcm(len, seed) });
const bytesOf = async (id) => new Uint8Array(await audioStore.readAssetBytes(id));
const chunkRows = () => idb.runTx('audioChunks', 'readonly', (tx) => idb.req(tx.objectStore('audioChunks').getAllKeys()));
const metaOf = async (id) => (await audioStore.getAssetMetas([id])).get(id);
const countChunkPuts = () => { let n = 0; f.injectFault({ match: (op) => { if (op.store === 'audioChunks' && op.type === 'put') n++; return false; }, error: () => null }); return () => n; };

test('a saved project record contains NO audio bytes, only references; audio round-trips byte for byte', async () => {
  const a = asset('a1', 5000, 1); const b = { id: 'a2', data: pcm(2500, 2).buffer.slice(0), bytes: pcm(2500, 2) };
  await store.saveProject(proj('p1', [a, b]));
  const rec = await store.loadProjectRecord('p1');
  assert.equal('audio' in rec, false);
  assert.equal(rec.storageVersion, 2);
  assert.deepEqual(rec.assetIds, ['a1', 'a2']);
  assert.deepEqual(rec.audioAssets.map((x) => [x.id, x.byteLength]), [['a1', 5000], ['a2', 2500]]);
  assert.ok(JSON.stringify(rec).length < 2000, 'record stays small whatever the audio size');
  assert.ok(same(await bytesOf('a1'), a.bytes)); assert.ok(same(await bytesOf('a2'), b.bytes));
});

test('chunking: exact multiples, one byte over, tiny, and single-chunk assets', async () => {
  const cases = [[1, 1], [CHUNK - 1, 1], [CHUNK, 1], [CHUNK + 1, 2], [CHUNK * 3, 3], [CHUNK * 3 + 17, 4]];
  for (const [len, expectChunks] of cases) {
    const id = `len${len}`;
    await store.saveProject(proj(`p${len}`, [{ id, bytes: pcm(len, len) }]));
    const m = await metaOf(id);
    assert.equal(m.chunkCount, expectChunks, `${len} bytes`); assert.equal(m.chunkSize, CHUNK); assert.equal(m.byteLength, len);
    assert.ok(same(await bytesOf(id), pcm(len, len)), `${len} bytes round trip`);
  }
  const rows = await chunkRows();
  assert.ok(rows.every(([, i]) => Number.isInteger(i) && i >= 0));
});

test('chunk size is stored per asset: assets written with a different chunk size still read back', async () => {
  await store.saveProject(proj('p1', [asset('small', 3000, 3)]));
  audioStore.setChunkingForTests({ chunkSize: 700, batchBytes: 2100 });
  await store.saveProject(proj('p2', [asset('other', 3000, 4)]));
  assert.equal((await metaOf('small')).chunkSize, CHUNK); assert.equal((await metaOf('other')).chunkSize, 700);
  assert.ok(same(await bytesOf('small'), pcm(3000, 3))); assert.ok(same(await bytesOf('other'), pcm(3000, 4)));
});

test('unchanged audio is not rewritten on later saves; a changed asset writes only itself', async () => {
  const a = asset('a1', 4000, 1);
  await store.saveProject(proj('p1', [a]));
  const puts = countChunkPuts();
  await store.saveProject({ ...proj('p1', [a]), updatedAt: 99, bpm: 120 });
  assert.equal(puts(), 0, 'no chunk written for unchanged audio');
  const b = asset('a2', 2000, 2);
  await store.saveProject(proj('p1', [a, b]));
  assert.equal(puts(), 2, 'only the new asset (2 chunks) was written');
  assert.ok(same(await bytesOf('a1'), a.bytes));
});

test('the Project Hub listing never reads audio assets or chunks', async () => {
  await store.saveProject(proj('p1', [asset('a1', 9000, 1)])); await store.saveProject(proj('p2', [asset('a2', 9000, 2)]));
  f.resetCounters();
  const list = await store.listProjectSummaries();
  assert.deepEqual(list.map((s) => s.id).sort(), ['p1', 'p2']);
  assert.equal(f.reads.audioChunks || 0, 0); assert.equal(f.reads.audioAssets || 0, 0);
  f.resetCounters();
  await store.loadProject('p1');                                 // opening is LAZY too
  assert.equal(f.reads.audioChunks || 0, 0, 'hydrating a project does not read audio bytes');
});

test('rename and favourite edit the record in place without touching audio', async () => {
  await store.saveProject(proj('p1', [asset('a1', 4000, 1)]));
  f.resetCounters();
  await store.renameProject('p1', 'New name'); await store.setFavorite('p1', true);
  assert.equal(f.puts.audioChunks || 0, 0); assert.equal(f.reads.audioChunks || 0, 0);
  const rec = await store.loadProjectRecord('p1');
  assert.equal(rec.name, 'New name'); assert.equal(rec.favorite, true); assert.deepEqual(rec.assetIds, ['a1']);
  assert.equal((await store.listProjectSummaries())[0].name, 'New name');
  assert.equal(await store.setFavorite('missing', true), null);
  await assert.rejects(() => store.renameProject('missing', 'x'), /no longer exists/);
});

test('MIDI sampler audio becomes a content-addressed asset, is restored on load, and is not rewritten', async () => {
  const sample = pcm(2500, 7);
  const p = { ...proj('p1', [asset('a1', 2000, 1)]), midi: { clips: [], sampler: { name: 'kick', rootNote: 60, audio: sample.buffer.slice(0) } } };
  await store.saveProject(p);
  const rec = await store.loadProjectRecord('p1');
  assert.equal('audio' in rec.midi.sampler, false); assert.match(rec.midi.sampler.audioRef, /^sampler-[0-9a-f]+-2500$/);
  assert.ok(rec.assetIds.includes(rec.midi.sampler.audioRef));
  const loaded = await store.loadProject('p1');
  assert.ok(same(loaded.midi.sampler.audio, sample.buffer));
  const puts = countChunkPuts();
  await store.saveProject({ ...p, updatedAt: 5, midi: { ...p.midi, sampler: { ...p.midi.sampler, audio: sample.buffer.slice(0) } } });
  assert.equal(puts(), 0, 'identical sample => same asset id => nothing rewritten');
});

test('duplicating a project shares audio (zero bytes copied); deleting one keeps the other\'s audio; deleting both cleans up', async () => {
  await store.saveProject(proj('p1', [asset('a1', 5000, 1)]));
  const puts = countChunkPuts();
  const dupId = await store.duplicateProject('p1', 'Copy');
  assert.equal(puts(), 0, 'no audio copied');
  assert.deepEqual((await store.loadProjectRecord(dupId)).assetIds, ['a1']);
  await store.deleteProject('p1');
  assert.ok(same(await bytesOf('a1'), pcm(5000, 1)), 'the copy still plays');
  const del = await store.deleteProject(dupId);
  assert.equal(del.gc.deletedAssets, 1);
  assert.equal((await chunkRows()).length, 0); assert.equal((await audioStore.getStorageReport()).assets.count, 0);
});

// ------------------------------------------------------------------------- integrity detection
test('integrity: a missing chunk is detected and named', async () => {
  await store.saveProject(proj('p1', [asset('a1', CHUNK * 4, 1)]));
  await idb.runTx('audioChunks', 'readwrite', (tx) => idb.req(tx.objectStore('audioChunks').delete(IDBKeyRange.only(['a1', 2]))));
  const v = await audioStore.verifyAsset('a1', { full: false });
  assert.deepEqual(v.problems, [{ code: 'missing-chunk', index: 2 }]);
  await assert.rejects(() => audioStore.readAssetBytes('a1'), (e) => e.name === 'AssetError' && e.code === 'missing-chunk' && /#2/.test(e.message));
});

test('integrity: a corrupt chunk (bit flip), a truncated chunk and a swapped chunk are all detected', async () => {
  await store.saveProject(proj('p1', [asset('a1', CHUNK * 4, 1)]));
  const patch = (index, fn) => idb.runTx('audioChunks', 'readwrite', async (tx) => {
    const s = tx.objectStore('audioChunks'); const row = await idb.req(s.get(['a1', index])); fn(row); await idb.req(s.put(row));
  });
  const original = await idb.runTx('audioChunks', 'readonly', (tx) => idb.req(tx.objectStore('audioChunks').get(['a1', 1])));
  await patch(1, (row) => { new Uint8Array(row.data)[10] ^= 0xFF; });
  assert.equal((await audioStore.verifyAsset('a1')).problems[0].code, 'corrupt-chunk');
  await assert.rejects(() => audioStore.readAssetBlob('a1'), (e) => e.code === 'corrupt-chunk');
  await patch(1, (row) => { row.data = original.data; });                            // repaired
  assert.equal((await audioStore.verifyAsset('a1')).ok, true);
  await patch(1, (row) => { row.data = row.data.slice(0, 100); });                  // truncated, crc left alone
  assert.equal((await audioStore.verifyAsset('a1')).problems[0].code, 'size-mismatch');
  await patch(1, (row) => { row.data = original.data; });
  // swap chunks 0 and 2 including their own (valid) CRCs: only the whole-asset checksum can catch this
  const [c0, c2] = await Promise.all([0, 2].map((i) => idb.runTx('audioChunks', 'readonly', (tx) => idb.req(tx.objectStore('audioChunks').get(['a1', i])))));
  await idb.runTx('audioChunks', 'readwrite', async (tx) => { const s = tx.objectStore('audioChunks'); await idb.req(s.put({ ...c2, index: 0 })); await idb.req(s.put({ ...c0, index: 2 })); });
  assert.deepEqual((await audioStore.verifyAsset('a1')).problems.map((p) => p.code), ['checksum-mismatch']);
});

test('integrity: missing asset row and never-committed (staging) assets refuse to load', async () => {
  await assert.rejects(() => audioStore.readAssetBytes('ghost'), (e) => e.code === 'missing-asset');
  f.injectCommitFault((tx) => (tx.names.includes('projects') ? new DOMException('no space', 'QuotaExceededError') : null));   // only the final commit fails
  await quiet(() => assert.rejects(() => store.saveProject(proj('p1', [asset('a1', 3000, 1)])), /no space|quota/i));
  assert.equal((await metaOf('a1')).state, 'staging');
  await assert.rejects(() => audioStore.readAssetBytes('a1'), (e) => e.code === 'not-committed');
});

test('a track whose asset is damaged is reported per track; the other tracks still open', async () => {
  await store.saveProject(proj('p1', [asset('a1', CHUNK * 3, 1), asset('a2', CHUNK * 2, 2)]));
  await idb.runTx('audioChunks', 'readwrite', (tx) => idb.req(tx.objectStore('audioChunks').delete(IDBKeyRange.only(['a1', 1]))));
  const loaded = await store.loadProject('p1');
  const decoded = [];
  const { tracks, failed } = await restoreProjectTracks(loaded, async (ab) => { decoded.push(ab.byteLength); return { length: ab.byteLength }; });
  assert.equal(tracks.length, 1); assert.deepEqual(decoded, [CHUNK * 2]);
  assert.equal(failed.length, 1); assert.match(failed[0].reason, /damaged.*missing-chunk/);
  assert.equal(failed[0].name, 'T1');
});

test('empty audio is skipped (not fatal); the same id with different content is refused, never overwritten', async () => {
  await quiet(() => store.saveProject({ ...proj('p1', [asset('a1', 2000, 1)]), audio: [{ id: 'a1', mimeType: 'audio/wav', blob: blobOf(pcm(2000, 1)) }, { id: 'empty', mimeType: 'audio/wav', data: new ArrayBuffer(0) }] }));
  assert.deepEqual((await store.loadProjectRecord('p1')).assetIds, ['a1']);
  await assert.rejects(() => store.saveProject(proj('p2', [asset('a1', 2001, 9)])), (e) => e.code === 'size-conflict');
  assert.ok(same(await bytesOf('a1'), pcm(2000, 1)), 'the original asset is untouched');
});

// ------------------------------------------------------------------------- failure injection
test('QUOTA mid-asset: save fails, the previous project is intact, and no partial chunks are left behind', async () => {
  await store.saveProject(proj('p1', [asset('old', 4000, 1)]));
  let chunkPuts = 0;
  f.injectFault({ match: (op) => op.store === 'audioChunks' && op.type === 'put' && ++chunkPuts >= 3, error: () => new DOMException('The quota has been exceeded.', 'QuotaExceededError') });
  f.opCount = 0;
  await quiet(async () => {
    await assert.rejects(() => store.saveProject(proj('p1', [asset('old', 4000, 1), asset('huge', CHUNK * 6, 2)])), (e) => e.name === 'QuotaExceededError');
  });
  f.clearFault();
  assert.ok(same(await bytesOf('old'), pcm(4000, 1)));
  assert.deepEqual((await store.loadProjectRecord('p1')).assetIds, ['old'], 'old record untouched');
  assert.equal(await metaOf('huge'), undefined, 'the failed asset was cleaned up (quota freed)');
  assert.ok((await chunkRows()).every(([id]) => id === 'old'));
});

test('a transient QUOTA error is recovered automatically by one cleanup + retry', async () => {
  await store.saveProject(proj('p1', [asset('old', 3000, 1)]));
  await audioStore.stageAsset({ id: 'leftover', mimeType: 'audio/wav', blob: blobOf(pcm(5000, 5)) });   // a crashed earlier save
  f.injectFault({ once: true, match: (op) => op.store === 'audioChunks' && op.type === 'put', error: () => new DOMException('quota', 'QuotaExceededError') });
  await quiet(() => store.saveProject(proj('p1', [asset('old', 3000, 1), asset('new', 3000, 2)])));
  assert.ok(same(await bytesOf('new'), pcm(3000, 2)));
});

test('CRASH while writing chunks: previous project stays usable after "reload"; staged leftovers are never valid and are cleaned', async () => {
  const a = asset('a1', 4000, 1);
  await store.saveProject(proj('p1', [a]));
  let n = 0;
  f.injectFault({ freeze: true, match: (op) => op.store === 'audioChunks' && op.type === 'put' && ++n === 3, error: () => new DOMException('crashed', 'AbortError') });
  await quiet(() => assert.rejects(() => store.saveProject(proj('p1', [a, asset('big', CHUNK * 8, 2)]))));
  reopenStore(f);                                   // new session, same disk
  const report = await audioStore.getStorageReport();
  assert.equal(report.assets.staging, 1, 'the half-written asset is visible as staging...');
  assert.equal(report.assets.committed, 1);
  assert.deepEqual((await store.loadProjectRecord('p1')).assetIds, ['a1'], '...but the saved project never referenced it');
  assert.ok(same(await bytesOf('a1'), a.bytes));
  await assert.rejects(() => audioStore.readAssetBytes('big'), (e) => e.code === 'not-committed');
  assert.equal((await audioStore.collectGarbage()).abandonedStaging, 0, 'a recent staging asset (maybe another tab) is not removed');
  const stats = await audioStore.recoverStorage({ stagingTtlMs: 0 });
  assert.equal(stats.abandonedStaging, 1);
  assert.equal((await audioStore.getStorageReport()).assets.staging, 0);
  assert.ok((await chunkRows()).every(([id]) => id === 'a1'), 'orphan chunks removed');
  await store.saveProject(proj('p1', [a, asset('big', CHUNK * 8, 2)]));    // and saving works again
  assert.ok(same(await bytesOf('big'), pcm(CHUNK * 8, 2)));
});

test('FAILED COMMIT: the old record stays; staged assets are fully verified and REUSED by the retry (nothing rewritten)', async () => {
  const a = asset('a1', 3000, 1); const b = asset('b1', 5000, 2);
  await store.saveProject(proj('p1', [a]));
  f.injectCommitFault((tx) => (tx.names.includes('projects') ? new DOMException('commit failed', 'UnknownError') : null));
  await quiet(() => assert.rejects(() => store.saveProject(proj('p1', [a, b])), (e) => e.name === 'UnknownError'));
  f.injectCommitFault(null);
  assert.deepEqual((await store.loadProjectRecord('p1')).assetIds, ['a1']);
  assert.equal((await metaOf('b1')).state, 'staging'); assert.equal((await metaOf('b1')).complete, true);
  const puts = countChunkPuts();
  await store.saveProject(proj('p1', [a, b]));
  assert.equal(puts(), 0, 'verified staging asset reused');
  assert.equal((await metaOf('b1')).state, 'committed');
  assert.ok(same(await bytesOf('b1'), b.bytes));
});

test('CRASH exactly at the record put: previous record + assets win, staged asset stays uncommitted', async () => {
  const a = asset('a1', 3000, 1);
  await store.saveProject(proj('p1', [a]));
  f.injectFault({ freeze: true, match: (op) => op.store === 'projects' && op.type === 'put', error: () => new DOMException('crashed', 'AbortError') });
  await quiet(() => assert.rejects(() => store.saveProject(proj('p1', [a, asset('b1', 2000, 2)]))));
  reopenStore(f);
  assert.deepEqual((await store.loadProjectRecord('p1')).assetIds, ['a1']);
  assert.equal((await metaOf('b1')).state, 'staging', 'the commit rolled back atomically, including the asset state flip');
  const decoded = await restoreProjectTracks(await store.loadProject('p1'), async (ab) => ({ n: ab.byteLength }));
  assert.equal(decoded.tracks.length, 1);
});

test('FAILED CLEANUP never loses data and never fails the caller; a later cleanup finishes the job', async () => {
  await store.saveProject(proj('p1', [asset('a1', 3000, 1), asset('a2', 3000, 2)]));
  await store.saveProject(proj('p1', [asset('a1', 3000, 1)]));                    // a2 is now unreferenced
  f.injectFault({ once: true, match: (op) => op.store === 'audioChunks' && op.type === 'delete', error: () => new DOMException('io error', 'UnknownError') });
  const stats = await quiet(() => audioStore.collectGarbage());
  assert.equal(stats.errors.length, 1); assert.equal(stats.deletedAssets, 0);
  assert.ok(same(await bytesOf('a2'), pcm(3000, 2)), 'nothing half-deleted: the batch transaction rolled back');
  const again = await audioStore.collectGarbage();
  assert.equal(again.deletedAssets, 1); assert.equal(again.keptReferenced, 1);
  // deleteProject must still report success when only the cleanup fails
  f.injectFault({ once: true, match: (op) => op.store === 'audioChunks' && op.type === 'delete', error: () => new DOMException('io error', 'UnknownError') });
  const del = await quiet(() => store.deleteProject('p1'));
  assert.equal(del.gc.errors.length, 1); assert.equal(await store.loadProjectRecord('p1'), null);
  await audioStore.collectGarbage();
  assert.equal((await audioStore.getStorageReport()).assets.count, 0);
});

// ------------------------------------------------------------------------- garbage collection
test('GC never deletes an asset that a project OR a version still references', async () => {
  const a = asset('a1', 2000, 1); const b = asset('b1', 2000, 2); const c = asset('c1', 2000, 3);
  await store.saveProject(proj('p1', [a, b]));
  await store.saveVersionSnapshot(proj('p1', [a, b]));
  await store.saveProject(proj('p1', [a]));              // b: only the version holds it
  await store.saveProject(proj('p2', [c])); await store.saveProject(proj('p2', []));   // c: nobody references it any more
  const s = await audioStore.collectGarbage();
  assert.equal(s.deletedAssets, 1); assert.equal(await metaOf('c1'), undefined);
  assert.ok(await metaOf('b1') && await metaOf('a1'));
});

test('GC vs a concurrent commit that RE-REFERENCES an unreferenced asset (undo): the asset always survives or is transparently re-written', async () => {
  for (let order = 0; order < 6; order++) {
    f = freshStore();
    const a = asset('keep', 2500, 1); const x = asset('x', 3000, 2);
    await store.saveProject(proj('p1', [a, x]));
    await store.saveProject(proj('p1', [a]));                       // x unreferenced but not yet collected
    const gc = () => audioStore.collectGarbage();
    const save = () => store.saveProject(proj('p1', [a, x]));       // "undo": references x again
    const jobs = order % 2 ? [save(), gc()] : [gc(), save()];
    if (order > 3) jobs.push(gc());
    await Promise.all(jobs);
    assert.ok(same(await bytesOf('x'), x.bytes), `order ${order}: x readable`);
    assert.deepEqual((await store.loadProjectRecord('p1')).assetIds.sort(), ['keep', 'x']);
  }
});

test('GC never touches an asset this tab is writing right now (even with TTL 0)', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const bytes = pcm(CHUNK * 5, 4); let reads = 0;
  const source = { id: 'slow', mimeType: 'audio/wav', byteLength: bytes.length, readBlob: async () => ({ size: bytes.length, slice: (s, e) => ({ arrayBuffer: async () => { if (++reads === 3) await gate; return bytes.slice(s, e).buffer; } }) }) };
  const staging = audioStore.stageAsset(source);
  while (reads < 3) await new Promise((r) => setImmediate(r));
  const s = await audioStore.collectGarbage({ stagingTtlMs: 0, nowMs: Date.now() + 3600_000 });   // staging looks an hour old: only the in-flight guard protects it
  assert.equal(s.abandonedStaging, 0); assert.equal(s.skippedInFlight, 1);
  release(); await staging;
  assert.equal((await metaOf('slow')).complete, true);
});

test('orphan chunks (chunk rows with no asset row) are removed', async () => {
  await store.saveProject(proj('p1', [asset('a1', 2000, 1)]));
  await idb.runTx('audioChunks', 'readwrite', (tx) => idb.req(tx.objectStore('audioChunks').put({ assetId: 'ghost', index: 0, data: new ArrayBuffer(8), crc: 0 })));
  const s = await audioStore.collectGarbage();
  assert.equal(s.orphanChunkAssets, 1);
  assert.ok((await chunkRows()).every(([id]) => id === 'a1'));
});

test('two overlapping saves of the same project are serialised and both complete consistently', async () => {
  const a = asset('a1', 3000, 1); const b = asset('b1', 3000, 2);
  const results = await Promise.all([store.saveProject(proj('p1', [a])), store.saveProject(proj('p1', [a, b])), store.saveProject(proj('p1', [b]))]);
  assert.deepEqual(results, ['p1', 'p1', 'p1']);
  assert.deepEqual((await store.loadProjectRecord('p1')).assetIds, ['b1'], 'the last call won');
  assert.ok(same(await bytesOf('b1'), b.bytes));
});

test('storage report: bytes by status and legacy counts', async () => {
  await store.saveProject(proj('p1', [asset('a1', 2000, 1), asset('a2', 1000, 2)]));
  await store.saveProject(proj('p1', [asset('a1', 2000, 1)]));
  const r = await audioStore.getStorageReport();
  assert.equal(r.assets.bytes, 3000); assert.equal(r.referencedBytes, 2000); assert.equal(r.unreferencedBytes, 1000);
  assert.deepEqual(r.projects, { total: 1, legacy: 0 });
});

// ------------------------------------------------------------------------- versions
test('versions: each snapshot keeps its own audio; restoring an older version returns the right bytes', async () => {
  const a = asset('a1', 3000, 1); const b = asset('b1', 3500, 2);
  await store.saveProject(proj('p1', [a]));
  const v1 = await store.saveVersionSnapshot(proj('p1', [a]));
  await new Promise((r) => setTimeout(r, 3));
  await store.saveProject(proj('p1', [b]));                              // audio modified: a replaced by b
  const v2 = await store.saveVersionSnapshot(proj('p1', [b]));
  await audioStore.collectGarbage();
  const old = await store.loadVersion(v1); const cur = await store.loadVersion(v2);
  assert.ok(same(await old.audio[0].read(), a.bytes)); assert.ok(same(await cur.audio[0].read(), b.bytes));
  assert.equal(old.versionId, v1);
  assert.equal(validateProjectRecord(old).ok, true, 'hydrated versions pass the same validation the restore flow uses');
});

test('versions: deleting a version keeps audio still used by the project or another version, and frees the rest', async () => {
  const a = asset('a1', 2000, 1); const b = asset('b1', 2000, 2); const c = asset('c1', 2000, 3);
  await store.saveProject(proj('p1', [a]));
  const v1 = await store.saveVersionSnapshot(proj('p1', [a, b]));
  await new Promise((r) => setTimeout(r, 3));
  const v2 = await store.saveVersionSnapshot(proj('p1', [b, c]));
  await store.deleteVersion(v1);
  assert.ok(await metaOf('a1'), 'a1: project still uses it'); assert.ok(await metaOf('b1'), 'b1: v2 still uses it');
  await store.deleteVersion(v2);
  assert.equal(await metaOf('b1'), undefined); assert.equal(await metaOf('c1'), undefined); assert.ok(await metaOf('a1'));
});

test('versions: the 20-version limit holds, and audio only the pruned versions used is reclaimed', async () => {
  const keep = asset('keep', 1500, 1);
  await store.saveProject(proj('p1', [keep]));
  const base = Date.now();
  const realNow = Date.now; let tick = 0; Date.now = () => base + (tick += 5);
  try {
    for (let i = 0; i < 23; i++) await store.saveVersionSnapshot(proj('p1', [keep, asset(`v${i}`, 1200, 10 + i)]));
  } finally { Date.now = realNow; }
  const versions = await store.listVersionsForProject('p1');
  assert.equal(versions.length, 20);
  await audioStore.collectGarbage();
  assert.equal(await metaOf('v0'), undefined, 'oldest pruned version\'s private audio reclaimed');
  assert.equal(await metaOf('v2'), undefined);
  assert.ok(await metaOf('v3') && await metaOf('v22'), 'retained versions keep their audio');
  assert.ok(await metaOf('keep'));
});

test('pre-restore safety snapshot of an already-stored project writes no audio and stays restorable', async () => {
  await store.saveProject(proj('p1', [asset('a1', 4000, 1)]));
  const hydrated = await store.loadProject('p1');                          // what snapshotBeforeRestore() passes
  const puts = countChunkPuts();
  const id = await store.saveVersionSnapshot(hydrated);
  assert.equal(puts(), 0);
  assert.ok(same(await (await store.loadVersion(id)).audio[0].read(), pcm(4000, 1)));
});

test('restore flow with the REAL store: a version with a damaged asset is refused and the current project is untouched', async () => {
  const a = asset('a1', CHUNK * 3, 1); const b = asset('b1', CHUNK * 3, 2);
  await store.saveProject(proj('p1', [a]));
  const v1 = await store.saveVersionSnapshot(proj('p1', [a]));
  await new Promise((r) => setTimeout(r, 3));
  await store.saveProject(proj('p1', [b]));
  await idb.runTx('audioChunks', 'readwrite', (tx) => idb.req(tx.objectStore('audioChunks').delete(IDBKeyRange.only(['a1', 1]))));
  const calls = [];
  const result = await quiet(() => restoreVersionSafely({
    projectId: 'p1', versionId: v1, loadVersion: (id) => store.loadVersion(id), validate: validateProjectRecord,
    prepare: async (p) => { const r = await restoreProjectTracks(p, async (ab) => ab); if (r.failed.length) throw new Error(r.failed[0].reason); return r; },
    snapshotCurrent: async () => { calls.push('snapshot'); }, commit: () => { calls.push('commit'); }, persist: async () => { calls.push('persist'); }
  }));
  assert.equal(result.ok, false); assert.equal(result.stage, 'prepare'); assert.match(result.message, /missing-chunk/);
  assert.deepEqual(calls, [], 'nothing was snapshotted, committed or persisted');
  assert.ok(same(await bytesOf('b1'), b.bytes));
  // and a good version restores the right audio
  const good = await store.saveVersionSnapshot(proj('p1', [b]));
  const ok = await restoreVersionSafely({ projectId: 'p1', versionId: good, loadVersion: (id) => store.loadVersion(id), validate: validateProjectRecord, prepare: (p) => restoreProjectTracks(p, async (ab) => ab), snapshotCurrent: async () => {}, commit: () => {}, persist: async () => {} });
  assert.equal(ok.ok, true);
});

test('a put() that throws SYNCHRONOUSLY mid-batch causes no unhandled promise rejection and no partial data', async () => {
  const seen = []; const h = (e) => seen.push(e); process.on('unhandledRejection', h);
  try {
    await store.saveProject(proj('p1', [asset('old', 3000, 1)]));
    let n = 0;
    f.injectFault({ sync: true, match: (op) => op.store === 'audioChunks' && ++n === 3, error: () => null });
    await quiet(() => assert.rejects(() => store.saveProject(proj('p1', [asset('old', 3000, 1), asset('big', CHUNK * 8, 2)])), (e) => e.name === 'DataCloneError'));
    f.clearFault();
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.deepEqual(seen.map(String), [], 'no unhandled rejections escaped');
    assert.equal(await metaOf('big'), undefined, 'partial asset cleaned up');
    assert.ok(same(await bytesOf('old'), pcm(3000, 1)));
  } finally { process.off('unhandledRejection', h); }
});

test('SILENT corruption while writing (the write "succeeds" but stores wrong bytes) is caught by the read-back verification; nothing is committed', async () => {
  const good = asset('old', 3000, 1);
  await store.saveProject(proj('p1', [good]));
  let n = 0;
  f.injectFault({ mutate: (row) => { if (row.data instanceof ArrayBuffer) new Uint8Array(row.data)[3] ^= 0x55; return row; }, match: (op) => op.store === 'audioChunks' && ++n === 2, error: () => null });
  await quiet(() => assert.rejects(() => store.saveProject(proj('p1', [good, asset('bad', CHUNK * 4, 2)])), (e) => e.name === 'AssetError' && e.code === 'verify-failed' && e.problems[0].code === 'corrupt-chunk'));
  f.clearFault();
  assert.equal(await metaOf('bad'), undefined, 'the corrupt asset was removed');
  assert.deepEqual((await store.loadProjectRecord('p1')).assetIds, ['old']);
  assert.ok(same(await bytesOf('old'), good.bytes));
});

test('a staged asset is reused only if its bytes are PROVABLY identical (a different payload under the same id is rewritten)', async () => {
  const first = asset('x1', CHUNK * 3, 1); const different = asset('x1', CHUNK * 3, 2);   // same id, same size, other bytes
  f.injectCommitFault((tx) => (tx.names.includes('projects') ? new DOMException('commit failed', 'UnknownError') : null));
  await quiet(() => assert.rejects(() => store.saveProject(proj('p1', [first])), (e) => e.name === 'UnknownError'));
  f.injectCommitFault(null);
  assert.equal((await metaOf('x1')).complete, true);
  await store.saveProject(proj('p1', [different]));
  assert.ok(same(await bytesOf('x1'), different.bytes), 'the stale staged copy was NOT reused');
});
