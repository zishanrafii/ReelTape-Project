import { AudioEngine } from './audio/engine.js';
import { FX_PRESETS } from './audio/effects.js';
import { TakeRecorder } from './recording/recorder.js';
import { Metronome } from './recording/metronome.js';
import { punchSplice } from './recording/punch.js';
import { Mixer } from './mixer/mixer.js';
import { Track } from './mixer/track.js';
import { Bus } from './mixer/bus.js';
import { LyricsDoc, TimestampTagger, WordTimestampTagger } from './lyrics/lyrics.js';
import { AutoScroller } from './lyrics/autoscroll.js';
import { transposeChordLine } from './lyrics/chords.js';
import { wordProgressForLine, renderKaraokeLineHtml, applyKaraokeProgress } from './lyrics/karaoke.js';
import { exportLrc, importLrcIntoDoc } from './lyrics/lrc.js';
import { ChordEditor } from './lyrics/chordEditor.js';
import { applyDetectedChordsToLyrics } from './lyrics/chordDetectionBridge.js';
import { SingerModeController, enterFullscreen, exitFullscreen, requestWakeLock, releaseWakeLock } from './lyrics/singerMode.js';
import { EXPORT_FORMATS, exportMixdown, downloadBlob } from './export/exportManager.js';
import { buildProjectZip, readProjectZip } from './export/projectZip.js';
import {
  saveProject, loadProject, listProjects, deleteProject,
  setFavorite, saveVersionSnapshot, listVersionsForProject, loadVersion
} from './storage/projectStore.js';
import { AutoSaver } from './storage/autosave.js';
import { drawLiveWaveform, drawStaticWaveformAsync } from './ui/waveform.js';
import { updateVuNeedle } from './ui/vuMeter.js';
import { createChannelMeterUI } from './ui/mixerPro.js';
import { EFFECT_REGISTRY } from './effects/index.js';
import { TimelineView } from './ui/timeline.js';
import { LaneManager } from './timeline/lanes.js';
import { LoopRegion } from './timeline/loopRegion.js';
import { installShortcuts, DEFAULT_SHORTCUT_HINTS } from './ui/shortcuts.js';
import { initTheme, toggleTheme } from './ui/theme.js';
import { UndoStack } from './ui/undo.js';
import { estimateBpm, normalizeBuffer, detectSilence } from './utils/dsp.js';
import { makeId } from './utils/id.js';
import {
  MidiClip, PianoRollEditor, PianoKeyboardUI, MidiClipPlayer, MidiRecorder,
  bounceClipToBuffer, MidiInputManager, isWebMidiSupported,
  DrumPattern, StepSequencer, DRUM_PADS, playDrumSound, createInstrument,
  INSTRUMENT_PRESETS
} from './midi/index.js';
import { Sampler } from './midi/sampler.js';
import { attachPinchZoom } from './mobile/gestures.js';
import { FloatingPanel } from './mobile/floatingPanel.js';
import { initMobileSwipeTabs, bindOrientationClass } from './mobile/mobileNav.js';
import { initPlugins, pluginManager } from './plugins/index.js';
import { mountPluginPanel } from './ui/pluginPanel.js';

// ---------- Bootstrap ----------
initTheme();
// Phase 11: register the plugin system (adapters + bundled example
// plugins) *before* anything below reads EFFECT_REGISTRY /
// INSTRUMENT_PRESETS to build a dropdown, so plugin entries are present
// from the very first render.
initPlugins();

const $ = (id) => document.getElementById(id);

// ---------- Phase 9: Mobile Experience ----------
bindOrientationClass();
initMobileSwipeTabs('#tabs', '.view');

const engine = new AudioEngine();
let mixer = null; // created once engine.ctx exists
const takeRecorderHolder = { current: null };
let metronome = null;
let currentTakeBlob = null;

const lyricsDoc = new LyricsDoc();
const tagger = new TimestampTagger(lyricsDoc);
let autoScroller = null;
let transposeSemitones = 0;
let teleprompterOn = false;

// Phase 6: word-by-word karaoke, inline chord editor, singer mode
const wordTagger = new WordTimestampTagger(lyricsDoc);
const chordEditor = new ChordEditor(lyricsDoc);
const singerModeController = new SingerModeController(lyricsDoc);
let teleprompterMirrored = false;
let singerModeActive = false;
let chordEditorOpen = false;

const undoStack = new UndoStack();
let selectedTrackId = null;
let projectId = makeId('project');
let projectName = 'Untitled Song';

const timeline = { view: null };
let pendingLaneData = null;
let pendingLoopData = null;

// ---------- Tabs ----------
document.querySelectorAll('#tabs button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    btn.classList.add('active');
    $(`view-${btn.dataset.tab}`).classList.add('active');
    if (btn.dataset.tab === 'timeline') renderTimeline();
    if (btn.dataset.tab === 'mixer') renderMixer();
    if (btn.dataset.tab === 'projects') refreshProjectsList();
    if (btn.dataset.tab === 'midi') initMidiStudioOnce();
    if (btn.dataset.tab === 'ai') initAiStudioOnce();
    if (btn.dataset.tab === 'plugins') mountPluginPanel($('pluginPanelRoot'));
  });
});

// ---------- Theme ----------
$('themeToggleBtn').addEventListener('click', toggleTheme);

// ---------- PWA install + service worker ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./service-worker.js').catch(() => {});
  });
}
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  $('installBtn').style.display = '';
});
$('installBtn').addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  $('installBtn').style.display = 'none';
});

// ---------- Audio init (lazy, on first mic-needing action) ----------
async function ensureEngine() {
  if (engine.ready) return;
  await engine.init();
  mixer = new Mixer(engine.ctx);
  metronome = new Metronome(engine.ctx);
  metronome.setBpm(parseInt($('bpmSlider').value, 10));
  $('permNote').style.display = 'none';
  applyFxFromUI();
  requestAnimationFrame(drawLoop);
}

// ---------- Live meters / waveform ----------
// Phase 10: is a given tab's view currently the one on screen? Used to
// skip canvas/DOM work for views nobody can see right now.
function isViewActive(tabId) {
  const el = document.getElementById(`view-${tabId}`);
  return !!el && el.classList.contains('active');
}

function drawLoop() {
  requestAnimationFrame(drawLoop);
  if (!engine.ready) return;
  // Skip the live-waveform/VU canvas work entirely when the Record tab
  // isn't visible — no point repainting an offscreen canvas 60x/sec.
  if (isViewActive('record')) {
    const bytes = engine.getWaveformData();
    if (bytes) {
      const canvas = $('liveCanvas');
      if (canvas.width !== canvas.clientWidth * devicePixelRatio) {
        canvas.width = canvas.clientWidth * devicePixelRatio;
        canvas.height = canvas.clientHeight * devicePixelRatio;
      }
      const isRecording = takeRecorderHolder.current && takeRecorderHolder.current.recording && !takeRecorderHolder.current.paused;
      drawLiveWaveform(canvas, bytes, { active: isRecording });
      updateVuNeedle($('vuNeedle'), engine.getLivePeak());
    }
  }

  if (takeRecorderHolder.current && takeRecorderHolder.current.recording) {
    $('timecode').textContent = fmt(takeRecorderHolder.current.elapsedSeconds());
  }
  if (mixer && mixer.isPlaying) {
    const t = mixer.currentTimelineSec();
    $('transportTimecode').textContent = fmtClock(t);
    updateKaraoke(t);
    // Playhead redraw is only meaningful while the Timeline tab is visible.
    if (timeline.view && isViewActive('timeline')) timeline.view.drawPlayhead(t);
    const loop = timeline.view && timeline.view.loop;
    if (loop && loop.enabled && t >= loop.endSec) {
      mixer.playFrom(loop.startSec).catch((e) => console.error('loop restart failed', e)); // real loop: re-schedule playback from the loop start
    } else if (t >= mixer.totalDuration) {
      mixer.stop(); setPlayUIState(false);
    }
  }
}

function fmt(sec) {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(4, '0')}`;
}
function fmtClock(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ---------- Input gain / gate ----------
$('gainSlider').addEventListener('input', (e) => {
  $('gainVal').textContent = `${e.target.value}%`;
  engine.setInputGain(e.target.value / 100);
});
$('gateSlider').addEventListener('input', (e) => {
  $('gateVal').textContent = e.target.value == 0 ? 'Off' : `${e.target.value}%`;
});
$('monitorBtn').addEventListener('click', async () => {
  await ensureEngine();
  const on = $('monitorBtn').classList.toggle('on');
  engine.setMonitoring(on);
  $('monitorBtn').textContent = `🎧 Monitor: ${on ? 'On' : 'Off'}`;
});
$('autoGainBtn').addEventListener('click', () => toast('Auto Gain normalizes the next recorded take on stop.'));
$('noiseReduceBtn').addEventListener('click', () => toast('Noise reduction runs on takes via Take Manager → ⚡ Clean.'));

// ---------- Tempo / metronome / count-in ----------
$('bpmSlider').addEventListener('input', (e) => {
  $('bpmVal').textContent = `${e.target.value} BPM`;
  if (metronome) metronome.setBpm(parseInt(e.target.value, 10));
  if (timeline.view) timeline.view.setBpm(parseInt(e.target.value, 10));
});
$('metroBtn').addEventListener('click', async () => {
  await ensureEngine();
  const on = $('metroBtn').classList.toggle('on');
  if (on) metronome.start(); else metronome.stop();
});

// ---------- Background track ----------
let backgroundBuffer = null, backgroundGain = null, backgroundSource = null, backgroundPlaying = false, includeBackground = false;
$('bgUploadBtn').addEventListener('click', () => $('bgFileInput').click());
$('bgFileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  $('bgFileLabel').textContent = file.name;
  await ensureEngine();
  try {
    const arrBuf = await file.arrayBuffer();
    backgroundBuffer = await engine.ctx.decodeAudioData(arrBuf);
    backgroundGain = engine.ctx.createGain();
    backgroundGain.gain.value = $('bgVolSlider').value / 100;
    backgroundGain.connect(engine.ctx.destination);
    $('bgPlayBtn').disabled = false;
    $('bgIncludeBtn').disabled = false;
  } catch (err) {
    $('bgFileLabel').textContent = 'Could not read that file';
  }
});
$('bgVolSlider').addEventListener('input', (e) => {
  $('bgVolVal').textContent = `${e.target.value}%`;
  if (backgroundGain) backgroundGain.gain.value = e.target.value / 100;
});
$('bgIncludeBtn').addEventListener('click', () => {
  includeBackground = !includeBackground;
  $('bgIncludeBtn').classList.toggle('on', includeBackground);
  $('bgIncludeBtn').textContent = `Include in recording: ${includeBackground ? 'On' : 'Off'}`;
});
function playBackground(fromRecording) {
  if (!backgroundBuffer) return;
  stopBackground();
  backgroundSource = engine.ctx.createBufferSource();
  backgroundSource.buffer = backgroundBuffer;
  backgroundSource.connect(backgroundGain);
  backgroundSource.onended = () => { backgroundPlaying = false; $('bgPlayBtn').textContent = '▶ Preview'; };
  backgroundSource.start();
  backgroundPlaying = true;
  if (!fromRecording) $('bgPlayBtn').textContent = '❚❚ Stop';
}
function stopBackground() {
  if (backgroundSource) { try { backgroundSource.onended = null; backgroundSource.stop(); } catch (e) {} backgroundSource = null; }
  backgroundPlaying = false;
  $('bgPlayBtn').textContent = '▶ Preview';
}
$('bgPlayBtn').addEventListener('click', () => backgroundPlaying ? stopBackground() : playBackground(false));

// ---------- Recording transport ----------
$('recordBtn').addEventListener('click', onRecordClick);
$('pauseBtn').addEventListener('click', onPauseClick);
$('stopBtn').addEventListener('click', onStopClick);
$('playBtn').addEventListener('click', onPlayClick);

async function onRecordClick() {
  await ensureEngine();
  await engine.resume();

  const countBeats = parseInt($('countInSelect').value, 10);
  if (countBeats > 0) {
    $('recordBtn').disabled = true;
    $('statusText').textContent = 'Get ready…';
    await metronome.runCountIn(countBeats, (remaining) => { $('timecode').textContent = String(remaining); });
    $('recordBtn').disabled = false;
  }

  takeRecorderHolder.current = new TakeRecorder(engine.getRecordingStream());
  takeRecorderHolder.current.start();
  $('recDot').classList.add('live');
  $('statusText').textContent = 'Recording…';
  $('pauseBtn').disabled = false;
  $('stopBtn').disabled = false;
  $('recordBtn').disabled = true;

  if (includeBackground && backgroundBuffer) playBackground(true);
}

function onPauseClick() {
  const rec = takeRecorderHolder.current;
  if (!rec) return;
  if (rec.paused) { rec.resume(); $('pauseBtn').textContent = '❚❚'; $('statusText').textContent = 'Recording…'; }
  else { rec.pause(); $('pauseBtn').textContent = '▶'; $('statusText').textContent = 'Paused'; }
}

async function onStopClick() {
  const rec = takeRecorderHolder.current;
  if (!rec) return;
  const take = await rec.stop();
  takeRecorderHolder.current = null;
  stopBackground();
  $('recDot').classList.remove('live');
  $('statusText').textContent = 'Ready';
  $('pauseBtn').disabled = true;
  $('pauseBtn').textContent = '❚❚';
  $('stopBtn').disabled = true;
  $('recordBtn').disabled = false;
  $('timecode').textContent = '00:00.0';

  if (take && take.blob.size > 0) {
    await addTakeAsTrack(take, `Take ${mixer.tracks.length + 1}`);
  }
}

async function addTakeAsTrack(take, name) {
  const arrBuf = await take.blob.arrayBuffer();
  const audioBuffer = await engine.ctx.decodeAudioData(arrBuf);
  const track = new Track({ name, buffer: audioBuffer });
  track._takeBlob = take.blob; // kept for project save; not part of Track's own state
  mixer.addTrack(track);
  pushUndoSnapshot();
  renderTakes();
  renderMixer();
  if (document.querySelector('.tabs button.active').dataset.tab === 'timeline') renderTimeline();
  toast(`${name} added to mixer`);
}

async function addBufferAsTrack(buffer, name) {
  await ensureEngine();
  const track = new Track({ name, buffer });
  mixer.addTrack(track);
  pushUndoSnapshot();
  renderTakes();
  renderMixer();
  if (document.querySelector('.tabs button.active').dataset.tab === 'timeline') renderTimeline();
}

// ==================== AI Studio (Phase 5) ====================
let aiStudioInited = false;
let aiStudioHandle = null;
async function initAiStudioOnce() {
  if (aiStudioInited) { aiStudioHandle.refresh(); return; }
  aiStudioInited = true;
  // Phase 10: code-split — the AI Studio module (chroma/FFT-based BPM/key/
  // chord estimation) is only downloaded once someone actually opens the
  // AI Studio tab, instead of bloating the initial bundle everyone loads.
  const { initAiStudio } = await import('./ui/aiStudio.js');
  aiStudioHandle = initAiStudio($('aiStudioContainer'), {
    getTracks: () => (mixer ? mixer.tracks : []),
    getSelectedTrackId: () => selectedTrackId,
    addBufferAsTrack,
    toast
  });
}

function onPlayClick() {
  if (!mixer) { toast('Nothing to play yet — record a take first.'); return; }
  if (mixer.isPlaying) { mixer.stop(); setPlayUIState(false); return; }
  const loop = timeline.view && timeline.view.loop;
  mixer.playFrom(loop && loop.enabled ? loop.startSec : 0).catch((e) => console.error('playFrom failed', e));
  setPlayUIState(true);
}
function setPlayUIState(playing) {
  $('playBtn').textContent = playing ? '❚❚' : '▶';
  $('playBtn').classList.toggle('on', playing);
}

// ---------- Take Manager ----------
function renderTakes() {
  const list = $('takesList');
  list.innerHTML = '';
  $('takeCountLabel').textContent = mixer && mixer.tracks.length ? `(${mixer.tracks.length})` : '';
  $('takesEmptyState').style.display = mixer && mixer.tracks.length ? 'none' : '';
  if (!mixer) return;

  mixer.tracks.forEach((track) => {
    const item = document.createElement('div');
    item.className = 'take-item';
    const canvas = document.createElement('canvas');
    canvas.width = 90; canvas.height = 40;
    canvas.style.width = '90px'; canvas.style.height = '40px'; canvas.style.borderRadius = '4px';
    drawStaticWaveformAsync(canvas, track.buffer, '#E8A33D');

    const info = document.createElement('div');
    info.className = 'take-info';
    info.innerHTML = `<div class="take-name">${escapeHtml(track.name)}</div><div class="take-meta">${track.duration.toFixed(1)}s</div>`;

    const btns = document.createElement('div');
    btns.className = 'row';
    const trimBtn = mkBtn('✂ Trim', () => openTrimPrompt(track));
    const normalizeBtn = mkBtn('📈 Normalize', () => { normalizeBuffer(track.buffer, 0.98); toast('Normalized'); renderTakes(); });
    const silenceBtn = mkBtn('🔇 Remove silence', () => removeSilence(track));
    const delBtn = mkBtn('🗑', () => { mixer.removeTrack(track.id); pushUndoSnapshot(); renderTakes(); renderMixer(); renderTimeline(); });

    btns.append(trimBtn, normalizeBtn, silenceBtn, delBtn);
    item.append(canvas, info, btns);
    list.appendChild(item);
  });
}

function mkBtn(label, onClick) {
  const b = document.createElement('button');
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}
function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

function openTrimPrompt(track) {
  const start = prompt('Trim start (seconds):', track.trimStart.toFixed(2));
  if (start === null) return;
  const end = prompt('Trim end (seconds):', track.trimEnd.toFixed(2));
  if (end === null) return;
  const s = Math.max(0, parseFloat(start) || 0);
  const e = Math.min(track.buffer.duration, parseFloat(end) || track.buffer.duration);
  if (e <= s) { toast('Trim end must be after start'); return; }
  track.trimStart = s; track.trimEnd = e;
  pushUndoSnapshot();
  renderTakes(); renderTimeline();
  toast('Trim applied');
}

function removeSilence(track) {
  const data = track.buffer.getChannelData(0);
  const regions = detectSilence(data, track.buffer.sampleRate);
  if (!regions.length) { toast('No silence detected'); return; }
  const totalSilence = regions.reduce((sum, r) => sum + (r.end - r.start), 0) / track.buffer.sampleRate;
  toast(`Found ${regions.length} silent region(s), ~${totalSilence.toFixed(1)}s. Use Trim for now to cut edges.`);
}

// ---------- Mixer console (Phase 2: professional mixer) ----------
// trackId/busId/'master' -> { setReading } so the rAF loop below can push
// live meter readings into whatever strips are currently on screen.
let liveMeterWidgets = new Map();
// Tracks currently in automation "write" mode: moving the fader/pan while
// the mixer is playing drops a breakpoint at the current playhead position.
let automationWriteTracks = new Set();
// Which strip's insert-effects chain the FX Rack panel is currently showing.
let fxTargetKind = null; // 'track' | 'bus' | null
let fxTargetId = null;

function renderMixer() {
  const console_ = $('mixerConsole');
  console_.innerHTML = '';
  $('mixerEmptyState').style.display = mixer && mixer.tracks.length ? 'none' : '';
  liveMeterWidgets = new Map([...liveMeterWidgets].filter(([, v]) => v.kind !== 'track'));
  if (!mixer) return;

  mixer.tracks.forEach((track) => {
    const strip = document.createElement('div');
    strip.className = 'channel-strip';
    if (track.id === selectedTrackId) strip.style.outline = '1px solid var(--amber)';
    strip.addEventListener('click', () => { selectedTrackId = track.id; renderMixer(); });

    const name = document.createElement('div');
    name.className = 'ch-name';
    name.textContent = track.name;

    // Input / output gain trims (pre- and post-fader).
    const gainRow = document.createElement('div');
    gainRow.className = 'ch-gain-row';
    const inGainWrap = document.createElement('div');
    const inGainLabel = document.createElement('div'); inGainLabel.className = 'ch-gain-label'; inGainLabel.textContent = 'IN';
    const inGain = document.createElement('input');
    inGain.type = 'range'; inGain.min = 0; inGain.max = 200; inGain.value = track.inputGain * 100; inGain.title = 'Input gain';
    inGain.addEventListener('input', () => { track.inputGain = inGain.value / 100; mixer.refreshLiveMix(); });
    inGainWrap.append(inGainLabel, inGain);

    const outGainWrap = document.createElement('div');
    const outGainLabel = document.createElement('div'); outGainLabel.className = 'ch-gain-label'; outGainLabel.textContent = 'OUT';
    const outGain = document.createElement('input');
    outGain.type = 'range'; outGain.min = 0; outGain.max = 200; outGain.value = track.outputGain * 100; outGain.title = 'Output gain';
    outGain.addEventListener('input', () => { track.outputGain = outGain.value / 100; mixer.refreshLiveMix(); });
    outGainWrap.append(outGainLabel, outGain);
    gainRow.append(inGainWrap, outGainWrap);

    // Fader + meter side by side.
    const faderRow = document.createElement('div');
    faderRow.className = 'ch-fader-row';
    const vol = document.createElement('input');
    vol.type = 'range'; vol.className = 'vert'; vol.min = 0; vol.max = 150; vol.value = track.gain * 100;
    vol.addEventListener('input', () => {
      track.gain = vol.value / 100;
      if (automationWriteTracks.has(track.id) && mixer.isPlaying) {
        track.volumeAutomation.addPoint(mixer.currentTimelineSec(), track.gain);
      }
      mixer.refreshLiveMix();
    });
    const meterUI = createChannelMeterUI();
    liveMeterWidgets.set(track.id, { ...meterUI, kind: 'track' });
    faderRow.append(vol, meterUI.root);

    const pan = document.createElement('input');
    pan.type = 'range'; pan.className = 'pan-row'; pan.min = -100; pan.max = 100; pan.value = track.pan * 100;
    pan.addEventListener('input', () => {
      track.pan = pan.value / 100;
      if (automationWriteTracks.has(track.id) && mixer.isPlaying) {
        track.panAutomation.addPoint(mixer.currentTimelineSec(), track.pan);
      }
      mixer.refreshLiveMix();
    });

    // Group bus routing.
    const routeSelect = document.createElement('select');
    routeSelect.className = 'ch-route';
    const masterOpt = document.createElement('option'); masterOpt.value = ''; masterOpt.textContent = 'Master';
    routeSelect.appendChild(masterOpt);
    mixer.buses.filter((b) => b.type === 'group').forEach((b) => {
      const opt = document.createElement('option'); opt.value = b.id; opt.textContent = b.name;
      routeSelect.appendChild(opt);
    });
    routeSelect.value = track.busId || '';
    routeSelect.addEventListener('change', () => { track.busId = routeSelect.value || null; mixer.playFrom(mixer.currentTimelineSec()).catch((e) => console.error(e)); });

    // One send knob per aux (FX) bus.
    const sendsWrap = document.createElement('div');
    sendsWrap.style.width = '100%';
    mixer.buses.filter((b) => b.type === 'aux').forEach((bus) => {
      const row = document.createElement('div');
      row.className = 'ch-send-row';
      const label = document.createElement('span'); label.textContent = bus.name.slice(0, 4);
      const send = document.createElement('input');
      send.type = 'range'; send.min = 0; send.max = 100; send.value = (track.sends[bus.id] || 0) * 100;
      send.addEventListener('input', () => { track.sends[bus.id] = send.value / 100; mixer.refreshLiveMix(); });
      row.append(label, send);
      sendsWrap.appendChild(row);
    });

    // Automation write-mode toggle (applies to both volume + pan lanes).
    const autoBtn = document.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = 'automation-btn' + (automationWriteTracks.has(track.id) ? ' on' : '');
    autoBtn.textContent = automationWriteTracks.has(track.id) ? '● Writing' : 'Automation';
    autoBtn.title = 'Enable, then play + move the fader/pan to write automation';
    autoBtn.addEventListener('click', () => {
      if (automationWriteTracks.has(track.id)) automationWriteTracks.delete(track.id);
      else automationWriteTracks.add(track.id);
      renderMixer();
    });

    const buttons = document.createElement('div');
    buttons.className = 'ch-buttons';
    const muteBtn = mkBtn('M', () => { track.muted = !track.muted; muteBtn.classList.toggle('on', track.muted); mixer.refreshLiveMix(); });
    muteBtn.className = 'mute' + (track.muted ? ' on' : '');
    const soloBtn = mkBtn('S', () => { track.solo = !track.solo; soloBtn.classList.toggle('on', track.solo); mixer.refreshLiveMix(); });
    soloBtn.className = 'solo' + (track.solo ? ' on' : '');
    const fxBtn = mkBtn('FX' + (track.inserts.length ? ` ${track.inserts.length}` : ''), () => {
      fxTargetKind = 'track'; fxTargetId = track.id; renderFxRack(); renderMixer();
    });
    if (fxTargetKind === 'track' && fxTargetId === track.id) fxBtn.classList.add('on');
    buttons.append(muteBtn, soloBtn, fxBtn);

    strip.append(name, gainRow, faderRow, pan, routeSelect, sendsWrap, autoBtn, buttons);
    console_.appendChild(strip);
  });

  renderBuses();
  renderMasterStrip();
  renderFloatingMixer();
}

// ---------- Buses + master (Phase 2) ----------
function renderBuses() {
  if (!mixer) return;
  const busConsole = $('busConsole');
  busConsole.innerHTML = '';
  liveMeterWidgets = new Map([...liveMeterWidgets].filter(([, v]) => v.kind !== 'bus'));

  mixer.buses.forEach((bus) => {
    const strip = document.createElement('div');
    strip.className = 'channel-strip';

    const name = document.createElement('div');
    name.className = 'ch-name';
    name.textContent = `${bus.name} (${bus.type})`;

    const faderRow = document.createElement('div');
    faderRow.className = 'ch-fader-row';
    const vol = document.createElement('input');
    vol.type = 'range'; vol.className = 'vert'; vol.min = 0; vol.max = 150; vol.value = bus.gainValue * 100;
    vol.addEventListener('input', () => { bus.gainValue = vol.value / 100; mixer.refreshLiveMix(); });
    const meterUI = createChannelMeterUI();
    liveMeterWidgets.set(bus.id, { ...meterUI, kind: 'bus' });
    faderRow.append(vol, meterUI.root);

    const buttons = document.createElement('div');
    buttons.className = 'ch-buttons';
    const muteBtn = mkBtn('M', () => { bus.muted = !bus.muted; muteBtn.classList.toggle('on', bus.muted); mixer.refreshLiveMix(); });
    muteBtn.className = 'mute' + (bus.muted ? ' on' : '');
    const soloBtn = mkBtn('S', () => { bus.solo = !bus.solo; soloBtn.classList.toggle('on', bus.solo); mixer.refreshLiveMix(); });
    soloBtn.className = 'solo' + (bus.solo ? ' on' : '');
    const delBtn = mkBtn('🗑', () => { if (confirm(`Remove bus "${bus.name}"?`)) { mixer.removeBus(bus.id); renderBuses(); renderMixer(); } });
    const fxBtn = mkBtn('FX' + (bus.inserts.length ? ` ${bus.inserts.length}` : ''), () => {
      fxTargetKind = 'bus'; fxTargetId = bus.id; renderFxRack(); renderBuses();
    });
    if (fxTargetKind === 'bus' && fxTargetId === bus.id) fxBtn.classList.add('on');
    buttons.append(muteBtn, soloBtn, fxBtn, delBtn);

    strip.append(name, faderRow, buttons);
    busConsole.appendChild(strip);
  });
}

function renderMasterStrip() {
  if (!mixer) return;
  const masterEl = $('masterStrip');
  masterEl.innerHTML = '';
  liveMeterWidgets = new Map([...liveMeterWidgets].filter(([k]) => k !== 'master'));

  const strip = document.createElement('div');
  strip.className = 'channel-strip';
  const name = document.createElement('div'); name.className = 'ch-name'; name.textContent = 'Master';
  const faderRow = document.createElement('div'); faderRow.className = 'ch-fader-row';
  const vol = document.createElement('input');
  vol.type = 'range'; vol.className = 'vert'; vol.min = 0; vol.max = 150; vol.value = mixer.master.gain.value * 100;
  vol.addEventListener('input', () => { mixer.master.gain.value = vol.value / 100; });
  const meterUI = createChannelMeterUI();
  liveMeterWidgets.set('master', { ...meterUI, kind: 'master' });
  faderRow.append(vol, meterUI.root);
  strip.append(name, faderRow);
  masterEl.appendChild(strip);
}

$('addGroupBusBtn').addEventListener('click', () => {
  if (!mixer) return;
  mixer.addBus({ name: `Group ${mixer.buses.filter((b) => b.type === 'group').length + 1}`, type: 'group' });
  renderBuses(); renderMixer();
});
$('addAuxBusBtn').addEventListener('click', () => {
  if (!mixer) return;
  mixer.addBus({ name: `Send ${mixer.buses.filter((b) => b.type === 'aux').length + 1}`, type: 'aux' });
  renderBuses(); renderMixer();
});

// ---------- FX Rack (Phase 3: Studio Effects) ----------
// Populates the "add effect" dropdown, grouped by category. Re-run (not
// just run once) whenever an effect plugin activates/deactivates (Phase
// 11), so enabling/disabling one in the Plugin Manager tab updates this
// list immediately without needing a reload.
function populateFxAddSelect() {
  const select = $('fxAddSelect');
  const previousValue = select.value;
  select.innerHTML = '';
  const categories = {};
  Object.entries(EFFECT_REGISTRY).forEach(([type, def]) => {
    (categories[def.category] ||= []).push({ type, label: def.label });
  });
  Object.entries(categories).forEach(([category, items]) => {
    const group = document.createElement('optgroup');
    group.label = category;
    items.forEach(({ type, label }) => {
      const opt = document.createElement('option'); opt.value = type; opt.textContent = label;
      group.appendChild(opt);
    });
    select.appendChild(group);
  });
  if ([...select.options].some((o) => o.value === previousValue)) select.value = previousValue;
}
populateFxAddSelect();

// ---------- Plugin Manager (Phase 11) ----------
// Any effect/instrument plugin toggling in the Plugin Manager tab should
// be reflected immediately in the FX-add dropdown and the MIDI instrument
// picker, exactly as if a built-in effect/instrument had been added.
pluginManager.on('change', () => {
  populateFxAddSelect();
  refreshMidiInstrumentSelect();
});

function refreshMidiInstrumentSelect() {
  const select = $('midiInstrumentSelect');
  if (!select) return;
  const known = new Set([...select.options].map((o) => o.value));
  Object.entries(INSTRUMENT_PRESETS).forEach(([id, def]) => {
    if (known.has(id)) return;
    const opt = document.createElement('option');
    opt.value = id; opt.textContent = def.label;
    // Keep the built-in "Sampler" option last, matching its original position.
    const samplerOpt = [...select.options].find((o) => o.value === 'sampler');
    if (samplerOpt) select.insertBefore(opt, samplerOpt); else select.appendChild(opt);
  });
}
refreshMidiInstrumentSelect();

function currentFxTarget() {
  if (!mixer || !fxTargetId) return null;
  if (fxTargetKind === 'track') return mixer.getTrack(fxTargetId);
  if (fxTargetKind === 'bus') return mixer.getBus(fxTargetId);
  return null;
}

function rebuildPlaybackIfPlaying() {
  if (mixer && mixer.isPlaying) mixer.playFrom(mixer.currentTimelineSec()).catch((e) => console.error(e));
}

function liveInsertInstances() {
  if (!mixer || !fxTargetId) return null;
  return fxTargetKind === 'track' ? mixer.getTrackInsertInstances(fxTargetId) : mixer.getBusInsertInstances(fxTargetId);
}

function renderFxRack() {
  const list = $('fxRackList');
  const label = $('fxRackTargetLabel');
  list.innerHTML = '';
  const target = currentFxTarget();
  if (!target) {
    label.textContent = 'select a track or bus strip';
    return;
  }
  label.textContent = `${target.name || 'Bus'} — insert chain (processed top to bottom)`;

  target.inserts.forEach((desc, index) => {
    const def = EFFECT_REGISTRY[desc.type];
    if (!def) return;
    const card = document.createElement('div');
    card.className = 'fx-card' + (desc.bypassed ? ' bypassed' : '');

    const header = document.createElement('div');
    header.className = 'fx-card-header';
    const title = document.createElement('span'); title.textContent = `${index + 1}. ${def.label}`;
    const presetSelect = document.createElement('select');
    const noneOpt = document.createElement('option'); noneOpt.value = ''; noneOpt.textContent = 'Presets…';
    presetSelect.appendChild(noneOpt);
    const bypassBtn = document.createElement('button');
    bypassBtn.textContent = desc.bypassed ? 'Bypassed' : 'Active';
    bypassBtn.className = 'fx-bypass-btn' + (desc.bypassed ? ' on' : '');
    bypassBtn.addEventListener('click', () => {
      desc.bypassed = !desc.bypassed;
      const live = liveInsertInstances();
      if (live && live[index]) live[index].setBypass(desc.bypassed);
      renderFxRack();
    });
    const upBtn = mkBtn('↑', () => {
      if (index === 0) return;
      [target.inserts[index - 1], target.inserts[index]] = [target.inserts[index], target.inserts[index - 1]];
      rebuildPlaybackIfPlaying(); renderFxRack(); renderMixer();
    });
    const downBtn = mkBtn('↓', () => {
      if (index === target.inserts.length - 1) return;
      [target.inserts[index + 1], target.inserts[index]] = [target.inserts[index], target.inserts[index + 1]];
      rebuildPlaybackIfPlaying(); renderFxRack(); renderMixer();
    });
    const removeBtn = mkBtn('✕', () => {
      target.inserts.splice(index, 1);
      rebuildPlaybackIfPlaying(); renderFxRack(); renderMixer();
    });
    header.append(title, presetSelect, bypassBtn, upBtn, downBtn, removeBtn);

    const paramsWrap = document.createElement('div');
    paramsWrap.className = 'fx-params';
    def.paramSchema.forEach((schema) => {
      const row = document.createElement('div');
      row.className = 'fx-param-row';
      const label2 = document.createElement('label');
      label2.textContent = `${schema.label}`;
      const valueSpan = document.createElement('span');
      valueSpan.className = 'fx-param-value';
      const current = desc.params[schema.name] ?? 0;
      valueSpan.textContent = `${Math.round(current * 100) / 100}${schema.unit || ''}`;
      const input = document.createElement('input');
      input.type = 'range';
      input.min = schema.min; input.max = schema.max; input.step = schema.step;
      input.value = current;
      input.addEventListener('input', () => {
        const value = parseFloat(input.value);
        desc.params[schema.name] = value;
        valueSpan.textContent = `${Math.round(value * 100) / 100}${schema.unit || ''}`;
        const live = liveInsertInstances();
        if (live && live[index]) live[index].setParam(schema.name, value);
      });
      row.append(label2, input, valueSpan);
      paramsWrap.appendChild(row);
    });

    // Presets: read from a throwaway instance's registered preset table
    // (presets are defined per-factory in effects/*.js) so the dropdown
    // always matches what that effect actually supports.
    const live = liveInsertInstances();
    const presetSource = (live && live[index] && live[index].presets) || {};
    Object.keys(presetSource).forEach((name) => {
      const opt = document.createElement('option'); opt.value = name; opt.textContent = name;
      presetSelect.appendChild(opt);
    });
    presetSelect.addEventListener('change', () => {
      if (!presetSelect.value) return;
      const preset = presetSource[presetSelect.value];
      if (!preset) return;
      Object.assign(desc.params, preset);
      const liveNow = liveInsertInstances();
      if (liveNow && liveNow[index]) liveNow[index].setParams(preset);
      renderFxRack();
    });

    card.append(header, paramsWrap);
    list.appendChild(card);
  });

  if (!target.inserts.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No effects yet — pick one from the dropdown above and click "Add Effect".';
    list.appendChild(empty);
  }
}

$('fxAddBtn').addEventListener('click', () => {
  const target = currentFxTarget();
  const type = $('fxAddSelect').value;
  if (!target || !type || !EFFECT_REGISTRY[type]) { toast('Select a track/bus strip\'s "FX" button first.'); return; }
  const def = EFFECT_REGISTRY[type];
  const defaultParams = {};
  def.paramSchema.forEach((s) => { defaultParams[s.name] = (s.min + s.max) / 2; });
  target.inserts.push({ type, params: defaultParams, bypassed: false });
  rebuildPlaybackIfPlaying();
  renderFxRack(); renderMixer(); renderBuses();
});

// Single shared rAF loop feeding every visible meter widget — cheap even
// with many strips since it's just reading already-computed AnalyserNode
// data. Phase 10: skipped entirely while the Mixer tab isn't on screen,
// since there's nothing visible to update.
function meterLoop() {
  if (mixer && isViewActive('mixer')) {
    liveMeterWidgets.forEach((widget, key) => {
      let reading = null;
      if (key === 'master') reading = mixer.getMasterMeter();
      else if (widget.kind === 'bus') reading = mixer.getBusMeter(key);
      else reading = mixer.getTrackMeter(key);
      widget.setReading(reading, () => {
        if (key === 'master') mixer.masterMeter.resetClip();
      });
    });
  }
  requestAnimationFrame(meterLoop);
}
requestAnimationFrame(meterLoop);
$('mixDownBtn').addEventListener('click', () => switchTab('export'));
$('mixClearBtn').addEventListener('click', () => {
  if (!mixer || !mixer.tracks.length) return;
  if (!confirm('Remove all tracks from the mixer?')) return;
  mixer.tracks = [];
  pushUndoSnapshot();
  renderTakes(); renderMixer(); renderTimeline();
});

function switchTab(id) {
  document.querySelector(`#tabs button[data-tab="${id}"]`).click();
}

// ---------- Timeline ----------
function renderTimeline() {
  if (!mixer) { $('timelineContainer').innerHTML = '<div class="empty-state">Record a take first.</div>'; return; }
  if (!timeline.view) {
    timeline.view = new TimelineView($('timelineContainer'), mixer, { bpm: parseInt($('bpmSlider').value, 10) });
    if (pendingLaneData) { timeline.view.laneManager = LaneManager.fromJSON(pendingLaneData); pendingLaneData = null; }
    if (pendingLoopData) { timeline.view.loop = LoopRegion.fromJSON(pendingLoopData); pendingLoopData = null; }
    timeline.view.onChange = () => pushUndoSnapshot();
    timeline.view.onSelect = (clips) => {
      $('selectionCount').textContent = `${clips.length} selected`;
      if (clips.length === 1) { selectedTrackId = clips[0].id; }
    };
  }
  timeline.view.render();
  syncLoopButtonUI();
}
$('zoomInBtn').addEventListener('click', () => { if (timeline.view) timeline.view.setZoom(timeline.view.pxPerSecond * 1.3); });
$('zoomOutBtn').addEventListener('click', () => { if (timeline.view) timeline.view.setZoom(Math.max(10, timeline.view.pxPerSecond / 1.3)); });

// Phase 9: two-finger pinch to zoom the timeline horizontally, same
// setZoom() the toolbar buttons and slider already use.
let pinchBasePx = null;
attachPinchZoom($('timelineContainer'), {
  onZoom: (factor) => {
    if (!timeline.view) return;
    if (pinchBasePx === null) pinchBasePx = timeline.view.pxPerSecond;
    timeline.view.setZoom(pinchBasePx * factor);
  },
  onZoomEnd: () => { pinchBasePx = null; },
});
$('waveZoomSlider').addEventListener('input', (e) => { if (timeline.view) timeline.view.setWaveformScale(e.target.value / 100); });
$('snapToggleBtn').addEventListener('click', (e) => {
  const on = e.target.classList.toggle('on');
  e.target.textContent = `🧲 Snap: ${on ? 'On' : 'Off'}`;
  if (timeline.view) timeline.view.setSnap(on);
});
$('rippleToggleBtn').addEventListener('click', (e) => {
  const on = e.target.classList.toggle('on');
  e.target.textContent = `🌊 Ripple: ${on ? 'On' : 'Off'}`;
  if (timeline.view) timeline.view.setRipple(on);
});

// ---------- Clip clipboard / quantize / delete / group ----------
$('copyClipBtn').addEventListener('click', () => {
  if (!timeline.view) return;
  const n = timeline.view.copySelection();
  toast(n ? `Copied ${n} clip(s)` : 'Select a clip first');
});
$('pasteClipBtn').addEventListener('click', () => {
  if (!timeline.view || !mixer) return;
  const atSec = mixer.isPlaying ? mixer.currentTimelineSec() : 0;
  const n = timeline.view.pasteAtPlayhead(atSec);
  if (n) { renderTakes(); renderMixer(); toast(`Pasted ${n} clip(s)`); } else toast('Clipboard is empty — copy a clip first');
});
$('duplicateClipBtn').addEventListener('click', () => {
  if (!timeline.view) return;
  const n = timeline.view.duplicateSelection();
  if (n) { renderTakes(); renderMixer(); toast(`Duplicated ${n} clip(s)`); } else toast('Select a clip first');
});
$('deleteClipBtn').addEventListener('click', () => {
  if (!timeline.view || !timeline.view.selectedClips.length) { toast('Select a clip first'); return; }
  if (!confirm('Delete the selected clip(s)?')) return;
  timeline.view.deleteSelection();
  renderTakes(); renderMixer();
  toast('Deleted');
});
$('quantizeBtn').addEventListener('click', () => {
  if (!timeline.view) return;
  const moved = timeline.view.quantizeSelection(1);
  toast(`Quantized ${moved} clip(s) to the nearest beat`);
});
$('groupClipsBtn').addEventListener('click', () => {
  if (!timeline.view) return;
  const name = prompt('Name this track group / folder:', 'Group');
  if (!name) return;
  const group = timeline.view.groupSelection(name);
  toast(group ? `Grouped into "${name}"` : 'Select clips on 2+ different tracks first');
});

// ---------- Loop region ----------
function syncLoopButtonUI() {
  if (!timeline.view) return;
  $('loopToggleBtn').classList.toggle('on', timeline.view.loop.enabled);
  $('loopToggleBtn').textContent = `🔁 Loop: ${timeline.view.loop.enabled ? 'On' : 'Off'}`;
}
$('loopToggleBtn').addEventListener('click', () => {
  if (!timeline.view) { toast('Open the timeline first'); return; }
  timeline.view.loop.enabled = !timeline.view.loop.enabled;
  syncLoopButtonUI();
  timeline.view.render();
});
$('loopFromSelectionBtn').addEventListener('click', () => {
  if (!timeline.view) return;
  const ok = timeline.view.setLoopToSelection();
  if (ok) { syncLoopButtonUI(); toast('Loop region set to selection'); } else toast('Select a clip first');
});

// ---------- Punch In/Out ----------
// The loop region doubles as the punch window (same mechanism most DAWs
// use): record over a selected clip, and only the audio inside
// [loop.startSec, loop.endSec] is spliced into that clip's buffer — the
// rest of the clip's original take is untouched. Uses punchSplice(), which
// returns a brand-new AudioBuffer rather than mutating the original.
let punchRecorder = null;
$('punchRecordBtn').addEventListener('click', async () => {
  if (punchRecorder) { await finishPunchRecording(); return; }
  if (!timeline.view) { toast('Open the timeline first'); return; }
  const clip = timeline.view.selectedClips[0];
  const loop = timeline.view.loop;
  if (!clip) { toast('Select the clip you want to punch into.'); return; }
  if (!loop.enabled) { toast('Set a loop region first — it defines the punch in/out window.'); return; }
  await ensureEngine();
  await engine.resume();
  punchRecorder = { rec: new TakeRecorder(engine.getRecordingStream()), clip, loop: { ...loop } };
  punchRecorder.rec.start();
  $('punchRecordBtn').textContent = '⏺ Recording punch — tap to stop';
  toast('Punch recording…');
});
async function finishPunchRecording() {
  const { rec, clip, loop } = punchRecorder;
  punchRecorder = null;
  $('punchRecordBtn').textContent = '🎯 Punch Record over selection';
  const take = await rec.stop();
  if (!take || take.blob.size === 0) { toast('No punch audio captured.'); return; }
  const arrBuf = await take.blob.arrayBuffer();
  const punchBuffer = await engine.ctx.decodeAudioData(arrBuf);
  const inClipSec = Math.max(clip.trimStart, loop.startSec - clip.offsetSec + clip.trimStart);
  const outClipSec = Math.min(clip.trimEnd, inClipSec + punchBuffer.duration);
  clip.buffer = punchSplice(engine.ctx, clip.buffer, punchBuffer, inClipSec, outClipSec);
  pushUndoSnapshot();
  renderTimeline(); renderTakes(); renderMixer();
  toast('Punch recorded into clip');
}
$('splitBtn').addEventListener('click', () => {
  if (!mixer || !selectedTrackId) { toast('Select a clip on the timeline first.'); return; }
  const track = mixer.getTrack(selectedTrackId);
  if (!track || !mixer.isPlaying) { toast('Play the mix and split at the point you want.'); return; }
  const splitAt = mixer.currentTimelineSec() - track.offsetSec + track.trimStart;
  if (splitAt <= track.trimStart || splitAt >= track.trimEnd) { toast('Playhead is outside this clip.'); return; }

  const partB = new Track({ name: `${track.name} (B)`, buffer: track.buffer, color: track.color, laneId: track.laneId });
  partB.trimStart = splitAt; partB.trimEnd = track.trimEnd;
  partB.offsetSec = track.offsetSec + (splitAt - track.trimStart);
  partB.gain = track.gain; partB.pan = track.pan;

  track.trimEnd = splitAt;
  mixer.addTrack(partB);
  pushUndoSnapshot();
  renderTimeline(); renderTakes(); renderMixer();
  toast('Clip split');
});
$('mergeBtn').addEventListener('click', async () => {
  const selectedEls = document.querySelectorAll('.clip.selected');
  if (selectedEls.length < 2) { toast('Select at least two clips (tap to select, shift not required) to merge.'); return; }
  const ids = Array.from(selectedEls).map((el) => el.dataset.trackId);
  const tracksToMerge = mixer.tracks.filter((t) => ids.includes(t.id));
  const rendered = await bounceTracksToBuffer(tracksToMerge);
  tracksToMerge.forEach((t) => mixer.removeTrack(t.id));
  const merged = new Track({ name: 'Merged', buffer: rendered });
  mixer.addTrack(merged);
  pushUndoSnapshot();
  renderTimeline(); renderTakes(); renderMixer();
  toast('Clips merged');
});

async function bounceTracksToBuffer(tracks) {
  const duration = tracks.reduce((max, t) => Math.max(max, t.offsetSec + t.duration), 0);
  const offlineCtx = new OfflineAudioContext(2, Math.ceil(duration * engine.ctx.sampleRate) + 1, engine.ctx.sampleRate);
  tracks.forEach((t) => {
    const rendered = t.renderTrimmedBuffer(offlineCtx);
    if (!rendered) return;
    const src = offlineCtx.createBufferSource();
    src.buffer = rendered;
    const g = offlineCtx.createGain(); g.gain.value = t.gain;
    const p = offlineCtx.createStereoPanner(); p.pan.value = t.pan;
    src.connect(g).connect(p).connect(offlineCtx.destination);
    src.start(t.offsetSec);
  });
  return offlineCtx.startRendering();
}

// ---------- Effects ----------
function applyFxFromUI() {
  if (!engine.effects) return;
  engine.effects.setEq(parseFloat($('eqLow').value), parseFloat($('eqMid').value), parseFloat($('eqHigh').value));
  engine.effects.setCompressorOn($('compSlider').value == '1');
  engine.effects.setLimiterOn($('limiterSlider').value == '1');
  engine.effects.setReverb($('reverbSlider').value / 100);
  engine.effects.setDelay($('delaySlider').value / 100);
  engine.effects.setModulation($('modSelect').value, $('modAmountSlider').value / 100);
  engine.effects.setSaturation($('satSlider').value / 100);
  engine.effects.setStereoWidth($('widthSlider').value / 100);
}
['eqLow', 'eqMid', 'eqHigh'].forEach((id) => {
  $(id).addEventListener('input', (e) => { $(`${id}Val`).textContent = `${e.target.value}dB`; applyFxFromUI(); });
});
$('compSlider').addEventListener('input', (e) => { $('compVal').textContent = e.target.value == '1' ? 'On' : 'Off'; applyFxFromUI(); });
$('limiterSlider').addEventListener('input', (e) => { $('limiterVal').textContent = e.target.value == '1' ? 'On' : 'Off'; applyFxFromUI(); });
$('reverbSlider').addEventListener('input', (e) => { $('reverbVal').textContent = `${e.target.value}%`; applyFxFromUI(); });
$('delaySlider').addEventListener('input', (e) => { $('delayVal').textContent = `${e.target.value}%`; applyFxFromUI(); });
$('modSelect').addEventListener('change', applyFxFromUI);
$('modAmountSlider').addEventListener('input', (e) => { $('modAmountVal').textContent = `${e.target.value}%`; applyFxFromUI(); });
$('satSlider').addEventListener('input', (e) => { $('satVal').textContent = `${e.target.value}%`; applyFxFromUI(); });
$('widthSlider').addEventListener('input', (e) => {
  const v = parseInt(e.target.value, 10);
  $('widthVal').textContent = v === 0 ? 'Center' : (v > 0 ? `R${v}` : `L${-v}`);
  applyFxFromUI();
});
$('pitchSlider').addEventListener('input', (e) => {
  const v = parseInt(e.target.value, 10);
  $('pitchVal').textContent = `${v > 0 ? '+' : ''}${v} st`;
});
$('presetSelect').addEventListener('change', (e) => {
  const p = FX_PRESETS[e.target.value];
  if (!p) return;
  $('eqLow').value = p.low; $('eqLowVal').textContent = `${p.low}dB`;
  $('eqMid').value = p.mid; $('eqMidVal').textContent = `${p.mid}dB`;
  $('eqHigh').value = p.high; $('eqHighVal').textContent = `${p.high}dB`;
  $('reverbSlider').value = p.reverb; $('reverbVal').textContent = `${p.reverb}%`;
  $('delaySlider').value = p.delay; $('delayVal').textContent = `${p.delay}%`;
  $('compSlider').value = p.comp; $('compVal').textContent = p.comp == 1 ? 'On' : 'Off';
  $('pitchSlider').value = p.pitch; $('pitchVal').textContent = `${p.pitch > 0 ? '+' : ''}${p.pitch} st`;
  applyFxFromUI();
});
$('bpmDetectBtn').addEventListener('click', () => {
  if (!mixer || !mixer.tracks.length) { toast('Record a take first.'); return; }
  const track = mixer.getTrack(selectedTrackId) || mixer.tracks[mixer.tracks.length - 1];
  const bpm = estimateBpm(track.buffer);
  $('bpmSlider').value = bpm;
  $('bpmVal').textContent = `${bpm} BPM (estimated)`;
  toast(`Estimated tempo: ~${bpm} BPM`);
});

// ---------- Lyrics ----------
$('lyricsShowBtn').addEventListener('click', () => {
  const raw = $('lyricsInput').value.trim();
  if (!raw) { $('lyricsInput').focus(); return; }
  lyricsDoc.setFromRawText(raw);
  lyricsDoc.key = $('keyInput').value.trim();
  lyricsDoc.chordsText = $('chordsInput').value.trim();
  renderLyricsLines();
  $('lyricsEditView').style.display = 'none';
  $('lyricsDisplayView').style.display = 'block';
  $('lyricsModeLabel').textContent = 'Reading';
  renderChordStrip();
});
$('lyricsEditBtn').addEventListener('click', () => {
  if (autoScroller) autoScroller.stop();
  tagger.stop();
  $('lyricsDisplayView').style.display = 'none';
  $('lyricsEditView').style.display = 'block';
});
$('lyricsClearBtn').addEventListener('click', () => { $('lyricsInput').value = ''; $('lyricsInput').focus(); });

function renderLyricsLines() {
  const container = $('lyricsText');
  container.innerHTML = lyricsDoc.lines.map((line, idx) => {
    const isEmpty = line.text.trim() === '';
    let cls = 'lyric-line';
    if (line.time !== null) cls += ' tagged';
    if (isEmpty) return `<div class="${cls}" data-idx="${idx}"></div>`;
    const hasWordTags = line.words && line.words.some((w) => !w.isSpace && w.time !== null);
    const inner = hasWordTags ? renderKaraokeLineHtml(line.words, escapeHtml) : escapeHtml(line.text);
    return `<div class="${cls}" data-idx="${idx}">${inner}</div>`;
  }).join('');
}

function renderChordStrip() {
  const keyText = lyricsDoc.key;
  const chordsRaw = lyricsDoc.chordsText;
  const chordStrip = $('chordStrip');
  if (!keyText && !chordsRaw) { chordStrip.style.display = 'none'; return; }
  const transposed = chordsRaw ? transposeChordLine(chordsRaw, transposeSemitones) : '';
  chordStrip.innerHTML = (keyText ? `<span class="key-badge">${escapeHtml(keyText)}</span>` : '') + escapeHtml(transposed);
  chordStrip.style.display = teleprompterOn ? 'none' : 'block';
}
$('transposeUpBtn').addEventListener('click', () => { transposeSemitones++; $('transposeVal').textContent = transposeSemitones; renderChordStrip(); });
$('transposeDownBtn').addEventListener('click', () => { transposeSemitones--; $('transposeVal').textContent = transposeSemitones; renderChordStrip(); });
$('teleprompterBtn').addEventListener('click', (e) => {
  teleprompterOn = !teleprompterOn;
  e.target.classList.toggle('on', teleprompterOn);
  $('lyricsSizeSlider').value = teleprompterOn ? 30 : 18;
  $('lyricsSizeSlider').dispatchEvent(new Event('input'));
  renderChordStrip();
});

$('lyricsSizeSlider').addEventListener('input', (e) => {
  $('lyricsText').style.fontSize = `${e.target.value}px`;
  $('lyricsSizeVal').textContent = `${e.target.value}px`;
});
$('scrollSpeedSlider').addEventListener('input', (e) => {
  $('scrollSpeedVal').textContent = AutoScroller.speedLabels[e.target.value];
  if (autoScroller) autoScroller.setSpeedIndex(parseInt(e.target.value, 10));
});
$('scrollResetBtn').addEventListener('click', () => { if (autoScroller) autoScroller.reset(); });
$('scrollToggleBtn').addEventListener('click', (e) => {
  if (!autoScroller) autoScroller = new AutoScroller($('lyricsBox'));
  autoScroller.setSpeedIndex(parseInt($('scrollSpeedSlider').value, 10));
  if (autoScroller.running) { autoScroller.stop(); e.target.textContent = '▶ Auto-scroll'; e.target.classList.remove('on'); }
  else { autoScroller.start(); e.target.textContent = '❚❚ Pause scroll'; e.target.classList.add('on'); }
});

$('tagStartBtn').addEventListener('click', () => {
  const idx = tagger.start();
  $('tagStartBtn').style.display = 'none';
  $('tapBtn').style.display = '';
  $('tagStopBtn').style.display = '';
  $('tagStatus').textContent = idx >= 0 ? `Listening — tap on: "${lyricsDoc.lines[idx].text}"` : '';
  renderLyricsLines();
});
$('tapBtn').addEventListener('click', () => {
  const { done, nextIdx } = tagger.tap();
  if (done) finishTagging();
  else { $('tagStatus').textContent = `Listening — tap on: "${lyricsDoc.lines[nextIdx].text}"`; renderLyricsLines(); }
});
$('tagStopBtn').addEventListener('click', finishTagging);
function finishTagging() {
  tagger.stop();
  $('tagStartBtn').style.display = '';
  $('tagStartBtn').textContent = '↻ Retag timestamps';
  $('tapBtn').style.display = 'none';
  $('tagStopBtn').style.display = 'none';
  $('previewTimingBtn').disabled = !lyricsDoc.isTagged;
  $('clearTagsBtn').disabled = !lyricsDoc.isTagged;
  $('tagStatus').textContent = lyricsDoc.isTagged ? 'Timestamps saved for this session.' : '';
  renderLyricsLines();
}
$('clearTagsBtn').addEventListener('click', () => {
  lyricsDoc.clearTags();
  $('previewTimingBtn').disabled = true;
  $('clearTagsBtn').disabled = true;
  renderLyricsLines();
});
$('previewTimingBtn').addEventListener('click', onPlayClick);

let lastKaraokeIdx = -1;
function updateKaraoke(elapsed) {
  if (singerModeActive) updateSingerModeDisplay(elapsed);
  if (!lyricsDoc.isTagged) return;
  const idx = lyricsDoc.activeIndexForElapsed(elapsed);
  if (idx !== lastKaraokeIdx) {
    lastKaraokeIdx = idx;
    document.querySelectorAll('.lyric-line').forEach((el) => el.classList.remove('active'));
    const el = document.querySelector(`.lyric-line[data-idx="${idx}"]`);
    if (el) {
      el.classList.add('active');
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }
  // Word-by-word sweep highlight: only for the currently active line, and
  // only if that line actually has word timestamps (cheap no-op otherwise).
  if (idx >= 0) {
    const line = lyricsDoc.lines[idx];
    if (line && line.words && line.words.some((w) => !w.isSpace && w.time !== null)) {
      const lineEl = document.querySelector(`.lyric-line[data-idx="${idx}"]`);
      if (lineEl) {
        const { activeWordIdx, progress } = wordProgressForLine(line.words, elapsed);
        applyKaraokeProgress(lineEl, activeWordIdx, progress);
      }
    }
  }
}

// ---------- Lyrics Phase 6: word-by-word karaoke tagging ----------
$('wordTagStartBtn').addEventListener('click', () => {
  const first = wordTagger.start();
  if (!first) { $('wordTagStatus').textContent = 'Nothing to tag — add lyrics first.'; return; }
  $('wordTagStartBtn').style.display = 'none';
  $('wordTapBtn').style.display = '';
  $('wordTagStopBtn').style.display = '';
  $('wordTagStatus').textContent = `Listening — tap on: "${lyricsDoc.lines[first.lineIdx].words[first.wordIdx].text}"`;
  renderLyricsLines();
});
$('wordTapBtn').addEventListener('click', () => {
  const { done, next } = wordTagger.tap();
  if (done) finishWordTagging();
  else {
    $('wordTagStatus').textContent = `Listening — tap on: "${lyricsDoc.lines[next.lineIdx].words[next.wordIdx].text}"`;
    renderLyricsLines();
  }
});
$('wordTagStopBtn').addEventListener('click', finishWordTagging);
function finishWordTagging() {
  wordTagger.stop();
  $('wordTagStartBtn').style.display = '';
  $('wordTagStartBtn').textContent = '↻ Retag word-by-word';
  $('wordTapBtn').style.display = 'none';
  $('wordTagStopBtn').style.display = 'none';
  $('clearWordTagsBtn').disabled = !lyricsDoc.isWordTagged;
  $('wordTagStatus').textContent = lyricsDoc.isWordTagged ? 'Word timestamps saved — karaoke sweep highlight is now active for tagged lines.' : '';
  renderLyricsLines();
}
$('clearWordTagsBtn').addEventListener('click', () => {
  lyricsDoc.clearWordTags();
  $('clearWordTagsBtn').disabled = true;
  $('wordTagStatus').textContent = '';
  renderLyricsLines();
});

// ---------- Lyrics Phase 6: .lrc import/export ----------
$('lrcImportBtn').addEventListener('click', () => $('lrcImportInput').click());
$('lrcImportInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  importLrcIntoDoc(lyricsDoc, text);
  $('lyricsInput').value = lyricsDoc.lines.map((l) => l.text).join('\n');
  $('keyInput').value = lyricsDoc.key;
  renderLyricsLines();
  toast(`Imported ${lyricsDoc.lines.length} line(s) from ${file.name}`);
  e.target.value = '';
});
$('lrcExportBtn').addEventListener('click', () => {
  if (!lyricsDoc.lines.length) { toast('Nothing to export — add lyrics first.'); return; }
  const lrcText = exportLrc(lyricsDoc, { title: $('projectNameInput') ? $('projectNameInput').value : '' });
  const blob = new Blob([lrcText], { type: 'text/plain' });
  downloadBlob(blob, `${($('projectNameInput') && $('projectNameInput').value) || 'lyrics'}.lrc`);
});

// ---------- Lyrics Phase 6: teleprompter mirror ----------
$('teleprompterMirrorBtn').addEventListener('click', (e) => {
  teleprompterMirrored = !teleprompterMirrored;
  e.target.classList.toggle('on', teleprompterMirrored);
  $('lyricsBox').classList.toggle('mirrored', teleprompterMirrored);
});

// ---------- Lyrics Phase 6: singer mode ----------
function updateSingerModeDisplay(elapsed) {
  const { currentText, nextText } = singerModeController.getDisplayLines(elapsed);
  $('singerModeCurrent').textContent = currentText || '';
  $('singerModeNext').textContent = nextText || '';
}
async function openSingerMode() {
  singerModeActive = true;
  $('singerModeOverlay').style.display = 'flex';
  updateSingerModeDisplay(mixer && mixer.isPlaying ? mixer.currentTimelineSec() : 0);
  const fsResult = await enterFullscreen($('singerModeOverlay'));
  const wakeResult = await requestWakeLock();
  const warnEl = $('singerModeWakeWarning');
  const warnings = [fsResult.ok ? null : fsResult.reason, wakeResult.ok ? null : wakeResult.reason].filter(Boolean);
  if (warnings.length) { warnEl.textContent = warnings.join(' '); warnEl.style.display = 'block'; }
  else warnEl.style.display = 'none';
}
function closeSingerMode() {
  singerModeActive = false;
  $('singerModeOverlay').style.display = 'none';
  exitFullscreen();
  releaseWakeLock();
}
$('singerModeBtn').addEventListener('click', openSingerMode);
$('singerModeCloseBtn').addEventListener('click', closeSingerMode);
document.addEventListener('fullscreenchange', () => {
  // If the user exits fullscreen via Esc/back-gesture rather than our
  // close button, make sure our own state (and wake lock) stays in sync.
  if (singerModeActive && !document.fullscreenElement) closeSingerMode();
});

// ---------- Lyrics Phase 6: inline chord editor ----------
function renderChordEditorLines() {
  const container = $('chordEditorLines');
  container.innerHTML = lyricsDoc.lines.map((line, idx) => {
    if (line.text.trim() === '') return '';
    return `<div class="chordline-row" data-line-idx="${idx}">${chordEditor.renderLineWithChords(idx, line.text, escapeHtml)}</div>`;
  }).join('');
}
$('chordEditorToggleBtn').addEventListener('click', (e) => {
  chordEditorOpen = !chordEditorOpen;
  $('chordEditorPanel').style.display = chordEditorOpen ? 'block' : 'none';
  e.target.classList.toggle('on', chordEditorOpen);
  if (chordEditorOpen) renderChordEditorLines();
});
// Clicking a lyric line in the chord editor places a chord at the nearest
// character position; clicking an existing chord badge edits/removes it.
$('chordEditorLines').addEventListener('click', (e) => {
  const chordBadge = e.target.closest('.chordline-chord');
  if (chordBadge) {
    const row = e.target.closest('.chordline-row');
    const lineIdx = parseInt(row.dataset.lineIdx, 10);
    const pos = parseInt(chordBadge.dataset.pos, 10);
    const next = prompt('Edit chord (leave blank to remove):', chordBadge.textContent);
    if (next === null) return;
    if (next.trim() === '') chordEditor.removeChord(lineIdx, pos);
    else chordEditor.addChord(lineIdx, pos, next.trim());
    renderChordEditorLines();
    return;
  }
  const lyricRow = e.target.closest('.chordline-lyric');
  if (lyricRow) {
    const lineIdx = parseInt(lyricRow.dataset.lineIdx, 10);
    const text = lyricsDoc.lines[lineIdx].text;
    // Estimate the clicked character offset from click-x vs element width
    // (monospace-safe approximation — good enough for placing a chord,
    // and can be nudged afterward by re-clicking the badge).
    const rect = lyricRow.getBoundingClientRect();
    const fraction = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
    const pos = Math.max(0, Math.min(text.length, Math.round(fraction * text.length)));
    const chord = prompt('Chord to place here (e.g. G, Am7, D/F#):', '');
    if (chord && chord.trim()) { chordEditor.addChord(lineIdx, pos, chord.trim()); renderChordEditorLines(); }
  }
});
$('transposeUpBtn').addEventListener('click', () => { chordEditor.transposeAll(1); if (chordEditorOpen) renderChordEditorLines(); });
$('transposeDownBtn').addEventListener('click', () => { chordEditor.transposeAll(-1); if (chordEditorOpen) renderChordEditorLines(); });

$('chordDetectFillBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.length) { toast('Record or import audio first.'); return; }
  $('chordEditorStatus').textContent = 'Analyzing mix for chords…';
  try {
    const mixdown = await mixer.renderMixdown();
    const result = await applyDetectedChordsToLyrics(lyricsDoc, chordEditor, mixdown);
    if (result.warning) $('chordEditorStatus').textContent = result.warning;
    else $('chordEditorStatus').textContent = `Placed ${result.applied} chord(s) on tagged lines (${result.method}).`;
    if (!chordEditorOpen) { chordEditorOpen = true; $('chordEditorPanel').style.display = 'block'; $('chordEditorToggleBtn').classList.add('on'); }
    renderChordEditorLines();
  } catch (err) {
    console.error('chord auto-fill failed', err);
    $('chordEditorStatus').textContent = 'Chord detection failed — see console for details.';
  }
});

// ---------- Export ----------
function renderExportFormats() {
  const wrap = $('exportFormatList');
  wrap.innerHTML = '';
  let selected = 'wav';
  EXPORT_FORMATS.forEach((fmt) => {
    const available = typeof fmt.available === 'function' ? fmt.available() : fmt.available;
    const btn = document.createElement('button');
    btn.textContent = fmt.label + (fmt.roadmap ? ' 🔒' : '');
    btn.disabled = !available;
    if (fmt.roadmap) btn.title = 'Roadmap — needs a bundled codec library, see README';
    btn.addEventListener('click', () => {
      selected = fmt.id;
      wrap.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
      btn.classList.add('on');
    });
    if (fmt.id === selected) btn.classList.add('on');
    wrap.appendChild(btn);
  });
  wrap.dataset.selected = selected;
  wrap.addEventListener('click', (e) => { if (e.target.tagName === 'BUTTON') wrap.dataset.selected = Array.from(wrap.children).find(b => b.classList.contains('on'))?.textContent; });
}
renderExportFormats();

$('exportBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.length) { toast('Nothing to export — record a take first.'); return; }
  const activeBtn = $('exportFormatList').querySelector('button.on');
  const fmt = EXPORT_FORMATS.find((f) => activeBtn && activeBtn.textContent.startsWith(f.label)) || EXPORT_FORMATS[0];
  $('exportStatus').textContent = 'Rendering…';
  try {
    const mixdown = await mixer.renderMixdown();
    const blob = await exportMixdown(mixdown, fmt.id, engine.ctx);
    downloadBlob(blob, `${projectName.replace(/\s+/g, '_')}.${fmt.id}`);
    $('exportStatus').textContent = 'Exported ✓';
  } catch (err) {
    $('exportStatus').textContent = err.message;
  }
});

// ---------- Phase 7: Stems / Video / Project ZIP export ----------
$('exportStemsBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.length) { toast('Nothing to export — record a take first.'); return; }
  const fmt = $('stemsFormatSelect').value;
  $('stemsExportStatus').textContent = 'Rendering stems…';
  try {
    // Phase 10: per-track stem rendering + ZIP packing is a rarely-used,
    // fairly heavy code path — only fetched when someone actually exports.
    const { exportStemsZip } = await import('./export/stems.js');
    const blob = await exportStemsZip(mixer.tracks, fmt, engine.ctx, {
      onProgress: (done, total) => { $('stemsExportStatus').textContent = `Rendering stems… ${done}/${total}`; }
    });
    downloadBlob(blob, `${projectName.replace(/\s+/g, '_')}_stems.zip`);
    $('stemsExportStatus').textContent = 'Exported ✓';
  } catch (err) {
    $('stemsExportStatus').textContent = err.message;
  }
});

$('exportVideoBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.length) { toast('Nothing to export — record a take first.'); return; }
  $('videoExportStatus').textContent = 'Rendering video…';
  try {
    const mixdown = await mixer.renderMixdown();
    // Phase 10: waveform-video rendering (canvas frame capture + WEBM mux)
    // is only fetched when the Video export button is actually used.
    const { exportWaveformVideo } = await import('./export/videoExport.js');
    const blob = await exportWaveformVideo(mixdown, engine.ctx, { title: projectName });
    downloadBlob(blob, `${projectName.replace(/\s+/g, '_')}.webm`);
    $('videoExportStatus').textContent = 'Exported ✓';
  } catch (err) {
    $('videoExportStatus').textContent = err.message;
  }
});

$('exportProjectZipBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.length) { toast('Nothing to export — record a take first.'); return; }
  $('projectZipExportStatus').textContent = 'Packing…';
  try {
    const project = await serializeProject();
    const blob = buildProjectZip(project);
    downloadBlob(blob, `${projectName.replace(/\s+/g, '_')}.rtzip`);
    $('projectZipExportStatus').textContent = 'Exported ✓';
  } catch (err) {
    $('projectZipExportStatus').textContent = err.message;
  }
});

$('importProjectZipBtn').addEventListener('click', () => $('importProjectZipInput').click());
$('importProjectZipInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    await ensureEngine();
    const project = await readProjectZip(file);
    await openProject(project);
    await saveProject(project);
    refreshProjectsList();
    toast('Project imported');
  } catch (err) {
    toast(`Import failed: ${err.message}`);
  }
  e.target.value = '';
});

// ---------- Projects / autosave ----------
$('projectNameInput').addEventListener('input', (e) => { projectName = e.target.value; });

async function serializeProject() {
  const tracks = [];
  if (mixer) {
    for (const t of mixer.tracks) {
      let blobArrayBuffer = null;
      if (t._takeBlob) blobArrayBuffer = await t._takeBlob.arrayBuffer();
      tracks.push({ meta: t.toJSON(), blob: blobArrayBuffer, mimeType: t._takeMime || 'audio/webm' });
    }
  }
  return {
    id: projectId,
    name: projectName,
    updatedAt: Date.now(),
    bpm: parseInt($('bpmSlider').value, 10),
    lyrics: { lines: lyricsDoc.lines, key: lyricsDoc.key, chordsText: lyricsDoc.chordsText },
    tracks,
    buses: mixer ? mixer.buses.map((b) => b.toJSON()) : [],
    lanes: timeline.view ? timeline.view.laneManager.toJSON() : pendingLaneData,
    loop: timeline.view ? timeline.view.loop.toJSON() : pendingLoopData
  };
}

$('saveProjectBtn').addEventListener('click', async () => {
  const project = await serializeProject();
  await saveProject(project);
  toast('Project saved');
  refreshProjectsList();
});

$('newProjectBtn').addEventListener('click', () => {
  if (!confirm('Start a new project? Unsaved changes will be lost.')) return;
  projectId = makeId('project');
  projectName = 'Untitled Song';
  $('projectNameInput').value = projectName;
  if (mixer) { mixer.tracks = []; mixer.buses = []; }
  lyricsDoc.lines = [];
  timeline.view = null;
  pendingLaneData = null;
  pendingLoopData = null;
  renderTakes(); renderMixer(); renderTimeline(); renderLyricsLines();
});

let projectsFilterFavoritesOnly = false;

async function refreshProjectsList() {
  const list = $('projectsList');
  let projects = await listProjects();
  if (projectsFilterFavoritesOnly) projects = projects.filter((p) => !!p.favorite);
  list.innerHTML = '';
  $('projectsEmptyState').style.display = projects.length ? 'none' : '';
  projects.forEach((p) => {
    const item = document.createElement('div');
    item.className = 'take-item';
    item.innerHTML = `<div class="take-info"><div class="take-name">${p.favorite ? '★ ' : ''}${escapeHtml(p.name)}</div><div class="take-meta">${new Date(p.updatedAt).toLocaleString()} · ${p.tracks.length} track(s)</div></div>`;
    const btns = document.createElement('div');
    btns.className = 'row';
    btns.append(
      mkBtn('📂 Open', () => openProject(p)),
      mkBtn(p.favorite ? '★' : '☆', async () => { await setFavorite(p.id, !p.favorite); refreshProjectsList(); }),
      mkBtn('🕒 History', () => openVersionHistory(p)),
      mkBtn('🗑', async () => { if (!confirm(`Delete "${p.name}"? This can't be undone.`)) return; await deleteProject(p.id); refreshProjectsList(); })
    );
    item.appendChild(btns);
    list.appendChild(item);
  });
}

$('showFavoritesBtn').addEventListener('click', () => {
  projectsFilterFavoritesOnly = true;
  $('showFavoritesBtn').classList.add('on');
  $('showAllProjectsBtn').classList.remove('on');
  refreshProjectsList();
});
$('showAllProjectsBtn').addEventListener('click', () => {
  projectsFilterFavoritesOnly = false;
  $('showAllProjectsBtn').classList.add('on');
  $('showFavoritesBtn').classList.remove('on');
  refreshProjectsList();
});

async function openVersionHistory(project) {
  const versions = await listVersionsForProject(project.id);
  $('versionHistoryProjectName').textContent = project.name;
  const list = $('versionHistoryList');
  list.innerHTML = '';
  if (!versions.length) {
    list.innerHTML = '<div class="empty-state">No saved versions yet — versions are captured automatically every few minutes while you work.</div>';
  } else {
    versions.forEach((v) => {
      const item = document.createElement('div');
      item.className = 'take-item';
      item.innerHTML = `<div class="take-info"><div class="take-name">${new Date(v.snapshotAt).toLocaleString()}</div><div class="take-meta">${v.tracks.length} track(s)</div></div>`;
      const btns = document.createElement('div');
      btns.className = 'row';
      btns.append(mkBtn('⏪ Restore', async () => {
        if (!confirm('Restore this version? Your current unsaved state in the editor will be replaced.')) return;
        const full = await loadVersion(v.versionId);
        await openProject(full);
        await saveProject(full);
        $('versionHistoryPanel').style.display = 'none';
        toast('Version restored');
      }));
      item.appendChild(btns);
      list.appendChild(item);
    });
  }
  $('versionHistoryPanel').style.display = 'block';
}
$('closeVersionHistoryBtn').addEventListener('click', () => { $('versionHistoryPanel').style.display = 'none'; });

$('backupAllBtn').addEventListener('click', async () => {
  $('backupStatus').textContent = 'Backing up…';
  try {
    // Phase 10: the whole-library backup ZIP builder is only fetched when
    // someone actually presses "Backup all".
    const { exportFullBackup } = await import('./storage/backup.js');
    const blob = await exportFullBackup();
    downloadBlob(blob, `reeltape_backup_${new Date().toISOString().slice(0, 10)}.zip`);
    $('backupStatus').textContent = 'Backed up ✓';
  } catch (err) {
    $('backupStatus').textContent = err.message;
  }
});
$('restoreAllBtn').addEventListener('click', () => $('restoreAllInput').click());
$('restoreAllInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  $('backupStatus').textContent = 'Restoring…';
  try {
    const { importFullBackup } = await import('./storage/backup.js');
    const count = await importFullBackup(file);
    $('backupStatus').textContent = `Restored ${count} project(s) ✓`;
    refreshProjectsList();
  } catch (err) {
    $('backupStatus').textContent = err.message;
  }
  e.target.value = '';
});

async function openProject(project) {
  await ensureEngine();
  projectId = project.id;
  projectName = project.name;
  $('projectNameInput').value = projectName;
  $('bpmSlider').value = project.bpm || 100;
  $('bpmSlider').dispatchEvent(new Event('input'));

  mixer.tracks = [];
  mixer.buses = (project.buses || []).map((b) => Bus.fromJSON(b));
  for (const t of project.tracks) {
    if (!t.blob) continue;
    const buffer = await engine.ctx.decodeAudioData(t.blob.slice(0));
    const track = new Track({ name: t.meta.name, buffer });
    Object.assign(track, t.meta, { buffer });
    track.restoreAutomation(); // turn saved plain-object lanes back into AutomationLane instances
    mixer.addTrack(track);
  }
  lyricsDoc.lines = project.lyrics.lines || [];
  lyricsDoc.key = project.lyrics.key || '';
  lyricsDoc.chordsText = project.lyrics.chordsText || '';
  $('keyInput').value = lyricsDoc.key;
  $('chordsInput').value = lyricsDoc.chordsText;
  renderLyricsLines();

  // Lanes/groups/loop restore into whatever timeline view exists next; if the
  // timeline tab hasn't been opened yet this session, stash it for when it is.
  pendingLaneData = project.lanes || null;
  pendingLoopData = project.loop || null;
  timeline.view = null;

  renderTakes(); renderMixer(); renderTimeline();
  switchTab('mixer');
  toast('Project loaded');
}

const autoSaver = new AutoSaver(() => null); // placeholder swapped below (needs async snapshot)
autoSaver.saveNow = async function () {
  if (!mixer || !mixer.tracks.length) return;
  const project = await serializeProject();
  await saveProject(project);
  this.lastSavedAt = project.updatedAt;
  $('autosaveStatus').textContent = `Autosaved ${new Date(project.updatedAt).toLocaleTimeString()}`;
};
autoSaver.saveVersionNow = async function () {
  if (!mixer || !mixer.tracks.length) return;
  const project = await serializeProject();
  await saveProject(project);
  await saveVersionSnapshot(project);
  this.lastSavedAt = project.updatedAt;
  this.lastVersionAt = project.updatedAt;
  $('autosaveStatus').textContent = `Autosaved + version saved ${new Date(project.updatedAt).toLocaleTimeString()}`;
};
autoSaver.start();

// ---------- Undo / redo ----------
function pushUndoSnapshot() {
  if (!mixer) return;
  undoStack.push(mixer.tracks.map((t) => ({ ...t.toJSON(), _ref: t })));
  $('undoBtn').disabled = !undoStack.canUndo();
  $('redoBtn').disabled = !undoStack.canRedo();
}
function applySnapshot(snapshot) {
  if (!snapshot || !mixer) return;
  snapshot.forEach((s) => {
    const track = s._ref;
    if (!track) return;
    Object.assign(track, { offsetSec: s.offsetSec, trimStart: s.trimStart, trimEnd: s.trimEnd, gain: s.gain, pan: s.pan, muted: s.muted, solo: s.solo, fadeIn: s.fadeIn, fadeOut: s.fadeOut });
  });
  renderMixer(); renderTimeline(); renderTakes();
}
$('undoBtn').addEventListener('click', () => { applySnapshot(undoStack.undo()); $('undoBtn').disabled = !undoStack.canUndo(); $('redoBtn').disabled = !undoStack.canRedo(); });
$('redoBtn').addEventListener('click', () => { applySnapshot(undoStack.redo()); $('undoBtn').disabled = !undoStack.canUndo(); $('redoBtn').disabled = !undoStack.canRedo(); });

// ---------- Shortcuts ----------
$('shortcutsList').innerHTML = DEFAULT_SHORTCUT_HINTS.map(([k, d]) => `<div class="row between"><span class="badge">${k}</span><span>${d}</span></div>`).join('');
installShortcuts({
  ' ': () => onPlayClick(),
  'r': () => (takeRecorderHolder.current ? onStopClick() : onRecordClick()),
  'm': () => { const t = mixer && mixer.getTrack(selectedTrackId); if (t) { t.muted = !t.muted; mixer.refreshLiveMix(); renderMixer(); } },
  's': () => { const t = mixer && mixer.getTrack(selectedTrackId); if (t) { t.solo = !t.solo; mixer.refreshLiveMix(); renderMixer(); } },
  'mod+z': () => $('undoBtn').click(),
  'mod+shift+z': () => $('redoBtn').click(),
  'mod+s': () => $('saveProjectBtn').click()
});

// ---------- Toast ----------
let toastTimer = null;
function toast(msg) {
  let el = document.querySelector('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.display = 'none'; }, 2600);
}

// ==================== MIDI Studio (Phase 4) ====================
let midiClips = [];
let currentMidiClip = null;
let midiPlayer = null;
let pianoRoll = null;
let pianoKeyboardUI = null;
let liveInstrument = null;
let liveInstrumentType = null;
let samplerBuffer = null;
let samplerRoot = 60;
let midiRecorder = new MidiRecorder();
let midiInputManager = null;
let drumPattern = new DrumPattern();
let stepSequencer = null;
let midiStudioInited = false;
let midiKeyboardBaseNote = 48;

function currentMidiBpm() {
  return metronome ? metronome.bpm : parseInt($('bpmSlider') ? $('bpmSlider').value : '100', 10);
}

async function initMidiStudioOnce() {
  await ensureEngine();
  if (midiStudioInited) { renderMidiClipSelect(); renderDrumGrid(); return; }
  midiStudioInited = true;

  midiPlayer = new MidiClipPlayer(engine.ctx, mixer.master);
  midiPlayer.onPosition = (beat) => { if (pianoRoll) pianoRoll.setPlayhead(beat); };

  stepSequencer = new StepSequencer(engine.ctx, mixer.master);
  stepSequencer.pattern = drumPattern;
  stepSequencer.onStep = (i) => highlightDrumStep(i);

  if (midiClips.length === 0) addNewMidiClip();

  pianoRoll = new PianoRollEditor($('pianoRollCanvas'), $('pianoRollVelocity'), currentMidiClip);
  pianoRoll.onChange = () => {}; // clip is mutated in place; nothing else to sync

  pianoKeyboardUI = new PianoKeyboardUI($('pianoKeyboard'), { baseNote: midiKeyboardBaseNote, octaves: 3 });
  pianoKeyboardUI.onNoteOn = (note, vel) => handleLiveNoteOn(note, vel);
  pianoKeyboardUI.onNoteOff = (note) => handleLiveNoteOff(note);

  setupMidiHardwareInput();
  bindMidiStudioControls();
  ensureLiveInstrument();
  renderMidiClipSelect();
  renderDrumGrid();
}

function ensureLiveInstrument() {
  const type = $('midiInstrumentSelect').value;
  if (liveInstrument && liveInstrumentType === type) return liveInstrument;
  if (liveInstrument) liveInstrument.allNotesOff && liveInstrument.allNotesOff();
  if (type === 'sampler') {
    const s = new Sampler(engine.ctx, mixer.master);
    s.buffer = samplerBuffer;
    s.rootNote = samplerRoot;
    liveInstrument = s;
  } else {
    liveInstrument = createInstrument(type, engine.ctx, mixer.master);
  }
  liveInstrumentType = type;
  return liveInstrument;
}

function handleLiveNoteOn(note, velocity) {
  const inst = ensureLiveInstrument();
  inst.noteOn(note, velocity);
  if ($('midiRecordArmToggle').checked) midiRecorder.noteOn(note, velocity);
}
function handleLiveNoteOff(note) {
  if (liveInstrument) liveInstrument.noteOff(note);
  if ($('midiRecordArmToggle').checked) {
    midiRecorder.noteOff(note);
    pianoRoll.render();
  }
}

function setupMidiHardwareInput() {
  if (!isWebMidiSupported()) {
    $('midiHardwareStatus').textContent = 'Web MIDI not supported in this browser';
    return;
  }
  midiInputManager = new MidiInputManager();
  midiInputManager.onNoteOn = (pitch, vel) => handleLiveNoteOn(pitch, vel);
  midiInputManager.onNoteOff = (pitch) => handleLiveNoteOff(pitch);
  midiInputManager.init().then((ok) => {
    if (!ok) return;
    const names = midiInputManager.listInputs().map((i) => i.name);
    $('midiHardwareStatus').textContent = names.length ? `MIDI in: ${names.join(', ')}` : 'No MIDI devices connected';
  });
}

function addNewMidiClip() {
  const clip = new MidiClip({ name: `MIDI ${midiClips.length + 1}` });
  midiClips.push(clip);
  currentMidiClip = clip;
  if (pianoRoll) pianoRoll.setClip(clip);
  renderMidiClipSelect();
}

function renderMidiClipSelect() {
  const sel = $('midiClipSelect');
  sel.innerHTML = midiClips.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
  if (currentMidiClip) sel.value = currentMidiClip.id;
}

function selectMidiClip(id) {
  const clip = midiClips.find((c) => c.id === id);
  if (!clip) return;
  currentMidiClip = clip;
  $('midiInstrumentSelect').value = clip.instrument;
  if (pianoRoll) pianoRoll.setClip(clip);
  ensureLiveInstrument();
}

function renderDrumGrid() {
  const grid = $('drumGrid');
  grid.innerHTML = '';
  grid.style.display = 'grid';
  grid.style.gridTemplateColumns = `90px repeat(${drumPattern.steps}, 1fr)`;
  grid.style.gap = '3px';
  DRUM_PADS.forEach((pad) => {
    const label = document.createElement('div');
    label.textContent = pad;
    label.className = 'badge';
    grid.appendChild(label);
    for (let i = 0; i < drumPattern.steps; i++) {
      const cell = document.createElement('button');
      cell.className = 'drum-step' + (drumPattern.tracks[pad][i] ? ' on' : '') + (i % 4 === 0 ? ' beat' : '');
      cell.dataset.pad = pad;
      cell.dataset.step = String(i);
      cell.addEventListener('click', () => {
        drumPattern.toggle(pad, i);
        cell.classList.toggle('on');
      });
      grid.appendChild(cell);
    }
  });
}

function highlightDrumStep(stepIndex) {
  document.querySelectorAll('.drum-step').forEach((el) => el.classList.remove('playing'));
  document.querySelectorAll(`.drum-step[data-step="${stepIndex}"]`).forEach((el) => el.classList.add('playing'));
}

let midiControlsBound = false;
function bindMidiStudioControls() {
  if (midiControlsBound) return;
  midiControlsBound = true;

  $('midiClipSelect').addEventListener('change', (e) => selectMidiClip(e.target.value));
  $('midiNewClipBtn').addEventListener('click', addNewMidiClip);
  $('midiDeleteClipBtn').addEventListener('click', () => {
    if (midiClips.length <= 1) { toast('Keep at least one MIDI clip.'); return; }
    midiClips = midiClips.filter((c) => c.id !== currentMidiClip.id);
    currentMidiClip = midiClips[0];
    pianoRoll.setClip(currentMidiClip);
    renderMidiClipSelect();
  });

  $('midiInstrumentSelect').addEventListener('change', (e) => {
    currentMidiClip.instrument = e.target.value;
    $('midiSamplerFile').style.display = e.target.value === 'sampler' ? '' : 'none';
    $('midiSamplerLoadBtn').style.display = e.target.value === 'sampler' ? '' : 'none';
    ensureLiveInstrument();
  });

  $('midiSamplerLoadBtn').addEventListener('click', () => $('midiSamplerFile').click());
  $('midiSamplerFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    await ensureEngine();
    const s = liveInstrument instanceof Sampler ? liveInstrument : new Sampler(engine.ctx, mixer.master);
    await s.loadFile(file);
    samplerBuffer = s.buffer;
    samplerRoot = s.rootNote;
    liveInstrument = s;
    liveInstrumentType = 'sampler';
    $('midiSamplerName').textContent = file.name;
    toast(`Loaded sample: ${file.name}`);
  });

  $('midiPlayBtn').addEventListener('click', () => {
    midiPlayer.loop = $('midiLoopToggle').checked;
    midiPlayer.load(currentMidiClip, currentMidiClip.instrument === 'sampler' ? null : currentMidiClip.instrument);
    if (currentMidiClip.instrument === 'sampler') {
      const s = new Sampler(engine.ctx, mixer.master);
      s.buffer = samplerBuffer; s.rootNote = samplerRoot;
      midiPlayer.instrument = s;
    }
    midiPlayer.start(currentMidiBpm());
  });
  $('midiStopBtn').addEventListener('click', () => midiPlayer.stop());

  $('midiSnapSelect').addEventListener('change', (e) => { pianoRoll.snap = parseFloat(e.target.value); });
  $('midiToolSelect').addEventListener('change', (e) => pianoRoll.setTool(e.target.value));
  $('midiClearBtn').addEventListener('click', () => { currentMidiClip.clearNotes(); pianoRoll.render(); });

  $('midiOctaveUpBtn').addEventListener('click', () => { midiKeyboardBaseNote = Math.min(96, midiKeyboardBaseNote + 12); pianoKeyboardUI.setBaseNote(midiKeyboardBaseNote); });
  $('midiOctaveDownBtn').addEventListener('click', () => { midiKeyboardBaseNote = Math.max(12, midiKeyboardBaseNote - 12); pianoKeyboardUI.setBaseNote(midiKeyboardBaseNote); });

  $('midiRecordArmToggle').addEventListener('change', (e) => {
    if (e.target.checked) midiRecorder.arm(currentMidiClip, currentMidiBpm());
    else midiRecorder.disarm();
  });

  $('midiBounceBtn').addEventListener('click', async () => {
    if (!currentMidiClip.notes.length) { toast('This clip has no notes yet.'); return; }
    toast('Rendering MIDI clip to audio…');
    try {
      const buffer = await bounceClipToBuffer(currentMidiClip, currentMidiBpm(), {
        sampleRate: engine.ctx.sampleRate,
        samplerBuffer: currentMidiClip.instrument === 'sampler' ? samplerBuffer : undefined,
        samplerRoot: currentMidiClip.instrument === 'sampler' ? samplerRoot : undefined
      });
      const track = new Track({ name: currentMidiClip.name, buffer, color: currentMidiClip.color });
      mixer.addTrack(track);
      pushUndoSnapshot();
      renderTakes(); renderMixer(); renderTimeline();
      toast(`"${currentMidiClip.name}" bounced to a new track — plug it into the mixer/FX as usual.`);
    } catch (err) {
      console.error('MIDI bounce failed', err);
      toast('Bounce failed — see console for details.');
    }
  });

  $('drumPlayBtn').addEventListener('click', () => {
    stepSequencer.pattern = drumPattern;
    drumPattern.bpm = currentMidiBpm();
    stepSequencer.start();
  });
  $('drumStopBtn').addEventListener('click', () => stepSequencer.stop());
  $('drumStepsSelect').addEventListener('change', (e) => { drumPattern.setSteps(parseInt(e.target.value, 10)); renderDrumGrid(); });
  $('drumClearBtn').addEventListener('click', () => { drumPattern = new DrumPattern({ steps: drumPattern.steps, bpm: currentMidiBpm() }); stepSequencer.pattern = drumPattern; renderDrumGrid(); });

  $('drumBounceBtn').addEventListener('click', async () => {
    const anyStep = DRUM_PADS.some((p) => drumPattern.tracks[p].some((v) => v));
    if (!anyStep) { toast('This pattern is empty.'); return; }
    toast('Rendering drum pattern to audio…');
    try {
      const bpm = currentMidiBpm();
      const spb16 = (60 / bpm) / 4;
      const totalSeconds = drumPattern.steps * spb16 + 1.5;
      const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const offline = new OfflineCtx(2, Math.ceil(totalSeconds * engine.ctx.sampleRate), engine.ctx.sampleRate);
      for (let i = 0; i < drumPattern.steps; i++) {
        const t = i * spb16;
        DRUM_PADS.forEach((pad) => { if (drumPattern.tracks[pad][i]) playDrumSound(offline, offline.destination, pad, 0.9, t); });
      }
      const buffer = await offline.startRendering();
      const track = new Track({ name: 'Drum Pattern', buffer });
      mixer.addTrack(track);
      pushUndoSnapshot();
      renderTakes(); renderMixer(); renderTimeline();
      toast('Drum pattern bounced to a new track.');
    } catch (err) {
      console.error('Drum bounce failed', err);
      toast('Bounce failed — see console for details.');
    }
  });
}

// ==================== Phase 9: Floating Mixer + Piano panels ====================
// Native-app-style overlays that stay usable while the person is on the
// Timeline (or any other tab) — no separate state, they read/write the
// exact same Mixer/Track objects and the exact same live instrument as
// the full Mixer and MIDI Studio tabs, so nothing here can drift out of
// sync with the main views.

const floatingMixerPanel = new FloatingPanel({ title: 'Mixer', icon: '🎚', x: 16, y: 84 });
const floatingPianoPanel = new FloatingPanel({ title: 'Piano', icon: '🎹', x: 16, y: 84 });

function renderFloatingMixer() {
  const wrap = document.createElement('div');
  if (!mixer || !mixer.tracks.length) {
    wrap.className = 'empty-state';
    wrap.textContent = 'Record a take to see it here.';
    floatingMixerPanel.mount(wrap);
    return;
  }
  mixer.tracks.forEach((track) => {
    const row = document.createElement('div');
    row.className = 'mini-strip';

    const name = document.createElement('div');
    name.className = 'mini-strip-name';
    name.textContent = track.name;

    const vol = document.createElement('input');
    vol.type = 'range'; vol.min = 0; vol.max = 150; vol.value = track.gain * 100;
    vol.title = `Volume — ${track.name}`;
    vol.addEventListener('input', () => { track.gain = vol.value / 100; mixer.refreshLiveMix(); });

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button'; muteBtn.className = 'mini-toggle' + (track.muted ? ' on-mute' : ''); muteBtn.textContent = 'M';
    muteBtn.addEventListener('click', () => {
      track.muted = !track.muted; mixer.refreshLiveMix();
      muteBtn.classList.toggle('on-mute', track.muted);
      renderMixer(); // keep the full Mixer tab's strip state in sync too
    });

    const soloBtn = document.createElement('button');
    soloBtn.type = 'button'; soloBtn.className = 'mini-toggle' + (track.solo ? ' on-solo' : ''); soloBtn.textContent = 'S';
    soloBtn.addEventListener('click', () => {
      track.solo = !track.solo; mixer.refreshLiveMix();
      soloBtn.classList.toggle('on-solo', track.solo);
      renderMixer();
    });

    row.append(name, vol, muteBtn, soloBtn);
    wrap.appendChild(row);
  });
  floatingMixerPanel.mount(wrap);
}

$('floatingMixerBtn').addEventListener('click', async () => {
  await ensureEngine();
  renderFloatingMixer();
  floatingMixerPanel.toggle();
  $('floatingMixerBtn').classList.toggle('active', floatingMixerPanel.visible);
});

let floatingPianoUI = null;
function buildFloatingPiano() {
  const wrap = document.createElement('div');

  const controls = document.createElement('div');
  controls.className = 'floating-piano-controls';
  const octDown = document.createElement('button'); octDown.type = 'button'; octDown.textContent = '⬇ Oct';
  const octUp = document.createElement('button'); octUp.type = 'button'; octUp.textContent = '⬆ Oct';
  controls.append(octDown, octUp);

  const keysHost = document.createElement('div');
  keysHost.id = 'floatingPianoKeys';
  keysHost.style.position = 'relative';
  keysHost.style.height = '90px';

  wrap.append(controls, keysHost);
  floatingPianoPanel.mount(wrap);

  // Reuses the exact same note-handling path as the MIDI Studio tab's
  // on-screen keyboard, so notes play through whichever instrument is
  // currently selected there (or the default synth) and still get
  // recorded if "Arm for recording" is checked.
  floatingPianoUI = new PianoKeyboardUI(keysHost, { baseNote: 60, octaves: 2 });
  floatingPianoUI.onNoteOn = (note, vel) => handleLiveNoteOn(note, vel);
  floatingPianoUI.onNoteOff = (note) => handleLiveNoteOff(note);
  let base = 60;
  octDown.addEventListener('click', () => { base = Math.max(12, base - 12); floatingPianoUI.setBaseNote(base); });
  octUp.addEventListener('click', () => { base = Math.min(96, base + 12); floatingPianoUI.setBaseNote(base); });
}

$('floatingPianoBtn').addEventListener('click', async () => {
  await ensureEngine();
  ensureLiveInstrument();
  if (!floatingPianoUI) buildFloatingPiano();
  floatingPianoPanel.toggle();
  $('floatingPianoBtn').classList.toggle('active', floatingPianoPanel.visible);
});

// ---------- Initial paint ----------
renderTakes();
refreshProjectsList();
