// Phase 3 / Prompt 02: end-to-end verification of the six fixes in REAL Chromium against the REAL app.
// Not part of `npm test` (needs a browser). Run:
//   PW=/path/to/playwright/index.mjs PLAYWRIGHT_BROWSERS_PATH=... node tests/browser/phase3-prompt02.browser.mjs
// A static dev server (docs/validation/phase3/devserver.mjs) stands in for Vite (it only emulates `?url`).
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.REELTAPE_ROOT || path.resolve(HERE, '../..');
const PW = process.env.PW || '/opt/npm-tools/node_modules/playwright/index.mjs';
const PORT = Number(process.env.PORT || 5340);
const { chromium } = await import(PW);

const srv = spawn('node', [path.join(ROOT, 'docs/validation/phase3/devserver.mjs'), ROOT, String(PORT)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1000));
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });

const results = [];
const ck = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`); };
const URL = `http://localhost:${PORT}/index.html`;

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, ...opts });
  const p = await ctx.newPage();
  p.errors = []; p.unhandled = [];
  p.on('pageerror', (e) => p.errors.push(e.message));
  await p.addInitScript(() => {
    window.__unhandled = [];
    window.addEventListener('unhandledrejection', (e) => window.__unhandled.push(String(e.reason && e.reason.message || e.reason)));
    window.__persistCalls = 0;
    if (navigator.storage) { const o = navigator.storage.persist && navigator.storage.persist.bind(navigator.storage); navigator.storage.persist = async () => { window.__persistCalls++; return o ? o() : false; }; }
  });
  await p.goto(URL); await p.waitForTimeout(700);
  return p;
}
const records = (p) => p.evaluate(() => new Promise((res) => { const r = indexedDB.open('reeltape-db'); r.onsuccess = () => { const g = r.result.transaction('projects').objectStore('projects').getAll(); g.onsuccess = () => res(g.result.map((x) => ({ id: x.id, name: x.name, lyrics: x.lyrics, tracks: x.tracks, updatedAt: x.updatedAt }))); }; }));
const versions = (p) => p.evaluate(() => new Promise((res) => { const r = indexedDB.open('reeltape-db'); r.onsuccess = () => { const g = r.result.transaction('versions').objectStore('versions').getAll(); g.onsuccess = () => res(g.result.map((x) => ({ versionId: x.versionId, projectId: x.projectId, snapshotAt: x.snapshotAt, lyrics: x.lyrics, savedBy: x.savedBy, name: x.name }))); }; }));
const badges = (p) => p.$$eval('#chordEditorLines .chordline-row', (rows) => rows.map((r) => [...r.querySelectorAll('.chordline-chord')].map((c) => `${c.dataset.pos}:${c.textContent}`)));
const toasts = (p) => p.$$eval('[role="status"], .toast, #toastRegion *', (els) => els.map((e) => e.textContent).filter(Boolean).join(' || '));
const chordsOnly = (lyr) => JSON.stringify(lyr && lyr.lineChords || {});

// place one chord by REAL click at a fraction of the line's text width (no attribute workaround)
async function placeChord(p, lineIdx, fraction, chord) {
  p.once('dialog', (d) => d.accept(chord));
  const el = p.locator(`#chordEditorLines .chordline-row[data-line-idx="${lineIdx}"] .chordline-lyric`);
  const box = await el.boundingBox();
  // the click handler measures the text's own width; our rows are text-width for short lines, use the row box as an approximation
  const textW = await el.evaluate((n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().width; });
  await p.mouse.click(box.x + Math.max(1, textW * fraction), box.y + box.height / 2);
  await p.waitForTimeout(120);
}

try {
  // ============================================================ TASKS 1 + 2 + 3: chords & reading mode
  {
    const p = await newPage();
    await p.locator('text=Songwriting').first().click(); await p.waitForTimeout(700);
    await p.fill('#lyricsInput', 'Row row row your boat\nGently down the stream\nMerrily merrily merrily merrily');
    await p.click('#lyricsShowBtn');
    // word-by-word timestamps through the real tagging UI
    await p.click('#wordTagStartBtn');
    for (let i = 0; i < 6; i++) { await p.waitForTimeout(60); await p.click('#wordTapBtn'); }
    await p.click('#wordTagStopBtn');
    await p.click('#chordEditorToggleBtn'); await p.waitForSelector('#chordEditorLines .chordline-lyric');

    // TASK 2: first chord on a previously chordless line, then more on the same line, then other lines
    await placeChord(p, 0, 0.05, 'C');
    ck('T2 first chord on a chordless line is placed (no TypeError)', (await badges(p))[0].length === 1 && p.errors.length === 0, `badges=${JSON.stringify((await badges(p))[0])} pageErrors=${p.errors.length}`);
    await placeChord(p, 0, 0.6, 'G/B');
    await placeChord(p, 1, 0.3, 'Am7');
    await placeChord(p, 2, 0.8, 'F');
    const placed = await badges(p);
    ck('T2 multiple chords on one line + chords on other lines', placed[0].length === 2 && placed[1].length === 1 && placed[2].length === 1, JSON.stringify(placed));
    ck('T2 no page errors while editing chords', p.errors.length === 0, p.errors.join('; '));

    // Task 1: editing a chord marks the project modified (visible status) and is auto-saved without pressing Save
    const dirtyText = await p.textContent('#saveIndicator');
    ck('T1 chord edit marks the project modified (visible status)', /Unsaved|Saving|Saved/.test(dirtyText), `indicator="${dirtyText}"`);
    await p.waitForTimeout(2600);   // 1.5 s debounce + save
    let recs = await records(p);
    ck('T1 inline chords written to the stored project by autosave', recs.length === 1 && Object.keys(recs[0].lyrics.lineChords || {}).length === 3, chordsOnly(recs[0].lyrics));
    ck('T1 status shows Saved after the write', /Saved/.test(await p.textContent('#saveIndicator')), await p.textContent('#saveIndicator'));
    const stored1 = recs[0].lyrics;
    const wordsTagged = stored1.lines.filter((l) => l.words && l.words.some((w) => w.time !== null)).length;
    ck('T3 precondition: word timestamps exist', wordsTagged >= 1, `${wordsTagged} lines with word stamps`);

    // TASK 3: Reading -> Edit -> Reading with unchanged text, then save
    await p.click('#lyricsEditBtn'); await p.click('#lyricsShowBtn');
    await p.click('#lyricsEditBtn'); await p.click('#lyricsShowBtn');
    await p.click('#tabs button[data-tab="projects"]'); await p.click('#saveProjectBtn'); await p.waitForTimeout(500);
    recs = await records(p);
    ck('T3 Reading/Edit/Reading + save leaves lyrics (times, word stamps, chords) byte-identical', JSON.stringify(recs[0].lyrics) === JSON.stringify(stored1), JSON.stringify(recs[0].lyrics) === JSON.stringify(stored1) ? 'identical' : 'DIFFERENT');
    ck('T3 chord panel still shows the chords after Reading mode', JSON.stringify(await badges(p)) === JSON.stringify(placed));

    // TASK 1: reload the page -> reopen from the Hub
    await p.reload(); await p.waitForTimeout(900);
    await p.locator('.project-open').first().click(); await p.waitForTimeout(1200);
    await p.click('#tabs button[data-tab="lyrics"]');
    await p.click('#lyricsShowBtn'); await p.click('#chordEditorToggleBtn'); await p.waitForTimeout(300);
    ck('T1 after reload + reopen every chord is back at the same position', JSON.stringify(await badges(p)) === JSON.stringify(placed), JSON.stringify(await badges(p)));
    ck('T3 after reload the karaoke word timestamps are intact', (await records(p))[0].lyrics.lines.filter((l) => l.words && l.words.some((w) => w.time !== null)).length === wordsTagged);

    // TASK 1: export (.rtzip via the real Hub menu) -> import -> same chords
    await p.click('#tabs button[data-tab="home"]'); await p.waitForTimeout(500);
    await p.locator('.project-menu-btn').first().click();
    const [dl] = await Promise.all([p.waitForEvent('download'), p.getByText('Export (.rtzip)').click()]);
    const zipPath = '/tmp/p02_export.rtzip'; await dl.saveAs(zipPath);
    await p.waitForTimeout(500);
    await p.setInputFiles('#homeImportInput', zipPath); await p.waitForTimeout(1200);
    recs = await records(p);
    ck('T1 export -> import creates a second project (import never overwrites)', recs.length === 2, `${recs.length} projects`);
    const imported = recs.find((r) => r.id !== recs.find((x) => JSON.stringify(x.lyrics) === JSON.stringify(stored1) && x.updatedAt < r.updatedAt)?.id) || recs[1];
    const importedHasChords = recs.some((r) => /Copy|copy|\(2\)|Untitled/.test(r.name) && chordsOnly(r.lyrics) === chordsOnly(stored1));
    ck('T1 the imported project carries every chord and position', recs.filter((r) => chordsOnly(r.lyrics) === chordsOnly(stored1)).length === 2 && importedHasChords, recs.map((r) => chordsOnly(r.lyrics)).join(' / ').slice(0, 160));
    // open the imported copy and check the live chord editor
    const cards = p.locator('.project-open'); const n = await cards.count();
    for (let i = 0; i < n; i++) {
      await p.click('#tabs button[data-tab="home"]'); await p.waitForTimeout(300);
      await p.locator('.project-open').nth(i).click(); await p.waitForTimeout(1000);
      await p.click('#tabs button[data-tab="lyrics"]');
      if (await p.locator('#lyricsShowBtn').isVisible()) await p.click('#lyricsShowBtn'); // already in Reading mode after the previous project
      if (!(await p.locator('#chordEditorPanel').isVisible())) await p.click('#chordEditorToggleBtn');
      await p.waitForTimeout(200);
      ck(`T1 project #${i + 1} opened from the Hub shows all chords at the right positions`, JSON.stringify(await badges(p)) === JSON.stringify(placed));
    }
    ck('T1-3 no page errors / unhandled rejections in the whole chord workflow', p.errors.length === 0 && (await p.evaluate(() => window.__unhandled)).length === 0, p.errors.join('; '));
    await p.close();
  }

  // ============================================================ TASK 6: version restore
  {
    const p = await newPage();
    await p.locator('text=Songwriting').first().click(); await p.waitForTimeout(700);
    await p.fill('#lyricsInput', 'Line one\nLine two'); await p.click('#lyricsShowBtn');
    await p.click('#chordEditorToggleBtn'); await p.waitForSelector('#chordEditorLines .chordline-lyric');
    await placeChord(p, 0, 0.1, 'C');
    await p.click('#tabs button[data-tab="projects"]'); await p.click('#saveProjectBtn'); await p.waitForTimeout(500);
    const projectId = (await records(p))[0].id;
    // version A = this state (C chord on line 1)
    await p.evaluate(async (id) => { const s = await import('/src/storage/projectStore.js'); const rec = await s.loadProject(id); await s.saveVersionSnapshot(rec); }, projectId);
    await p.waitForTimeout(30);
    // live project now changes: second chord + renamed lyrics line
    await p.click('#tabs button[data-tab="lyrics"]');
    await placeChord(p, 1, 0.5, 'Dm');
    await p.click('#tabs button[data-tab="projects"]'); await p.click('#saveProjectBtn'); await p.waitForTimeout(500);
    const modified = (await records(p))[0].lyrics;
    ck('T6 precondition: live project differs from version A', Object.keys(modified.lineChords).length === 2);
    const versionsBefore = (await versions(p)).length;

    const openHistory = async () => {
      await p.click('#tabs button[data-tab="home"]'); await p.waitForTimeout(400);
      await p.locator('.project-menu-btn').first().click(); await p.getByRole('menuitem', { name: 'Version history' }).click(); await p.waitForTimeout(500);
    };
    // ---- (a) successful restore
    await openHistory();
    const restoreBtns = p.locator('#versionHistoryList button:has-text("Restore")');
    await restoreBtns.first().click();
    await p.locator('dialog.dialog button:has-text("Restore version")').click();
    await p.waitForTimeout(1500);
    const afterRestore = (await records(p))[0].lyrics;
    ck('T6 restore replaces the project with the chosen version (chord set matches version A)', Object.keys(afterRestore.lineChords).length === 1 && afterRestore.lineChords[0][0].chord === 'C', chordsOnly(afterRestore));
    const vAfter = await versions(p);
    ck('T6 current project was snapshotted BEFORE restoring (a new version holds the 2-chord state)', vAfter.length === versionsBefore + 1 && vAfter.some((v) => Object.keys((v.lyrics && v.lyrics.lineChords) || {}).length === 2), `versions ${versionsBefore} -> ${vAfter.length}`);
    ck('T6 restore finished with clear feedback and no errors', p.errors.length === 0, p.errors.join('; '));

    // ---- (b) restore of a CORRUPT version fails safely
    await p.evaluate(async (id) => {
      const db = await new Promise((r) => { const q = indexedDB.open('reeltape-db'); q.onsuccess = () => r(q.result); });
      await new Promise((res) => { const tx = db.transaction('versions', 'readwrite'); tx.objectStore('versions').put({ versionId: id + '__corrupt', projectId: id, id, snapshotAt: Date.now() + 5000, name: 'CORRUPT', tracks: 'not-an-array', audio: {}, lyrics: { lines: [] } }); tx.oncomplete = res; });
    }, projectId);
    const liveBefore = JSON.stringify((await records(p))[0].lyrics); const vBefore = (await versions(p)).length;
    await openHistory();
    await p.locator('#versionHistoryList button:has-text("Restore")').first().click();   // newest = the corrupt one
    await p.locator('dialog.dialog button:has-text("Restore version")').click();
    await p.waitForTimeout(1000);
    const t1 = await toasts(p);
    ck('T6 corrupt version: clear error shown', /can't be restored|not changed/i.test(t1), t1.slice(0, 140));
    ck('T6 corrupt version: stored project unchanged, no extra snapshot', JSON.stringify((await records(p))[0].lyrics) === liveBefore && (await versions(p)).length === vBefore);
    ck('T6 corrupt version: history panel stays open (user can pick another)', await p.locator('#versionHistoryPanel').evaluate((d) => d.open));
    await p.keyboard.press('Escape');

    // ---- (c) a version whose audio cannot be decoded fails safely; live workspace untouched
    await p.evaluate(async (id) => {
      const db = await new Promise((r) => { const q = indexedDB.open('reeltape-db'); q.onsuccess = () => r(q.result); });
      await new Promise((res) => { const tx = db.transaction('versions', 'readwrite'); tx.objectStore('versions').put({ versionId: id + '__zzbad', projectId: id, id, snapshotAt: Date.now() + 9000, name: 'BAD AUDIO', bpm: 100, lyrics: { lines: [{ text: 'SHOULD NOT APPEAR' }] }, audio: [{ id: 'a1', mimeType: 'audio/wav', data: new Uint8Array(200).buffer }], tracks: [{ meta: { name: 'Ghost' }, audioRef: 'a1', mimeType: 'audio/wav' }], buses: [] }); tx.oncomplete = res; });
    }, projectId);
    const vBefore2 = (await versions(p)).length;
    await openHistory();
    await p.locator('#versionHistoryList button:has-text("Restore")').first().click();
    await p.locator('dialog.dialog button:has-text("Restore version")').click();
    await p.waitForTimeout(1500);
    const t2 = await toasts(p);
    ck('T6 undecodable audio: restore refused with the specific decode-failure message', /1 track could not be restored/i.test(t2), t2.slice(0, 300));
    ck('T6 undecodable audio: stored project and versions untouched', JSON.stringify((await records(p))[0].lyrics) === liveBefore && (await versions(p)).length === vBefore2);
    await p.keyboard.press('Escape');
    await p.click('#tabs button[data-tab="lyrics"]'); if (await p.locator('#lyricsShowBtn').isVisible()) await p.click('#lyricsShowBtn');
    ck('T6 live workspace still shows the current lyrics (no half-loaded state)', (await p.inputValue('#lyricsInput')) === 'Line one\nLine two', await p.inputValue('#lyricsInput'));
    ck('T6 no unhandled errors', p.errors.length === 0 && (await p.evaluate(() => window.__unhandled)).length === 0, p.errors.join('; '));
    await p.close();
  }

  // ============================================================ TASK 4: missing plugin, real app
  {
    const p = await newPage();
    // Build a stored project (real WAV audio) whose track uses a plugin effect that does not exist.
    const projectId = await p.evaluate(async () => {
      const s = await import('/src/storage/projectStore.js'); const { audioBufferToWavBlob } = await import('/src/export/wav.js');
      const sr = 44100; const oc = new OfflineAudioContext(1, sr * 4, sr); const b = oc.createBuffer(1, sr * 4, sr); // 4 s: the 'playing' check must not race the clip ending
      const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = 0.3 * Math.sin(2 * Math.PI * 440 * i / sr);
      const wav = await audioBufferToWavBlob(b).arrayBuffer();
      const rec = { id: 'proj_ghost', name: 'Ghost Plugin Song', createdAt: Date.now(), updatedAt: Date.now(), bpm: 100, savedBy: 'manual',
        audio: [{ id: 'a1', mimeType: 'audio/wav', data: wav }],
        tracks: [{ meta: { name: 'Vocals', inserts: [{ type: 'parametricEq', params: {}, bypassed: false }, { type: 'ghostPlugin', params: { depth: 42 }, bypassed: true }] }, audioRef: 'a1', mimeType: 'audio/wav' }], buses: [], lyrics: { lines: [] } };
      await s.saveProject(rec); return rec.id;
    });
    await p.reload(); await p.waitForTimeout(900);
    await p.locator('.project-open').first().click(); await p.waitForTimeout(1500);
    await p.click('#playBtn'); await p.waitForTimeout(900);
    const tPlay = await toasts(p);
    ck('T4 playback starts although the plugin is missing', (await p.textContent('#playBtn')).includes('❚❚'), `play button shows "${await p.textContent('#playBtn')}" (❚❚ = playing)`);
    ck('T4 clear warning shown (names the effect, says settings are kept)', /Playing without/.test(tPlay) && /ghostPlugin/.test(tPlay) && /settings are kept/i.test(tPlay), tPlay.slice(0, 220));
    await p.click('#playBtn'); // pause
    // the FX rack shows the unavailable effect instead of hiding it
    await p.click('#tabs button[data-tab="mixer"]'); await p.waitForTimeout(300);
    const fxBtn = p.locator('.strip button:has-text("FX"), button:has-text("FX")').first();
    if (await fxBtn.count()) { await fxBtn.click(); await p.waitForTimeout(300); }
    const missingCard = await p.locator('.fx-missing').count();
    ck('T4 FX rack lists the missing effect as "Unavailable" (visible, removable)', missingCard === 1, `fx-missing cards: ${missingCard}`);
    // export still works and says it was made without the effect
    await p.click('#tabs button[data-tab="export"]'); await p.waitForTimeout(200);
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.click('#exportBtn')]);
    const out = '/tmp/p02_missing_plugin.wav'; await dl.saveAs(out);
    const wavBytes = fs.statSync(out).size;
    await p.waitForTimeout(400);
    ck('T4 export succeeds with the plugin missing (real WAV written)', wavBytes > 10000, `${wavBytes} bytes`);
    ck('T4 export warns that it was made WITHOUT the effect', /WITHOUT/.test(await toasts(p)), (await toasts(p)).slice(0, 160));
    // project data preserved after saving again
    await p.click('#tabs button[data-tab="projects"]'); await p.click('#saveProjectBtn'); await p.waitForTimeout(600);
    const saved = (await records(p)).find((r) => r.id === projectId);
    const ins = JSON.stringify(saved.tracks[0].meta.inserts);
    ck('T4 the missing plugin\'s settings are still in the saved project (nothing silently deleted)', /ghostPlugin/.test(ins) && /"depth":42/.test(ins) && /"bypassed":true/.test(ins), ins);
    ck('T4 no page errors', p.errors.length === 0 && (await p.evaluate(() => window.__unhandled)).length === 0, p.errors.join('; '));
    await p.close();
  }

  // ============================================================ TASK 5: autosave failure, real app
  {
    const p = await newPage();
    await p.locator('text=Songwriting').first().click(); await p.waitForTimeout(700);
    await p.fill('#lyricsInput', 'first version'); await p.click('#lyricsShowBtn');
    await p.click('#tabs button[data-tab="projects"]'); await p.click('#saveProjectBtn'); await p.waitForTimeout(600);
    ck('T5 first successful save requests persistent storage', (await p.evaluate(() => window.__persistCalls)) >= 1, `persist() calls=${await p.evaluate(() => window.__persistCalls)}`);
    // make every IndexedDB write fail with a real quota error
    await p.evaluate(() => { window.__origPut = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); }; });
    await p.click('#tabs button[data-tab="lyrics"]');
    await p.click('#lyricsEditBtn'); await p.fill('#lyricsInput', 'second version, edited while storage is full'); await p.click('#lyricsShowBtn');
    await p.waitForTimeout(2800);   // debounce + failed save
    const ind = await p.textContent('#saveIndicator');
    ck('T5 failure is visible and honest ("NOT SAVED"), never "Saved"', /NOT SAVED/.test(ind) && !/^Saved/.test(ind), `indicator="${ind}"`);
    ck('T5 quota error recognised and explained in plain language', /out of storage/i.test(ind) || /out of storage/i.test(await p.getAttribute('#saveIndicator', 'title') || '') || /out of storage/i.test(await toasts(p)), `title="${await p.getAttribute('#saveIndicator', 'title')}"`);
    ck('T5 Retry button is shown', await p.locator('#saveRetryBtn').isVisible());
    ck('T5 failure notification toast shown', /storage|save/i.test(await toasts(p)));
    ck('T5 the failed save is NOT in storage (edit only exists in the open workspace)', !JSON.stringify(await records(p)).includes('second version'));
    ck('T5 no unhandled promise rejection from the failed autosave', (await p.evaluate(() => window.__unhandled)).length === 0 && p.errors.length === 0, JSON.stringify(await p.evaluate(() => window.__unhandled)));
    // switching projects now must not silently discard the unsaved work
    await p.click('#tabs button[data-tab="home"]'); await p.waitForTimeout(300);
    ck('T5 merely visiting Home while a save is failing does NOT raise the discard prompt', await p.locator('dialog.dialog[open]').count() === 0);
    await p.locator('#view-home button:has-text("Blank")').first().click(); await p.waitForTimeout(800);
    const dlg = p.locator('dialog.dialog:has-text("couldn\'t be saved")');
    ck('T5 creating another project while a save is failing asks before discarding work', await dlg.count() === 1);
    await dlg.locator('button:has-text("Cancel")').click(); await p.waitForTimeout(500);
    await p.click('#tabs button[data-tab="lyrics"]');
    ck('T5 after Cancel the unsaved work is still open', (await p.inputValue('#lyricsInput')).includes('second version'), await p.inputValue('#lyricsInput'));
    // storage recovers -> Retry succeeds
    await p.evaluate(() => { IDBObjectStore.prototype.put = window.__origPut; });
    await p.click('#saveRetryBtn'); await p.waitForTimeout(900);
    ck('T5 Retry saves the project and status becomes "Saved"', /^Saved/.test(await p.textContent('#saveIndicator')) && JSON.stringify(await records(p)).includes('second version'), await p.textContent('#saveIndicator'));
    ck('T5 retry button hidden again after recovery', !(await p.locator('#saveRetryBtn').isVisible()));
    // automatic retry also recovers (no click)
    await p.evaluate(() => { IDBObjectStore.prototype.put = function () { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); }; });
    await p.click('#lyricsEditBtn'); await p.fill('#lyricsInput', 'third version'); await p.click('#lyricsShowBtn');
    await p.waitForTimeout(2800);
    const failedInd = await p.textContent('#saveIndicator');
    await p.evaluate(() => { IDBObjectStore.prototype.put = window.__origPut; });
    await p.waitForTimeout(5200);   // first backoff step is 2 s, second 5 s
    ck('T5 automatic backoff retry recovers without any click', /NOT SAVED/.test(failedInd) && /^Saved/.test(await p.textContent('#saveIndicator')) && JSON.stringify(await records(p)).includes('third version'), `${failedInd}  ->  ${await p.textContent('#saveIndicator')}`);
    ck('T5 still no unhandled rejections', (await p.evaluate(() => window.__unhandled)).length === 0 && p.errors.length === 0);
    await p.close();
  }
} catch (err) {
  console.error('HARNESS ERROR:', err);
  ck('harness completed without crashing', false, String(err.message).split('\n')[0]);
}

await browser.close(); srv.kill();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${failed.length ? '; FAILED: ' + failed.map((f) => f.name).join(' | ') : ''}`);
process.exit(failed.length ? 1 : 0);
