import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
const ROOT = '/home/claude/work/ReelTape Project', PORT = 5315;
const srv = spawn('node', ['/home/claude/work/audit/devserver.mjs', ROOT, String(PORT)], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 1000));
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'] });
const out = [];
const ck = (n, ok, d='') => { out.push((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' | ' + d : '')); };
// Scenario 1
{ const c = await b.newContext(); const p = await c.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.addInitScript(() => { window.__gumCalls = 0; const md = navigator.mediaDevices; if (md) { const o = md.getUserMedia.bind(md); md.getUserMedia = (...a) => { window.__gumCalls++; return o(...a); }; } });
  await p.goto(`http://localhost:${PORT}/`); await p.getByRole('button', { name: /midi/i }).first().click();
  const vis = await p.locator('#pianoRollCanvas').isVisible(); const g = await p.evaluate(() => window.__gumCalls);
  ck('S1 opening app + MIDI tab does not request microphone', vis && g === 0 && errs.length === 0, `canvasVisible=${vis} gumCalls=${g} pageErrors=${errs.length}`); await c.close(); }
// Scenario 2
{ const c = await b.newContext(); const p = await c.newPage();
  await p.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { const e = new Error('denied'); e.name = 'NotAllowedError'; throw e; }; });
  await p.goto(`http://localhost:${PORT}/`); await p.locator('#recordBtn').click(); await p.waitForTimeout(500);
  const note = await p.locator('#permNote').innerText(); await p.getByRole('button', { name: /midi/i }).first().click();
  const vis = await p.locator('#pianoRollCanvas').isVisible();
  ck('S2 mic denied: Record explains, MIDI still works', /blocked/i.test(note) && vis, `permNote="${note.slice(0,70)}" midiVisible=${vis}`); await c.close(); }
// Scenario 3
{ const c = await b.newContext(); const p = await c.newPage(); await p.goto(`http://localhost:${PORT}/`); await p.getByRole('button', { name: /midi/i }).first().click();
  const inj = await p.evaluate(() => !!document.getElementById('midiClipSelect').querySelector('img'));
  ck('S3 markup in MIDI clip name shown as text', inj === false); await c.close(); }
console.log(out.join('\n')); await b.close(); srv.kill();
