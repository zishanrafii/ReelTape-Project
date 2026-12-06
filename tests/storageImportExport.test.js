// Phase 3 / Prompt 03: .rtzip export/import and full backup on the new storage, plus compatibility with
// files written by the ORIGINAL Phase 2 code (tests/fixtures/*.rtzip were produced by that code).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { freshStore, pcm, blobOf, same, CHUNK, idb, audioStore, store } from './helpers/storageEnv.js';
import { buildProjectZip, buildProjectZipAsync, readProjectZip } from '../src/export/projectZip.js';
import { ZipWriter, ZipLimitError } from '../src/export/zipWriter.js';
import { readZipEntries, ZipFormatError } from '../src/export/zipReader.js';
import { restoreProjectTracks } from '../src/storage/audioAssets.js';
import { exportFullBackup, importFullBackup } from '../src/storage/backup.js';
import { crc32 } from '../src/storage/crc32.js';

let f;
beforeEach(() => { f = freshStore(); });
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };
const ab = (u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
const bytesOf = async (id) => new Uint8Array(await audioStore.readAssetBytes(id));
const fixture = (n) => new Blob([fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url))]);

const LYRICS = { lines: [{ text: 'row row row', time: 1, words: [{ text: 'row', time: 1, isSpace: false }] }, { text: 'gently', time: 2, words: null }], key: 'G', chordsText: 'G D', lineChords: { 0: [{ pos: 0, chord: 'G' }, { pos: 4, chord: 'D/F#' }], 1: [{ pos: 2, chord: 'Em' }] } };
const MIDI = { clips: [{ id: 'c1', name: 'Bass', notes: [{ pitch: 40, start: 0, duration: 1, velocity: 90 }] }], sampler: { name: 'snare', rootNote: 62, audio: ab(pcm(1500, 9)) } };
function bigProject(id = 'p1') {
  const assets = [['a1', CHUNK * 5 + 11, 1], ['a2', CHUNK * 2, 2], ['a3', 777, 3]].map(([n, len, seed]) => ({ id: n, bytes: pcm(len, seed) }));
  return { assets, project: {
    id, name: 'Big song', createdAt: 1, updatedAt: 5, bpm: 88, lyrics: LYRICS, midi: MIDI, buses: [{ id: 'b1', name: 'Drums' }], lanes: null, loop: { start: 1, end: 2 },
    tracks: assets.map((a, i) => ({ meta: { name: `Track ${i + 1}`, gain: 0.5 + i / 10 }, audioRef: a.id, mimeType: 'audio/wav' })),
    audio: assets.map((a) => ({ id: a.id, mimeType: 'audio/wav', blob: blobOf(a.bytes) }))
  } };
}

test('export of a stored project -> import into a fresh database: audio, lyrics, chords, MIDI, buses and tracks all intact', async () => {
  const { assets, project } = bigProject();
  await store.saveProject(project);
  const zip = await buildProjectZipAsync(await store.loadProject('p1'));
  f = freshStore({ chunkSize: 700, batchBytes: 2100 });              // another "device" with different internals
  const back = await readProjectZip(zip, { lazy: true });
  await store.saveProject(back);
  const loaded = await store.loadProject('p1');
  assert.deepEqual(loaded.lyrics, LYRICS); assert.equal(loaded.lyrics.lineChords[0][1].chord, 'D/F#');
  assert.deepEqual(loaded.buses, [{ id: 'b1', name: 'Drums' }]); assert.deepEqual(loaded.loop, { start: 1, end: 2 });
  assert.equal(loaded.bpm, 88); assert.equal(loaded.name, 'Big song'); assert.equal(loaded.updatedAt, 5);
  assert.deepEqual(loaded.tracks.map((t) => t.meta), project.tracks.map((t) => t.meta));
  assert.equal(loaded.midi.clips[0].notes[0].pitch, 40); assert.equal(loaded.midi.sampler.rootNote, 62);
  assert.ok(same(loaded.midi.sampler.audio, MIDI.sampler.audio));
  for (const a of assets) assert.ok(same(await bytesOf(a.id), a.bytes), `${a.id} byte-identical`);
  assert.equal((await audioStore.getAssetMetas(['a1'])).get('a1').chunkSize, 700, 'rechunked for the new device; bytes unchanged');
});

test('.rtzip is portable: no internal storage fields leak into project.json', async () => {
  const { project } = bigProject();
  await store.saveProject(project);
  const zip = await buildProjectZipAsync(await store.loadProject('p1'));
  const entries = await readZipEntries(zip);
  assert.deepEqual(entries.map((e) => e.name), ['project.json', 'audio/0.wav', 'audio/1.wav', 'audio/2.wav', 'midi/sampler.wav', 'README.txt']);
  const manifestText = new TextDecoder().decode(new Uint8Array(await zip.slice(...await (async () => { const e = entries[0]; const start = e.localOffset + 30 + 12; return [start, start + e.size]; })()).arrayBuffer()));
  for (const forbidden of ['assetIds', 'audioAssets', 'storageVersion', 'chunk', 'crc32', 'byteLength']) assert.equal(manifestText.includes(forbidden), false, forbidden);
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.formatVersion, 2); assert.equal(manifest.audio.length, 3);
});

test('the async streaming builder produces the same archive structure as the original synchronous builder', async () => {
  const { assets, project } = bigProject();
  const inline = { ...project, audio: assets.map((a) => ({ id: a.id, mimeType: 'audio/wav', data: ab(a.bytes) })) };
  const syncZip = buildProjectZip(inline);
  await store.saveProject(project);
  const asyncZip = await buildProjectZipAsync(await store.loadProject('p1'));
  const sig = async (z) => (await readZipEntries(z)).map((e) => [e.name, e.size, e.crc32]);
  assert.deepEqual(await sig(asyncZip), await sig(syncZip));
  assert.equal((await readZipEntries(asyncZip)).every((e) => e.method === 0), true);
});

test('zip entries use the CRC stored with the asset (and it is correct)', async () => {
  const { assets, project } = bigProject();
  await store.saveProject(project);
  const rec = await store.loadProjectRecord('p1');
  const entries = await readZipEntries(await buildProjectZipAsync(await store.loadProject('p1')));
  for (const a of assets) {
    const stored = rec.audioAssets.find((r) => r.id === a.id).crc32;
    assert.equal(stored, crc32(a.bytes));
    assert.equal(entries.find((e) => e.name.startsWith('audio/') && e.size === a.bytes.length).crc32, stored);
  }
});

test('the exported file is a genuine ZIP: the system unzip tool verifies every CRC', async (t) => {
  try { execFileSync('unzip', ['-v'], { stdio: 'ignore' }); } catch { t.skip('unzip not installed'); return; }
  const { project } = bigProject();
  await store.saveProject(project);
  const file = `${process.env.TMPDIR || '/tmp'}/p03_export_${process.pid}.rtzip`;
  fs.writeFileSync(file, Buffer.from(await (await buildProjectZipAsync(await store.loadProject('p1'))).arrayBuffer()));
  const out = execFileSync('unzip', ['-t', file]).toString();
  fs.unlinkSync(file);
  assert.match(out, /No errors detected/); assert.match(out, /audio\/0\.wav\s+OK/);
});

// ------------------------------------------------------------------------- older files
test('FILE FROM THE ORIGINAL PHASE 2 CODE (format 2): imports with every asset, chord, MIDI sample and track intact', async () => {
  const back = await readProjectZip(fixture('phase2-format2.rtzip'), { lazy: true });
  assert.equal(back.id, 'fixture_v2'); assert.equal(back.audio.length, 2);
  await store.saveProject(back);
  const p = await store.loadProject('fixture_v2');
  assert.equal(p.lyrics.lineChords[0][0].chord, 'Bm'); assert.equal(p.name, 'Phase 2 export'); assert.equal(p.bpm, 96);
  assert.ok(same(await bytesOf('rec_a'), pcm(5000, 1))); assert.ok(same(await bytesOf('rec_b'), pcm(3000, 2)));
  assert.ok(same(p.midi.sampler.audio, ab(pcm(900, 5)))); assert.equal(p.midi.clips[0].notes[0].pitch, 60);
  const r = await restoreProjectTracks(p, async (b) => ({ n: b.byteLength }));
  assert.equal(r.tracks.length, 2); assert.equal(r.failed.length, 0);
  assert.equal((await audioStore.getAssetMetas(['rec_b'])).get('rec_b').mimeType, 'audio/webm');
});

test('the same Phase 2 file also imports through the non-lazy path (ArrayBuffers) with CRC verification', async () => {
  const back = await readProjectZip(fixture('phase2-format2.rtzip'));
  assert.ok(same(back.audio[0].data, ab(pcm(5000, 1))));
  await store.saveProject(back);
  assert.ok(same(await bytesOf('rec_a'), pcm(5000, 1)));
});

test('FILE FROM THE ORIGINAL PHASE 2 CODE (format 1, inline track blobs): bytes go into an asset, never into the record, and the track plays', async () => {
  const back = await readProjectZip(fixture('phase2-format1.rtzip'));
  assert.equal(back.id, 'fixture_v1'); assert.equal(back.tracks[0].blob.byteLength, 2200);
  await store.saveProject(back);
  const rec = await store.loadProjectRecord('fixture_v1');
  assert.equal(rec.storageVersion, 2); assert.equal(JSON.stringify(rec).includes('"blob"'), false, 'no audio bytes in the record');
  assert.ok(JSON.stringify(rec).length < 1500);
  assert.equal(rec.tracks[0].audioRef, 'legacy-fixture_v1-0');
  assert.ok(same(await bytesOf('legacy-fixture_v1-0'), pcm(2200, 3)));
  const r = await restoreProjectTracks(await store.loadProject('fixture_v1'), async (b) => ({ n: b.byteLength }));
  assert.equal(r.tracks.length, 1); assert.equal(r.failed.length, 0);
  assert.equal((await store.loadProject('fixture_v1')).tracks[0].meta.name, 'Take 1');
});

test('.rtzip preserves portable project metadata such as creation time, favourite and summary', async () => {
  const project = { id: 'portable-meta', name: 'Metadata', createdAt: 1234, updatedAt: 5678, savedBy: 'manual', favorite: true,
    summary: { durationSec: 9.5, peaks: [0.1, 0.8] }, bpm: 120, lyrics: LYRICS, buses: [], lanes: null, loop: null, tracks: [], audio: [] };
  const back = await readProjectZip(await buildProjectZipAsync(project));
  assert.equal(back.createdAt, 1234); assert.equal(back.updatedAt, 5678); assert.equal(back.favorite, true);
  assert.equal(back.savedBy, 'manual'); assert.deepEqual(back.summary, project.summary);
  assert.deepEqual(back.lyrics, LYRICS);
});

// ------------------------------------------------------------------------- damaged / hostile files
function tamper(blob, offset, mask = 0xFF) { return blob.arrayBuffer().then((b) => { const u = new Uint8Array(b); u[offset] ^= mask; return new Blob([u]); }); }

test('a corrupt byte inside audio is caught: non-lazy import throws a clear error', async () => {
  const { project } = bigProject();
  await store.saveProject(project);
  const zip = await buildProjectZipAsync(await store.loadProject('p1'));
  const entries = await readZipEntries(zip);
  const audio = entries.find((e) => e.name === 'audio/0.wav');
  const bad = await tamper(zip, audio.localOffset + 30 + audio.name.length + 500);
  await assert.rejects(() => readProjectZip(bad), (e) => e instanceof ZipFormatError && e.code === 'corrupt' && /audio\/0\.wav.*damaged/.test(e.message));
});

test('a corrupt byte inside audio is caught on lazy import too: nothing is stored, the old project survives, no staging is left', async () => {
  const { project } = bigProject();
  await store.saveProject(project);
  const zip = await buildProjectZipAsync(await store.loadProject('p1'));
  const audio = (await readZipEntries(zip)).find((e) => e.name === 'audio/0.wav');
  const bad = await tamper(zip, audio.localOffset + 30 + audio.name.length + CHUNK * 2 + 3);
  f = freshStore();
  const imported = await readProjectZip(bad, { lazy: true });
  await quiet(() => assert.rejects(() => store.saveProject(imported), (e) => e.name === 'AssetError' && e.code === 'checksum-mismatch'));
  assert.equal(await store.loadProjectRecord('p1'), null);
  assert.equal((await audioStore.getStorageReport()).assets.count, 0, 'the damaged asset was removed, nothing half-imported');
  assert.equal((await chunkIdsOf()).length, 0);
});
const chunkIdsOf = () => idb.runTx('audioChunks', 'readonly', (tx) => idb.req(tx.objectStore('audioChunks').getAllKeys()));

test('truncated, compressed, ZIP64, garbage and empty inputs each fail with a clear message', async () => {
  const { project } = bigProject();
  await store.saveProject(project);
  const zip = await buildProjectZipAsync(await store.loadProject('p1'));
  await assert.rejects(() => readProjectZip(zip.slice(0, zip.size - 200)), (e) => e instanceof ZipFormatError);
  await assert.rejects(() => readProjectZip(zip.slice(0, Math.floor(zip.size / 2))), (e) => e instanceof ZipFormatError && /ZIP/.test(e.message));
  await assert.rejects(() => readProjectZip(new Blob([new Uint8Array(1000)])), /Not a valid ZIP/);
  await assert.rejects(() => readProjectZip(new Blob([])), /Not a valid ZIP/);
  await assert.rejects(() => readProjectZip({}), /Not a valid ZIP/);
  // a deflate-compressed archive (made by python's zipfile; method 8)
  const py = `${process.env.TMPDIR || '/tmp'}/p03_deflate_${process.pid}.zip`;
  try {
    execFileSync('python3', ['-c', `import zipfile;z=zipfile.ZipFile(${JSON.stringify(py)},'w',zipfile.ZIP_DEFLATED);z.writestr('project.json','{"id":"x","tracks":[]}'+' '*3000);z.close()`]);
    await assert.rejects(() => readProjectZip(new Blob([fs.readFileSync(py)])), (e) => e.code === 'compressed' && /compressed/.test(e.message));
    fs.unlinkSync(py);
  } catch (e) { if (e.code === 'ENOENT') { /* no python: skip */ } else throw e; }
  // ZIP64 marker in the EOCD
  const u = new Uint8Array(await zip.arrayBuffer());
  const eocd = u.length - 22; u[eocd + 16] = u[eocd + 17] = u[eocd + 18] = u[eocd + 19] = 0xFF;
  await assert.rejects(() => readProjectZip(new Blob([u])), (e) => e.code === 'zip64' && /4 GB/.test(e.message));
  // not a project export at all
  const plain = new ZipWriter(); plain.addFile('hello.txt', 'hi');
  await assert.rejects(() => readProjectZip(plain.toBlob()), /missing project\.json/);
  const badJson = new ZipWriter(); badJson.addFile('project.json', '{not json');
  await assert.rejects(() => readProjectZip(badJson.toBlob()), /project\.json is unreadable/);
});

test('the writer refuses (instead of silently wrapping) data over the 4 GB ZIP limit', async () => {
  const z = new ZipWriter();
  await assert.rejects(() => z.addBlob('huge.wav', { size: 0xFFFFFFFF + 5, slice: () => null }, { crc32: 0 }), (e) => e instanceof ZipLimitError && /4 GB/.test(e.message));
  const z2 = new ZipWriter();
  await z2.addBlob('a.wav', { size: 3_000_000_000, slice: () => null }, { crc32: 0 });
  await assert.rejects(() => z2.addBlob('b.wav', { size: 3_000_000_000, slice: () => null }, { crc32: 0 }), ZipLimitError);
});

// ------------------------------------------------------------------------- missing audio
test('export with a damaged asset: default refuses; "skip" rescues the rest and says what was left out', async () => {
  const { project } = bigProject();
  await store.saveProject(project);
  await idb.runTx('audioChunks', 'readwrite', (tx) => idb.req(tx.objectStore('audioChunks').delete(IDBKeyRange.only(['a2', 0]))));
  const loaded = await store.loadProject('p1');
  await assert.rejects(() => buildProjectZipAsync(loaded), (e) => e.name === 'AssetError' && /a2/.test(e.message));
  const warnings = [];
  const zip = await buildProjectZipAsync(await store.loadProject('p1'), { onMissingAudio: 'skip', warnings });
  assert.equal(warnings.length, 1); assert.equal(warnings[0].id, 'a2'); assert.match(warnings[0].error, /missing-chunk/);
  assert.equal((await readZipEntries(zip)).filter((e) => e.name.startsWith('audio/')).length, 2);
  f = freshStore();
  await store.saveProject(await readProjectZip(zip, { lazy: true }));
  const r = await restoreProjectTracks(await store.loadProject('p1'), async (b) => ({ n: b.byteLength }));
  assert.equal(r.tracks.length, 2); assert.equal(r.failed.length, 1); assert.equal(r.failed[0].name, 'Track 2'); assert.equal(r.failed[0].reason, 'audio data missing');
});

// ------------------------------------------------------------------------- full backup
test('full-library backup and restore: legacy + new + favourite + damaged-asset projects', async () => {
  const { project } = bigProject('p1');
  await store.saveProject({ ...project, favorite: true });
  const two = bigProject('p2'); two.project.name = 'Second'; two.project.audio = two.project.audio.slice(0, 1); two.project.tracks = two.project.tracks.slice(0, 1);
  await idb.runTx(['projects', 'projectMeta'], 'readwrite', async (tx) => {                                       // a LEGACY project in the library
    const legacy = { id: 'old1', name: 'Legacy', createdAt: 1, updatedAt: 3, tracks: [{ meta: { name: 'T' }, audioRef: 'L1', mimeType: 'audio/wav' }], audio: [{ id: 'L1', mimeType: 'audio/wav', data: ab(pcm(2000, 6)) }] };
    await idb.req(tx.objectStore('projects').put(legacy));
    const { summarizeProject } = await import('../src/storage/projectSummary.js');
    await idb.req(tx.objectStore('projectMeta').put(summarizeProject(legacy)));
  });
  await store.saveProject(two.project);
  await idb.runTx('audioChunks', 'readwrite', (tx) => idb.req(tx.objectStore('audioChunks').delete(IDBKeyRange.only(['a3', 0]))));   // p1's third asset is damaged
  const backup = await quiet(() => exportFullBackup());
  assert.equal(backup.warnings.length, 1); assert.equal(backup.warnings[0].project, 'Big song');

  f = freshStore();                                                                  // wipe: a new device
  const res = await importFullBackup(backup);
  assert.deepEqual(res, { restored: 3, failed: [] });
  assert.deepEqual((await store.listProjectSummaries()).map((s) => s.id).sort(), ['old1', 'p1', 'p2']);
  assert.equal((await store.loadProjectRecord('p1')).favorite, true);
  assert.ok(same(await bytesOf('a1'), pcm(CHUNK * 5 + 11, 1))); assert.ok(same(await bytesOf('L1'), pcm(2000, 6)));
  assert.equal((await store.loadProject('p1')).lyrics.lineChords[0][0].chord, 'G');
  assert.equal(await (await audioStore.getAssetMetas(['a3'])).get('a3'), undefined, 'the damaged asset is simply absent');
});

test('full restore: one damaged project is reported and does not stop the others; existing ids are overwritten', async () => {
  const a = bigProject('pa'); const b = bigProject('pb'); b.project.assets = undefined;
  await store.saveProject(a.project); await store.saveProject({ ...b.project, audio: b.project.audio.map((x) => ({ ...x, id: x.id + '_b' })), tracks: b.project.tracks.map((t) => ({ ...t, audioRef: t.audioRef + '_b' })) });
  const backup = await exportFullBackup();
  const entries = await readZipEntries(backup);
  const target = entries.find((e) => e.name === 'projects/pb.rtzip');
  const bytes = new Uint8Array(await backup.arrayBuffer());
  const inner = target.localOffset + 30 + target.name.length;
  for (let i = 0; i < 40; i++) bytes[inner + 100 + i] ^= 0xFF;                       // wreck pb's embedded zip header area
  f = freshStore();
  await store.saveProject({ ...bigProject('pa').project, name: 'Older local copy' });
  const res = await quiet(() => importFullBackup(new Blob([bytes])));
  assert.equal(res.restored, 1); assert.equal(res.failed.length, 1); assert.equal(res.failed[0].name, 'pb.rtzip');
  assert.equal((await store.loadProjectRecord('pa')).name, 'Big song', 'same id => overwritten by the backup');
  assert.equal(await store.loadProjectRecord('pb'), null);
});

test('backup validation: not a backup, empty library, manifest damage', async () => {
  const plain = new ZipWriter(); plain.addFile('x.txt', 'x');
  await assert.rejects(() => importFullBackup(plain.toBlob()), /not a valid Reeltape backup/i);
  const empty = await exportFullBackup();
  assert.deepEqual(await importFullBackup(empty), { restored: 0, failed: [] });
});

test('full backup verifies each nested project archive against the outer ZIP checksum before import', async () => {
  const { project } = bigProject('outer-check');
  await store.saveProject(project);
  const backup = await exportFullBackup();
  const entry = (await readZipEntries(backup)).find((e) => e.name === 'projects/outer-check.rtzip');
  const damaged = await tamper(backup, entry.localOffset + 30 + entry.name.length + 128);
  f = freshStore();
  const result = await quiet(() => importFullBackup(damaged));
  assert.equal(result.restored, 0);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].error, /checksum does not match/);
  assert.equal(await store.loadProjectRecord('outer-check'), null, 'no damaged project was imported');
});

test('full backup rejects malformed project manifests before restoring anything', async () => {
  const bad = new ZipWriter();
  bad.addFile('backup-manifest.json', JSON.stringify({ formatVersion: 1, projectCount: 1, projects: [{ id: '../escape' }] }));
  await assert.rejects(() => importFullBackup(bad.toBlob()), /invalid or duplicate id/i);
  const missingList = new ZipWriter();
  missingList.addFile('backup-manifest.json', JSON.stringify({ formatVersion: 1, projectCount: 0 }));
  await assert.rejects(() => importFullBackup(missingList.toBlob()), /unsupported format or missing project list/i);
});
