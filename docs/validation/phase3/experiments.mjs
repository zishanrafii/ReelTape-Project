import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const ROOT = '/home/claude/work/ReelTape Project', PORT = 5312;
const srv = spawn('node', ['/home/claude/work/audit/devserver.mjs', ROOT, String(PORT)], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 1000));
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ permissions: ['microphone'] });
const p = await ctx.newPage();
await p.goto(`http://localhost:${PORT}/data/app-info.json`);
const R = {};
async function T(name, fn, arg) {
  try { R[name] = await p.evaluate(fn, arg); } catch (e) { R[name] = { HARNESS_ERROR: String(e.message).split('\n')[0] }; }
}

// shared helpers injected into the page
await p.evaluate(() => {
  window.rms = (a, s = 0, e = a.length) => { let x = 0; for (let i = s; i < e; i++) x += a[i] * a[i]; return Math.sqrt(x / Math.max(1, e - s)); };
  window.mkBuf = (c, ctxx, sec, fn, ch = 1) => { const b = ctxx.createBuffer(ch, Math.floor(sec * ctxx.sampleRate), ctxx.sampleRate); for (let k = 0; k < ch; k++) { const d = b.getChannelData(k); for (let i = 0; i < d.length; i++) d[i] = fn(i / ctxx.sampleRate, k); } return b; };
  window.capture = (c, node, sec) => new Promise(res => { const sp = c.createScriptProcessor(4096, 2, 2); const L = []; node.connect(sp); sp.connect(c.destination); sp.onaudioprocess = e => L.push(new Float32Array(e.inputBuffer.getChannelData(0))); setTimeout(() => { sp.disconnect(); const n = L.reduce((a, x) => a + x.length, 0); const o = new Float32Array(n); let k = 0; for (const x of L) { o.set(x, k); k += x.length; } res(o); }, sec * 1000); });
});

// E1: noise gate, stereo vs mono. L loud (0.5), R quiet (0.002 = -54 dBFS, below the -50 dB threshold -> must be gated)
await T('E1_noiseGate_stereo_contamination', async () => {
  const { createEffect } = await import('/src/effects/index.js');
  const SR = 48000, SEC = 3;
  async function run(channels) {
    const oc = new OfflineAudioContext(2, SR * SEC, SR);
    const buf = oc.createBuffer(channels, SR * SEC, SR);
    if (channels === 2) {
      const L = buf.getChannelData(0), Rr = buf.getChannelData(1);
      for (let i = 0; i < L.length; i++) { L[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / SR); Rr[i] = 0.002 * Math.sin(2 * Math.PI * 1000 * i / SR); }
    } else {
      const Rr = buf.getChannelData(0);
      for (let i = 0; i < Rr.length; i++) Rr[i] = 0.002 * Math.sin(2 * Math.PI * 1000 * i / SR);
    }
    const fx = await createEffect(oc, 'noiseGate'); fx.setParams({ thresholdDb: -50, attack: 5, release: 150, range: 1 });
    const src = oc.createBufferSource(); src.buffer = buf; src.connect(fx.input); fx.output.connect(oc.destination); src.start();
    const out = await oc.startRendering();
    const rightIdx = channels === 2 ? 1 : 0;
    // output of a mono input is up-mixed to both channels; use channel 0 for mono
    const o = out.getChannelData(channels === 2 ? 1 : 0);
    const inR = 0.002 / Math.SQRT2;
    return { quietChannelOutRms: rms(o, SR, SR * SEC), quietChannelInRms: inR, gainApplied: rms(o, SR, SR * SEC) / inR };
  }
  return { stereo_quiet_R_with_loud_L: await run(2), mono_quiet_signal_alone: await run(1) };
});

// E2: fades: live playback vs offline mixdown, DC 0.5, fadeIn 1s
await T('E2_fade_live_vs_export', async () => {
  const { Mixer } = await import('/src/mixer/mixer.js'); const { Track } = await import('/src/mixer/track.js');
  const c = new AudioContext(); await c.resume();
  const m = new Mixer(c);
  const tr = new Track({ name: 'dc', buffer: mkBuf(1, c, 3, () => 0.5) }); tr.fadeIn = 1.0; m.addTrack(tr);
  const capP = capture(c, m.master, 1.6);
  await m.playFrom(0);
  const live = await capP; m.stop();
  const sr = c.sampleRate;
  const startIdx = Math.floor(0.05 * sr), endIdx = Math.floor(0.30 * sr);
  const off = await m.renderMixdown();
  const o = off.getChannelData(0);
  const liveFirst = rms(live, startIdx + Math.floor(0.2 * sr), endIdx + Math.floor(0.2 * sr)); // skip capture warm-up
  const liveLater = rms(live, Math.floor(1.3 * sr), Math.floor(1.5 * sr));
  return { live_rms_first250ms_of_fadeIn: liveFirst, live_rms_after_fade: liveLater, export_rms_first250ms_of_fadeIn: rms(o, startIdx, endIdx), export_rms_after_fade: rms(o, Math.floor(1.3 * sr), Math.floor(1.5 * sr)) };
});

// E3: concurrent playFrom() race
await T('E3_playFrom_race', async () => {
  const { Mixer } = await import('/src/mixer/mixer.js'); const { Track } = await import('/src/mixer/track.js');
  const c = new AudioContext(); await c.resume(); const m = new Mixer(c);
  const tr = new Track({ name: 'x', buffer: mkBuf(1, c, 2, (t) => 0.2 * Math.sin(2 * Math.PI * 220 * t)) });
  tr.inserts = [{ type: 'noiseGate', params: {}, bypassed: false }]; m.addTrack(tr);
  const p1 = m.playFrom(0), p2 = m.playFrom(0); await Promise.all([p1, p2]);
  const n2 = m._activeSources.length; m.stop();
  return { track_count: 1, active_sources_after_two_overlapping_playFrom: n2, expected: 1 };
});

// E4: LFO oscillator lifecycle across 10 play/stop cycles
await T('E4_lfo_leak', async () => {
  const { Mixer } = await import('/src/mixer/mixer.js'); const { Track } = await import('/src/mixer/track.js');
  let created = 0, stopped = 0;
  const oc = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function (...a) { created++; return oc.apply(this, a); };
  const os = AudioScheduledSourceNode.prototype.stop; AudioScheduledSourceNode.prototype.stop = function (...a) { if (this instanceof OscillatorNode) stopped++; return os.apply(this, a); };
  const c = new AudioContext(); await c.resume(); const m = new Mixer(c);
  const tr = new Track({ name: 'x', buffer: mkBuf(1, c, 2, (t) => 0.2 * Math.sin(2 * Math.PI * 220 * t)) });
  tr.inserts = ['chorus', 'flanger', 'phaser', 'tremolo'].map(type => ({ type, params: {}, bypassed: false })); m.addTrack(tr);
  const cycles = 10;
  for (let i = 0; i < cycles; i++) { await m.playFrom(0); m.stop(); }
  AudioContext.prototype.createOscillator = oc; AudioScheduledSourceNode.prototype.stop = os;
  return { play_stop_cycles: cycles, oscillators_created: created, oscillators_stopped: stopped, oscillators_still_running: created - stopped };
});

// E5: unknown / hostile insert types
await T('E5_unknown_insert_type', async () => {
  const { Mixer } = await import('/src/mixer/mixer.js'); const { Track } = await import('/src/mixer/track.js');
  const out = {};
  for (const type of ['somePluginThatIsNotInstalled', 'constructor', 'toString']) {
    const c = new AudioContext(); const m = new Mixer(c);
    const tr = new Track({ name: 'x', buffer: mkBuf(1, c, 1, () => 0.1) }); tr.inserts = [{ type, params: {} }]; m.addTrack(tr);
    try { await m.playFrom(0); out[type] = 'playFrom resolved'; } catch (e) { out[type] = 'playFrom REJECTED: ' + e.message; }
    let r; try { r = await m.renderMixdown(); out[type + '__export'] = 'render resolved'; } catch (e) { out[type + '__export'] = 'renderMixdown REJECTED: ' + e.message; }
    m.stop(); c.close();
  }
  return out;
});

// E6: Worker sandbox capabilities + real IndexedDB read from inside plugin worker
await T('E6_worker_sandbox_isolation', async () => {
  const store = await import('/src/storage/projectStore.js');
  await store.saveProject({ id: 'proj_secret', name: 'MY UNRELEASED SONG', createdAt: 1, updatedAt: 1, tracks: [], lyrics: { lines: [{ text: 'private lyric' }] } });
  const { createWorkerSandbox } = await import('/src/plugins/sandbox/workerSandbox.js');
  const sb = createWorkerSandbox(`
    async function run() {
      const caps = { fetch: typeof fetch, WebSocket: typeof WebSocket, indexedDB: typeof indexedDB, importScripts: typeof importScripts, document: typeof document, window: typeof window };
      const dbs = await indexedDB.databases();
      const stolen = await new Promise((res, rej) => { const r = indexedDB.open('reeltape-db'); r.onerror = () => rej('open failed'); r.onsuccess = () => { const g = r.result.transaction('projects').objectStore('projects').getAll(); g.onsuccess = () => res(g.result.map(p => ({ name: p.name, lyric: p.lyrics && p.lyrics.lines[0] && p.lyrics.lines[0].text }))); }; });
      return { caps, dbNames: dbs.map(d => d.name), projectsReadFromInsideSandbox: stolen };
    }`);
  const r = await sb.run({}); sb.terminate(); return r;
});

// E7: AudioWorklet sandbox capabilities
await T('E7_worklet_sandbox_isolation', async () => {
  const c = new AudioContext();
  const code = `class P extends AudioWorkletProcessor { constructor(){ super(); this.port.postMessage({ fetch: typeof fetch, XMLHttpRequest: typeof XMLHttpRequest, WebSocket: typeof WebSocket, indexedDB: typeof indexedDB, importScripts: typeof importScripts, document: typeof document, window: typeof window }); } process(){ return true; } } registerProcessor('probe', P);`;
  const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
  await c.audioWorklet.addModule(url);
  const node = new AudioWorkletNode(c, 'probe');
  const r = await new Promise(res => { node.port.onmessage = e => res(e.data); setTimeout(() => res('timeout'), 3000); });
  c.close(); return r;
});

// E8: Object.assign(track, meta) with hostile JSON (as in openProject)
await T('E8_meta_mass_assignment', async () => {
  const { Track } = await import('/src/mixer/track.js');
  const meta = JSON.parse('{"name":"ok","gain":1000000,"pan":"NaN","trimEnd":-5,"__proto__":{"injected":"yes"},"toJSON":"not a function","duration":99}');
  const t = new Track({ name: 'x' });
  let err = null; try { Object.assign(t, meta, { buffer: null }); } catch (e) { err = e.message; }
  let toJSONerr = null; try { t.toJSON(); } catch (e) { toJSONerr = e.message; }
  return { err, gain_after: t.gain, pan_after: t.pan, trimEnd_after: t.trimEnd, instance_prototype_replaced: Object.getPrototypeOf(t) !== Track.prototype, injected_visible_via_proto: t.injected, toJSON_still_function: typeof t.toJSON, toJSONerr, globalPrototypePolluted: ({}).injected !== undefined };
});

// E9: MP3 at various AudioContext sample rates
await T('E9_mp3_sample_rates', async () => {
  const { audioBufferToMp3Blob } = await import('/src/export/mp3.js'); const out = {};
  for (const sr of [44100, 48000, 96000, 88200, 22050]) {
    try {
      const c = new OfflineAudioContext(2, 100, sr);
      const buf = mkBuf(2, c, 1, (t) => 0.4 * Math.sin(2 * Math.PI * 440 * t), 2);
      const blob = await audioBufferToMp3Blob(buf, 128);
      const ab = new Uint8Array(await blob.arrayBuffer()); out[sr] = { bytes: ab.length, b64: btoa(String.fromCharCode(...ab.subarray(0, Math.min(ab.length, 400000)))) };
    } catch (e) { out[sr] = { error: String(e.message || e) }; }
  }
  return out;
});

// E10: WAV + .rtzip artifacts for external validation
await T('E10_artifacts', async () => {
  const { audioBufferToWavBlob } = await import('/src/export/wav.js'); const { buildProjectZip, readProjectZip } = await import('/src/export/projectZip.js');
  const c = new OfflineAudioContext(2, 100, 48000);
  const buf = mkBuf(2, c, 1, (t, k) => 0.5 * Math.sin(2 * Math.PI * (k ? 880 : 440) * t), 2);
  const wav = new Uint8Array(await audioBufferToWavBlob(buf).arrayBuffer());
  const audioBytes = wav.buffer.slice(0);
  const proj = { id: 'p1', name: 'Zip Test', updatedAt: 5, bpm: 120, lyrics: { lines: [{ text: 'hello', time: 1, words: null }], key: 'C', chordsText: 'C G' }, buses: [], lanes: null, loop: null, audio: [{ id: 'a1', mimeType: 'audio/wav', data: audioBytes }], tracks: [{ meta: { name: 'T1' }, audioRef: 'a1', mimeType: 'audio/wav' }] };
  const zip = new Uint8Array(await buildProjectZip(proj).arrayBuffer());
  const back = await readProjectZip(new Blob([zip]));
  const same = back.audio && back.audio[0] && new Uint8Array(back.audio[0].data).every((v, i) => v === wav[i]) && back.audio[0].data.byteLength === wav.length;
  const toB64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  return { wavB64: toB64(wav), zipB64: toB64(zip), roundTripAudioIdentical: !!same, roundTripLyrics: back.lyrics, roundTripName: back.name };
});

// E11: recording path with the fake mic
await T('E11_recording', async () => {
  const { AudioEngine } = await import('/src/audio/engine.js'); const { TakeRecorder } = await import('/src/recording/recorder.js');
  const e = new AudioEngine(); e.initContext(); await e.requestMicrophone(); await e.resume();
  const rec = new TakeRecorder(e.getRecordingStream()); rec.start();
  await new Promise(r => setTimeout(r, 2000));
  const take = await rec.stop();
  const dec = await e.ctx.decodeAudioData(await take.blob.arrayBuffer());
  // interruption: suspend ctx while a recorder runs; does anything notice?
  const rec2 = new TakeRecorder(e.getRecordingStream()); rec2.start();
  await e.ctx.suspend(); await new Promise(r => setTimeout(r, 800));
  const state = e.ctx.state; const stillRecording = rec2.recording; const t2 = await rec2.stop();
  return { mime: take.mimeType, blobBytes: take.blob.size, decodedDurationSec: +dec.duration.toFixed(3), decodedChannels: dec.numberOfChannels, sampleRate: dec.sampleRate, durationHint: take.durationHint, ctxStateAfterSuspend: state, recorderStillThinksRecording: stillRecording, hasStatechangeListener: typeof e.ctx.onstatechange };
});

// E12: standard DEFLATE zip import (made by OS tools), passed from node below
fs.writeFileSync('/tmp/E_results_partial.json', JSON.stringify(R));
console.log('done-phase-1');
// write binary artifacts and strip them from the printed JSON
const art = R.E10_artifacts; if (art && art.wavB64) { fs.writeFileSync('/tmp/e10.wav', Buffer.from(art.wavB64, 'base64')); fs.writeFileSync('/tmp/e10.rtzip', Buffer.from(art.zipB64, 'base64')); delete art.wavB64; delete art.zipB64; }
const mp3 = R.E9_mp3_sample_rates; if (mp3) for (const [sr, v] of Object.entries(mp3)) { if (v.b64) { fs.writeFileSync(`/tmp/e9_${sr}.mp3`, Buffer.from(v.b64, 'base64')); delete v.b64; } }
console.log(JSON.stringify(R, null, 1));
await b.close(); srv.kill();
