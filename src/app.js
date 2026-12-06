import { getMeterLoopDelay } from './utils/performance.js';
import { AudioEngine, MicrophoneError, MIC_STATE } from './audio/engine.js';
import { escapeHtml } from './utils/escapeHtml.js';
import { midiClipOptionsHtml } from './midi/clipOptions.js';
import { registerAudioAsset, invalidateAudioAsset, collectProjectAudioRefs, restoreProjectTracks, describeFailedTracks } from './storage/audioAssets.js';
import { acquireRecordingStream } from './recording/recordingAccess.js';
import { serializeMidiState, deserializeMidiState, hasMidiContent, emptyMidiState } from './midi/midiState.js';
import { FX_PRESETS } from './audio/effects.js';
import { TakeRecorder } from './recording/recorder.js';
import { Metronome } from './recording/metronome.js';
import { punchSplice } from './recording/punch.js';
import { Mixer } from './mixer/mixer.js';
import { analyzeLoudness, analyzeSpectrum, renderMasteredBuffer } from './mastering/masteringStudio.js';
import { audioBufferToWavBlob } from './export/wav.js';
import { AutomationLane } from './mixer/automation.js';
import { Track } from './mixer/track.js';
import { Bus } from './mixer/bus.js';
import { LyricsDoc, TimestampTagger, WordTimestampTagger, sanitizeLyricsState } from './lyrics/lyrics.js';
import { AutoScroller } from './lyrics/autoscroll.js';
import { transposeChordLine } from './lyrics/chords.js';
import { wordProgressForLine, renderKaraokeLineHtml, applyKaraokeProgress } from './lyrics/karaoke.js';
import { exportLrc, importLrcIntoDoc } from './lyrics/lrc.js';
import { ChordEditor } from './lyrics/chordEditor.js';
import { applyDetectedChordsToLyrics } from './lyrics/chordDetectionBridge.js';
import { SingerModeController, enterFullscreen, exitFullscreen, requestWakeLock, releaseWakeLock } from './lyrics/singerMode.js';
import { EXPORT_FORMATS, exportMixdown, downloadBlob } from './export/exportManager.js';
import { normalizeReleaseMetadata, applyAudioMetadata } from './export/metadata.js';
import { getPublishPreset, analyzeExportBuffer, loadPublishHistory, savePublishHistory, appendPublishHistory } from './export/publishing.js';
import { buildProjectZipAsync, readProjectZip } from './export/projectZip.js';
import { getStorageReport, collectGarbage, recoverStorage, verifyAllAssets, findAssetOwners } from './storage/audioStore.js';
import { migrateAllPending, getMigrationStatus } from './storage/migration.js';
import {
  saveProject, loadProject, deleteProject, listProjectSummaries, renameProject, duplicateProject,
  setFavorite, saveVersionSnapshot, listVersionsForProject, loadVersion
} from './storage/projectStore.js';
import {
  validateProjectName, uniqueProjectName, copyName, getTemplate, pickLandingTab, validateProjectRecord, summarizeProject,
  computeAudioPeaks, computeMidiPeaks, projectDuration, DEFAULT_PROJECT_NAME
} from './storage/projectSummary.js';
import { ProjectHub } from './ui/projectHub.js';
import { confirmDialog, promptDialog } from './ui/ds/dialog.js';
import { emptyState } from './ui/ds/state.js';
import { AutoSaver, describeSaveStatus } from './storage/autosave.js';
import { classifySaveError, audioBytesOf } from './storage/saveErrors.js';
import { restoreVersionSafely } from './storage/versionRestore.js';
import { drawLiveWaveform, drawStaticWaveformAsync } from './ui/waveform.js';
import { updateVuNeedle } from './ui/vuMeter.js';
import { createChannelMeterUI } from './ui/mixerPro.js';
import { EFFECT_REGISTRY, hasEffectType } from './effects/index.js';
import { describeSkippedEffects } from './effects/skipMessages.js';
import { TimelineView } from './ui/timeline.js';
import { LaneManager } from './timeline/lanes.js';
import { LoopRegion } from './timeline/loopRegion.js';
import { installShortcuts, DEFAULT_SHORTCUT_HINTS } from './ui/shortcuts.js';
import { initTheme, toggleTheme } from './ui/theme.js';
import { initTooltips } from './ui/ds/tooltip.js';
import { showToast } from './ui/ds/toast.js';
import { initTabs } from './ui/ds/tabs.js';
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
import { importStandardMidiFile, exportStandardMidiFile } from './midi/standardMidiFile.js';
import { attachPinchZoom } from './mobile/gestures.js';
import { FloatingPanel } from './mobile/floatingPanel.js';
import { initMobileSwipeTabs, bindOrientationClass } from './mobile/mobileNav.js';
import { initPlugins, pluginManager } from './plugins/index.js';
import { mountPluginPanel } from './ui/pluginPanel.js';
import { getCompatibilityReport } from './platform/compatibility.js';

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
let projectName = DEFAULT_PROJECT_NAME;

const timeline = { view: null };
let pendingLaneData = null;
let pendingLoopData = null;
let autoSaver = null; // created in the Projects/autosave section; declared early so resetWorkspace can reach it

// ---------- Tabs ----------
document.querySelectorAll('#tabs button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    btn.classList.add('active');
    $(`view-${btn.dataset.tab}`).classList.add('active');
    if (btn.dataset.tab === 'timeline') renderTimeline();
    if (btn.dataset.tab === 'mixer') renderMixer();
    if (btn.dataset.tab === 'home') refreshHome();
    if (btn.dataset.tab === 'midi') initMidiStudioOnce();
    if (btn.dataset.tab === 'ai') initAiStudioOnce();
    if (btn.dataset.tab === 'plugins') mountPluginPanel($('pluginPanelRoot'));
    if (btn.dataset.tab === 'projects') renderCompatibilityReport();
  });
});

// ---------- Theme ----------
$('themeToggleBtn').addEventListener('click', toggleTheme);
// Design-system foundations: accessible tab semantics, shared tooltip, theme-aware canvas repaint.
initTabs($('tabs'), { panelFor: (t) => $(`view-${t}`) });
initTooltips();
window.addEventListener('reeltape:themechange', () => { if (typeof pianoRoll !== 'undefined' && pianoRoll) pianoRoll.render(); });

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

// Phase 3 (Task 4): a missing/disabled plugin effect never blocks playback or export; the user is
// told once per effect per project when playing, and every time for a render/export (because the
// result differs from their mix). The project's insert settings are never modified.
const warnedMissingEffects = new Set();
function handleEffectsSkipped(skipped, phase) {
  const keyOf = (s) => `${projectId}|${s.ownerId}|${s.type}|${s.reason}`;
  const fresh = phase === 'render' ? skipped : skipped.filter((s) => !warnedMissingEffects.has(keyOf(s)));
  if (!fresh.length) return;
  fresh.forEach((s) => warnedMissingEffects.add(keyOf(s)));
  toast(describeSkippedEffects(fresh, phase), 'warning');
}

// ---------- Audio init (lazy, on first mic-needing action) ----------
// Audio engine WITHOUT the microphone: AudioContext, effects chain, mixer and
// metronome. Everything except live recording depends only on this, so
// playback, MIDI and opening saved projects never trigger a permission prompt.
// Sync init keeps AudioContext creation inside the caller's user gesture.
async function ensureAudio() {
  if (engine.ready && mixer) return;
  engine.initContext();
  if (!mixer) {
    mixer = new Mixer(engine.ctx);
    mixer.onEffectsSkipped = handleEffectsSkipped;
    mixer.onRoutingIssues = ({ before }) => toast(`Mixer repaired ${before.issues.length} invalid routing connection(s). Review track routing and aux sends.`, 'warning');
    metronome = new Metronome(engine.ctx);
    metronome.setBpm(parseInt($('bpmSlider').value, 10));
    applyFxFromUI();
    requestAnimationFrame(drawLoop);
  }
}

// Microphone: requested only when a feature needs live input (recording,
// punch-in, input monitoring). Failure leaves everything else working and
// tells the user what happened.
const MIC_NOTE_TEXT = {
  [MIC_STATE.IDLE]: 'Mic access needed — tap Record to allow',
  [MIC_STATE.REQUESTING]: 'Waiting for microphone permission…',
  [MIC_STATE.GRANTED]: 'Microphone ready',
  [MIC_STATE.DENIED]: 'Microphone blocked — allow it in your browser settings to record. Everything else still works.',
  [MIC_STATE.UNAVAILABLE]: 'No microphone available. Everything else still works.',
  [MIC_STATE.ERROR]: 'Microphone could not start. Tap Record to try again.'
};
engine.onMicStateChange = (state) => {
  const note = $('permNote');
  note.textContent = MIC_NOTE_TEXT[state] || '';
  note.dataset.micState = state;
  note.style.display = state === MIC_STATE.GRANTED ? 'none' : '';
};

// Returns true if the microphone is ready; otherwise shows why and returns false.
async function ensureMicrophone() {
  await ensureAudio();
  try {
    await engine.requestMicrophone();
    return true;
  } catch (err) {
    console.warn('Microphone unavailable:', err);
    toast(err instanceof MicrophoneError ? err.message : 'Could not start the microphone.', 'error');
    return false;
  }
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
  if (!(await ensureMicrophone())) return; // monitoring the input needs the mic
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
  await ensureAudio();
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
  await ensureAudio();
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
  await ensureAudio();
  // Recording explicitly asks for the microphone (browser prompt on first use).
  let recordingStream;
  try {
    recordingStream = await acquireRecordingStream(engine);
  } catch (err) {
    console.warn('Recording could not start:', err);
    $('statusText').textContent = 'Microphone unavailable';
    toast(err instanceof MicrophoneError ? err.message : 'Recording could not start.', 'error');
    return;
  }

  const countBeats = parseInt($('countInSelect').value, 10);
  if (countBeats > 0) {
    $('recordBtn').disabled = true;
    $('statusText').textContent = 'Get ready…';
    await metronome.runCountIn(countBeats, (remaining) => { $('timecode').textContent = String(remaining); });
    $('recordBtn').disabled = false;
  }

  takeRecorderHolder.current = new TakeRecorder(recordingStream);
  takeRecorderHolder.current.start();
  $('recDot').classList.add('live');
  document.body.classList.add('is-recording'); // drives the transport REC label/ring (not colour-only)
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
  document.body.classList.remove('is-recording');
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
  // Remember the original recorded bytes so saves reuse them verbatim (no re-encode).
  registerAudioAsset(audioBuffer, { mimeType: take.blob.type, blob: take.blob });
  mixer.addTrack(track);
  pushUndoSnapshot();
  renderTakes();
  renderMixer();
  if (document.querySelector('.tabs button.active').dataset.tab === 'timeline') renderTimeline();
  toast(`${name} added to mixer`);
}

async function addBufferAsTrack(buffer, name) {
  await ensureAudio();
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
    addMidiClip: (clip) => {
      const previous = currentMidiClip;
      midiClips.push(clip); currentMidiClip = clip;
      if (pianoRoll) pianoRoll.setClip(clip);
      renderMidiClipSelect();
      syncMidiControls();
      return () => {
        midiClips = midiClips.filter((item) => item.id !== clip.id);
        currentMidiClip = previous && midiClips.includes(previous) ? previous : (midiClips[0] || null);
        if (!currentMidiClip) addNewMidiClip();
        else if (pianoRoll) pianoRoll.setClip(currentMidiClip);
        renderMidiClipSelect();
        syncMidiControls();
      };
    },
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
    const normalizeBtn = mkBtn('📈 Normalize', () => { normalizeBuffer(track.buffer, 0.98); invalidateAudioAsset(track.buffer); /* samples edited in place: re-encode on next save */ toast('Normalized'); renderTakes(); });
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
let automationWriteBuses = new Set();
let automationLatchTouched = new Set();
function recordAutomationInput(lane, value, isTouching = false) {
  if (!mixer?.isPlaying || !lane || lane.mode === 'read') return;
  if (lane.mode === 'touch' && !isTouching) return;
  if (lane.mode === 'latch') automationLatchTouched.add(lane.id);
  if (lane.mode === 'latch' && !automationLatchTouched.has(lane.id)) return;
  lane.addPoint(mixer.currentTimelineSec(), value, lane.curve);
}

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
      if (automationWriteTracks.has(track.id)) recordAutomationInput(track.volumeAutomation, track.gain, vol.matches(':active'));
      renderAutomationEditor();
      mixer.refreshLiveMix();
    });
    const meterUI = createChannelMeterUI();
    liveMeterWidgets.set(track.id, { ...meterUI, kind: 'track' });
    faderRow.append(vol, meterUI.root);

    const pan = document.createElement('input');
    pan.type = 'range'; pan.className = 'pan-row'; pan.min = -100; pan.max = 100; pan.value = track.pan * 100;
    pan.addEventListener('input', () => {
      track.pan = pan.value / 100;
      if (automationWriteTracks.has(track.id)) recordAutomationInput(track.panAutomation, track.pan, pan.matches(':active'));
      renderAutomationEditor();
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
      const mode = document.createElement('select');
      mode.className = 'ch-send-mode';
      mode.title = `${bus.name} send tap position`;
      mode.setAttribute('aria-label', `${bus.name} send tap position`);
      mode.innerHTML = '<option value="post">Post</option><option value="pre">Pre</option>';
      mode.value = track.sendModes?.[bus.id] === 'pre' ? 'pre' : 'post';
      mode.addEventListener('change', () => {
        track.sendModes ||= {};
        track.sendModes[bus.id] = mode.value;
        if (mixer.isPlaying) mixer.playFrom(mixer.currentTimelineSec()).catch((e) => console.error(e));
      });
      const send = document.createElement('input');
      send.type = 'range'; send.min = 0; send.max = 100; send.value = (track.sends[bus.id] || 0) * 100;
      send.addEventListener('input', () => { track.sends[bus.id] = send.value / 100; mixer.refreshLiveMix(); });
      row.append(label, mode, send);
      sendsWrap.appendChild(row);
    });

    // Automation write-mode toggle (applies to both volume + pan lanes).
    const autoBtn = document.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = 'automation-btn' + (automationWriteTracks.has(track.id) ? ' on' : '');
    autoBtn.textContent = automationWriteTracks.has(track.id) ? '● Writing' : 'Automation';
    autoBtn.title = 'Enable, then play + move the fader/pan to write automation';
    autoBtn.addEventListener('click', () => {
      if (automationWriteTracks.has(track.id)) { automationWriteTracks.delete(track.id); track.volumeAutomation.setMode('read'); track.panAutomation.setMode('read'); }
      else { automationWriteTracks.add(track.id); track.volumeAutomation.setMode('write'); track.panAutomation.setMode('write'); }
      renderMixer();
    });

    const buttons = document.createElement('div');
    buttons.className = 'ch-buttons';
    const muteBtn = mkBtn('M', () => { track.muted = !track.muted; muteBtn.classList.toggle('on', track.muted); mixer.refreshLiveMix(); });
    muteBtn.className = 'mute' + (track.muted ? ' on' : '');
    const soloBtn = mkBtn('S', () => { track.solo = !track.solo; soloBtn.classList.toggle('on', track.solo); mixer.refreshLiveMix(); });
    soloBtn.className = 'solo' + (track.solo ? ' on' : '');
    const fxBtn = mkBtn('FX' + (track.inserts.length ? ` ${track.inserts.length}` : ''), () => {
      fxTargetKind = 'track'; fxTargetId = track.id; selectedTrackId = track.id; renderFxRack(); renderMixer();
    });
    if (fxTargetKind === 'track' && fxTargetId === track.id) fxBtn.classList.add('on');
    buttons.append(muteBtn, soloBtn, fxBtn);

    strip.append(name, gainRow, faderRow, pan, routeSelect, sendsWrap, autoBtn, buttons);
    console_.appendChild(strip);
  });

  renderBuses();
  renderMasterStrip();
  renderAutomationEditor();
  renderFloatingMixer();
  renderStemExportControls();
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
    vol.addEventListener('input', () => {
      bus.gainValue = vol.value / 100;
      if (automationWriteBuses.has(bus.id)) recordAutomationInput(bus.volumeAutomation, bus.gainValue, vol.matches(':active'));
      mixer.refreshLiveMix();
    });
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
    const renameBtn = mkBtn('Rename', () => {
      const nextName = prompt('Bus name', bus.name);
      if (nextName !== null) { bus.name = nextName.trim() || bus.name; renderMixer(); }
    });
    const autoBtn = mkBtn(automationWriteBuses.has(bus.id) ? '● Writing' : 'Automation', () => {
      if (automationWriteBuses.has(bus.id)) { automationWriteBuses.delete(bus.id); bus.volumeAutomation.setMode('read'); } else { automationWriteBuses.add(bus.id); bus.volumeAutomation.setMode('write'); }
      renderBuses();
    });
    autoBtn.classList.toggle('on', automationWriteBuses.has(bus.id));
    autoBtn.title = 'Enable, then play and move the bus fader to write bus volume automation';
    buttons.append(renameBtn, autoBtn, muteBtn, soloBtn, fxBtn, delBtn);

    strip.append(name, faderRow, buttons);
    busConsole.appendChild(strip);
  });
}

let masteringReferenceBuffer = null;
let masteringLastAnalysis = null;
let masteringMixBuffer = null;

function drawMasterSpectrum(buffer) {
  const canvas = $('masterSpectrumCanvas');
  if (!canvas || !buffer) return;
  const ctx = canvas.getContext('2d');
  const width = canvas.width, height = canvas.height;
  ctx.clearRect(0, 0, width, height);
  const spectrum = analyzeSpectrum(buffer);
  const bins = spectrum.filter((bin) => bin.frequency >= 20 && bin.frequency <= 20000);
  const minDb = -100, maxDb = 0;
  ctx.beginPath();
  bins.forEach((bin, i) => {
    const x = (Math.log10(bin.frequency / 20) / Math.log10(20000 / 20)) * width;
    const y = height - Math.max(0, Math.min(1, (bin.magnitudeDb - minDb) / (maxDb - minDb))) * height;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#4fd1c5';
  ctx.lineWidth = 2; ctx.stroke();
  ctx.strokeStyle = 'rgba(128,128,128,.25)'; ctx.lineWidth = 1;
  [0.25, 0.5, 0.75].forEach((f) => { ctx.beginPath(); ctx.moveTo(0, height*f); ctx.lineTo(width, height*f); ctx.stroke(); });
}

function showMasteringAnalysis(label, result) {
  const metrics = $('masteringMetrics');
  metrics.textContent = `${label}: Integrated loudness ${Number.isFinite(result.integratedLufs) ? result.integratedLufs.toFixed(1) + ' LUFS' : '—'} · True peak ${Number.isFinite(result.truePeakDb) ? result.truePeakDb.toFixed(1) + ' dBTP' : '—'} · Sample peak ${Number.isFinite(result.samplePeakDb) ? result.samplePeakDb.toFixed(1) + ' dBFS' : '—'} · RMS ${Number.isFinite(result.rmsDb) ? result.rmsDb.toFixed(1) + ' dBFS' : '—'}`;
}

$('masterAnalyzeBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.some((track) => track.buffer)) { $('masteringStatus').textContent = 'Add or record audio before analyzing.'; return; }
  $('masteringStatus').textContent = 'Rendering mixdown for loudness and spectrum analysis…';
  try {
    masteringMixBuffer = await mixer.renderMixdown();
    masteringLastAnalysis = analyzeLoudness(masteringMixBuffer);
    showMasteringAnalysis('Mix', masteringLastAnalysis);
    drawMasterSpectrum(masteringMixBuffer);
    $('masteringStatus').textContent = 'Analysis complete. LUFS uses K-weighted gated blocks; true peak is a 4× interpolation estimate, not a certified broadcast meter.';
    $('masterCompareBtn').disabled = !masteringReferenceBuffer;
  } catch (error) { $('masteringStatus').textContent = `Analysis failed: ${error.message}`; }
});

$('masterReferenceFile').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) { masteringReferenceBuffer = null; $('masterCompareBtn').disabled = true; return; }
  try {
    const bytes = await file.arrayBuffer();
    masteringReferenceBuffer = await engine.ctx.decodeAudioData(bytes.slice(0));
    $('masteringStatus').textContent = `Reference loaded: ${file.name}. Analyze the mix, then compare.`;
    $('masterCompareBtn').disabled = !masteringMixBuffer;
  } catch (error) { masteringReferenceBuffer = null; $('masteringStatus').textContent = `Could not decode reference audio: ${error.message}`; }
});

$('masterCompareBtn').addEventListener('click', () => {
  if (!masteringMixBuffer || !masteringReferenceBuffer) return;
  const mix = masteringLastAnalysis || analyzeLoudness(masteringMixBuffer);
  const reference = analyzeLoudness(masteringReferenceBuffer);
  const loudnessDelta = mix.integratedLufs - reference.integratedLufs;
  const peakDelta = mix.truePeakDb - reference.truePeakDb;
  $('masteringStatus').textContent = `Reference comparison — loudness ${loudnessDelta >= 0 ? '+' : ''}${loudnessDelta.toFixed(1)} LU; true peak ${peakDelta >= 0 ? '+' : ''}${peakDelta.toFixed(1)} dB. Match level by ear; this does not auto-normalize the mix.`;
});

$('masterRenderBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.some((track) => track.buffer)) { $('masteringStatus').textContent = 'Add or record audio before mastering.'; return; }
  const button = $('masterRenderBtn'); button.disabled = true;
  $('masteringStatus').textContent = 'Rendering mastering chain…';
  try {
    const source = await mixer.renderMixdown();
    const mastered = await renderMasteredBuffer(source, $('masterPresetSelect').value, { width: Number($('masterWidthRange').value) / 100, ceiling: Number($('masterCeilingRange').value) });
    const analysis = analyzeLoudness(mastered);
    showMasteringAnalysis('Mastered', analysis);
    drawMasterSpectrum(mastered);
    downloadBlob(audioBufferToWavBlob(mastered), `${projectName.replace(/\s+/g, '_')}_mastered.wav`);
    $('masteringStatus').textContent = 'Master render complete and WAV export started. Review the result on multiple playback systems before release.';
  } catch (error) { $('masteringStatus').textContent = `Master render failed: ${error.message}`; }
  finally { button.disabled = false; }
});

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

function renderMissingFxCard(target, desc, index) {
  const card = document.createElement('div');
  card.className = 'fx-card fx-missing';
  card.setAttribute('role', 'group');
  const header = document.createElement('div');
  header.className = 'fx-card-header';
  const title = document.createElement('span'); title.textContent = `${index + 1}. ${desc.type}`;
  const badge = document.createElement('span'); badge.className = 'badge'; badge.textContent = '⚠ Unavailable';
  const upBtn = mkBtn('↑', () => { if (index === 0) return; [target.inserts[index - 1], target.inserts[index]] = [target.inserts[index], target.inserts[index - 1]]; rebuildPlaybackIfPlaying(); renderFxRack(); renderMixer(); });
  const downBtn = mkBtn('↓', () => { if (index === target.inserts.length - 1) return; [target.inserts[index + 1], target.inserts[index]] = [target.inserts[index], target.inserts[index + 1]]; rebuildPlaybackIfPlaying(); renderFxRack(); renderMixer(); });
  const removeBtn = mkBtn('✕', () => { target.inserts.splice(index, 1); rebuildPlaybackIfPlaying(); renderFxRack(); renderMixer(); });
  removeBtn.setAttribute('aria-label', 'Remove this unavailable effect from the project');
  header.append(title, badge, upBtn, downBtn, removeBtn);
  const note = document.createElement('p');
  note.className = 'text-secondary';
  note.textContent = 'This effect’s plugin is disabled, removed or not installed here. It is skipped during playback and export, and its settings are kept in the project. Re-enable the plugin in the Plugins tab to bring it back.';
  card.append(header, note);
  return card;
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
    if (!desc.id) desc.id = makeId('fx');
    // Phase 3: an effect whose plugin is disabled/removed is shown (and can be reordered/removed),
    // never hidden: its type/params/bypass stay in the project untouched.
    if (!hasEffectType(desc.type)) { list.appendChild(renderMissingFxCard(target, desc, index)); return; }
    const def = EFFECT_REGISTRY[desc.type];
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
      const autoKey = `${desc.id}:${schema.name}`;
      const autoBtn = document.createElement('button'); autoBtn.type = 'button'; autoBtn.textContent = target.effectAutomation?.[autoKey] ? '● Auto' : 'Auto'; autoBtn.title = 'Create or select automation for this effect parameter';
      autoBtn.addEventListener('click', () => {
        target.effectAutomation ||= {};
        if (!target.effectAutomation[autoKey]) { target.effectAutomation[autoKey] = new AutomationLane(`${desc.type}.${schema.name}`); target.effectAutomation[autoKey].mode = 'write'; }
        selectedAutomationEffectKey = autoKey; selectedAutomationEffectIndex = index; { $('automationTargetSelect').value = `${fxTargetKind}:${target.id}`; if (![...$('automationLaneSelect').options].some(o => o.value === 'effect')) { const opt=document.createElement('option'); opt.value='effect'; opt.textContent='Effect Parameter'; $('automationLaneSelect').append(opt); } $('automationLaneSelect').value='effect'; } renderAutomationEditor(); renderFxRack();
      });
      input.addEventListener('input', () => {
        const value = parseFloat(input.value);
        desc.params[schema.name] = value;
        valueSpan.textContent = `${Math.round(value * 100) / 100}${schema.unit || ''}`;
        const live = liveInsertInstances();
        if (live && live[index]) live[index].setParam(schema.name, value);
        const lane = target.effectAutomation?.[autoKey];
        if (lane && lane.mode !== 'read') recordAutomationInput(lane, value, input.matches(':active'));
      });
      row.append(label2, input, valueSpan, autoBtn);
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

    if (desc.type === 'sidechainCompressor' && mixer?.tracks?.length) {
      const sidechainRow = document.createElement('div');
      sidechainRow.className = 'fx-param-row';
      const sidechainLabel = document.createElement('label');
      sidechainLabel.textContent = 'Sidechain Source';
      const sidechainSelect = document.createElement('select');
      const none = document.createElement('option'); none.value = ''; none.textContent = 'Self / no external key';
      sidechainSelect.appendChild(none);
      mixer.tracks.filter((track) => fxTargetKind !== 'track' || track.id !== target.id).forEach((track) => {
        const option = document.createElement('option'); option.value = track.id; option.textContent = track.name;
        sidechainSelect.appendChild(option);
      });
      sidechainSelect.value = desc.sidechainTrackId || '';
      sidechainSelect.addEventListener('change', () => {
        desc.sidechainTrackId = sidechainSelect.value || null;
        rebuildPlaybackIfPlaying();
      });
      sidechainRow.append(sidechainLabel, sidechainSelect);
      paramsWrap.appendChild(sidechainRow);
    }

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
  const defaultParams = { ...(def.defaultParams || {}) };
  def.paramSchema.forEach((s) => { if (defaultParams[s.name] == null) defaultParams[s.name] = (s.min + s.max) / 2; });
  target.inserts.push({ id: makeId('fx'), type, params: defaultParams, bypassed: false, ...(type === 'sidechainCompressor' ? { sidechainTrackId: null } : {}) });
  rebuildPlaybackIfPlaying();
  renderFxRack(); renderMixer(); renderBuses();
});

let selectedAutomationEffectKey = null;
let selectedAutomationEffectIndex = -1;
function selectedAutomationOwner() {
  const value = $('automationTargetSelect')?.value || '';
  if (value.startsWith('bus:')) return mixer?.getBus(value.slice(4)) || null;
  if (value.startsWith('track:')) return mixer?.getTrack(value.slice(6)) || null;
  return mixer?.getTrack(value) || null; // legacy selector value
}
function selectedAutomationLane() {
  const owner = selectedAutomationOwner(); if (!owner) return null;
  const key = $('automationLaneSelect')?.value || 'volume';
  if (key === 'effect') return owner.effectAutomation?.[selectedAutomationEffectKey] || null;
  if (owner.type === 'group' || owner.type === 'aux') return key === 'volume' ? owner.volumeAutomation : null;
  return key === 'pan' ? owner.panAutomation : owner.volumeAutomation;
}
function automationValueRange() {
  const owner = selectedAutomationOwner(); const key = $('automationLaneSelect')?.value || 'volume';
  if (key === 'pan') return { min: -1, max: 1 };
  if (key === 'effect' && owner && selectedAutomationEffectKey) {
    const [insertId,param] = selectedAutomationEffectKey.split(':');
    const desc = owner.inserts?.find((item) => item.id === insertId);
    const schema = desc && EFFECT_REGISTRY[desc.type]?.paramSchema?.find((item) => item.name === param);
    if (schema) return { min: schema.min, max: schema.max };
    const values = owner.effectAutomation?.[selectedAutomationEffectKey]?.points?.map((point) => point.value) || [0,1];
    return { min: Math.min(...values), max: Math.max(...values, Math.min(...values)+1) };
  }
  return { min: 0, max: 1.5 };
}
function renderAutomationEditor() {
  const select = $('automationTargetSelect'); const canvas = $('automationEditorCanvas');
  if (!select || !canvas) return;
  const previous = select.value; select.innerHTML = '';
  (mixer?.tracks || []).forEach((track) => { const option = document.createElement('option'); option.value = `track:${track.id}`; option.textContent = `Track · ${track.name}`; select.append(option); });
  (mixer?.buses || []).forEach((bus) => { const option = document.createElement('option'); option.value = `bus:${bus.id}`; option.textContent = `Bus · ${bus.name}`; select.append(option); });
  if ([...select.options].some(o=>o.value===previous)) select.value = previous; else if (selectedTrackId && mixer?.getTrack(selectedTrackId)) select.value = `track:${selectedTrackId}`;
  const lane = selectedAutomationLane(); const ctx = canvas.getContext('2d');
  const width = Math.max(320, canvas.clientWidth || 320); const height = 150; const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr); ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,width,height);
  ctx.strokeStyle = 'rgba(150,160,180,.22)'; ctx.lineWidth = 1;
  for (let i=0;i<=4;i++){ const y=12+i*31; ctx.beginPath();ctx.moveTo(28,y);ctx.lineTo(width-10,y);ctx.stroke(); }
  const duration = Math.max(1, mixer?.totalDuration || 30); const {min,max} = automationValueRange();
  const xAt = (t) => 28 + Math.max(0,Math.min(1,t/duration))*(width-40); const yAt = (v) => 12+(max-Math.max(min,Math.min(max,v)))/(max-min)*124;
  if (lane?.points?.length) { ctx.strokeStyle = '#E8A33D';ctx.lineWidth=2;ctx.beginPath();lane.points.forEach((p,i)=>{const x=xAt(p.timeSec),y=yAt(p.value);if(!i)ctx.moveTo(x,y);else ctx.lineTo(x,y);});ctx.stroke();ctx.fillStyle='#F3B94F';lane.points.forEach(p=>{ctx.beginPath();ctx.arc(xAt(p.timeSec),yAt(p.value),4,0,Math.PI*2);ctx.fill();}); }
  const status = $('automationStatus'); if(status) status.textContent = lane ? `${lane.param} · ${lane.points.length} points · ${lane.mode.toUpperCase()} · ${lane.curve}` : 'Select a track and parameter. Tap the curve to add a point.';
  $('automationModeSelect').value = lane?.mode || 'read'; $('automationCurveSelect').value = lane?.curve || 'linear';
}
function automationCanvasPoint(event) {
  const canvas=$('automationEditorCanvas'), rect=canvas.getBoundingClientRect(), lane=selectedAutomationLane(); if(!lane)return;
  const duration=Math.max(1,mixer?.totalDuration||30), {min,max}=automationValueRange();
  const x=Math.max(28,Math.min(rect.width-12,event.clientX-rect.left)); const y=Math.max(12,Math.min(136,event.clientY-rect.top));
  lane.addPoint(((x-28)/(rect.width-40))*duration,max-((y-12)/124)*(max-min),lane.curve); pushUndoSnapshot(); renderAutomationEditor();
}
$('automationTargetSelect')?.addEventListener('change',()=>{const owner=selectedAutomationOwner();if(owner&&(owner.type==='group'||owner.type==='aux')&&$('automationLaneSelect').value==='pan')$('automationLaneSelect').value='volume';renderAutomationEditor();});
$('automationLaneSelect')?.addEventListener('change',renderAutomationEditor);
$('automationModeSelect')?.addEventListener('change',()=>{const lane=selectedAutomationLane(), mode=$('automationModeSelect').value, owner=selectedAutomationOwner(); if(lane){lane.setMode(mode); if(owner && $('automationLaneSelect').value!=='effect'){ if(owner.type==='group'||owner.type==='aux'){if(mode==='read')automationWriteBuses.delete(owner.id);else automationWriteBuses.add(owner.id);} else {if(mode==='read')automationWriteTracks.delete(owner.id);else automationWriteTracks.add(owner.id); owner.volumeAutomation.setMode(mode);owner.panAutomation.setMode(mode);} } renderAutomationEditor();}});
$('automationCurveSelect')?.addEventListener('change',()=>{const lane=selectedAutomationLane();if(lane){lane.curve=$('automationCurveSelect').value;renderAutomationEditor();}});
$('automationAddPointBtn')?.addEventListener('click',()=>{const lane=selectedAutomationLane(),owner=selectedAutomationOwner();if(!lane||!owner)return;const param=$('automationLaneSelect').value;lane.addPoint(mixer.isPlaying?mixer.currentTimelineSec():0,param==='pan'?owner.pan:(owner.gainValue??owner.gain),lane.curve);pushUndoSnapshot();renderAutomationEditor();});
$('automationClearBtn')?.addEventListener('click',()=>{const lane=selectedAutomationLane();if(lane){lane.clear();pushUndoSnapshot();renderAutomationEditor();}});
let automationDraggingPoint = null;
let automationSuppressClick = false;
$('automationEditorCanvas')?.addEventListener('pointerdown',(event)=>{
  const lane=selectedAutomationLane(),canvas=$('automationEditorCanvas'); if(!lane)return;
  const rect=canvas.getBoundingClientRect(),duration=Math.max(1,mixer?.totalDuration||30),{min,max}=automationValueRange();
  const x=event.clientX-rect.left,y=event.clientY-rect.top,xAt=t=>28+(t/duration)*(rect.width-40),yAt=v=>12+(max-v)/(max-min)*124;
  let nearest=-1,dist=14; lane.points.forEach((point,index)=>{const d=Math.hypot(xAt(point.timeSec)-x,yAt(point.value)-y);if(d<dist){dist=d;nearest=index;}});
  if(nearest>=0){automationDraggingPoint={lane,index:nearest};canvas.setPointerCapture(event.pointerId);event.preventDefault();}
});
$('automationEditorCanvas')?.addEventListener('pointermove',(event)=>{
  if(!automationDraggingPoint)return; const {lane,index}=automationDraggingPoint,canvas=$('automationEditorCanvas'),rect=canvas.getBoundingClientRect(),duration=Math.max(1,mixer?.totalDuration||30),{min,max}=automationValueRange();
  const x=Math.max(28,Math.min(rect.width-12,event.clientX-rect.left)),y=Math.max(12,Math.min(136,event.clientY-rect.top));
  lane.points[index].timeSec=((x-28)/(rect.width-40))*duration;lane.points[index].value=max-((y-12)/124)*(max-min);lane.points.sort((a,b)=>a.timeSec-b.timeSec);automationDraggingPoint.index=lane.points.indexOf(lane.points.reduce((best,p)=>Math.abs(p.timeSec-((x-28)/(rect.width-40))*duration)<Math.abs(best.timeSec-((x-28)/(rect.width-40))*duration)?p:best));renderAutomationEditor();
});
$('automationEditorCanvas')?.addEventListener('pointerup',()=>{if(automationDraggingPoint){automationDraggingPoint=null;automationSuppressClick=true;pushUndoSnapshot();}});
$('automationEditorCanvas')?.addEventListener('click',(event)=>{if(automationSuppressClick){automationSuppressClick=false;return;}automationCanvasPoint(event);});

// One shared adaptive timer feeds meters and playback automation. It stays
// at an interactive cadence during playback or while the Mixer is visible,
// and backs off when idle so hidden views do not wake the CPU every frame.
let meterLoopTimer = null;
function scheduleMeterLoop() {
  if (meterLoopTimer !== null) return;
  const delay = getMeterLoopDelay({
    isPlaying: !!mixer?.isPlaying,
    isMixerVisible: isViewActive('mixer'),
    isDocumentVisible: document.visibilityState !== 'hidden'
  });
  meterLoopTimer = setTimeout(() => {
    meterLoopTimer = null;
    meterLoop();
  }, delay);
}

function meterLoop() {
  if (mixer?.isPlaying) {
    const time = mixer.currentTimelineSec();
    // Write records the current control continuously; Latch starts after the
    // first user touch and then keeps recording until playback stops.
    mixer.tracks.forEach((track) => {
      for (const [lane, value] of [[track.volumeAutomation, track.gain], [track.panAutomation, track.pan]]) {
        if (lane.mode === 'write' || (lane.mode === 'latch' && automationLatchTouched.has(lane.id))) recordAutomationInput(lane, value, true);
      }
      const instances = mixer.getTrackInsertInstances(track.id);
      Object.entries(track.effectAutomation || {}).forEach(([key,lane]) => {
        const [insertId,param]=key.split(':'); const index=track.inserts.findIndex((d)=>d.id===insertId);
        if (lane.mode === 'write' || (lane.mode === 'latch' && automationLatchTouched.has(lane.id))) recordAutomationInput(lane, track.inserts[index]?.params?.[param] ?? 0, true);
        if(index<0||!instances?.[index]||!lane.enabled)return;
        const fallback=track.inserts[index].params?.[param] ?? 0; instances[index].setParam(param,lane.valueAt(time,fallback));
      });
    });
    mixer.buses.forEach((bus) => {
      if (bus.volumeAutomation.mode === 'write' || (bus.volumeAutomation.mode === 'latch' && automationLatchTouched.has(bus.volumeAutomation.id))) recordAutomationInput(bus.volumeAutomation, bus.gainValue, true);
      const instances=mixer.getBusInsertInstances(bus.id);
      Object.entries(bus.effectAutomation||{}).forEach(([key,lane])=>{const [insertId,param]=key.split(':');const index=bus.inserts.findIndex((d)=>d.id===insertId);if(lane.mode==='write'||(lane.mode==='latch'&&automationLatchTouched.has(lane.id)))recordAutomationInput(lane,bus.inserts[index]?.params?.[param]??0,true);if(index<0||!instances?.[index]||!lane.enabled)return;instances[index].setParam(param,lane.valueAt(time,bus.inserts[index].params?.[param]??0));});
    });
  } else if (automationLatchTouched.size) automationLatchTouched.clear();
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
  scheduleMeterLoop();
}
// Wake the loop after tab changes and when a backgrounded page becomes visible.
document.querySelectorAll('#tabs button[data-tab]').forEach((button) => {
  button.addEventListener('click', () => scheduleMeterLoop());
});
document.addEventListener('visibilitychange', () => scheduleMeterLoop());
scheduleMeterLoop();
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
  await ensureAudio();
  let punchStream;
  try {
    punchStream = await acquireRecordingStream(engine);
  } catch (err) {
    toast(err instanceof MicrophoneError ? err.message : 'Punch recording could not start.', 'error');
    return;
  }
  punchRecorder = { rec: new TakeRecorder(punchStream), clip, loop: { ...loop } };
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
  // syncText keeps line/word timestamps and inline chords for every line whose text did not change
  // (and for lines that merely moved). The old setFromRawText() rebuilt every line untimed and wiped
  // all chords on every press of Reading mode, even when nothing was edited.
  const hadData = lyricsDoc.isTagged || lyricsDoc.isWordTagged || chordEditor.hasAnyChords();
  const sync = lyricsDoc.syncText(raw);
  lyricsDoc.key = $('keyInput').value.trim();
  lyricsDoc.chordsText = $('chordsInput').value.trim();
  if (sync.changed && hadData) toast('Lyrics updated. Timing and chords were kept for lines that were not edited.');
  if (chordEditorOpen) renderChordEditorLines();
  autoSaver?.markDirty();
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
  // The line is identified by the nearest data-line-idx ancestor (present on EVERY row, with or
  // without chords) and validated against the document; the old code read it off the lyric div,
  // which chordless lines lacked, so the first chord on any line threw a TypeError.
  const lineIdx = chordEditor.lineIdxFromElement(e.target);
  if (lineIdx < 0) return;
  const chordBadge = e.target.closest('.chordline-chord');
  if (chordBadge) {
    const pos = parseInt(chordBadge.dataset.pos, 10);
    const next = prompt('Edit chord (leave blank to remove):', chordBadge.textContent);
    if (next === null) return;
    const changed = next.trim() === '' ? chordEditor.removeChord(lineIdx, pos) : chordEditor.addChord(lineIdx, pos, next);
    if (changed) { renderChordEditorLines(); autoSaver?.markDirty(); }
    return;
  }
  const lyricRow = e.target.closest('.chordline-lyric');
  if (lyricRow) {
    // Estimate the clicked character offset from click-x across the TEXT's rendered width (not the
    // full-width row, which skewed short lines). Good enough to place a chord; re-click a badge to edit.
    let left; let width;
    try {
      const range = document.createRange(); range.selectNodeContents(lyricRow);
      const tr = range.getBoundingClientRect(); left = tr.left; width = tr.width;
    } catch (_) { /* fall back to the row box below */ }
    if (!(width > 0)) { const rect = lyricRow.getBoundingClientRect(); left = rect.left; width = rect.width; }
    const pos = chordEditor.posFromFraction(lineIdx, width > 0 ? (e.clientX - left) / width : 0);
    const chord = prompt('Chord to place here (e.g. G, Am7, D/F#):', '');
    if (chord && chord.trim() && chordEditor.addChord(lineIdx, pos, chord)) { renderChordEditorLines(); autoSaver?.markDirty(); }
  }
});
$('transposeUpBtn').addEventListener('click', () => { chordEditor.transposeAll(1); if (chordEditorOpen) renderChordEditorLines(); autoSaver?.markDirty(); });
$('transposeDownBtn').addEventListener('click', () => { chordEditor.transposeAll(-1); if (chordEditorOpen) renderChordEditorLines(); autoSaver?.markDirty(); });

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
    autoSaver?.markDirty();
  } catch (err) {
    console.error('chord auto-fill failed', err);
    $('chordEditorStatus').textContent = 'Chord detection failed — see console for details.';
  }
});

// ---------- Phase 9: Release metadata & artwork ----------
let releaseArtworkDataUrl = null;
function readReleaseMetadata() {
  return normalizeReleaseMetadata({ title: $('releaseTitle')?.value || projectName, artist: $('releaseArtist')?.value, album: $('releaseAlbum')?.value, genre: $('releaseGenre')?.value, year: $('releaseYear')?.value, artwork: releaseArtworkDataUrl });
}
function setReleaseMetadata(meta = {}) {
  const safe = normalizeReleaseMetadata(meta);
  $('releaseTitle').value = safe.title || projectName || '';
  $('releaseArtist').value = safe.artist; $('releaseAlbum').value = safe.album;
  $('releaseGenre').value = safe.genre; $('releaseYear').value = safe.year || '';
  releaseArtworkDataUrl = safe.artwork;
  const preview = $('releaseArtworkPreview');
  if (releaseArtworkDataUrl) { preview.src = releaseArtworkDataUrl; preview.hidden = false; } else { preview.removeAttribute('src'); preview.hidden = true; }
  $('releaseMetadataStatus').textContent = 'Metadata is saved with this project.';
}
['releaseTitle','releaseArtist','releaseAlbum','releaseGenre','releaseYear'].forEach((id) => $(id)?.addEventListener('input', () => {
  try { readReleaseMetadata(); $('releaseMetadataStatus').textContent = 'Metadata ready · saved with the next project save'; $('releaseMetadataStatus').dataset.tone = 'success'; autoSaver?.markDirty(); }
  catch (err) { $('releaseMetadataStatus').textContent = err.message; $('releaseMetadataStatus').dataset.tone = 'error'; }
}));
$('releaseArtwork')?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0]; if (!file) return;
  if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) { event.target.value = ''; $('releaseMetadataStatus').textContent = 'Choose PNG, JPEG or WebP artwork up to 2 MB.'; $('releaseMetadataStatus').dataset.tone = 'error'; return; }
  const reader = new FileReader(); reader.onload = () => { try { releaseArtworkDataUrl = String(reader.result); readReleaseMetadata(); setReleaseMetadata(readReleaseMetadata()); $('releaseMetadataStatus').textContent = 'Cover artwork added'; autoSaver?.markDirty(); } catch (err) { releaseArtworkDataUrl = null; $('releaseMetadataStatus').textContent = err.message; } }; reader.onerror = () => { $('releaseMetadataStatus').textContent = 'Could not read artwork file.'; }; reader.readAsDataURL(file);
});
$('clearReleaseArtwork')?.addEventListener('click', () => { releaseArtworkDataUrl = null; $('releaseArtwork').value = ''; setReleaseMetadata(readReleaseMetadata()); autoSaver?.markDirty(); });
setReleaseMetadata({ title: projectName });

// ---------- Professional Audio Export ----------
function renderExportFormats() {
  const wrap = $('exportFormatList');
  wrap.innerHTML = '';
  let selected = 'wav';
  EXPORT_FORMATS.forEach((fmt) => {
    const available = typeof fmt.available === 'function' ? fmt.available() : fmt.available;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = fmt.label + (fmt.roadmap ? ' 🔒' : '');
    btn.dataset.exportFormat = fmt.id;
    btn.disabled = !available;
    if (fmt.roadmap) btn.title = 'Not available: a verified browser FLAC encoder is not bundled.';
    btn.addEventListener('click', () => {
      selected = fmt.id;
      wrap.dataset.selected = selected;
      wrap.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
      btn.classList.add('on');
    });
    if (fmt.id === selected) btn.classList.add('on');
    wrap.appendChild(btn);
  });
  wrap.dataset.selected = selected;
}
renderExportFormats();

// ---------- Phase 9 Prompt 05: Publishing Studio ----------
const publishQueue = [];
let publishQueueRunning = false;
let publishHistory = loadPublishHistory();
const publishSafeName = (value) => String(value || 'Untitled Song').trim().replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '') || 'Untitled_Song';
function currentPublishOptions() {
  return { sampleRate: Number($('exportSampleRate').value), bitDepth: Number($('exportBitDepth').value), channels: $('exportChannels').value, mp3Kbps: Number($('exportMp3Bitrate').value), targetRmsDb: $('exportLoudness').value, peakCeilingDb: $('exportPeakCeiling').value };
}
function setPublishFormat(format) {
  const wrap = $('exportFormatList');
  const button = wrap.querySelector(`[data-export-format="${format}"]`);
  if (!button || button.disabled) throw new Error(`${format.toUpperCase()} is not available in this browser.`);
  wrap.dataset.selected = format;
  wrap.querySelectorAll('button').forEach((item) => item.classList.toggle('on', item === button));
}
function applyPublishingSettings() {
  const presetId = $('publishPreset').value;
  const platform = $('publishPlatform').value;
  const resolved = platform !== 'general' ? platform : presetId;
  const preset = getPublishPreset(resolved);
  $('exportSampleRate').value = String(preset.sampleRate);
  $('exportBitDepth').value = String(preset.bitDepth);
  $('exportMp3Bitrate').value = String(preset.mp3Kbps);
  $('exportChannels').value = preset.channels;
  $('exportLoudness').value = preset.targetRmsDb;
  $('exportPeakCeiling').value = preset.peakCeilingDb;
  setPublishFormat(preset.format);
  $('publishQueueStatus').textContent = `${preset.label} settings applied`;
}
function renderPublishQueue() {
  const host = $('publishQueueList'); host.replaceChildren();
  if (!publishQueue.length) { host.textContent = 'No pending exports.'; return; }
  publishQueue.forEach((item, index) => {
    const row = document.createElement('div'); row.className = 'row wrap';
    const label = document.createElement('span'); label.textContent = `${index + 1}. ${item.name} · ${item.format.toUpperCase()} · ${item.status}`;
    row.appendChild(label);
    if (item.status === 'failed') {
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Retry';
      retry.addEventListener('click', () => { item.status = 'pending'; item.error = ''; renderPublishQueue(); }); row.appendChild(retry);
    }
    host.appendChild(row);
  });
}
function renderPublishHistory() {
  const host = $('publishHistoryList'); host.replaceChildren();
  if (!publishHistory.length) { host.textContent = 'No export history on this device yet.'; return; }
  publishHistory.slice(0, 10).forEach((item) => {
    const row = document.createElement('div'); row.className = 'row wrap';
    const label = document.createElement('span');
    label.textContent = `${item.name} · ${String(item.format || '').toUpperCase()} · ${item.status} · ${new Date(item.createdAt).toLocaleString()}`;
    row.appendChild(label);
    if (item.status === 'failed') {
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Retry';
      retry.addEventListener('click', () => { publishQueue.push({ id: `q-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, name: item.name, format: item.format, options: item.options || currentPublishOptions(), status: 'pending', error: '' }); renderPublishQueue(); $('publishQueueStatus').textContent = 'Failed export added for retry'; }); row.appendChild(retry);
    }
    host.appendChild(row);
  });
}
function recordPublishOutcome(entry) {
  publishHistory = appendPublishHistory(publishHistory, entry);
  savePublishHistory(publishHistory);
  renderPublishHistory();
}
$('applyPublishPreset').addEventListener('click', () => { try { applyPublishingSettings(); } catch (error) { $('publishQueueStatus').textContent = error.message; } });
$('runReleaseCheck').addEventListener('click', async () => {
  const button = $('runReleaseCheck'); button.disabled = true; $('releaseCheckStatus').textContent = 'Analyzing mixdown…';
  try {
    if (!mixer || !mixer.tracks.length) throw new Error('Add audio tracks before running the release check.');
    const report = analyzeExportBuffer(await mixer.renderMixdown());
    const host = $('releaseCheckReport'); host.replaceChildren();
    report.checks.forEach((check) => { const line = document.createElement('div'); line.className = 'row wrap'; const status = document.createElement('span'); status.className = 'badge'; status.textContent = check.status.toUpperCase(); const message = document.createElement('span'); message.textContent = check.message; line.append(status, message); host.appendChild(line); });
    $('releaseCheckStatus').textContent = `${report.warnings} warning(s) · ${report.duration.toFixed(1)} sec · RMS ${Number.isFinite(report.rmsDbfs) ? report.rmsDbfs.toFixed(1) : '−∞'} dBFS`;
  } catch (error) { $('releaseCheckStatus').textContent = error.message; }
  finally { button.disabled = false; }
});
$('queueCurrentExport').addEventListener('click', () => {
  const format = $('exportFormatList').dataset.selected || 'wav';
  const name = `${publishSafeName(projectName)}.${format}`;
  publishQueue.push({ id: `q-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, name, format, options: currentPublishOptions(), status: 'pending', error: '' });
  renderPublishQueue(); $('publishQueueStatus').textContent = `${publishQueue.length} export(s) queued`;
});
$('clearPublishQueue').addEventListener('click', () => { if (publishQueueRunning) return; for (let i = publishQueue.length - 1; i >= 0; i--) if (publishQueue[i].status !== 'failed') publishQueue.splice(i, 1); renderPublishQueue(); $('publishQueueStatus').textContent = 'Pending queue cleared; failed jobs retained'; });
$('runPublishQueue').addEventListener('click', async () => {
  if (publishQueueRunning) return;
  if (!mixer || !mixer.tracks.length) { $('publishQueueStatus').textContent = 'Nothing to export — add audio tracks first.'; return; }
  const pending = publishQueue.filter((item) => item.status === 'pending');
  if (!pending.length) { $('publishQueueStatus').textContent = 'No pending exports. Retry a failed item first.'; return; }
  publishQueueRunning = true; $('runPublishQueue').disabled = true;
  try {
    for (const item of pending) {
      item.status = 'rendering'; renderPublishQueue(); $('publishQueueStatus').textContent = `Rendering ${item.name}…`;
      const historyBase = { id: item.id, name: item.name, format: item.format, options: item.options, createdAt: new Date().toISOString() };
      try {
        const mixdown = await mixer.renderMixdown();
        const encoded = await exportMixdown(mixdown, item.format, engine.ctx, item.options);
        const metadata = readReleaseMetadata();
        const blob = await applyAudioMetadata(encoded, item.format, metadata);
        downloadBlob(blob, item.name);
        item.status = 'success'; item.error = ''; recordPublishOutcome({ ...historyBase, status: 'success', size: blob.size });
      } catch (error) {
        item.status = 'failed'; item.error = error.message;
        recordPublishOutcome({ ...historyBase, status: 'failed', error: error.message });
      }
      renderPublishQueue();
    }
    const failed = publishQueue.filter((item) => item.status === 'failed').length;
    $('publishQueueStatus').textContent = failed ? `${failed} export(s) failed. Use Retry to recover.` : 'Queue completed successfully.';
  } finally { publishQueueRunning = false; $('runPublishQueue').disabled = false; }
});
renderPublishQueue(); renderPublishHistory();

$('exportBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.length) { toast('Nothing to export — record a take first.'); return; }
  const formatId = $('exportFormatList').dataset.selected || 'wav';
  const options = {
    sampleRate: Number($('exportSampleRate').value),
    bitDepth: Number($('exportBitDepth').value),
    channels: $('exportChannels').value,
    mp3Kbps: Number($('exportMp3Bitrate').value),
    targetRmsDb: $('exportLoudness').value,
    peakCeilingDb: $('exportPeakCeiling').value
  };
  $('exportBtn').disabled = true;
  $('exportStatus').textContent = 'Rendering and encoding…';
  try {
    const mixdown = await mixer.renderMixdown();
    const encodedBlob = await exportMixdown(mixdown, formatId, engine.ctx, options);
    const metadata = readReleaseMetadata();
    const blob = await applyAudioMetadata(encodedBlob, formatId, metadata);
    const metadataNote = !['mp3','wav'].includes(formatId) && Object.values(metadata).some((v) => v && v !== null) ? ' · metadata not embedded by this browser codec' : '';
    downloadBlob(blob, `${projectName.replace(/[^a-z0-9_-]+/gi, '_')}.${formatId}`);
    $('exportStatus').textContent = `Exported ${(blob.size / 1024 / 1024).toFixed(2)} MB · prepared ${options.sampleRate / 1000} kHz${metadataNote}`;
  } catch (err) {
    $('exportStatus').textContent = err.message;
  } finally { $('exportBtn').disabled = false; }
});

// ---------- Phase 9: Advanced batch stem export ----------
function renderStemExportControls() {
  const host = $('stemsTrackSelection');
  if (!host || !mixer) return;
  host.innerHTML = '';
  mixer.tracks.forEach((track) => {
    const row = document.createElement('div'); row.className = 'row wrap';
    const include = document.createElement('input'); include.type = 'checkbox'; include.checked = true; include.dataset.stemTrack = track.id;
    const name = document.createElement('span'); name.textContent = track.name;
    const category = document.createElement('select'); category.dataset.stemCategory = track.id;
    [['other','Other / unclassified'],['instrument','Instrument'],['vocal','Vocal']].forEach(([value,label]) => { const option = document.createElement('option'); option.value = value; option.textContent = label; category.appendChild(option); });
    category.value = ['instrument','vocal','other'].includes(track.stemCategory) ? track.stemCategory : 'other';
    category.addEventListener('change', () => { track.stemCategory = category.value; autoSaver?.markDirty(); });
    row.append(include, name, category); host.appendChild(row);
  });
  if (!mixer.tracks.length) host.textContent = 'Add audio tracks to configure stems.';
}
$('exportStemsBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.length) { toast('Nothing to export — record a take first.'); return; }
  const button = $('exportStemsBtn');
  const fmt = $('stemsFormatSelect').value;
  const selectedTrackIds = [...$('stemsTrackSelection').querySelectorAll('[data-stem-track]:checked')].map((el) => el.dataset.stemTrack);
  const region = { startSec: $('stemsRegionStart').value, endSec: $('stemsRegionEnd').value };
  const options = {
    buses: mixer.buses, projectName, selectedTrackIds,
    includeTrackStems: $('stemsIncludeTracks').checked,
    includeGroupBusStems: $('stemsIncludeGroups').checked,
    includeInstrumentStem: $('stemsIncludeInstrument').checked,
    includeVocalStem: $('stemsIncludeVocal').checked,
    region, namingTemplate: $('stemsNamingTemplate').value,
    categories: Object.fromEntries(mixer.tracks.map((track) => [track.id, track.stemCategory || 'other'])),
    audioOptions: { sampleRate: Number($('exportSampleRate').value), bitDepth: Number($('exportBitDepth').value), channels: $('exportChannels').value, mp3Kbps: Number($('exportMp3Bitrate').value), targetRmsDb: $('exportLoudness').value, peakCeilingDb: $('exportPeakCeiling').value },
    onProgress: (done, total) => { $('stemsExportStatus').textContent = `Rendering stems… ${done}/${total}`; }
  };
  button.disabled = true; $('stemsExportStatus').textContent = 'Preparing batch…';
  try {
    const { exportStemsZip } = await import('./export/stems.js');
    const blob = await exportStemsZip(mixer.tracks, fmt, engine.ctx, options);
    downloadBlob(blob, `${projectName.replace(/[^a-z0-9_-]+/gi, '_')}_stems.zip`);
    $('stemsExportStatus').textContent = `Exported ${selectedTrackIds.length} selected track(s) · ${ (blob.size / 1024 / 1024).toFixed(2) } MB`;
  } catch (err) {
    $('stemsExportStatus').textContent = err.message;
  } finally { button.disabled = false; }
});

$('exportVideoBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.length) { toast('Nothing to export — record a take first.'); return; }
  const button = $('exportVideoBtn');
  const mode = $('videoExportMode').value;
  button.disabled = true; $('videoExportStatus').textContent = 'Rendering video…';
  try {
    const mixdown = await mixer.renderMixdown();
    const { exportWaveformVideo } = await import('./export/videoExport.js');
    const blob = await exportWaveformVideo(mixdown, engine.ctx, {
      title: projectName, mode, resolution: $('videoExportResolution').value,
      fps: Number($('videoExportFps').value), tracks: mixer.tracks, lyrics: lyricsDoc.lines
    });
    const suffix = mode === 'timeline' ? 'timeline' : mode === 'lyrics' ? 'lyrics' : 'visualizer';
    downloadBlob(blob, `${projectName.replace(/[^a-z0-9_-]+/gi, '_')}_${suffix}.webm`);
    $('videoExportStatus').textContent = `Exported ${(blob.size / 1024 / 1024).toFixed(2)} MB · ${suffix}`;
  } catch (err) {
    $('videoExportStatus').textContent = err.message;
  } finally { button.disabled = false; }
});

$('exportProjectZipBtn').addEventListener('click', async () => {
  if (!mixer || !mixer.tracks.length) { toast('Nothing to export — record a take first.'); return; }
  $('projectZipExportStatus').textContent = 'Packing…';
  try {
    const project = await serializeProject();
    const warnings = [];
    const blob = await buildProjectZipAsync(project, { onMissingAudio: 'skip', warnings });
    downloadBlob(blob, `${projectName.replace(/\s+/g, '_')}.rtzip`);
    $('projectZipExportStatus').textContent = warnings.length ? `Exported, but ${warnings.length} audio file(s) were left out ⚠` : 'Exported ✓';
    if (warnings.length) toast(`${warnings.length} audio file(s) could not be read and were left out of the export: ${warnings.map((w) => w.error).slice(0, 2).join(' ')}`, 'warning');
  } catch (err) {
    $('projectZipExportStatus').textContent = err.message;
  }
});

// ---------- Projects / autosave ----------
$('projectNameInput').addEventListener('input', (e) => { projectName = e.target.value; });

// ---- change detection / save bookkeeping ----
// `updatedAt` must mean "the music changed", so autosave only writes when the
// saved state differs from what is already stored. The signature never encodes
// audio: AudioBuffers are identified by a per-object token (see storage/audioAssets.js).
const projectState = { createdAt: Date.now(), persisted: false, loading: false, lastSignature: null, lastVersionSignature: null };
const bufferTokens = new WeakMap();
let bufferTokenSeq = 0;
function bufferToken(b) { if (!b) return 0; let t = bufferTokens.get(b); if (!t) { t = ++bufferTokenSeq; bufferTokens.set(b, t); } return t; }

function projectSignature() {
  const m = currentMidiStateForSave();
  return JSON.stringify([
    // toJSON() = lines (+timestamps) + key + chords line + inline chords (Phase 3: chords were missing here, so editing them never counted as a change)
    projectName, readReleaseMetadata(), parseInt($('bpmSlider').value, 10), lyricsDoc.toJSON(),
    mixer ? mixer.tracks.map((t) => [t.toJSON(), bufferToken(t.buffer)]) : [],
    mixer ? mixer.buses.map((b) => b.toJSON()) : [],
    timeline.view ? timeline.view.laneManager.toJSON() : pendingLaneData,
    timeline.view ? timeline.view.loop.toJSON() : pendingLoopData,
    m.clips.map((c) => (c.toJSON ? c.toJSON() : c)), m.currentClipId, m.drumPattern, [m.sampler.name, m.sampler.rootNote, bufferToken(m.sampler.buffer)]
  ]);
}

function workspaceHasContent() {
  const hasLyrics = lyricsDoc.lines.some((l) => l && typeof l.text === 'string' && l.text.trim());
  return !!(mixer && mixer.tracks.length) || hasMidiContent(currentMidiStateForSave()) || hasLyrics;
}

async function serializeProject(savedBy = 'manual') {
  // Every track with audio is persisted, whatever created it (recording, import,
  // MIDI/drum bounce, AI mastering, split, merge, copy). See storage/audioAssets.js.
  // Prompt 03: entries carry the asset's Blob (no ArrayBuffer copy); the store writes only assets it does not already hold.
  const { audio, tracks } = mixer ? collectProjectAudioRefs(mixer.tracks) : { audio: [], tracks: [] };
  // Hub summary extras: real waveform peaks + duration, computed cheaply from live buffers.
  const durationSec = mixer ? projectDuration(mixer.tracks) : 0;
  const peaks = (mixer && durationSec > 0 ? computeAudioPeaks(mixer.tracks, durationSec) : null) || computeMidiPeaks(currentMidiStateForSave().clips);
  return {
    id: projectId,
    name: projectName,
    releaseMetadata: readReleaseMetadata(),
    createdAt: projectState.createdAt,
    updatedAt: Date.now(),
    savedBy,
    bpm: parseInt($('bpmSlider').value, 10),
    lyrics: lyricsDoc.toJSON(), // includes inline chords (lineChords); older projects simply lack the key
    audio,
    tracks,
    buses: mixer ? mixer.buses.map((b) => b.toJSON()) : [],
    lanes: timeline.view ? timeline.view.laneManager.toJSON() : pendingLaneData,
    loop: timeline.view ? timeline.view.loop.toJSON() : pendingLoopData,
    midi: await serializeMidiState(currentMidiStateForSave()),
    summary: { peaks, durationSec: durationSec > 0 ? durationSec : null }
  };
}

// The one place that writes the open project to storage.
async function persistProject(savedBy, signature = projectSignature()) {
  const project = await serializeProject(savedBy);
  try {
    await saveProject(project);
  } catch (err) {
    // Lets the save-error classifier explain a size-related failure.
    if (err && typeof err === 'object') { try { err.audioBytes = audioBytesOf(project); } catch (_) { /* frozen error: skip */ } }
    throw err;
  }
  projectState.persisted = true;
  projectState.lastSignature = signature;
  return project;
}
function markWorkspaceClean() { projectState.lastSignature = projectState.lastVersionSignature = projectSignature(); }

$('saveProjectBtn').addEventListener('click', async () => {
  // Goes through the same guarded runner as autosave, so the status badge and retry logic apply.
  const r = await autoSaver.saveManual(() => persistProject('manual'));
  if (r.ok) {
    toast('Project saved', 'success');
    if (isHomeActive()) refreshHome();
  } else if (!r.firstInEpisode) {
    toast(`${r.info.title}. ${r.info.message}`, 'error'); // the first failure of an episode is toasted by onFailure
  }
});

// Start a fresh, empty workspace (used by New Project and when the open project is deleted).
function resetWorkspace({ name = DEFAULT_PROJECT_NAME, bpm = 100 } = {}) {
  if (mixer && mixer.isPlaying) { mixer.stop(); setPlayUIState(false); }
  projectId = makeId('project');
  projectName = name;
  projectState.createdAt = Date.now();
  projectState.persisted = false;
  $('projectNameInput').value = projectName;
  setReleaseMetadata({ title: projectName });
  $('bpmSlider').value = bpm;
  $('bpmSlider').dispatchEvent(new Event('input'));
  if (mixer) { mixer.tracks = []; mixer.buses = []; }
  selectedTrackId = null;
  lyricsDoc.lines = []; lyricsDoc.key = ''; lyricsDoc.chordsText = ''; lyricsDoc.lineChords = {};
  $('lyricsInput').value = ''; $('keyInput').value = ''; $('chordsInput').value = '';
  applyMidiState(emptyMidiState()); // don't carry the previous project's MIDI into the new one
  timeline.view = null;
  pendingLaneData = null;
  pendingLoopData = null;
  undoStack.past = []; undoStack.future = [];
  $('undoBtn').disabled = true; $('redoBtn').disabled = true;
  renderTakes(); renderMixer(); renderTimeline(); renderLyricsLines();
  markWorkspaceClean();
  autoSaver?.reset();
}

// ---------------------------------------------------------------- Project Hub
const isHomeActive = () => $('view-home').classList.contains('active');
const hubErr = (message) => Object.assign(new Error(message), { userMessage: message });
function focusActiveTab() { const t = document.querySelector('#tabs button.active'); if (t) t.focus(); }

// Thrown by flushCurrentProject when the user chooses to stay on the current project.
class SwitchCancelled extends Error {}

// confirmDiscard: pass true ONLY from callers that are about to REPLACE the open workspace (create /
// open another project). Other callers (refresh Home, duplicate) just want the latest state on disk;
// if that fails they get the original error and nothing is discarded or asked.
async function flushCurrentProject({ confirmDiscard = false } = {}) {
  // Leaving the open project: make sure its latest state is on disk first.
  if (projectState.loading) return;
  if (!projectState.persisted && !workspaceHasContent()) return;
  const sig = projectSignature();
  if (sig === projectState.lastSignature) return;
  const r = await autoSaver.saveManual(() => persistProject('auto', sig));
  if (r.ok) return;
  if (!confirmDiscard) throw r.error;
  // Saving failed. Previously the caller's catch block then reset the workspace, silently throwing
  // away exactly the work that could not be saved. Ask first; default is to stay.
  const keepGoing = await confirmDialog({
    title: "Your latest changes couldn't be saved",
    message: `${r.info.message} Switching projects now will discard the unsaved changes in the open project.`,
    confirmLabel: 'Discard changes and continue'
  });
  if (!keepGoing) throw new SwitchCancelled('Switch cancelled: the open project has unsaved changes.');
  projectState.lastSignature = sig; // user explicitly accepted the loss
}

async function createProject(templateId) {
  const tpl = getTemplate(templateId);
  hub.showLoading('Creating your project…');
  try {
    await flushCurrentProject({ confirmDiscard: true });
    const existing = (await listProjectSummaries()).map((p) => p.name);
    resetWorkspace({ name: uniqueProjectName(DEFAULT_PROJECT_NAME, existing), bpm: tpl.bpm });
    if (tpl.instrument) {
      // Real MIDI state: the first clip starts on the template's instrument (audio engine only, no mic).
      await initMidiStudioOnce();
      if (currentMidiClip) currentMidiClip.instrument = tpl.instrument;
      syncMidiControls(); ensureLiveInstrument();
    }
    await persistProject('manual');       // appears on Home immediately, even while empty
    markWorkspaceClean();
    hub.clearStatus();
    switchTab(tpl.tab);
    focusActiveTab();
    toast(`Created "${projectName}"`, 'success');
  } catch (err) {
    if (err instanceof SwitchCancelled) { hub.clearStatus(); return; }
    console.error('Create project failed:', err);
    hub.showError({ title: "Couldn't create the project", text: "ReelTape could not save the new project to this browser's storage. Your other projects are safe." });
  }
}

// Opens a STORED project by id. Never touches the microphone.
async function openStoredProject(id) {
  hub.setBusy(id);
  hub.showLoading('Opening project…');
  const title = (hub.state.summaries.find((s) => s.id === id) || {}).name || 'project';
  try {
    const record = await loadProject(id);
    if (!record) throw Object.assign(new Error('missing'), { userMessage: 'This project no longer exists.' });
    const check = validateProjectRecord(record);
    if (!check.ok) throw Object.assign(new Error(check.reason), { userMessage: check.reason });
    await flushCurrentProject({ confirmDiscard: true });
    projectState.loading = true;           // autosave must not write while the workspace is half-loaded
    try { await openProject(record); } finally { projectState.loading = false; }
    projectState.createdAt = record.createdAt || projectState.createdAt;
    projectState.persisted = true;
    markWorkspaceClean();
    hub.clearStatus();
    switchTab(pickLandingTab(summarizeProject(record)));
    focusActiveTab();
  } catch (err) {
    if (err instanceof SwitchCancelled) { hub.clearStatus(); return; } // stay on the open project, untouched
    console.error(`Could not open project "${title}":`, err);
    // Whatever was half-loaded must not be saved over the stored project.
    projectState.loading = false; projectState.persisted = false;
    resetWorkspace();
    hub.showError({
      title: "Couldn't open this project",
      text: `${err && err.userMessage ? err.userMessage : 'The project data appears to be incomplete.'} Your other projects are safe.`
    });
  } finally {
    hub.setBusy(null);
    await hub.refresh();
    if (isHomeActive()) hub.titleEl.focus();
  }
}

async function renameStoredProject(id) {
  const current = hub.state.summaries.find((s) => s.id === id);
  if (!current) throw hubErr('That project no longer exists.');
  const name = await promptDialog({ title: 'Rename project', label: 'Project name', value: current.name, confirmLabel: 'Rename', validate: validateProjectName });
  if (name === null || name === current.name) return;
  if (id === projectId) {
    // Open project: change the LIVE state so autosave cannot write the old name back.
    projectName = name; $('projectNameInput').value = name;
    await persistProject('manual');
  } else {
    await renameProject(id, name);
  }
  toast(`Renamed to "${name}"`, 'success');
  await hub.refresh();
  const card = hub.root.querySelector(`[data-id="${CSS.escape(id)}"] .project-open`);
  if (card) card.focus();
}

async function duplicateStoredProject(id) {
  if (id === projectId) await flushCurrentProject();    // copy what is on screen, not a 20-second-old state
  const current = hub.state.summaries.find((s) => s.id === id);
  const names = hub.state.summaries.map((s) => s.name);
  const newId = await duplicateProject(id, copyName(current ? current.name : DEFAULT_PROJECT_NAME, names));
  toast('Project duplicated', 'success');
  await hub.refresh();
  const card = hub.root.querySelector(`[data-id="${CSS.escape(newId)}"] .project-open`);
  if (card) card.focus();
}

async function deleteStoredProject(id) {
  const current = hub.state.summaries.find((s) => s.id === id);
  const ok = await confirmDialog({
    title: `Delete "${current ? current.name : 'this project'}"?`,
    message: 'This permanently deletes the project, its audio, MIDI and version history from this browser. It cannot be undone. Export it first if you want to keep a copy.',
    confirmLabel: 'Delete project', cancelLabel: 'Keep project', destructive: true
  });
  if (!ok) return;
  await deleteProject(id);
  if (id === projectId) { projectState.persisted = false; resetWorkspace(); }  // otherwise autosave would bring it back
  if ($('versionHistoryPanel').open && $('versionHistoryPanel').dataset.projectId === id) $('versionHistoryPanel').close();
  toast('Project deleted', 'success');
  await hub.refresh();
  hub.focusFirst();
}

async function exportStoredProject(id) {
  // The open project is exported live; others from their stored record (same buildProjectZip path as Export > Project).
  const record = id === projectId ? await serializeProject('manual') : await loadProject(id);
  if (!record) throw hubErr('That project no longer exists.');
  const warnings = [];
  const blob = await buildProjectZipAsync(record, { onMissingAudio: 'skip', warnings });
  downloadBlob(blob, `${(record.name || 'project').replace(/[^\p{L}\p{N}_-]+/gu, '_')}.rtzip`);
  if (warnings.length) toast(`Exported, but ${warnings.length} damaged audio file(s) were left out: ${warnings.map((w) => w.error).slice(0, 2).join(' ')}`, 'warning');
  else toast('Project exported', 'success');
}

// Import adds the project to this browser's library and leaves you on Home (it is NOT opened
// automatically). Nothing is decoded here, so no audio engine is needed and import is fast;
// audio problems are reported per track when the project is opened.
async function importProjectFile(file) {
  hub.setBusy('import');
  hub.showLoading('Importing project…');
  try {
    const project = await readProjectZip(file, { lazy: true }); // audio stays on disk as Blob slices; verified while it is stored
    const check = validateProjectRecord(project);
    if (!check.ok) throw Object.assign(new Error(check.reason), { userMessage: check.reason });
    // Never overwrite silently: if a project with this id exists, import as a copy.
    const existing = await listProjectSummaries();
    const names = existing.map((p) => p.name);
    let asCopy = false;
    if (existing.some((p) => p.id === project.id)) {
      project.id = makeId('project'); project.name = copyName(project.name || DEFAULT_PROJECT_NAME, names); asCopy = true;
    }
    const nameCheck = validateProjectName(project.name);
    project.name = nameCheck.ok ? nameCheck.value : uniqueProjectName(DEFAULT_PROJECT_NAME, names);
    project.favorite = false; project.savedBy = 'manual';
    project.createdAt = Date.now(); project.updatedAt = Date.now();   // when it was added to this library
    // An imported file is external data: if one of its audio ids clashes with DIFFERENT audio already stored,
    // that audio is stored under a new content-derived id instead of the import failing or reusing the wrong bytes.
    const idReport = { remapped: [] };
    await saveProject(project, { onConflict: 'remap', report: idReport });
    if (idReport.remapped.length) console.info('Imported audio stored under new ids:', idReport.remapped);
    hub.clearStatus();
    toast(asCopy ? `Imported as "${project.name}" — a project with the same ID already exists` : `Imported "${project.name}"`, 'success');
    hub.setBusy(null);
    await hub.refresh();
    const card = hub.root.querySelector(`[data-id="${CSS.escape(project.id)}"] .project-open`);
    if (card) card.focus();
  } catch (err) {
    console.error('Import failed:', err);
    const clear = err && (err.userMessage || (['ZipFormatError', 'AssetError', 'ZipLimitError'].includes(err.name) ? err.message : null));
    hub.showError({ title: "Couldn't import this file", text: `${clear || 'It does not look like a valid ReelTape project (.rtzip).'} Your existing projects are safe.` });
  } finally {
    hub.setBusy(null);
    await hub.refresh();
  }
}

async function toggleFavoriteStored(id) {
  const s = hub.state.summaries.find((x) => x.id === id);
  await setFavorite(id, !(s && s.favorite));
  await hub.refresh();
}

const hub = new ProjectHub($('homeHub'), {
  listSummaries: listProjectSummaries,
  newProject: createProject,
  open: openStoredProject,
  rename: renameStoredProject,
  duplicate: duplicateStoredProject,
  remove: deleteStoredProject,
  exportProject: exportStoredProject,
  toggleFavorite: toggleFavoriteStored,
  importFile: importProjectFile,
  history: async (id) => { const s = hub.state.summaries.find((x) => x.id === id); if (s) await openVersionHistory(s); }
});
// Entering Home first saves the open project (no-op if unchanged), so the Hub never
// shows stale metadata for the project you were just working on.
async function refreshHome() {
  try { await flushCurrentProject(); } catch (err) { console.warn('Could not flush the open project before refreshing Home:', err); }
  return hub.refresh();
}

// Safety net for "Restore version": the project's CURRENT state is saved as a version before anything
// is replaced. If the open workspace is a different project, its unsaved work is flushed first,
// because opening the restored project replaces the workspace.
async function snapshotBeforeRestore(targetId) {
  if (projectId === targetId && (projectState.persisted || workspaceHasContent())) {
    const current = await persistProject('pre-restore');   // includes unsaved edits
    await saveVersionSnapshot(current);
    return;
  }
  if (workspaceHasContent() && (!projectState.persisted || projectSignature() !== projectState.lastSignature)) {
    await persistProject('auto');
  }
  const stored = await loadProject(targetId);
  if (stored) await saveVersionSnapshot(stored);
}

async function openVersionHistory(project) {
  const versions = await listVersionsForProject(project.id);
  $('versionHistoryProjectName').textContent = project.name;
  $('versionHistoryPanel').dataset.projectId = project.id;
  const list = $('versionHistoryList');
  list.textContent = '';
  if (!versions.length) {
    list.appendChild(emptyState({ title: 'No saved versions yet', text: 'Versions are captured automatically every few minutes while you work and something has changed.' }));
  } else {
    versions.forEach((v) => {
      const item = document.createElement('div');
      item.className = 'take-item';
      const info = document.createElement('div'); info.className = 'take-info';
      const nm = document.createElement('div'); nm.className = 'take-name'; nm.textContent = new Date(v.snapshotAt).toLocaleString();
      const meta = document.createElement('div'); meta.className = 'take-meta'; meta.textContent = `${v.tracks.length} track(s)`;
      info.append(nm, meta); item.appendChild(info);
      const btns = document.createElement('div');
      btns.className = 'row';
      btns.append(mkBtn('⏪ Restore', async () => {
        const ok = await confirmDialog({ title: 'Restore this version?', message: `The project "${project.name}" will be replaced by its state from ${new Date(v.snapshotAt).toLocaleString()}. Your current state is saved as a version first, so you can switch back.`, confirmLabel: 'Restore version' });
        if (!ok) return;
        projectState.loading = true; // autosave must not run while the swap is in progress
        let result;
        try {
          result = await restoreVersionSafely({
            projectId: project.id,
            versionId: v.versionId,
            loadVersion,
            validate: validateProjectRecord,
            prepare: (p) => prepareProject(p, { strict: true }),
            snapshotCurrent: () => snapshotBeforeRestore(project.id),
            commit: (prepared) => commitProject(prepared),
            persist: async (p) => {
              projectState.createdAt = p.createdAt || projectState.createdAt;
              const r = await autoSaver.saveManual(() => persistProject('manual'));
              if (!r.ok) throw r.error;
              markWorkspaceClean();
            }
          });
        } finally { projectState.loading = false; }
        if (!result.ok) { toast(result.message, 'error'); return; } // panel stays open; current project untouched
        $('versionHistoryPanel').close();
        switchTab('mixer');
        toast(result.message, result.persisted ? 'success' : 'warning');
        await hub.refresh();
      }));
      item.appendChild(btns);
      list.appendChild(item);
    });
  }
  if (!$('versionHistoryPanel').open) $('versionHistoryPanel').showModal();   // native modal: focus trap, Esc, focus restore
}
$('closeVersionHistoryBtn').addEventListener('click', () => $('versionHistoryPanel').close());

$('backupAllBtn').addEventListener('click', async () => {
  $('backupStatus').textContent = 'Backing up…';
  try {
    // Phase 10: the whole-library backup ZIP builder is only fetched when
    // someone actually presses "Backup all".
    const { exportFullBackup } = await import('./storage/backup.js');
    const blob = await exportFullBackup({ onProgress: (p) => { $('backupStatus').textContent = `Backing up ${p.done}/${p.total}…`; } });
    downloadBlob(blob, `reeltape_backup_${new Date().toISOString().slice(0, 10)}.zip`);
    $('backupStatus').textContent = blob.warnings && blob.warnings.length ? `Backed up, ${blob.warnings.length} damaged audio file(s) left out ⚠` : 'Backed up ✓';
    if (blob.warnings && blob.warnings.length) toast(`Backup finished, but ${blob.warnings.length} damaged audio file(s) could not be included (listed in backup-warnings.json).`, 'warning');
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
    const { restored, failed } = await importFullBackup(file, { onProgress: (p) => { $('backupStatus').textContent = `Restoring ${p.done}/${p.total}…`; } });
    $('backupStatus').textContent = failed.length ? `Restored ${restored}; ${failed.length} could not be restored ⚠` : `Restored ${restored} project(s) ✓`;
    if (failed.length) toast(`${failed.length} project(s) in the backup could not be restored (${failed.map((x) => x.name).slice(0, 3).join(', ')}). The others were restored.`, 'warning');
    refreshHome();
    refreshStorageReport();
  } catch (err) {
    $('backupStatus').textContent = err.message;
  }
  e.target.value = '';
});

// ---------- Storage panel + startup maintenance (Prompt 03) ----------
const mb = (n) => `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB`;
async function refreshStorageReport() {
  try {
    const r = await getStorageReport();
    const m = getMigrationStatus();
    const parts = [`Audio in use: ${mb(r.referencedBytes)}`];
    if (r.unreferencedBytes) parts.push(`${mb(r.unreferencedBytes)} unused (can be freed)`);
    if (r.assets.staging) parts.push(`${r.assets.staging} unfinished write(s) (cleaned automatically)`);
    if (r.estimate && r.estimate.quota) parts.push(`browser storage ${mb(r.estimate.usage)} of ${mb(r.estimate.quota)}${r.estimate.persisted === true ? ', persistent' : r.estimate.persisted === false ? ', not persistent' : ''}`);
    const legacy = r.projects.legacy + r.versions.legacy;
    if (m.state === 'running') parts.push(`upgrading storage format: ${m.done}/${m.total}`);
    else if (legacy) parts.push(`${legacy} older saved item(s) not upgraded yet${m.failed.length ? ` (${m.failed.length} failed, they still open normally)` : ''}`);
    $('storageSummary').textContent = parts.join(' · ');
  } catch (err) { console.warn('Storage report failed', err); $('storageSummary').textContent = "Couldn't read storage details."; }
}
$('storageCleanBtn').addEventListener('click', async () => {
  $('storageStatus').textContent = 'Cleaning…';
  try {
    const s = await collectGarbage({ stagingTtlMs: 10 * 60 * 1000 });
    $('storageStatus').textContent = s.errors.length ? `Freed ${mb(s.deletedBytes)}; some cleanup failed ⚠` : `Freed ${mb(s.deletedBytes)} ✓`;
  } catch (err) { $('storageStatus').textContent = err.message; }
  refreshStorageReport();
});
function renderCompatibilityReport() {
  const host = $('compatibilityReport');
  if (!host) return;
  const report = getCompatibilityReport();
  const label = { available: 'Available', limited: 'Limited', unavailable: 'Unavailable' };
  const rows = report.rows.map((row) => `
    <div class="row wrap" style="justify-content:space-between;gap:8px;padding:7px 0;border-bottom:1px solid var(--border,rgba(255,255,255,.08));">
      <div style="min-width:0;flex:1;"><strong>${escapeHtml(row.name)}</strong><div class="text-secondary" style="font-size:12px;">${escapeHtml(row.detail)}</div></div>
      <span class="badge">${label[row.status]}</span>
    </div>`).join('');
  host.innerHTML = `<p class="text-secondary" style="margin:0 0 8px;">${escapeHtml(report.browser)} · ${escapeHtml(report.os)} · ${report.secureContext ? 'Secure context' : 'Not a secure context'}</p>${rows}<p class="text-secondary" style="font-size:11px;margin:8px 0 0;">This is a live API capability check, not a certification of every device/browser combination. Permission, hardware, codec and OS policy can still affect behavior.</p>`;
}
$('compatibilityRefreshBtn').addEventListener('click', renderCompatibilityReport);

$('storageCheckBtn').addEventListener('click', async () => {
  $('storageStatus').textContent = 'Checking…';
  try {
    const res = await verifyAllAssets({ onProgress: (p) => { $('storageStatus').textContent = `Checking ${p.done}/${p.total}…`; } });
    if (!res.damaged.length) { $('storageStatus').textContent = `All ${res.checked} audio file(s) are intact ✓`; return; }
    const names = new Map((await listProjectSummaries()).map((p) => [p.id, p.name]));
    const affected = new Set();
    for (const d of res.damaged) { const o = await findAssetOwners(d.id); [...o.projects, ...o.versions.map((v) => v.split('__')[0])].forEach((id) => affected.add(names.get(id) || id)); }
    $('storageStatus').textContent = `${res.damaged.length} damaged audio file(s) ⚠`;
    toast(`${res.damaged.length} damaged audio file(s) found, used by: ${[...affected].slice(0, 4).join(', ')}. Export what still works, or restore an older version.`, 'warning');
  } catch (err) { $('storageStatus').textContent = err.message; }
});
async function startStorageMaintenance() {
  try { await recoverStorage(); } catch (err) { console.warn('Storage recovery failed (will retry next start):', err); }
  try {
    const result = await migrateAllPending({
      onProgress: () => refreshStorageReport(),
      shouldWait: () => !!(takeRecorderHolder.current && takeRecorderHolder.current.recording) // never compete with a live recording
    });
    if (result.migrated) toast(`Upgraded ${result.migrated} saved item(s) to the new audio storage.`, 'success');
    if (result.failed.length) toast(`${result.failed.length} older saved item(s) could not be upgraded yet. They still open normally; ReelTape will try again next time.`, 'warning');
  } catch (err) { console.warn('Storage upgrade failed:', err); }
  refreshStorageReport();
}
setTimeout(startStorageMaintenance, 3000); // after first paint; the Hub never waits for it
document.querySelector('#tabs button[data-tab="projects"]').addEventListener('click', () => refreshStorageReport());

// Opening/restoring is split in two so a failure can never leave a half-loaded workspace:
//  - prepareProject: everything that can fail or take time (audio decode, buses, MIDI, lyrics
//    validation) is built OFF TO THE SIDE. The live workspace is not touched.
//  - commitProject: swaps the prepared state in synchronously and rolls back if anything throws.
async function prepareProject(project, { strict = false } = {}) {
  await ensureAudio();
  const buses = (project.buses || []).map((b) => Bus.fromJSON(b));
  // A track whose audio is missing/corrupt is reported, never silently dropped,
  // and never prevents the rest of the project from loading.
  const { tracks: restoredTracks, failed } = await restoreProjectTracks(project, (ab) => engine.ctx.decodeAudioData(ab));
  // Restoring a VERSION replaces good live state, so it must not proceed with missing audio.
  if (strict && failed.length) throw new Error(describeFailedTracks(failed));
  const tracks = restoredTracks.map(({ meta, buffer }) => {
    const track = new Track({ name: meta.name, buffer });
    Object.assign(track, meta, { buffer });
    track.restoreAutomation(); // turn saved plain-object lanes back into AutomationLane instances
    return track;
  });
  const lyrics = sanitizeLyricsState(project.lyrics); // older projects: no lineChords -> {}
  // MIDI clips / drum pattern / sampler. Older projects have no `midi` field
  // and load with safe empty defaults; a sampler decode failure never blocks
  // opening the project.
  const midiState = await deserializeMidiState(project.midi, {
    decodeAudio: (buf) => engine.ctx.decodeAudioData(buf),
    bpm: project.bpm || 100
  });
  return { project, buses, tracks, failed, lyrics, midiState };
}

function captureWorkspace() {
  return {
    projectId, projectName, bpm: $('bpmSlider').value, tracks: mixer.tracks, buses: mixer.buses,
    lyrics: { lines: lyricsDoc.lines, key: lyricsDoc.key, chordsText: lyricsDoc.chordsText, lineChords: lyricsDoc.lineChords },
    inputs: { name: $('projectNameInput').value, lyrics: $('lyricsInput').value, key: $('keyInput').value, chords: $('chordsInput').value },
    releaseMetadata: readReleaseMetadata(),
    midi: currentMidiStateForSave(), pendingLaneData, pendingLoopData, timelineView: timeline.view
  };
}

function rollbackWorkspace(prev) {
  try {
    projectId = prev.projectId; projectName = prev.projectName;
    $('projectNameInput').value = prev.inputs.name;
    setReleaseMetadata(prev.releaseMetadata);
    $('bpmSlider').value = prev.bpm; $('bpmSlider').dispatchEvent(new Event('input'));
    mixer.tracks = prev.tracks; mixer.buses = prev.buses;
    Object.assign(lyricsDoc, prev.lyrics);
    $('lyricsInput').value = prev.inputs.lyrics; $('keyInput').value = prev.inputs.key; $('chordsInput').value = prev.inputs.chords;
    applyMidiState(prev.midi);
    pendingLaneData = prev.pendingLaneData; pendingLoopData = prev.pendingLoopData; timeline.view = prev.timelineView;
    renderLyricsLines(); renderTakes(); renderMixer(); renderTimeline();
  } catch (e) { console.error('Rollback after a failed project load also failed:', e); }
}

function commitProject(prepared) {
  const { project, buses, tracks, lyrics, midiState } = prepared;
  const prev = captureWorkspace();
  try {
    if (mixer.isPlaying) { mixer.stop(); setPlayUIState(false); } // don't leave the old project sounding
    projectId = project.id;
    projectName = project.name;
    $('projectNameInput').value = projectName;
    setReleaseMetadata(project.releaseMetadata || { title: projectName });
    $('bpmSlider').value = project.bpm || 100;
    $('bpmSlider').dispatchEvent(new Event('input'));

    mixer.tracks = [];
    mixer.buses = buses;
    tracks.forEach((t) => mixer.addTrack(t));

    lyricsDoc.lines = lyrics.lines;
    lyricsDoc.key = lyrics.key;
    lyricsDoc.chordsText = lyrics.chordsText;
    lyricsDoc.lineChords = lyrics.lineChords; // inline chords restored (Phase 3)
    // The editor fields must mirror the opened project; otherwise Edit shows stale/empty text and
    // "Reading mode" would overwrite the project's lyrics with it.
    $('lyricsInput').value = lyricsDoc.lines.map((l) => l.text).join('\n');
    $('keyInput').value = lyricsDoc.key; $('chordsInput').value = lyricsDoc.chordsText;
    if (chordEditorOpen) renderChordEditorLines();
    renderLyricsLines();

    applyMidiState(midiState);

    // Lanes/groups/loop restore into whatever timeline view exists next; if the
    // timeline tab hasn't been opened yet this session, stash it for when it is.
    pendingLaneData = project.lanes || null;
    pendingLoopData = project.loop || null;
    timeline.view = null;

    renderTakes(); renderMixer(); renderTimeline();
  } catch (err) {
    rollbackWorkspace(prev);
    throw err;
  }
  autoSaver?.reset();
}

async function openProject(project) {
  const prepared = await prepareProject(project);
  commitProject(prepared);
  if (prepared.midiState.warnings.length) toast(prepared.midiState.warnings[0], 'warning');
  if (prepared.lyrics.repairs.length) {
    console.warn('Lyrics data repaired on open:', prepared.lyrics.repairs);
    toast(`Some lyrics or chord data was damaged and repaired (${prepared.lyrics.repairs.length} item${prepared.lyrics.repairs.length > 1 ? 's' : ''}).`, 'warning');
  }
  switchTab('mixer');
  if (prepared.failed.length) { console.warn('Tracks not restored:', prepared.failed); toast(describeFailedTracks(prepared.failed), 'warning'); }
  else toast('Project loaded');
}

// Autosave only writes when something actually changed (so "Edited …" stays truthful and
// IndexedDB is not rewritten every 20 s), and never while a project is being loaded.
// Phase 3 (Task 5): all of it runs inside AutoSaver's guarded runner, so a failure is caught,
// classified, shown in the save status, retried with backoff and can never be an unhandled rejection.
// A task returns the saved project, null when there is nothing to save, or { busy: true } to decline.
autoSaver = new AutoSaver(() => null, {
  tasks: {
    save: async () => {
      if (projectState.loading) return { busy: true };
      if (!projectState.persisted && !workspaceHasContent()) return null;
      const sig = projectSignature();
      if (sig === projectState.lastSignature) return null;
      return persistProject('auto', sig);
    },
    saveVersion: async () => {
      if (projectState.loading) return { busy: true };
      if (!projectState.persisted && !workspaceHasContent()) return null;
      const sig = projectSignature();
      if (sig === projectState.lastVersionSignature) return null;   // no new snapshot for an unchanged project
      const project = await persistProject('auto', sig);
      await saveVersionSnapshot(project);
      projectState.lastVersionSignature = sig;
      return project;
    }
  },
  onStatus: renderSaveStatus,
  onFailure: (info, { firstInEpisode }) => { if (firstInEpisode) toast(`${info.title}. ${info.message}`, 'error'); },
  onRecovered: () => toast('Saving works again. Your project is saved.', 'success')
});
function renderSaveStatus(status) {
  const d = describeSaveStatus(status);
  [$('autosaveStatus'), $('saveIndicator')].forEach((el) => {
    el.textContent = d.text; el.dataset.tone = d.tone;
    el.title = status.error ? status.error.message : (status.persistent === false ? 'Browser storage is not marked persistent; it could be cleared under storage pressure.' : '');
  });
  $('saveIndicator').hidden = !d.text;
  $('saveRetryBtn').hidden = status.state !== 'error';
}
$('saveRetryBtn').addEventListener('click', async () => {
  const r = await autoSaver.retryNow();
  if (r.ok) toast('Project saved', 'success');
});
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
// Unified feedback (src/ui/ds/toast.js): toast(message, type?) with type info|success|warning|error.
function toast(msg, type = 'info') { showToast(msg, { type }); }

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
let samplerStart = 0;
let samplerEnd = 1;
let samplerName = '';
let midiTimeSignature = [4, 4];
let midiRecorder = new MidiRecorder();
let midiInputManager = null;
let drumPattern = new DrumPattern();
let stepSequencer = null;
let midiStudioInited = false;
let midiKeyboardBaseNote = 48;

function currentMidiBpm() {
  return metronome ? metronome.bpm : parseInt($('bpmSlider') ? $('bpmSlider').value : '100', 10);
}

// ---- MIDI project state (saved/restored with the project) ----
function currentMidiStateForSave() {
  return {
    clips: midiClips,
    currentClipId: currentMidiClip ? currentMidiClip.id : null,
    drumPattern,
    timeSignature: midiTimeSignature,
    sampler: { buffer: samplerBuffer, rootNote: samplerRoot, start: samplerStart, end: samplerEnd, name: samplerName }
  };
}

// Replaces the in-memory MIDI state (project open / new project) and, if the
// MIDI Studio UI already exists, refreshes it to match.
function applyMidiState(state) {
  if (midiPlayer) midiPlayer.stop();
  if (stepSequencer) stepSequencer.stop();
  if (liveInstrument && liveInstrument.allNotesOff) liveInstrument.allNotesOff();
  liveInstrument = null; liveInstrumentType = null;

  midiClips = state.clips;
  currentMidiClip = midiClips.find((c) => c.id === state.currentClipId) || midiClips[0] || null;
  drumPattern = state.drumPattern;
  midiTimeSignature = state.timeSignature || [4, 4];
  samplerBuffer = state.sampler.buffer;
  samplerRoot = state.sampler.rootNote;
  samplerStart = state.sampler.start ?? 0;
  samplerEnd = state.sampler.end ?? 1;
  samplerName = state.sampler.name;

  if (!midiStudioInited) return; // UI is built lazily from this state on first open
  if (!currentMidiClip) addNewMidiClip();
  else { pianoRoll.setClip(currentMidiClip); renderMidiClipSelect(); }
  stepSequencer.pattern = drumPattern;
  syncMidiControls();
  renderDrumGrid();
  ensureLiveInstrument();
}

function syncMidiControls() {
  if (currentMidiClip) {
    const sel = $('midiInstrumentSelect');
    if ([...sel.options].some((o) => o.value === currentMidiClip.instrument)) sel.value = currentMidiClip.instrument;
  }
  const isSampler = $('midiInstrumentSelect').value === 'sampler';
  $('midiSamplerFile').style.display = isSampler ? '' : 'none';
  $('midiSamplerLoadBtn').style.display = isSampler ? '' : 'none';
  $('midiSamplerName').textContent = samplerName || '';
  $('midiSampleStart').value = String(samplerStart);
  $('midiSampleEnd').value = String(samplerEnd);
  const synth = currentMidiClip?.metadata?.synthOptions || {};
  $('midiWaveSelect').value = synth.wave || 'sawtooth';
  $('midiFilterCutoff').value = String(synth.filterHz ?? 3500);
  $('midiAttack').value = String(synth.envelope?.attack ?? 0.005);
  $('midiDecay').value = String(synth.envelope?.decay ?? 0.12);
  $('midiSustain').value = String(synth.envelope?.sustain ?? 0.65);
  $('midiRelease').value = String(synth.envelope?.release ?? 0.25);
  const stepsSel = $('drumStepsSelect');
  if ([...stepsSel.options].some((o) => o.value === String(drumPattern.steps))) stepsSel.value = String(drumPattern.steps);
}

async function initMidiStudioOnce() {
  await ensureAudio();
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
  syncMidiControls(); // reflect restored project state (instrument, sampler name, steps)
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
    s.setRegion(samplerStart, samplerEnd);
    liveInstrument = s;
  } else {
    liveInstrument = createInstrument(type, engine.ctx, mixer.master, currentMidiClip?.metadata?.synthOptions || {});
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
  }).catch((err) => {
    // Web MIDI permission denied/unavailable must not surface as an unhandled rejection;
    // the on-screen keyboard, piano roll and drum machine work without hardware.
    console.warn('Web MIDI unavailable:', err);
    $('midiHardwareStatus').textContent = 'MIDI device access not granted — on-screen keyboard still works';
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
  // Clip names/ids are user- or import-controlled: escape (text AND attribute context).
  sel.innerHTML = midiClipOptionsHtml(midiClips);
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
      cell.title = `Velocity: ${Math.round((drumPattern.velocities?.[pad]?.[i] ?? 0.9) * 100)}% (right-click to edit)`;
      cell.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        const current = drumPattern.velocities?.[pad]?.[i] ?? 0.9;
        const value = window.prompt('Step velocity (1–127)', String(Math.round(current * 127)));
        if (value === null || value.trim() === '') return;
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 127) { toast('Velocity must be between 1 and 127.', 'warning'); return; }
        drumPattern.setVelocity(pad, i, parsed / 127);
        cell.title = `Velocity: ${Math.round(parsed / 127 * 100)}% (right-click to edit)`;
      });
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
  $('midiImportBtn').addEventListener('click', () => $('midiImportFile').click());
  $('midiImportFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const imported = importStandardMidiFile(await file.arrayBuffer());
      if (!imported.clips.length) throw new Error('No playable note tracks were found in this MIDI file.');
      const added = imported.clips.map((data, index) => {
        const clip = MidiClip.fromJSON({ ...data, id: undefined, name: data.name || `${file.name} ${index + 1}` });
        midiClips.push(clip);
        return clip;
      });
      currentMidiClip = added[0];
      midiTimeSignature = imported.timeSignature || [4, 4];
      const bpmControl = $('bpmSlider');
      const roundedBpm = Math.round(imported.bpm);
      const tempoApplied = roundedBpm >= Number(bpmControl.min) && roundedBpm <= Number(bpmControl.max);
      if (tempoApplied) { bpmControl.value = String(roundedBpm); bpmControl.dispatchEvent(new Event('input', { bubbles: true })); }
      if (pianoRoll) pianoRoll.setClip(currentMidiClip);
      renderMidiClipSelect(); syncMidiControls(); ensureLiveInstrument();
      const tempoNotice = tempoApplied ? ` Tempo ${roundedBpm} BPM, meter ${midiTimeSignature[0]}/${midiTimeSignature[1]}.` : ` Imported tempo ${roundedBpm} BPM is outside the app's ${bpmControl.min}–${bpmControl.max} BPM range; current tempo was kept.`;
      if (imported.warnings.length) toast(`Imported ${added.length} MIDI clip(s) with ${imported.warnings.length} warning(s): ${imported.warnings.slice(0, 2).join(' ')}${tempoNotice}`, 'warning');
      else toast(`Imported ${added.length} MIDI clip(s) from ${file.name}.${tempoNotice}`, 'success');
    } catch (err) { toast(`MIDI import failed: ${err.message}`, 'error'); }
    e.target.value = '';
  });
  $('midiExportBtn').addEventListener('click', () => {
    try {
      const buffer = exportStandardMidiFile({ clips: midiClips, format: Number($('midiExportFormat').value), bpm: currentMidiBpm(), timeSignature: midiTimeSignature, title: projectName });
      downloadBlob(new Blob([buffer], { type: 'audio/midi' }), `${(projectName || 'ReelTape').replace(/[^a-z0-9_-]+/gi, '_')}.mid`);
      toast(`Exported ${midiClips.length} MIDI clip(s).`, 'success');
    } catch (err) { toast(`MIDI export failed: ${err.message}`, 'error'); }
  });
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
  const updateSamplerRegion = () => {
    samplerStart = Number($('midiSampleStart').value);
    samplerEnd = Math.max(samplerStart + 0.01, Number($('midiSampleEnd').value));
    $('midiSampleEnd').value = String(samplerEnd);
    if (liveInstrument instanceof Sampler) liveInstrument.setRegion(samplerStart, samplerEnd);
  };
  $('midiSampleStart').addEventListener('input', updateSamplerRegion);
  $('midiSampleEnd').addEventListener('input', updateSamplerRegion);
  const updateSynthOptions = () => {
    if (!currentMidiClip) return;
    const prior = currentMidiClip.metadata?.synthOptions || {};
    currentMidiClip.metadata = { ...(currentMidiClip.metadata || {}), synthOptions: {
      wave: $('midiWaveSelect').value,
      filterHz: Number($('midiFilterCutoff').value),
      envelope: {
        attack: Number($('midiAttack').value), decay: Number($('midiDecay').value),
        sustain: Number($('midiSustain').value), release: Number($('midiRelease').value)
      }
    } };
    if (currentMidiClip.instrument === 'synth') { liveInstrument?.allNotesOff?.(); liveInstrument = null; liveInstrumentType = null; ensureLiveInstrument(); }
  };
  ['midiWaveSelect','midiFilterCutoff','midiAttack','midiDecay','midiSustain','midiRelease'].forEach((id) => $(id).addEventListener('change', updateSynthOptions));
  $('midiSamplerFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    await ensureAudio();
    const s = liveInstrument instanceof Sampler ? liveInstrument : new Sampler(engine.ctx, mixer.master);
    await s.loadFile(file);
    samplerBuffer = s.buffer;
    samplerRoot = s.rootNote;
    samplerStart = s.start; samplerEnd = s.end;
    samplerName = file.name;
    s.setRegion(samplerStart, samplerEnd);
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
      s.buffer = samplerBuffer; s.rootNote = samplerRoot; s.setRegion(samplerStart, samplerEnd);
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
        DRUM_PADS.forEach((pad) => { if (drumPattern.tracks[pad][i]) playDrumSound(offline, offline.destination, pad, drumPattern.velocities?.[pad]?.[i] ?? 0.9, t); });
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
  await ensureAudio();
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
  await ensureAudio();
  ensureLiveInstrument();
  if (!floatingPianoUI) buildFloatingPiano();
  floatingPianoPanel.toggle();
  $('floatingPianoBtn').classList.toggle('active', floatingPianoPanel.visible);
});

// ---------- Initial paint ----------
renderTakes();
refreshHome();
