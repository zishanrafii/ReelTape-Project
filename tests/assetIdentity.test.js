// Phase 3 / Prompt 03.1: committed asset identity guard.
// A committed asset id is immutable. Saving different audio under an id that is already committed must
// never be accepted silently (same size included), must write nothing, and must leave the last saved
// project intact; genuinely unchanged audio must still cost zero chunk writes and (in steady state) zero hashing.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, pcm, blobOf, same, CHUNK, idb, audioStore, store, migration } from './helpers/storageEnv.js';
import { fingerprintStats, resetFingerprintStats, peekFingerprint } from '../src/storage/fingerprint.js';
import { crc32 } from '../src/storage/crc32.js';
import { restoreProjectTracks, ensureAudioAsset } from '../src/storage/audioAssets.js';
import { buildProjectZipAsync, readProjectZip } from '../src/export/projectZip.js';
import { exportFullBackup, importFullBackup } from '../src/storage/backup.js';
import { summarizeProject } from '../src/storage/projectSummary.js';

let f;
beforeEach(() => { f = freshStore(); resetFingerprintStats(); });
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };
const ab = (u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
const bytesOf = async (id) => new Uint8Array(await audioStore.readAssetBytes(id));
const metaOf = async (id) => (await audioStore.getAssetMetas([id])).get(id);
const chunkPuts = () => f.puts.audioChunks || 0;

const SIZE = 4096;                                   // 4 chunks at the test chunk size
const A = pcm(SIZE, 1); const B = pcm(SIZE, 2);
const withByte = (u8, i) => { const c = u8.slice(); c[i] ^= 0x01; return c; }; // exactly one bit different
const entry = (id, bytes, form = 'blob') => ({ id, mimeType: 'audio/wav', ...(form === 'data' ? { data: ab(bytes) } : { blob: blobOf(bytes) }) });
const proj = (id, entries, extra = {}) => ({
  id, name: id, createdAt: 1, updatedAt: 2, bpm: 100,
  tracks: entries.map((e, i) => ({ meta: { name: `T${i + 1}` }, audioRef: e.id, mimeType: 'audio/wav' })), audio: entries, ...extra
});
const base = () => store.saveProject(proj('p1', [entry('same-id', A)]));

// ============================================================================ 1. identical content is reused
test('1. same id + same size + identical bytes: the committed asset is reused, ZERO chunk writes (every source form)', async () => {
  await base();
  f.resetCounters();
  await store.saveProject({ ...proj('p1', [entry('same-id', A)]), bpm: 120 });                    // a brand-new Blob object, same bytes
  await store.saveProject({ ...proj('p1', [entry('same-id', A, 'data')]), bpm: 121 });             // ArrayBuffer form
  await store.saveProject({ ...proj('p1', [{ id: 'same-id', mimeType: 'audio/wav', blob: blobOf(A), crc32: crc32(A), byteLength: SIZE }]), bpm: 122 }); // with a (claimed) checksum
  assert.equal(chunkPuts(), 0, 'no chunk written');
  assert.equal(f.reads.audioChunks || 0, 0, 'and no stored chunk was re-read either');
  assert.equal((await metaOf('same-id')).state, 'committed');
  assert.ok(same(await bytesOf('same-id'), A));
  assert.deepEqual((await store.loadProjectRecord('p1')).assetIds, ['same-id']);
});

// ============================================================================ 2. different content is never silently reused
const DIFFS = [['first byte', 0], ['last byte', SIZE - 1], ['across a chunk boundary', CHUNK], ['middle of chunk 2', CHUNK * 2 + 500]];
for (const [label, at] of DIFFS) {
  test(`2. same id + same size + ONE BIT different (${label}): rejected with an actionable error, nothing written`, async () => {
    await base();
    const before = JSON.stringify(await store.loadProjectRecord('p1'));
    f.resetCounters();
    await assert.rejects(() => store.saveProject(proj('p1', [entry('same-id', withByte(A, at))])), (e) => {
      assert.equal(e.name, 'AssetError'); assert.equal(e.code, 'content-conflict'); assert.equal(e.assetId, 'same-id');
      assert.match(e.message, /"same-id"/); assert.match(e.message, /never overwrites/); assert.match(e.message, /last saved project is intact/); assert.match(e.message, /import it again|export a \.rtzip/);
      return true;
    });
    assert.equal(chunkPuts(), 0, 'nothing was staged or written');
    assert.equal(JSON.stringify(await store.loadProjectRecord('p1')), before, 'record untouched');
    assert.ok(same(await bytesOf('same-id'), A), 'the stored audio is still the original, byte for byte');
  });
}

test('2. fully different bytes, same size: rejected', async () => {
  await base();
  await assert.rejects(() => store.saveProject(proj('p1', [entry('same-id', B)])), (e) => e.code === 'content-conflict');
  assert.ok(same(await bytesOf('same-id'), A));
});

test('2. a CLAIMED checksum is never trusted as identity: different bytes with the original\'s checksum are still rejected', async () => {
  await base();
  const forged = { id: 'same-id', mimeType: 'audio/wav', blob: blobOf(B), crc32: crc32(A), byteLength: SIZE };   // lies: claims A\'s CRC
  await assert.rejects(() => store.saveProject(proj('p1', [forged])), (e) => e.code === 'content-conflict');
  assert.ok(same(await bytesOf('same-id'), A));
});

test('2. low-level guard: staging an id that is already committed with another checksum is refused (defence in depth)', async () => {
  await base();
  await assert.rejects(() => audioStore.stageAsset({ id: 'same-id', mimeType: 'audio/wav', blob: blobOf(B) }, { expectedCrc32: crc32(B) }), (e) => e.code === 'content-conflict');
  await assert.rejects(() => audioStore.stageAsset({ id: 'same-id', mimeType: 'audio/wav', blob: blobOf(A.slice(0, 100)) }), (e) => e.code === 'size-conflict');
  const same1 = await audioStore.stageAsset({ id: 'same-id', mimeType: 'audio/wav', blob: blobOf(A) }, { expectedCrc32: crc32(A) });
  assert.equal(same1.state, 'committed'); assert.ok(same(await bytesOf('same-id'), A));
});

test('2. opt-in REMAP (used for imports/restores): different audio gets a content-derived id, references follow, the old asset is untouched', async () => {
  await base();
  const report = { remapped: [] };
  const incoming = proj('p2', [entry('same-id', B)]);
  await quiet(() => store.saveProject(incoming, { onConflict: 'remap', report }));
  const newId = `same-id~${crc32(B).toString(16)}`;
  assert.deepEqual(report.remapped, [{ assetId: 'same-id', newId, reason: 'content-conflict' }]);
  const rec = await store.loadProjectRecord('p2');
  assert.deepEqual(rec.assetIds, [newId]); assert.equal(rec.tracks[0].audioRef, newId);
  assert.ok(same(await bytesOf(newId), B), 'p2 plays ITS audio');
  assert.ok(same(await bytesOf('same-id'), A), 'p1\'s asset is untouched');
  const decoded = await restoreProjectTracks(await store.loadProject('p2'), async (b) => ({ n: b.byteLength }));
  assert.equal(decoded.tracks.length, 1); assert.equal(decoded.failed.length, 0);
  // saving it again is idempotent: the same new id, zero writes
  f.resetCounters();
  await quiet(() => store.saveProject(proj('p2', [entry('same-id', B)]), { onConflict: 'remap' }));
  assert.equal(chunkPuts(), 0);
  assert.deepEqual((await store.loadProjectRecord('p2')).assetIds, [newId]);
});

test('2. remap derives a fresh id when the first candidate is taken by yet other audio', async () => {
  await base();
  const taken = `same-id~${crc32(B).toString(16)}`;
  await store.saveProject(proj('squatter', [entry(taken, pcm(300, 9))]));            // someone already owns the candidate id
  await quiet(() => store.saveProject(proj('p2', [entry('same-id', B)]), { onConflict: 'remap' }));
  const id = (await store.loadProjectRecord('p2')).assetIds[0];
  assert.equal(id, `${taken}-1`);
  assert.ok(same(await bytesOf(id), B)); assert.ok(same(await bytesOf(taken), pcm(300, 9)));
});

// ============================================================================ 3. different size keeps the existing behaviour
test('3. same id + DIFFERENT size: still rejected with the existing size-conflict code; nothing overwritten', async () => {
  await base();
  for (const bytes of [A.slice(0, SIZE - 1), pcm(SIZE + 1, 1), pcm(10, 4)]) {
    f.resetCounters();
    await assert.rejects(() => store.saveProject(proj('p1', [entry('same-id', bytes)])), (e) => e.name === 'AssetError' && e.code === 'size-conflict' && /already stored/.test(e.message));
    assert.equal(chunkPuts(), 0);
  }
  assert.ok(same(await bytesOf('same-id'), A));
  await quiet(() => store.saveProject(proj('p2', [entry('same-id', pcm(10, 4))]), { onConflict: 'remap' }));   // and remap handles it when opted in
  assert.ok(same(await bytesOf((await store.loadProjectRecord('p2')).assetIds[0]), pcm(10, 4)));
});

// ============================================================================ 4. a failed conflicting save leaves everything intact
test('4. a conflicting save writes NOTHING (conflicts are found before any asset is staged) and leaves the project and audio intact', async () => {
  await store.saveProject(proj('p1', [entry('same-id', A), entry('keep', pcm(2500, 5))]));
  const before = JSON.stringify(await store.loadProjectRecord('p1'));
  f.resetCounters();
  // the NEW asset is listed BEFORE the conflicting one: it must not be staged either
  await assert.rejects(() => store.saveProject(proj('p1', [entry('brand-new', pcm(5000, 6)), entry('same-id', B), entry('keep', pcm(2500, 5))])), (e) => e.code === 'content-conflict');
  assert.equal(chunkPuts(), 0, 'no chunk written for the new asset either');
  assert.equal((await audioStore.getStorageReport()).assets.staging, 0, 'no staging leftovers');
  assert.equal(await metaOf('brand-new'), undefined);
  assert.equal(JSON.stringify(await store.loadProjectRecord('p1')), before);
  const loaded = await store.loadProject('p1');
  const r = await restoreProjectTracks(loaded, async (b) => ({ n: b.byteLength }));
  assert.equal(r.tracks.length, 2); assert.equal(r.failed.length, 0);
  assert.ok(same(await bytesOf('same-id'), A));
  await store.saveProject(proj('p1', [entry('same-id', A), entry('keep', pcm(2500, 5)), entry('brand-new', pcm(5000, 6))]));   // and saving correctly still works
  assert.ok(same(await bytesOf('brand-new'), pcm(5000, 6)));
});

test('4. a conflicting VERSION snapshot is rejected too and the version list is unchanged', async () => {
  await base();
  const v1 = await store.saveVersionSnapshot(proj('p1', [entry('same-id', A)]));
  await assert.rejects(() => store.saveVersionSnapshot(proj('p1', [entry('same-id', B)])), (e) => e.code === 'content-conflict');
  assert.deepEqual((await store.listVersionsForProject('p1')).map((v) => v.versionId), [v1]);
  assert.ok(same(await (await store.loadVersion(v1)).audio[0].read(), A));
});

test('4. several conflicts are all reported', async () => {
  await store.saveProject(proj('p1', [entry('x', pcm(2000, 1)), entry('y', pcm(2000, 2))]));
  await assert.rejects(() => store.saveProject(proj('p1', [entry('x', pcm(2000, 3)), entry('y', pcm(2000, 4))])), (e) => e.conflicts.length === 2 && /2 audio files conflict/.test(e.message));
});

// ============================================================================ 5. versions and duplicates still share assets safely
test('5. versions and duplicates share the immutable asset (one copy, zero extra writes), and a later conflict cannot touch what they hold', async () => {
  await base();
  f.resetCounters();
  const v1 = await store.saveVersionSnapshot(proj('p1', [entry('same-id', A)]));
  const dupId = await store.duplicateProject('p1', 'Copy');
  const viaHydrated = await store.saveVersionSnapshot(await store.loadProject('p1'));   // pre-restore style snapshot of the stored project
  assert.equal(chunkPuts(), 0);
  assert.equal((await audioStore.getStorageReport()).assets.count, 1);
  assert.deepEqual((await store.loadProjectRecord(dupId)).assetIds, ['same-id']);
  await assert.rejects(() => store.saveProject(proj('p1', [entry('same-id', B)])), (e) => e.code === 'content-conflict');
  for (const read of [() => bytesOf('same-id'), async () => new Uint8Array(await (await store.loadVersion(v1)).audio[0].read()), async () => new Uint8Array(await (await store.loadVersion(viaHydrated)).audio[0].read()), async () => new Uint8Array(await (await store.loadProject(dupId)).audio[0].read())]) {
    assert.ok(same(await read(), A));
  }
  await store.deleteProject('p1');
  assert.ok(same(await bytesOf('same-id'), A), 'still held by the duplicate and the versions');
});

test('5. a DIFFERENT project reusing the id with identical bytes shares the asset; with different bytes it is rejected (or remapped on import)', async () => {
  await base();
  f.resetCounters();
  await store.saveProject(proj('p2', [entry('same-id', A)]));
  assert.equal(chunkPuts(), 0);
  await assert.rejects(() => store.saveProject(proj('p3', [entry('same-id', B)])), (e) => e.code === 'content-conflict');
  assert.equal(await store.loadProjectRecord('p3'), null);
  await store.deleteProject('p1');
  assert.ok(same(await bytesOf('same-id'), A), 'p2 still holds it');
  await store.deleteProject('p2');
  assert.equal(await metaOf('same-id'), undefined, 'and it is freed once nobody does');
});

// ============================================================================ 6. migration collisions
const legacy = (id, assetId, bytes) => ({ id, name: `Legacy ${id}`, createdAt: 1, updatedAt: 2, tracks: [{ meta: { name: 'T' }, audioRef: assetId, mimeType: 'audio/wav' }], audio: [{ id: assetId, mimeType: 'audio/wav', data: ab(bytes) }] });
const putLegacy = (rec) => idb.runTx(['projects', 'projectMeta'], 'readwrite', async (tx) => { await idb.req(tx.objectStore('projects').put(rec)); await idb.req(tx.objectStore('projectMeta').put(summarizeProject(rec))); });

test('6. migration: a legacy asset whose id is taken by other audio (same size, different size, identical) is handled without overwriting', async () => {
  await base();                                                                           // committed same-id = A (4096 bytes)
  await putLegacy(legacy('lg-same-size', 'same-id', B));                                  // same id, same size, different bytes
  await putLegacy(legacy('lg-other-size', 'same-id', pcm(3000, 7)));                      // same id, different size
  await putLegacy(legacy('lg-identical', 'same-id', A));                                  // same id, identical bytes
  const status = await quiet(() => migration.migrateAllPending());
  assert.equal(status.state, 'done'); assert.equal(status.migrated, 3);
  const ref = async (id) => (await store.loadProjectRecord(id)).tracks[0].audioRef;
  assert.equal(await ref('lg-identical'), 'same-id', 'identical bytes are shared');
  assert.notEqual(await ref('lg-same-size'), 'same-id'); assert.notEqual(await ref('lg-other-size'), 'same-id');
  assert.ok(same(await bytesOf(await ref('lg-same-size')), B)); assert.ok(same(await bytesOf(await ref('lg-other-size')), pcm(3000, 7))); assert.ok(same(await bytesOf('same-id'), A));
});

// ============================================================================ 7. autosave stays cheap
test('7. autosaving an unchanged project: zero chunk writes, zero chunk reads, zero hashing (blobs remembered after staging)', async () => {
  const blob = blobOf(A);
  const p = proj('p1', [{ id: 'same-id', mimeType: 'audio/wav', blob }]);
  await store.saveProject(p);                                                             // first save stages it and remembers its fingerprint
  resetFingerprintStats(); f.resetCounters();
  for (let i = 0; i < 6; i++) await store.saveProject({ ...p, bpm: 100 + i });            // six autosaves
  assert.equal(chunkPuts(), 0); assert.equal(f.reads.audioChunks || 0, 0);
  assert.equal(fingerprintStats.hashedBytes, 0, 'no byte was hashed'); assert.ok(fingerprintStats.cacheHits >= 6);
});

test('7. autosave after OPENING a stored project (lazy entries, restored assets): still zero writes and zero hashing', async () => {
  await store.saveProject(proj('p1', [entry('same-id', A)]));
  const hydrated = await store.loadProject('p1');
  const restored = await restoreProjectTracks(hydrated, async (b) => ({ id: Math.random(), n: b.byteLength }));   // what openProject does
  const live = ensureAudioAsset(restored.tracks[0].buffer);                                                        // what serializeProject uses next
  assert.equal(live.id, 'same-id');
  assert.deepEqual(peekFingerprint(live.blob), { size: SIZE, crc32: crc32(A) }, 'the verified stored fingerprint was remembered on the live blob');
  resetFingerprintStats(); f.resetCounters();
  const asApp = proj('p1', [{ id: live.id, mimeType: live.mimeType, blob: live.blob, byteLength: live.blob.size }]);
  for (let i = 0; i < 4; i++) await store.saveProject({ ...asApp, bpm: 90 + i });
  await store.saveProject({ ...hydrated, bpm: 77 });                                      // hydrated lazy entries are trusted too
  assert.equal(chunkPuts(), 0); assert.equal(fingerprintStats.hashedBytes, 0);
  assert.ok(same(await bytesOf('same-id'), A));
});

test('7. a NEW Blob object with the same bytes is hashed once, then remembered; an ArrayBuffer is hashed each time (it is mutable)', async () => {
  await base();
  resetFingerprintStats(); f.resetCounters();
  const fresh = blobOf(A);
  await store.saveProject(proj('p1', [{ id: 'same-id', mimeType: 'audio/wav', blob: fresh }]));
  await store.saveProject(proj('p1', [{ id: 'same-id', mimeType: 'audio/wav', blob: fresh }]));
  assert.equal(fingerprintStats.hashedBytes, SIZE, 'hashed exactly once');
  resetFingerprintStats();
  await store.saveProject(proj('p1', [entry('same-id', A, 'data')])); await store.saveProject(proj('p1', [entry('same-id', A, 'data')]));
  assert.equal(fingerprintStats.hashedBytes, SIZE * 2);
  assert.equal(chunkPuts(), 0);
});

test('7. a mutable ArrayBuffer edited in place between saves is caught (a cached fingerprint could not catch this)', async () => {
  const buf = ab(A);
  await store.saveProject(proj('p1', [{ id: 'same-id', mimeType: 'audio/wav', data: buf }]));
  await store.saveProject({ ...proj('p1', [{ id: 'same-id', mimeType: 'audio/wav', data: buf }]), bpm: 101 });   // second save FINGERPRINTS the buffer (a wrong cache would remember it here)
  new Uint8Array(buf)[100] ^= 0xFF;                                                       // same id, same size, edited in place
  await assert.rejects(() => store.saveProject(proj('p1', [{ id: 'same-id', mimeType: 'audio/wav', data: buf }])), (e) => e.code === 'content-conflict');
  assert.ok(same(await bytesOf('same-id'), A));
});

// ============================================================================ import / export / backup keep working
test('.rtzip: importing the same file twice stores the audio once; a file whose audio id clashes is rejected by default and imported correctly with remap', async () => {
  await store.saveProject(proj('orig', [entry('rec_1', A), entry('rec_2', pcm(2200, 8))]));
  const zip = await buildProjectZipAsync(await store.loadProject('orig'));
  f = freshStore();
  const first = await readProjectZip(zip, { lazy: true }); await store.saveProject(first);
  f.resetCounters();
  const again = await readProjectZip(zip, { lazy: true }); await store.saveProject({ ...again, id: 'copy' });
  assert.equal(chunkPuts(), 0, 'second import wrote no audio');
  assert.equal((await audioStore.getStorageReport()).assets.count, 2);
  // a different file whose audio uses the same ids but different bytes
  f = freshStore();
  await store.saveProject(proj('mine', [entry('rec_1', pcm(4096, 40)), entry('rec_2', pcm(2200, 41))]));
  const clash = await readProjectZip(zip, { lazy: true });
  await assert.rejects(() => store.saveProject(clash), (e) => e.code === 'content-conflict');
  assert.ok(same(await bytesOf('rec_1'), pcm(4096, 40)), 'my existing audio is untouched');
  const report = { remapped: [] };
  await quiet(() => store.saveProject(clash, { onConflict: 'remap', report }));
  assert.equal(report.remapped.length, 2);
  const imported = await store.loadProject('orig');
  const bytes = await Promise.all(imported.audio.map(async (a) => new Uint8Array(await a.read())));
  assert.ok(bytes.some((b) => same(b, A)) && bytes.some((b) => same(b, pcm(2200, 8))), 'the imported project plays its own audio');
  assert.ok(same(await bytesOf('rec_2'), pcm(2200, 41)));
});

test('full-library restore into a library that already holds clashing audio ids: the restored project keeps its own audio, existing projects are untouched', async () => {
  await store.saveProject(proj('theirs', [entry('shared-id', A)]));
  const backup = await exportFullBackup();
  f = freshStore();
  await store.saveProject(proj('mine', [entry('shared-id', B)]));                         // same id and size, different audio
  const res = await quiet(() => importFullBackup(backup));
  assert.deepEqual(res, { restored: 1, failed: [] });
  assert.ok(same(await bytesOf('shared-id'), B), 'my project\'s audio is untouched');
  const restored = await store.loadProject('theirs');
  assert.ok(same(await restored.audio[0].read(), A), 'the restored project plays the backup\'s audio');
  assert.notEqual(restored.audio[0].id, 'shared-id');
});

test('the save-status layer shows the actionable conflict message and does NOT retry a deterministic conflict', async () => {
  const { classifySaveError } = await import('../src/storage/saveErrors.js');
  const { AutoSaver, SAVE_STATE } = await import('../src/storage/autosave.js');
  await base();
  let err; try { await store.saveProject(proj('p1', [entry('same-id', B)])); } catch (e) { err = e; }
  const info = classifySaveError(err);
  assert.equal(info.kind, 'asset-conflict'); assert.equal(info.retryable, false);
  assert.match(info.message, /never overwrites/); assert.match(info.message, /last saved project is intact/);
  const timers = { setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {} };
  const saver = new AutoSaver(() => null, { tasks: { save: async () => store.saveProject(proj('p1', [entry('same-id', B)])) }, timers, doc: null, win: null });
  const w = console.error; console.error = () => {};
  try { await saver.saveNow(); } finally { console.error = w; }
  assert.equal(saver.status.state, SAVE_STATE.ERROR); assert.equal(saver.status.retryInMs, null, 'no automatic retry is scheduled');
  assert.equal((await classifySaveError(Object.assign(new Error('x'), { name: 'AssetError', code: 'verify-failed' })).retryable), true, 'other asset errors still retry');
});
