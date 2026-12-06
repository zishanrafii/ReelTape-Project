// Phase 3 / Prompt 03: verification of the chunked audio storage against REAL IndexedDB in real Chromium.
// Not part of `npm test` (needs a browser). Run:
//   PW=/path/to/playwright/index.mjs PLAYWRIGHT_BROWSERS_PATH=... node tests/browser/phase3-prompt03.browser.mjs [functional|large]
// A static dev server (docs/validation/phase3/devserver.mjs) stands in for Vite (it only emulates `?url`).
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.REELTAPE_ROOT || path.resolve(HERE, '../..');
const PW = process.env.PW || '/opt/npm-tools/node_modules/playwright/index.mjs';
const PORT = Number(process.env.PORT || 5410);
const MODE = process.argv[2] || 'functional';
const { chromium } = await import(PW);

const srv = spawn('node', [path.join(ROOT, 'docs/validation/phase3/devserver.mjs'), ROOT, String(PORT)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1000));
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--js-flags=--max-old-space-size=3072'] });
const results = [];
const ck = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`); };
const HOST = `http://localhost:${PORT}/data/app-info.json`;
const APP = `http://localhost:${PORT}/index.html`;

// persistent:true uses a real on-disk profile (like a normal browser window). Playwright's default
// contexts are EPHEMERAL (incognito-like) and Chromium caps their storage well below disk size
// (observed here: a 128 MB + 128 MB library fails there, passes on a persistent profile).
let profileSeq = 0;
async function hostPage(opts = {}) {
  const { persistent = false, ...ctxOpts } = opts;
  let ctx;
  if (persistent) {
    const dir = `/tmp/p03_profile_${process.pid}_${++profileSeq}`; fs.rmSync(dir, { recursive: true, force: true });
    ctx = await chromium.launchPersistentContext(dir, { viewport: { width: 1280, height: 900 }, args: ['--js-flags=--max-old-space-size=3072'], ...ctxOpts });
    const origClose = ctx.close.bind(ctx); ctx.close = async () => { await origClose(); fs.rmSync(dir, { recursive: true, force: true }); };
  } else ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, permissions: ['microphone'], ...ctxOpts });
  const p = persistent ? (ctx.pages()[0] || await ctx.newPage()) : await ctx.newPage(); p.errors = [];
  p.on('pageerror', (e) => p.errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|fonts/i.test(m.text())) p.errors.push('console: ' + m.text().slice(0, 200)); });
  await p.goto(HOST);
  await p.evaluate(async () => {
    window.L = await import('/tests/browser/storageBrowserLib.js');
    window.S = await import('/src/storage/projectStore.js');
    window.A = await import('/src/storage/audioStore.js');
    window.M = await import('/src/storage/migration.js');
    window.I = await import('/src/storage/idb.js');
    window.Z = await import('/src/export/projectZip.js');
    window.R = await import('/src/storage/audioAssets.js');
    window.S.configureStoreForTests({ autoGc: false });
  });
  return p;
}
const reload = async (p) => { await p.goto(HOST); await p.evaluate(async () => { window.L = await import('/tests/browser/storageBrowserLib.js'); window.S = await import('/src/storage/projectStore.js'); window.A = await import('/src/storage/audioStore.js'); window.M = await import('/src/storage/migration.js'); window.I = await import('/src/storage/idb.js'); window.Z = await import('/src/export/projectZip.js'); window.R = await import('/src/storage/audioAssets.js'); window.S.configureStoreForTests({ autoGc: false }); }); };
const proj = `(id, assets, extra) => ({ id, name: id, createdAt: 1, updatedAt: Date.now(), bpm: 100, tracks: assets.map((a, i) => ({ meta: { name: 'T' + (i + 1) }, audioRef: a.id, mimeType: 'audio/wav' })), audio: assets.map((a) => ({ id: a.id, mimeType: 'audio/wav', blob: a.blob })), ...(extra || {}) })`;

// ============================================================================== FUNCTIONAL
async function functional() {
  // ---- F1: schema
  { const p = await hostPage();
    const s = await p.evaluate(async () => { const db = await window.I.getDb(); const tx = db.transaction(['projects', 'versions']); return { v: db.version, stores: [...db.objectStoreNames].sort(), pIdx: [...tx.objectStore('projects').indexNames].sort(), vIdx: [...tx.objectStore('versions').indexNames].sort() }; });
    ck('F1 database opens at v4 with the five stores and the byAsset/byStorage indexes', s.v === 4 && s.stores.join() === 'audioAssets,audioChunks,projectMeta,projects,versions' && s.pIdx.includes('byAsset') && s.pIdx.includes('byStorage') && s.vIdx.includes('byAsset'), JSON.stringify(s));
    await p.context().close(); }

  // ---- F2: REAL v3 -> v4 upgrade of a database holding legacy data, then lazy migration, then reload
  { const p = await browser.newContext().then((c) => c.newPage()); p.errors = []; p.on('pageerror', (e) => p.errors.push(e.message));
    await p.goto(HOST);
    await p.evaluate(async () => {   // build a v3 database exactly like Phase 2 (3 stores), inline audio inside records
      await new Promise((res, rej) => { const r = indexedDB.open('reeltape-db', 3); r.onupgradeneeded = () => { const db = r.result; db.createObjectStore('projects', { keyPath: 'id' }); db.createObjectStore('versions', { keyPath: 'versionId' }).createIndex('byProject', 'projectId'); db.createObjectStore('projectMeta', { keyPath: 'id' }); }; r.onsuccess = () => { r.result.close(); res(); }; r.onerror = () => rej(r.error); });
      const L = await import('/tests/browser/storageBrowserLib.js');
      const ab = async (seed, n) => L.synth(n, seed).arrayBuffer();
      const x = await ab(1, 3 * 1024 * 1024); const y = await ab(2, 1500000);
      const db = await new Promise((res) => { const r = indexedDB.open('reeltape-db', 3); r.onsuccess = () => res(r.result); });
      const lyr = { lines: [{ text: 'hi', time: 1, words: null }], key: 'C', chordsText: '', lineChords: { 0: [{ pos: 1, chord: 'Am' }] } };
      const legacy = { id: 'legacy1', name: 'Legacy A', createdAt: 5, updatedAt: 6, bpm: 90, lyrics: lyr, tracks: [{ meta: { name: 'T1' }, audioRef: 'rec_x', mimeType: 'audio/wav' }, { meta: { name: 'T2' }, audioRef: 'rec_y', mimeType: 'audio/wav' }], audio: [{ id: 'rec_x', mimeType: 'audio/wav', data: x }, { id: 'rec_y', mimeType: 'audio/wav', data: y }] };
      const ancient = { id: 'ancient1', name: 'Ancient B', createdAt: 1, updatedAt: 2, bpm: 100, tracks: [{ meta: { name: 'Take 1' }, blob: await ab(3, 800000), mimeType: 'audio/webm' }] };
      const ver = { ...legacy, versionId: 'legacy1__100', projectId: 'legacy1', snapshotAt: 100 };
      for (const [s, v] of [['projects', legacy], ['projects', ancient], ['versions', ver]]) await L.rawPut(db, s, v);
      for (const v of [legacy, ancient]) await L.rawPut(db, 'projectMeta', { id: v.id, name: v.name, updatedAt: v.updatedAt, createdAt: v.createdAt, trackCount: 1 });
      db.close();
      window.__orig = { x: new Uint8Array(x), y: new Uint8Array(y) };
    });
    await p.evaluate(async () => { window.S = await import('/src/storage/projectStore.js'); window.A = await import('/src/storage/audioStore.js'); window.M = await import('/src/storage/migration.js'); window.I = await import('/src/storage/idb.js'); window.R = await import('/src/storage/audioAssets.js'); window.L = await import('/tests/browser/storageBrowserLib.js'); });
    const up = await p.evaluate(async () => {
      const db = await window.I.getDb();   // triggers the REAL upgrade 3 -> 4
      const legacyBefore = await window.L.rawGet(db, 'projects', 'legacy1');
      const rep = await window.A.getStorageReport();
      const summaries = await window.S.listProjectSummaries();
      return { v: db.version, stores: [...db.objectStoreNames].sort().join(), inlineKept: !!legacyBefore.audio && legacyBefore.audio[0].data.byteLength === 3 * 1024 * 1024, legacyCount: rep.projects.legacy, versionLegacy: rep.versions.legacy, hub: summaries.map((s) => s.id).sort().join() };
    });
    ck('F2 real v3 -> v4 upgrade: new stores added, legacy records untouched, Hub still lists them', up.v === 4 && up.stores.includes('audioChunks') && up.inlineKept && up.legacyCount === 2 && up.versionLegacy === 1 && up.hub === 'ancient1,legacy1', JSON.stringify(up));
    const open = await p.evaluate(async () => {   // legacy project opens BEFORE migration
      const lp = await window.S.loadProject('legacy1'); const r = await window.R.restoreProjectTracks(lp, async (b) => ({ n: b.byteLength }));
      const ap = await window.S.loadProject('ancient1'); const r2 = await window.R.restoreProjectTracks(ap, async (b) => ({ n: b.byteLength }));
      return { tracks: r.tracks.length, failed: r.failed.length, ancient: r2.tracks.length };
    });
    ck('F2 legacy projects (both shapes) open before any migration', open.tracks === 2 && open.failed === 0 && open.ancient === 1, JSON.stringify(open));
    const mig = await p.evaluate(async () => {
      const st = await window.M.migrateAllPending();
      const db = await window.I.getDb();
      const rec = await window.L.rawGet(db, 'projects', 'legacy1');
      const eq = async (id, orig) => { const got = new Uint8Array(await window.A.readAssetBytes(id)); return got.length === orig.length && got.every((v, i) => v === orig[i]); };
      return { st: { state: st.state, migrated: st.migrated, failed: st.failed.length }, sv: rec.storageVersion, noInline: !('audio' in rec), x: await eq('rec_x', window.__orig.x), y: await eq('rec_y', window.__orig.y), chord: rec.lyrics.lineChords[0][0].chord, ancientRef: (await window.L.rawGet(db, 'projects', 'ancient1')).tracks[0].audioRef, recSize: JSON.stringify(rec).length };
    });
    ck('F2 lazy migration converts all 3 records (2 projects + 1 version); audio byte-identical; chords kept', mig.st.migrated === 3 && mig.st.state === 'done' && mig.sv === 2 && mig.noInline && mig.x && mig.y && mig.chord === 'Am' && mig.ancientRef === 'legacy-ancient1-0' && mig.recSize < 3000, JSON.stringify(mig));
    await reload(p);
    const after = await p.evaluate(async () => { const rep = await window.A.getStorageReport(); const lp = await window.S.loadProject('legacy1'); const r = await window.R.restoreProjectTracks(lp, async (b) => ({ n: b.byteLength })); const again = await window.M.migrateAllPending(); return { legacy: rep.projects.legacy + rep.versions.legacy, tracks: r.tracks.length, failed: r.failed.length, again: again.migrated, assets: rep.assets.count }; });
    ck('F2 after a page reload everything opens from the new format; repeating migration is a no-op', after.legacy === 0 && after.tracks === 2 && after.failed === 0 && after.again === 0 && after.assets === 3, JSON.stringify(after));
    ck('F2 no page errors', p.errors.length === 0, p.errors.join('; '));
    await p.context().close(); }

  // ---- F3: save / dedupe / versions / GC / delete on real IDB (small chunks to exercise many chunks quickly)
  { const p = await hostPage();
    const r = await p.evaluate(`(async () => {
      const mk = ${proj};
      window.A.setChunkingForTests({ chunkSize: 256 * 1024, batchBytes: 768 * 1024 });
      const a = { id: 'a1', blob: window.L.synth(3 * 1024 * 1024 + 123, 1) }, b = { id: 'b1', blob: window.L.synth(1500000, 2) }, c = { id: 'c1', blob: window.L.synth(900000, 3) };
      await window.S.saveProject(mk('p1', [a, b]));
      const rec = await window.S.loadProjectRecord('p1'); const m = (await window.A.getAssetMetas(['a1'])).get('a1');
      const out = { noAudioInRecord: !('audio' in rec), recBytes: JSON.stringify(rec).length, chunks: m.chunkCount, expectChunks: Math.ceil(m.byteLength / 262144) };
      const lp = await window.S.loadProject('p1');
      out.eqA = (await window.L.blobsEqual(await lp.audio[0].readBlob(), a.blob)).ok; out.eqB = (await window.L.blobsEqual(await lp.audio[1].readBlob(), b.blob)).ok;
      window.L.resetCounters(); await window.S.saveProject({ ...mk('p1', [a, b]), bpm: 120 }); out.unchangedPuts = window.L.counters.chunkPuts;
      const v1 = await window.S.saveVersionSnapshot(mk('p1', [a, b])); out.versionPuts = window.L.counters.chunkPuts;
      await new Promise((r) => setTimeout(r, 5));
      await window.S.saveProject(mk('p1', [a, c])); const v2 = await window.S.saveVersionSnapshot(mk('p1', [a, c]));   // b only in v1 now
      out.gc1 = await window.A.collectGarbage(); out.bHeld = !!(await window.A.getAssetMetas(['b1'])).get('b1');
      const old = await window.S.loadVersion(v1); out.restoreEq = (await window.L.blobsEqual(await old.audio[1].readBlob(), b.blob)).ok;
      await window.S.deleteVersion(v1); out.bAfterDelete = !!(await window.A.getAssetMetas(['b1'])).get('b1'); out.aKept = !!(await window.A.getAssetMetas(['a1'])).get('a1');
      const del = await window.S.deleteProject('p1'); const rep = await window.A.getStorageReport();
      out.afterDelete = { assets: rep.assets.count, deleted: del.gc.deletedAssets };
      return out; })()`);
    ck('F3 record holds references only (no audio bytes); multi-chunk assets read back identical', r.noAudioInRecord && r.recBytes < 2500 && r.chunks === r.expectChunks && r.chunks > 10 && r.eqA && r.eqB, JSON.stringify({ rec: r.recBytes, chunks: r.chunks }));
    ck('F3 unchanged audio is not rewritten (0 chunk writes on resave and on version snapshot)', r.unchangedPuts === 0 && r.versionPuts === 0, `puts=${r.unchangedPuts}/${r.versionPuts}`);
    ck('F3 versions keep their own audio; restoring v1 returns the right bytes; GC keeps what a version still references', r.restoreEq && r.bHeld && r.gc1.errors.length === 0);
    ck('F3 deleting the last reference frees the audio; deleting the project cleans everything', !r.bAfterDelete && r.aKept && r.afterDelete.assets === 0, JSON.stringify(r.afterDelete));
    ck('F3 no page errors', p.errors.length === 0, p.errors.join('; '));
    await p.context().close(); }

  // ---- F4: integrity detection on real IDB
  { const p = await hostPage();
    const r = await p.evaluate(`(async () => {
      const mk = ${proj}; window.A.setChunkingForTests({ chunkSize: 256 * 1024, batchBytes: 768 * 1024 });
      await window.S.saveProject(mk('p1', [{ id: 'a1', blob: window.L.synth(1024 * 1024, 1) }]));
      const db = await window.I.getDb(); const out = {};
      out.ok = (await window.A.verifyAsset('a1')).ok;
      const row = await window.L.rawGet(db, 'audioChunks', ['a1', 2]); const keep = row.data.slice(0);
      new Uint8Array(row.data)[5] ^= 255; await window.L.rawPut(db, 'audioChunks', row);
      out.flip = (await window.A.verifyAsset('a1')).problems.map((p) => p.code + (p.index ?? ''));
      try { await window.A.readAssetBytes('a1'); out.readThrew = false; } catch (e) { out.readThrew = e.code; }
      row.data = keep; await window.L.rawPut(db, 'audioChunks', row);
      await new Promise((res) => { const tx = db.transaction('audioChunks', 'readwrite'); tx.objectStore('audioChunks').delete(IDBKeyRange.only(['a1', 1])); tx.oncomplete = res; });
      out.missing = (await window.A.verifyAsset('a1', { full: false })).problems.map((p) => p.code + p.index);
      const lp = await window.S.loadProject('p1'); const rr = await window.R.restoreProjectTracks(lp, async (b) => b);
      out.track = rr.failed[0] && rr.failed[0].reason;
      out.all = await window.A.verifyAllAssets();
      out.owners = await window.A.findAssetOwners('a1');
      return out; })()`);
    ck('F4 real IndexedDB: bit-flip, missing chunk and unreadable asset are detected and named', r.ok && r.flip.join() === 'corrupt-chunk2' && r.readThrew === 'corrupt-chunk' && r.missing.join() === 'missing-chunk1' && /damaged.*missing-chunk/.test(r.track || ''), JSON.stringify({ flip: r.flip, missing: r.missing, track: r.track }));
    ck('F4 integrity scan lists the damaged asset and the project that uses it', r.all.checked === 1 && r.all.damaged.length === 1 && r.all.damaged[0].id === 'a1' && r.owners.projects.join() === 'p1', JSON.stringify(r.owners));
    await p.context().close(); }

  // ---- F5: failures on REAL IndexedDB: quota, crash+reload, failed commit, GC race
  { const p = await hostPage();
    const r = await p.evaluate(`(async () => {
      const mk = ${proj}; window.A.setChunkingForTests({ chunkSize: 256 * 1024, batchBytes: 768 * 1024 });
      const old = { id: 'old', blob: window.L.synth(900000, 1) }; await window.S.saveProject(mk('p1', [old]));
      const out = {};
      // QUOTA (persistent) mid-asset
      window.L.injectFault({ type: 'put', store: 'audioChunks', match: (v, n) => n >= 3, errorName: 'QuotaExceededError', message: 'The quota has been exceeded.' });
      try { await window.S.saveProject(mk('p1', [old, { id: 'huge', blob: window.L.synth(3 * 1024 * 1024, 2) }])); out.quotaThrew = null; } catch (e) { out.quotaThrew = e.name; }
      window.L.clearFaults();
      out.oldIntact = (await window.L.blobsEqual(await (await window.A.readAssetBlob('old')), old.blob)).ok;
      out.hugeGone = !(await window.A.getAssetMetas(['huge'])).get('huge');
      out.recAssets = (await window.S.loadProjectRecord('p1')).assetIds.join();
      // transient quota: recovered by cleanup + retry
      window.L.injectFault({ type: 'put', store: 'audioChunks', once: true, errorName: 'QuotaExceededError' });
      await window.S.saveProject(mk('p1', [old, { id: 'again', blob: window.L.synth(700000, 3) }])); out.transientOk = !!(await window.A.getAssetMetas(['again'])).get('again');
      // failed commit then retry reuses the verified staging
      const big = { id: 'big', blob: window.L.synth(1200000, 4) };
      window.L.injectFault({ type: 'put', store: 'projects', errorName: 'UnknownError', message: 'commit failed' });
      try { await window.S.saveProject(mk('p1', [old, big])); out.commitThrew = null; } catch (e) { out.commitThrew = e.name; }
      window.L.clearFaults();
      out.stagedAfterFail = (await window.A.getAssetMetas(['big'])).get('big'); out.stagedState = out.stagedAfterFail && out.stagedAfterFail.state + '/' + out.stagedAfterFail.complete; delete out.stagedAfterFail;
      out.recStillOld = (await window.S.loadProjectRecord('p1')).assetIds.includes('big') === false;
      window.L.resetCounters(); await window.S.saveProject(mk('p1', [old, big])); out.retryChunkPuts = window.L.counters.chunkPuts;
      out.bigOk = (await window.L.blobsEqual(await window.A.readAssetBlob('big'), big.blob)).ok;
      // GC racing a commit that re-references an unreferenced asset (undo)
      await window.S.saveProject(mk('p1', [old]));   // big + again now unreferenced
      const racers = []; for (let i = 0; i < 4; i++) { racers.push(window.A.collectGarbage()); racers.push(window.S.saveProject(mk('p1', [old, big]))); }
      await Promise.all(racers);
      out.raceOk = (await window.L.blobsEqual(await window.A.readAssetBlob('big'), big.blob)).ok && (await window.S.loadProjectRecord('p1')).assetIds.includes('big');
      return out; })()`);
    ck('F5 QUOTA mid-asset on real IDB: error surfaces, old project/audio intact, partial asset cleaned up', r.quotaThrew === 'QuotaExceededError' && r.oldIntact && r.hugeGone && r.recAssets === 'old', JSON.stringify({ t: r.quotaThrew, rec: r.recAssets }));
    ck('F5 transient quota is recovered automatically (cleanup + retry)', r.transientOk);
    ck('F5 failed commit: record unchanged, asset left STAGING+verified; retry reuses it with 0 chunk writes', r.commitThrew === 'UnknownError' && r.stagedState === 'staging/true' && r.recStillOld && r.retryChunkPuts === 0 && r.bigOk, JSON.stringify({ commit: r.commitThrew, staged: r.stagedState, retryPuts: r.retryChunkPuts }));
    ck('F5 GC racing commits that re-reference an asset never loses it', r.raceOk);
    ck('F5 no page errors', p.errors.length === 0, p.errors.join('; '));
    // crash: freeze the database mid-write, then a real page reload
    await p.evaluate(`(async () => {
      const mk = ${proj}; window.A.setChunkingForTests({ chunkSize: 256 * 1024, batchBytes: 768 * 1024 });
      window.L.injectFault({ type: 'put', store: 'audioChunks', freeze: true, match: (v, n) => n >= 3, errorName: 'AbortError', message: 'crash' });
      try { await window.S.saveProject(mk('p1', [{ id: 'old', blob: window.L.synth(900000, 1) }, { id: 'crash', blob: window.L.synth(3 * 1024 * 1024, 9) }])); } catch (e) { /* the "crash" */ }
    })()`);
    await reload(p);
    const c = await p.evaluate(async () => {
      window.A.setChunkingForTests({ chunkSize: 256 * 1024, batchBytes: 768 * 1024 });
      const out = {}; const rep = await window.A.getStorageReport(); out.staging = rep.assets.staging;
      out.recAssets = (await window.S.loadProjectRecord('p1')).assetIds.join();
      try { await window.A.readAssetBytes('crash'); out.crashReadable = true; } catch (e) { out.crashReadable = e.code; }
      out.protected = (await window.A.collectGarbage()).abandonedStaging;
      const rec = await window.A.recoverStorage({ stagingTtlMs: 0 }); out.recovered = rec.abandonedStaging;
      const db = await window.I.getDb(); const keys = await window.L.rawKeys(db, 'audioChunks'); out.strayChunks = keys.filter((k) => k[0] === 'crash').length;
      const lp = await window.S.loadProject('p1'); out.opens = (await window.R.restoreProjectTracks(lp, async (b) => b)).tracks.length;
      return out; });
    ck('F5 CRASH mid-save + real page reload: saved project intact, staged asset never readable, recovery removes it and its chunks', c.staging >= 1 && c.recAssets.includes('old') && !c.recAssets.includes('crash') && c.crashReadable === 'not-committed' && c.protected === 0 && c.recovered >= 1 && c.strayChunks === 0 && c.opens >= 1, JSON.stringify(c));
    await p.context().close(); }

  // ---- F6: .rtzip portable export (external unzip), import into fresh DB, full backup/restore
  { const p = await hostPage();
    const r = await p.evaluate(`(async () => {
      const mk = ${proj};
      const a = { id: 'a1', blob: window.L.synth(20 * 1024 * 1024 + 7, 1) }, b = { id: 'b1', blob: window.L.synth(3 * 1024 * 1024, 2) };
      await window.S.saveProject({ ...mk('p1', [a, b]), lyrics: { lines: [{ text: 'row', time: 1, words: null }], key: 'G', chordsText: '', lineChords: { 0: [{ pos: 1, chord: 'D/F#' }] } }, favorite: true });
      const zip = await window.Z.buildProjectZipAsync(await window.S.loadProject('p1'));
      const out = { zipSize: zip.size, b64: await window.L.toB64(zip) };
      await window.L.deleteDatabase('reeltape-db').catch(() => {});
      return out; })()`);
    const zipPath = '/tmp/p03_real.rtzip'; fs.writeFileSync(zipPath, Buffer.from(r.b64, 'base64'));
    let unzipOut = ''; try { unzipOut = execFileSync('unzip', ['-t', zipPath]).toString(); } catch (e) { unzipOut = String(e.stdout || e.message); }
    ck('F6 the exported .rtzip (20 MB asset, default 8 MiB chunks) is a valid ZIP: system unzip verifies every CRC', /No errors detected/.test(unzipOut) && /audio\/0\.wav\s+OK/.test(unzipOut), unzipOut.split('\n').slice(-2).join(' ').trim());
    const imp = await p.evaluate(async (b64) => {
      await window.I.resetConnection(); await window.L.deleteDatabase('reeltape-db'); window.I.resetConnection();
      const u = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const back = await window.Z.readProjectZip(new Blob([u]), { lazy: true });
      const t0 = performance.now(); await window.S.saveProject(back); const ms = performance.now() - t0;
      const lp = await window.S.loadProject('p1'); const m = (await window.A.getAssetMetas(['a1'])).get('a1');
      const expected = window.L.synth(20 * 1024 * 1024 + 7, 1);
      return { ms: Math.round(ms), chunks: m.chunkCount, size: m.byteLength, eq: (await window.L.blobsEqual(await lp.audio[0].readBlob(), expected)).ok, chord: lp.lyrics.lineChords[0][0].chord, fav: false };
    }, r.b64);
    ck('F6 import into an empty database: audio byte-identical (CRC + sampled bytes), chords intact, chunked at 8 MiB', imp.eq && imp.chord === 'D/F#' && imp.size === 20 * 1024 * 1024 + 7 && imp.chunks === 3, JSON.stringify(imp));
    const bk = await p.evaluate(`(async () => {
      const mk = ${proj};
      await window.S.saveProject({ ...mk('p2', [{ id: 'z1', blob: window.L.synth(2 * 1024 * 1024, 5) }]), favorite: false });
      await window.S.setFavorite('p1', true);
      const { exportFullBackup, importFullBackup } = await import('/src/storage/backup.js');
      const backup = await exportFullBackup();
      const out = { size: backup.size, warnings: backup.warnings.length };
      window.I.resetConnection(); await window.L.deleteDatabase('reeltape-db'); window.I.resetConnection();
      const res = await importFullBackup(backup);
      out.res = res; out.list = (await window.S.listProjectSummaries()).map((s) => s.id).sort().join();
      out.fav = (await window.S.loadProjectRecord('p1')).favorite;
      out.zEq = (await window.L.blobsEqual(await window.A.readAssetBlob('z1'), window.L.synth(2 * 1024 * 1024, 5))).ok;
      out.aEq = (await window.L.blobsEqual(await window.A.readAssetBlob('a1'), window.L.synth(20 * 1024 * 1024 + 7, 1))).ok;
      return out; })()`);
    ck('F6 full-library backup -> wipe -> restore: all projects, favourites and audio come back identical', bk.res.restored === 2 && bk.res.failed.length === 0 && bk.list === 'p1,p2' && bk.fav === true && bk.zEq && bk.aEq && bk.warnings === 0, JSON.stringify(bk));
    ck('F6 no page errors', p.errors.length === 0, p.errors.join('; '));
    await p.context().close(); }

  // ---- F10 (Prompt 03.1): committed asset identity guard on REAL IndexedDB
  { const p = await hostPage();
    const r = await p.evaluate(`(async () => {
      const mk = ${proj}; const FP = await import('/src/storage/fingerprint.js'); const { crc32 } = await import('/src/storage/crc32.js');
      window.A.setChunkingForTests({ chunkSize: 256 * 1024, batchBytes: 768 * 1024 });
      const SIZE = 1024 * 1024 + 4096;    // several chunks
      const A = window.L.synth(SIZE, 1); const B = window.L.synth(SIZE, 2);
      const out = {};
      await window.S.saveProject(mk('p1', [{ id: 'same-id', blob: A }]));
      // same id + same size + identical bytes (a brand-new Blob object): reused, zero chunk writes
      FP.resetFingerprintStats(); window.L.resetCounters();
      await window.S.saveProject(mk('p1', [{ id: 'same-id', blob: window.L.synth(SIZE, 1) }]));
      out.identicalPuts = window.L.counters.chunkPuts; out.identicalHashed = FP.fingerprintStats.hashedBytes;
      // steady-state autosaves hash nothing and write nothing
      FP.resetFingerprintStats(); window.L.resetCounters();
      for (let i = 0; i < 5; i++) await window.S.saveProject({ ...mk('p1', [{ id: 'same-id', blob: A }]), bpm: 100 + i });
      out.autosavePuts = window.L.counters.chunkPuts; out.autosaveHashed = FP.fingerprintStats.hashedBytes;
      // same id + same size + DIFFERENT bytes: rejected, nothing written, previous project and audio intact
      const before = JSON.stringify(await window.S.loadProjectRecord('p1'));
      window.L.resetCounters();
      try { await window.S.saveProject(mk('p1', [{ id: 'brand-new', blob: window.L.synth(500000, 5) }, { id: 'same-id', blob: B }])); out.conflict = 'NOT REJECTED'; }
      catch (e) { out.conflict = e.name + ':' + e.code; out.msgOk = /never overwrites/.test(e.message) && /last saved project is intact/.test(e.message); }
      out.conflictPuts = window.L.counters.chunkPuts;
      out.recordUnchanged = JSON.stringify(await window.S.loadProjectRecord('p1')) === before;
      out.audioIsA = (await window.L.blobsEqual(await window.A.readAssetBlob('same-id'), A)).ok;
      out.noStaging = (await window.A.getStorageReport()).assets.staging === 0 && !(await window.A.getAssetMetas(['brand-new'])).get('brand-new');
      // a SINGLE flipped bit in the last chunk is also caught (full-content fingerprint, not sampling)
      const bytes = new Uint8Array(await A.arrayBuffer()); bytes[SIZE - 1] ^= 1;
      try { await window.S.saveProject(mk('p1', [{ id: 'same-id', blob: new Blob([bytes]) }])); out.bitflip = 'NOT REJECTED'; } catch (e) { out.bitflip = e.code; }
      // different size keeps the existing size-conflict behaviour
      try { await window.S.saveProject(mk('p1', [{ id: 'same-id', blob: window.L.synth(SIZE + 1, 1) }])); out.sizeConflict = 'NOT REJECTED'; } catch (e) { out.sizeConflict = e.code; }
      // versions and duplicates keep sharing the one immutable asset
      window.L.resetCounters();
      const v1 = await window.S.saveVersionSnapshot(mk('p1', [{ id: 'same-id', blob: A }])); const dup = await window.S.duplicateProject('p1', 'Copy');
      out.shareChunkPuts = window.L.counters.chunkPuts; out.assetCount = (await window.A.getStorageReport()).assets.count;
      // opt-in remap (imports): different audio is stored under a new content-derived id, nothing overwritten
      const report = { remapped: [] };
      await window.S.saveProject(mk('p2', [{ id: 'same-id', blob: B }]), { onConflict: 'remap', report });
      const rec2 = await window.S.loadProjectRecord('p2');
      out.remapped = report.remapped.length === 1 && rec2.assetIds[0] === 'same-id~' + crc32(new Uint8Array(await B.arrayBuffer())).toString(16);
      out.p2IsB = (await window.L.blobsEqual(await window.A.readAssetBlob(rec2.assetIds[0]), B)).ok;
      out.versionIsA = (await window.L.blobsEqual(await (await window.S.loadVersion(v1)).audio[0].readBlob(), A)).ok;
      out.dupIsA = (await window.L.blobsEqual(await (await window.S.loadProject(dup)).audio[0].readBlob(), A)).ok;
      out.aStillA = (await window.L.blobsEqual(await window.A.readAssetBlob('same-id'), A)).ok;
      return out; })()`);
    ck('F10 REAL IDB: identical bytes (even in a new Blob) are reused with 0 chunk writes; steady-state autosaves write and hash nothing', r.identicalPuts === 0 && r.autosavePuts === 0 && r.autosaveHashed === 0, `new-blob hashed ${r.identicalHashed} B once; autosave puts=${r.autosavePuts} hashed=${r.autosaveHashed}`);
    ck('F10 REAL IDB: same id + same size + different bytes is REJECTED (content-conflict) with an actionable message; nothing written', r.conflict === 'AssetError:content-conflict' && r.msgOk && r.conflictPuts === 0, JSON.stringify({ c: r.conflict, puts: r.conflictPuts }));
    ck('F10 REAL IDB: after the rejected save the project record, the stored audio and the asset list are exactly as before (no staging leftovers)', r.recordUnchanged && r.audioIsA && r.noStaging);
    ck('F10 REAL IDB: a single flipped bit and a different size are both rejected (content-conflict / size-conflict)', r.bitflip === 'content-conflict' && r.sizeConflict === 'size-conflict', `bitflip=${r.bitflip} size=${r.sizeConflict}`);
    ck('F10 REAL IDB: versions and duplicates still share one asset (0 writes); opt-in remap stores clashing audio under a new id and leaves the original', r.shareChunkPuts === 0 && r.assetCount === 1 && r.remapped && r.p2IsB && r.versionIsA && r.dupIsA && r.aStillA, JSON.stringify({ puts: r.shareChunkPuts, assets: r.assetCount, remapped: r.remapped }));
    ck('F10 no page errors', p.errors.length === 0, p.errors.join('; '));
    await p.context().close(); }

  // ---- F7..F9: the REAL app
  { const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, permissions: ['microphone'] });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    await p.addInitScript(() => { window.__unhandled = []; window.__chunkPuts = 0; window.addEventListener('unhandledrejection', (e) => window.__unhandled.push(String(e.reason && e.reason.message || e.reason))); const o = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (...a) { if (this.name === 'audioChunks') window.__chunkPuts++; return o.apply(this, a); }; });
    await p.goto(APP); await p.waitForTimeout(800);
    await p.locator('text=Blank').first().click(); await p.waitForTimeout(800);
    await p.click('#tabs button[data-tab="record"]'); await p.click('#recordBtn'); await p.waitForTimeout(2600); await p.click('#stopBtn'); await p.waitForTimeout(1500);
    await p.click('#tabs button[data-tab="projects"]'); await p.click('#saveProjectBtn'); await p.waitForTimeout(1200);
    const idb1 = await p.evaluate(async () => { const I = await import('/src/storage/idb.js'); const L = await import('/tests/browser/storageBrowserLib.js'); const db = await I.getDb(); const ids = await L.rawKeys(db, 'projects'); const rec = await L.rawGet(db, 'projects', ids[0]); const assets = await L.rawKeys(db, 'audioAssets'); const meta = await L.rawGet(db, 'audioAssets', assets[0]); return { n: ids.length, noAudio: !('audio' in rec), sv: rec.storageVersion, refs: rec.assetIds.length, state: meta && meta.state, bytes: meta && meta.byteLength, mime: meta && meta.mimeType, recSize: JSON.stringify(rec).length }; });
    ck('F7 REAL APP: a recorded take is saved as a committed asset; the project record holds no audio', idb1.n === 1 && idb1.noAudio && idb1.sv === 2 && idb1.refs === 1 && idb1.state === 'committed' && idb1.bytes > 1000, JSON.stringify(idb1));
    const puts0 = await p.evaluate(() => window.__chunkPuts);
    await p.click('#tabs button[data-tab="lyrics"]'); if (await p.locator('#lyricsEditBtn').isVisible()) await p.click('#lyricsEditBtn'); await p.fill('#lyricsInput', 'edited after recording'); await p.click('#lyricsShowBtn');
    await p.waitForTimeout(3500);   // debounce + autosave
    const puts1 = await p.evaluate(() => window.__chunkPuts);
    ck('F7 REAL APP: autosave after a lyrics edit writes ZERO audio chunks (unchanged audio is never rewritten)', puts1 === puts0, `chunk puts ${puts0} -> ${puts1}`);
    await p.click('#tabs button[data-tab="record"]');
    await p.click('#tabs button[data-tab="mixer"]'); await p.waitForTimeout(300);
    // normalize edits samples in place => a NEW asset must be written, the old one becomes garbage
    await p.click('#tabs button[data-tab="record"]'); await p.getByText('Normalize').first().evaluate((b) => b.click()); await p.waitForTimeout(500);
    await p.click('#tabs button[data-tab="projects"]'); await p.click('#saveProjectBtn'); await p.waitForTimeout(1500);
    const afterNorm = await p.evaluate(async () => { const A = await import('/src/storage/audioStore.js'); const rep = await A.getStorageReport(); return { assets: rep.assets.count, unref: rep.unreferencedBytes > 0, staging: rep.assets.staging }; });
    ck('F7 REAL APP: editing audio writes a new asset; the replaced one is only unreferenced (reclaimable), nothing is lost', afterNorm.assets === 2 && afterNorm.unref && afterNorm.staging === 0, JSON.stringify(afterNorm));
    await p.click('#storageCleanBtn'); await p.waitForTimeout(1200);
    const cleaned = await p.evaluate(async () => { const A = await import('/src/storage/audioStore.js'); return (await A.getStorageReport()).assets.count; });
    ck('F7 REAL APP: "Free unused space" reclaims the replaced asset', cleaned === 1, `assets=${cleaned} status="${await p.textContent('#storageStatus')}"`);
    ck('F7 REAL APP: storage panel shows usage', /Audio in use/.test(await p.textContent('#storageSummary')), (await p.textContent('#storageSummary')).slice(0, 140));
    // reload, open from the Hub: the track decodes from chunks
    await p.reload(); await p.waitForTimeout(900);
    await p.locator('.project-open').first().click(); await p.waitForTimeout(2000);
    const opened = await p.evaluate(() => ({ takes: document.querySelectorAll('#takesList .take-item').length, meta: (document.querySelector('.take-meta') || {}).textContent }));
    ck('F8 REAL APP: after reload the project opens from chunked storage and the take decodes', opened.takes === 1 && /\d/.test(opened.meta || ''), JSON.stringify(opened));
    await p.click('#tabs button[data-tab="home"]'); await p.waitForTimeout(400);
    await p.locator('.project-menu-btn').first().click();
    const [dl] = await Promise.all([p.waitForEvent('download'), p.getByText('Export (.rtzip)').click()]);
    await dl.saveAs('/tmp/p03_app_export.rtzip'); await p.waitForTimeout(500);
    let un2 = ''; try { un2 = execFileSync('unzip', ['-t', '/tmp/p03_app_export.rtzip']).toString(); } catch (e) { un2 = String(e.stdout || e.message); }
    ck('F8 REAL APP: Hub export of a chunk-stored project is a valid ZIP with its audio', /No errors detected/.test(un2) && /audio\/0\./.test(un2), un2.split('\n').slice(-2).join(' ').trim());
    await p.setInputFiles('#homeImportInput', '/tmp/p03_app_export.rtzip'); await p.waitForTimeout(1500);
    const n = await p.locator('.project-open').count();
    ck('F8 REAL APP: importing that file adds a second project (as a copy, never overwriting)', n === 2, `projects=${n}`);
    ck('F7/F8 no page errors or unhandled rejections in the real app', errs.length === 0 && (await p.evaluate(() => window.__unhandled)).length === 0, errs.join('; '));
    await ctx.close(); }

  // ---- F9: REAL APP startup with an existing (v3, legacy) library: the existing project still opens, migration runs in the background
  { const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['microphone'] });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(HOST);
    await p.evaluate(async () => {
      await new Promise((res, rej) => { const r = indexedDB.open('reeltape-db', 3); r.onupgradeneeded = () => { const db = r.result; db.createObjectStore('projects', { keyPath: 'id' }); db.createObjectStore('versions', { keyPath: 'versionId' }).createIndex('byProject', 'projectId'); db.createObjectStore('projectMeta', { keyPath: 'id' }); }; r.onsuccess = () => { r.result.close(); res(); }; r.onerror = () => rej(r.error); });
      const sr = 44100; const oc = new OfflineAudioContext(1, sr * 2, sr); const b = oc.createBuffer(1, sr * 2, sr); const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = 0.3 * Math.sin(2 * Math.PI * 330 * i / sr);
      const { audioBufferToWavBlob } = await import('/src/export/wav.js'); const wav = await audioBufferToWavBlob(b).arrayBuffer();
      const L = await import('/tests/browser/storageBrowserLib.js');
      const db = await new Promise((res) => { const r = indexedDB.open('reeltape-db', 3); r.onsuccess = () => res(r.result); });
      const legacy = { id: 'old_song', name: 'My Old Song', createdAt: 5, updatedAt: Date.now() - 86400000, bpm: 90, savedBy: 'manual', lyrics: { lines: [{ text: 'old words', time: 1, words: null }], key: '', chordsText: '' }, tracks: [{ meta: { name: 'Vocals' }, audioRef: 'rec_old', mimeType: 'audio/wav' }], audio: [{ id: 'rec_old', mimeType: 'audio/wav', data: wav }], buses: [] };
      await L.rawPut(db, 'projects', legacy); await L.rawPut(db, 'projectMeta', { id: 'old_song', name: 'My Old Song', updatedAt: legacy.updatedAt, createdAt: 5, trackCount: 1 });
      db.close();
    });
    await p.goto(APP); await p.waitForTimeout(900);
    ck('F9 REAL APP: a Phase-2-era library (DB v3, inline audio) still lists in the Hub after the schema upgrade', (await p.locator('.project-open').count()) === 1 && /My Old Song/.test(await p.locator('.project-card').first().innerText()));
    await p.locator('.project-open').first().click(); await p.waitForTimeout(2000);
    const opened = await p.evaluate(() => ({ takes: document.querySelectorAll('#takesList .take-item').length, meta: (document.querySelector('.take-meta') || {}).textContent }));
    ck('F9 REAL APP: the existing project OPENS before migration and its audio decodes (2.0 s)', opened.takes === 1 && /2\.0s/.test(opened.meta || ''), JSON.stringify(opened));
    await p.waitForTimeout(4500);   // startup maintenance runs ~3 s after load
    await p.click('#tabs button[data-tab="projects"]'); await p.waitForTimeout(600);
    const sum = await p.textContent('#storageSummary');
    const rec = await p.evaluate(async () => { const I = await import('/src/storage/idb.js'); const L = await import('/tests/browser/storageBrowserLib.js'); const db = await I.getDb(); const r = await L.rawGet(db, 'projects', 'old_song'); return { sv: r.storageVersion, noAudio: !('audio' in r), assets: r.assetIds }; });
    ck('F9 REAL APP: background migration upgraded the legacy project (no audio in the record, asset id preserved)', rec.sv === 2 && rec.noAudio && rec.assets.join() === 'rec_old', JSON.stringify(rec) + ' | ' + sum.slice(0, 120));
    await p.reload(); await p.waitForTimeout(900); await p.locator('.project-open').first().click(); await p.waitForTimeout(2000);
    const reopened = await p.evaluate(() => ({ takes: document.querySelectorAll('#takesList .take-item').length, meta: (document.querySelector('.take-meta') || {}).textContent }));
    ck('F9 REAL APP: after migration + reload the same project opens and decodes from chunks', reopened.takes === 1 && /2\.0s/.test(reopened.meta || ''), JSON.stringify(reopened));
    ck('F9 no page errors', errs.length === 0, errs.join('; '));
    await ctx.close(); }
}

// ============================================================================== LARGE
async function large() {
  const MiB = 1024 * 1024;
  const cases = [['100 MB single asset', [100]], ['128 MB single asset', [128]], ['160 MB single asset', [160]], ['256 MB single asset', [256]], ['256 MB as 4 x 64 MB assets', [64, 64, 64, 64]]];
  for (const [label, sizes] of cases) {
    const p = await hostPage({ persistent: true }); p.setDefaultTimeout(0);
    const total = sizes.reduce((a, b) => a + b, 0);
    const r = await p.evaluate(`(async () => {
      const mk = ${proj}; const MiB = 1048576; const sizes = ${JSON.stringify(sizes)};
      const out = { totalMB: sizes.reduce((a, b) => a + b, 0) };
      const assets = sizes.map((mb, i) => ({ id: 'big' + i, mb, blob: window.L.synth(mb * MiB + 13, i + 1) }));
      const t0 = performance.now(); await window.S.saveProject(mk('big', assets)); out.saveMs = Math.round(performance.now() - t0);
      const rec = await window.S.loadProjectRecord('big'); out.recBytes = JSON.stringify(rec).length; out.noAudio = !('audio' in rec);
      const metas = await window.A.getAssetMetas(assets.map((a) => a.id)); out.chunks = [...metas.values()].reduce((s, m) => s + m.chunkCount, 0); out.chunkSize = [...metas.values()][0].chunkSize;
      const t1 = performance.now(); const lp = await window.S.loadProject('big'); out.hydrateMs = Math.round(performance.now() - t1);
      const t2 = performance.now(); let eq = true; for (let i = 0; i < assets.length; i++) { const e = await window.L.blobsEqual(await lp.audio[i].readBlob(), assets[i].blob); if (!e.ok) { eq = e.why; break; } } out.readMs = Math.round(performance.now() - t2); out.bytesEqual = eq;
      const v = await window.A.verifyAllAssets(); out.verified = v.checked; out.damaged = v.damaged.length;
      window.L.resetCounters(); const t3 = performance.now(); await window.S.saveProject({ ...mk('big', assets), bpm: 99 }); out.resaveMs = Math.round(performance.now() - t3); out.resavePuts = window.L.counters.chunkPuts;
      await window.S.saveVersionSnapshot(mk('big', assets)); out.versionPuts = window.L.counters.chunkPuts;
      const t4 = performance.now(); const zip = await window.Z.buildProjectZipAsync(await window.S.loadProject('big')); out.exportMs = Math.round(performance.now() - t4); out.zipMB = Math.round(zip.size / MiB);
      const { readZipEntries, verifyEntry } = await import('/src/export/zipReader.js'); const entries = await readZipEntries(zip); let zipOk = true; for (const e of entries.filter((e) => e.name.startsWith('audio/'))) { try { await verifyEntry(zip, e); } catch (err) { zipOk = err.message; } } out.zipEntriesOk = zipOk;
      const back = await window.Z.readProjectZip(zip, { lazy: true }); back.id = 'big_copy'; back.audio = back.audio.map((a) => ({ ...a, id: a.id + '_c' })); back.tracks = back.tracks.map((t) => ({ ...t, audioRef: t.audioRef + '_c' }));
      const t5 = performance.now(); await window.S.saveProject(back); out.importMs = Math.round(performance.now() - t5);
      const lc = await window.S.loadProject('big_copy'); let ceq = true; for (let i = 0; i < assets.length; i++) { const e = await window.L.blobsEqual(await lc.audio[i].readBlob(), assets[i].blob); if (!e.ok) { ceq = e.why; break; } } out.importEqual = ceq;
      const est = await navigator.storage.estimate(); out.usageMB = Math.round(est.usage / MiB);
      await window.S.deleteProject('big_copy'); const del = await window.S.deleteProject('big'); const rep = await window.A.getStorageReport(); out.afterDelete = rep.assets.count; out.freedMB = Math.round(del.gc.deletedBytes / MiB);
      return out; })()`);
    const ok = r.noAudio && r.recBytes < 4000 && r.bytesEqual === true && r.damaged === 0 && r.resavePuts === 0 && r.versionPuts === 0 && r.zipEntriesOk === true && r.importEqual === true && r.afterDelete === 0;
    ck(`L ${label}: save, read back, verify, resave, version, export, import, delete`, ok, `save ${r.saveMs} ms, read+compare ${r.readMs} ms, resave ${r.resaveMs} ms (0 writes), export ${r.exportMs} ms (${r.zipMB} MB), import ${r.importMs} ms, ${r.chunks} chunks @ ${r.chunkSize / MiB} MiB, record ${r.recBytes} B, freed ${r.freedMB} MB, errors=${p.errors.length}`);
    if (!ok) console.log('   detail:', JSON.stringify(r));
    await p.context().close();
  }
  // contrast: what the OLD architecture (all audio inside ONE record) does in this same browser
  { const p = await hostPage({ persistent: true }); p.setDefaultTimeout(0);
    const r = await p.evaluate(async () => {
      const out = {}; const MiB = 1048576;
      const db = await new Promise((res, rej) => { const q = indexedDB.open('old-arch-probe', 1); q.onupgradeneeded = () => q.result.createObjectStore('projects', { keyPath: 'id' }); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      for (const mb of [100, 128, 160, 256]) {
        try {
          await new Promise((res, rej) => { const tx = db.transaction('projects', 'readwrite'); try { tx.objectStore('projects').put({ id: 'old' + mb, audio: [{ id: 'a', data: new ArrayBuffer(mb * MiB) }] }); } catch (e) { rej(e); return; } tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
          out[mb] = 'saved';
        } catch (e) { out[mb] = e.name; }
        await new Promise((res) => { try { const tx = db.transaction('projects', 'readwrite'); tx.objectStore('projects').delete('old' + mb); tx.oncomplete = res; tx.onerror = res; tx.onabort = res; } catch (e) { res(); } });
      }
      return out; });
    ck('L contrast: the OLD single-record layout in this same Chromium', true, `100 MB: ${r[100]}, 128 MB: ${r[128]}, 160 MB: ${r[160]}, 256 MB: ${r[256]}`);
    await p.context().close(); }
}

try { if (MODE === 'large') await large(); else await functional(); }
catch (err) { console.error('HARNESS ERROR:', err); ck('harness completed without crashing', false, String(err.message).split('\n')[0]); }

await browser.close(); srv.kill();
const failed = results.filter((r) => !r.ok);
console.log(`\n[${MODE}] ${results.length - failed.length}/${results.length} checks passed${failed.length ? '; FAILED: ' + failed.map((f) => f.name).join(' | ') : ''}`);
process.exit(failed.length ? 1 : 0);
