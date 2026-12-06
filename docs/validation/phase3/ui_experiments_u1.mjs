import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const ROOT = '/home/claude/work/ReelTape Project', PORT = 5314;
const srv = spawn('node', ['/home/claude/work/audit/devserver.mjs', ROOT, String(PORT)], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 1000));
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required'] });
const R = {};

// ---- U1: chord editor: (a) first-chord placement, (b) persistence, via the real UI ----
{
  const c = await b.newContext({ permissions: ['microphone'], viewport: { width: 1280, height: 900 } }); const p = await c.newPage();
  const errs = []; p.on('pageerror', e => errs.push(String(e.message)));
  p.on('dialog', d => d.accept(d.type() === 'prompt' ? 'Am' : undefined));
  await p.goto(`http://localhost:${PORT}/index.html`); await p.waitForTimeout(800);
  await p.locator('text=Songwriting').first().click(); await p.waitForTimeout(800);
  await p.fill('#lyricsInput', 'Hello world this is line one\nSecond line goes here');
  await p.click('#lyricsShowBtn');
  await p.click('#chordEditorToggleBtn'); await p.waitForSelector('#chordEditorLines .chordline-lyric');
  const hasAttr = await p.locator('#chordEditorLines .chordline-lyric').first().getAttribute('data-line-idx');
  await p.locator('#chordEditorLines .chordline-lyric').first().click({ position: { x: 20, y: 5 } });
  const a = { dataLineIdxOnChordlessLine: hasAttr, badgesAfterClick_unpatched: await p.locator('#chordEditorLines .chordline-chord').count(), pageErrors: [...errs] };
  // (b) work around bug (a) by supplying the missing attribute, then test persistence
  await p.evaluate(() => document.querySelector('#chordEditorLines .chordline-lyric').setAttribute('data-line-idx', '0'));
  await p.locator('#chordEditorLines .chordline-lyric').first().click({ position: { x: 20, y: 5 } });
  const chordsAfterPlacing = await p.locator('#chordEditorLines .chordline-chord').count();
  await p.click('#tabs button[data-tab="projects"]'); await p.click('#saveProjectBtn'); await p.waitForTimeout(600); await p.click('#tabs button[data-tab="lyrics"]');
  const rec = await p.evaluate(() => new Promise(res => { const r = indexedDB.open('reeltape-db'); r.onsuccess = () => { const g = r.result.transaction('projects').objectStore('projects').getAll(); g.onsuccess = () => res(g.result.map(x => ({ lyricsKeys: Object.keys(x.lyrics || {}), chordTextAnywhereInRecord: JSON.stringify(x).includes('"Am"') }))); }; }));
  await p.click('#lyricsEditBtn'); await p.click('#lyricsShowBtn');
  const afterToggle = await p.locator('#chordEditorLines .chordline-chord').count();
  await p.reload(); await p.waitForTimeout(1000);
  await p.locator('.project-open').first().click(); await p.waitForTimeout(1200);
  await p.click('#tabs button[data-tab="lyrics"]'); await p.click('#lyricsShowBtn'); await p.click('#chordEditorToggleBtn'); await p.waitForTimeout(300);
  const afterReload = await p.locator('#chordEditorLines .chordline-chord').count();
  R.U1a_first_chord_placement = a;
  R.U1b_chord_persistence = { chordsAfterPlacing: chordsAfterPlacing, savedRecord: rec, chordsAfterEditThenReadingToggle_sameText: afterToggle, chordsAfterReloadAndReopen: afterReload };
  await c.close();
}

// ---- U2: LyricsDoc: do timestamps survive Edit -> Reading with unchanged text? ----
{
  const c = await b.newContext(); const p = await c.newPage(); await p.goto(`http://localhost:${PORT}/data/app-info.json`);
  R.U2_lyrics_timing_wiped_by_reparse = await p.evaluate(async () => {
    const { LyricsDoc } = await import('/src/lyrics/lyrics.js');
    const d = new LyricsDoc(); d.setFromRawText('line one\nline two'); d.lines[0].time = 4.2; d.ensureWords(0)[0].time = 4.2; d.lines[1].time = 8.0;
    const before = { taggedLines: d.lines.filter(l => l.time !== null).length, wordTagged: d.isWordTagged };
    d.setFromRawText('line one\nline two'); // exactly what lyricsShowBtn does with the textarea value
    return { before, after: { taggedLines: d.lines.filter(l => l.time !== null).length, wordTagged: d.isWordTagged } };
  });
  await c.close();
}

if (false) { // ---- U3: disabling a plugin that a track uses bricks playback + export ----
{
  const c = await b.newContext(); const p = await c.newPage(); await p.goto(`http://localhost:${PORT}/data/app-info.json`);
  R.U3_plugin_deactivate = await p.evaluate(async () => {
    const { initPlugins, pluginManager } = await import('/src/plugins/index.js'); initPlugins();
    const { Mixer } = await import('/src/mixer/mixer.js'); const { Track } = await import('/src/mixer/track.js');
    const ac = new AudioContext(); await ac.resume(); const m = new Mixer(ac);
    const buf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate); buf.getChannelData(0).fill(0.1);
    const t = new Track({ name: 'v', buffer: buf }); t.inserts = [{ type: 'ringModulatorPlugin', params: {}, bypassed: false }]; m.addTrack(t);
    await new Promise(r => setTimeout(r, 300));
    const out = { statusBefore: pluginManager.get('ringModulatorPlugin').status };
    try { await m.playFrom(0); out.playWhileActive = 'ok'; m.stop(); } catch (e) { out.playWhileActive = 'REJECTED ' + e.message; }
    pluginManager.deactivate('ringModulatorPlugin');
    try { await m.playFrom(0); out.playAfterDisable = 'ok'; } catch (e) { out.playAfterDisable = 'REJECTED: ' + e.message; }
    try { await m.renderMixdown(); out.exportAfterDisable = 'ok'; } catch (e) { out.exportAfterDisable = 'REJECTED: ' + e.message; }
    return out;
  });
  await c.close();
}

// ---- U4: DEFLATE zip import (a normal zip made by OS tools / re-zipped by user) ----
{
  const c = await b.newContext(); const p = await c.newPage(); await p.goto(`http://localhost:${PORT}/data/app-info.json`);
  const b64 = fs.readFileSync('/tmp/deflate.zip').toString('base64');
  R.U4_deflate_zip_import = await p.evaluate(async (b64) => {
    const { readProjectZip } = await import('/src/export/projectZip.js');
    const u = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
    try { const r = await readProjectZip(new Blob([u])); return { accepted: true, name: r.name }; } catch (e) { return { accepted: false, errorName: e.name, errorMessage: e.message }; }
  }, b64);
  await c.close();
}

} if (false) { // ---- U5: how big can one saved project be? (all audio is stored inside ONE IndexedDB record) ----
{
  const c = await b.newContext(); const p = await c.newPage(); await p.goto(`http://localhost:${PORT}/data/app-info.json`);
  R.U5_storage = await p.evaluate(async () => {
    const store = await import('/src/storage/projectStore.js');
    const MB = 1024 * 1024; const est = await navigator.storage.estimate();
    const out = { quotaMB: Math.round(est.quota / MB), persistedByDefault: await navigator.storage.persisted(), attempts: [] };
    const mk = (mb, asBlob) => ({ id: 'bench', name: 'bench', createdAt: 1, updatedAt: Date.now(), tracks: [{ meta: { name: 't' }, audioRef: 'a0', mimeType: 'audio/wav' }], audio: [{ id: 'a0', mimeType: 'audio/wav', data: asBlob ? new Blob([new ArrayBuffer(mb * MB)]) : new ArrayBuffer(mb * MB) }] });
    for (const [mb, asBlob] of [[16, false], [64, false], [100, false], [128, false], [160, false], [256, false], [256, true]]) {
      const t0 = performance.now();
      try { await store.saveProject(mk(mb, asBlob)); out.attempts.push({ mb, asBlob, ok: true, ms: Math.round(performance.now() - t0) }); }
      catch (e) { out.attempts.push({ mb, asBlob, ok: false, error: e.name + ': ' + String(e.message).slice(0, 110) }); }
    }
    return out;
  });
  await c.close();
}
} console.log(JSON.stringify(R, null, 1));
await b.close(); srv.kill();
