// Phase 5 — AI Studio panel. Renders one card per AI_REGISTRY entry.
// 'ready' tools run for real against the selected track's buffer.
// 'placeholder' tools render disabled with their documented model
// requirement, exactly as reported by the registry — no fake results
// are ever displayed here.
import { AI_REGISTRY, runAiTool } from '../ai/index.js';
import { escapeHtml } from '../utils/escapeHtml.js';
import { generateComposition, parseMusicCommand } from '../ai/composition.js';
import { getAiProviderStatus } from '../ai/remoteStems.js';

// Track names/ids can come from imported projects, so they are escaped.
export function buildTrackOptionsHtml(tracks) {
  if (!tracks.length) return '<option value="">No tracks yet — record or import audio first</option>';
  return tracks.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}</option>`).join('');
}

function fmtSec(s) {
  const m = Math.floor(s / 60);
  const sec = (s % 60).toFixed(1);
  return `${m}:${sec.padStart(4, '0')}`;
}

function renderResult(key, result) {
  if (result.available === false) {
    return `<div class="ai-result ai-unavailable">${escapeHtml(result.reason)} <span class="sub">(${escapeHtml(result.requiresModel.format)})</span></div>`;
  }
  switch (key) {
    case 'bpmDetection':
      return `<div class="ai-result"><strong>${Math.round(result.bpm)} BPM</strong><span class="sub"> · ${result.method}</span></div>`;
    case 'keyDetection':
      return `<div class="ai-result"><strong>${result.key}</strong> <span class="badge">${Math.round(result.confidence * 100)}% confidence</span>
        <div class="sub">Alternatives: ${result.alternatives.join(', ')}</div>
        <div class="sub">${result.method}</div></div>`;
    case 'chordDetection': {
      const chips = result.progression
        .map((c) => `<span class="badge">${c.chord} <span class="sub">${fmtSec(c.startSec)}</span></span>`)
        .join(' ');
      return `<div class="ai-result">${chips || '<span class="sub">No clear chords detected.</span>'}
        <div class="sub" style="margin-top:6px;">${result.method}</div></div>`;
    }
    case 'silenceDetection':
      return `<div class="ai-result"><strong>${result.regions.length} quiet region(s) found</strong>${result.regions.slice(0, 8).map((r) => `<div class="sub">${fmtSec(r.startSec)}–${fmtSec(r.endSec)} (${r.durationSec.toFixed(2)}s)</div>`).join('') || '<div class="sub">No regions matched the selected threshold.</div>'}<div class="sub">${result.method}</div></div>`;
    case 'adaptiveNoiseGate':
    case 'noiseRemoval':
    case 'vocalPitchCorrection':
    case 'vocalDoublerLocal':
    case 'clickRepair':
    case 'dcOffsetRemoval':
    case 'vocalEnhancementLocal':
    case 'deEsser':
      return `<div class="ai-result"><strong>${key === 'clickRepair' ? `${result.repairedSamples} impulse(s) repaired` : key === 'dcOffsetRemoval' ? 'DC offset removed' : key === 'vocalEnhancementLocal' ? 'Vocal enhancement processed' : key === 'deEsser' ? 'De-essing processed' : key === 'vocalPitchCorrection' ? `${result.correctedFrames} pitch frame(s) corrected` : key === 'vocalDoublerLocal' ? 'Stereo vocal double created' : key === 'noiseRemoval' ? 'AI voice noise removal complete' : 'Noise reduction processed'}</strong><div class="sub">${result.method}</div><button class="ai-add-track-btn" data-tool="${key}">＋ Add processed audio as new track</button></div>`;
    case 'vocalHarmonyLocal':
      return `<div class="ai-result"><strong>Harmony layer prepared (${result.semitones > 0 ? '+' : ''}${result.semitones} semitones)</strong><div class="sub">${escapeHtml(result.method)}</div><button class="ai-add-stem-btn" data-stem="harmonyBuffer">＋ Add harmony layer as a new track</button></div>`;
    case 'stemSeparation':
      return `<div class="ai-result"><strong>Real AI separation complete · ${result.stemNames.length} stems returned</strong><div class="sub">${escapeHtml(result.provider)} · ${escapeHtml(result.method)}</div>${result.stemNames.map((stem) => `<button class="ai-add-stem-btn" data-stem="${stem}">＋ Add ${stem} track</button>`).join(' ')}</div>`;
    case 'harmonicPercussiveSplit':
      return `<div class="ai-result"><strong>Two components created: harmonic + percussive</strong><div class="sub">${escapeHtml(result.method)}</div><button class="ai-add-stem-btn" data-stem="harmonic">＋ Add harmonic track</button> <button class="ai-add-stem-btn" data-stem="percussive">＋ Add percussive track</button></div>`;
    case 'audioToMidi':
      return `<div class="ai-result"><strong>${result.noteCount} MIDI note(s) proposed · ${result.bpm} BPM</strong><div class="sub">${result.voicedFrames} voiced frames / ${result.totalFrames} analyzed</div><div class="sub">${escapeHtml(result.method)}</div><button class="ai-apply-midi-btn" data-tool="audioToMidi">＋ Review &amp; add MIDI clip</button></div>`;
    case 'polyphonicAudioToMidi':
      return `<div class="ai-result"><strong>${result.noteCount} simultaneous MIDI note event(s) proposed · ${result.bpm} BPM</strong><div class="sub">${result.frameCount} FFT frames analyzed</div><div class="sub">${escapeHtml(result.method)}</div><button class="ai-apply-midi-btn" data-tool="polyphonicAudioToMidi">＋ Review &amp; add MIDI clip</button></div>`;
    case 'vocalPitchAnalysis':
      return `<div class="ai-result"><strong>${result.voicedFrames} voiced frames / ${result.totalFrames} frames</strong><div class="sub">Common notes: ${result.noteSummary.map((n) => `${escapeHtml(n.note)} (${n.frames})`).join(', ') || 'No stable pitch detected'}</div><div class="sub">${result.method}</div></div>`;
    case 'vocalTimingAnalysis':
      return `<div class="ai-result"><strong>${result.phraseCount} phrase region(s)</strong>${result.phrases.slice(0, 12).map((p) => `<div class="sub">${fmtSec(p.startSec)}–${fmtSec(p.endSec)} (${p.durationSec.toFixed(2)}s)</div>`).join('')}<div class="sub">${result.method}</div></div>`;
    case 'breathDetection':
      return `<div class="ai-result"><strong>${result.count} short-activity candidate(s)</strong><div class="sub">${result.candidates.slice(0, 10).map((p) => `${fmtSec(p.startSec)}–${fmtSec(p.endSec)}`).join(' · ') || 'No candidates found'}</div><div class="sub">${result.method}</div></div>`;
    case 'mixAssistant':
      return `<div class="ai-result"><strong>Audio measurements</strong><div class="sub">Peak ${result.metrics.peakDb.toFixed(1)} dBFS · RMS ${result.metrics.rmsDb.toFixed(1)} dBFS · ${result.metrics.clippedSamples} clipped samples</div>${result.suggestions.map((s) => `<div class="ai-mix-suggestion"><strong>${escapeHtml(s.title)}</strong><div class="sub">${escapeHtml(s.detail)}</div></div>`).join('')}<div class="sub">${result.method}</div></div>`;
    case 'autoMastering':
      return `<div class="ai-result">
        <div>Before: ${result.before.peakDb.toFixed(1)} dB peak / ${result.before.rmsDb.toFixed(1)} dB RMS</div>
        <div>After: ${result.after.peakDb.toFixed(1)} dB peak / ${result.after.rmsDb.toFixed(1)} dB RMS</div>
        <div class="sub">${result.method}</div>
        <button class="ai-add-track-btn" data-tool="${key}">＋ Add mastered result as new track</button>
      </div>`;
    default:
      return `<div class="ai-result">${JSON.stringify(result)}</div>`;
  }
}

// deps: { getTracks(): Track[], getSelectedTrackId(): string|null,
//         addBufferAsTrack(buffer, name): void, toast(msg): void }
export function initAiStudio(container, deps) {
  const state = { selectedTrackId: null, lastResults: {}, composition: null, compositionUndo: null, providerStatus: null };

  function trackOptionsHtml() {
    return buildTrackOptionsHtml(deps.getTracks());
  }

  function currentBuffer() {
    const tracks = deps.getTracks();
    const track = tracks.find((t) => t.id === state.selectedTrackId) || tracks[0];
    return track ? track.buffer : null;
  }

  function categories() {
    const cats = [];
    for (const [key, tool] of Object.entries(AI_REGISTRY)) {
      let cat = cats.find((c) => c.name === tool.category);
      if (!cat) { cat = { name: tool.category, tools: [] }; cats.push(cat); }
      cat.tools.push([key, tool]);
    }
    return cats;
  }

  function render() {
    const cats = categories();
    container.innerHTML = `
      <div class="row wrap" style="margin-bottom:12px;">
        <label>Analyze/process track:
          <select id="aiTrackSelect">${trackOptionsHtml()}</select>
        </label>
      </div>
      <section class="ai-composition-lab">
        <h3 class="ai-category">Composition Lab</h3>
        <div class="ai-composition-controls">
          <label>Key <select id="aiComposeKey">${['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'].map((v) => `<option>${v}</option>`).join('')}</select></label>
          <label>Scale <select id="aiComposeScale"><option value="major">Major</option><option value="minor">Minor</option><option value="dorian">Dorian</option><option value="pentatonic">Pentatonic</option></select></label>
          <label>Style <select id="aiComposeGenre"><option value="pop">Pop</option><option value="romantic">Romantic</option><option value="rock">Rock</option><option value="cinematic">Cinematic</option><option value="ambient">Ambient</option><option value="jazz">Jazz</option></select></label>
          <label>Bars <input id="aiComposeBars" type="number" min="1" max="32" value="4"></label>
          <label>Tempo <input id="aiComposeTempo" type="number" min="40" max="240" value="100"></label>
          <button id="aiComposeGenerate" type="button">Generate MIDI idea</button>
        </div>
        <div class="ai-command-row"><label for="aiMusicCommand">Music command</label><input id="aiMusicCommand" type="text" placeholder="Create a romantic melody in C minor, 8 bars, 92 BPM"><button id="aiMusicCommandParse" type="button">Prepare proposal</button></div>
        <div id="aiCompositionResult" class="ai-result-slot" aria-live="polite"></div>
      </section>
      ${cats.map((cat) => `
        <h3 class="ai-category">${cat.name}</h3>
        <div class="ai-grid">
          ${cat.tools.map(([key, tool]) => `
            <div class="ai-card" data-key="${key}">
              <div class="row between">
                <strong>${tool.label}</strong>
                <span class="badge ${tool.status === 'ready' ? 'badge-ready' : 'badge-placeholder'}">
                  ${['stemSeparation', 'noiseRemoval'].includes(key) ? (state.providerStatus?.configured ? 'API Connected' : 'API key required') : tool.status === 'ready' ? 'Ready' : 'Placeholder'}
                </span>
              </div>
              <p class="sub">${tool.description}</p>
              <p class="sub"><em>Input:</em> ${tool.input}<br><em>Output:</em> ${tool.output}</p>
              ${['audioToMidi', 'polyphonicAudioToMidi'].includes(key) ? '<label class="sub">Project tempo (BPM) <input class="ai-midi-bpm" type="number" min="30" max="300" value="120" step="1"></label>' : ''}
              ${key === 'vocalPitchCorrection' ? '<div class="ai-vocal-controls"><label class="sub">Key <select class="ai-vocal-key">' + ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'].map((n) => `<option>${n}</option>`).join('') + '</select></label><label class="sub">Scale <select class="ai-vocal-scale"><option value="major">Major</option><option value="minor">Minor</option><option value="dorian">Dorian</option><option value="pentatonic">Pentatonic</option><option value="chromatic">Chromatic</option></select></label><label class="sub">Strength <input class="ai-vocal-amount" type="range" min="0" max="1" value="0.9" step="0.05"></label></div>' : ''}
              ${key === 'vocalHarmonyLocal' ? '<label class="sub">Harmony interval <select class="ai-harmony-interval"><option value="3">Minor 3rd</option><option value="4" selected>Major 3rd</option><option value="5">Perfect 4th</option><option value="7">Perfect 5th</option><option value="-3">Minor 3rd below</option><option value="-4">Major 3rd below</option></select></label>' : ''}
              <button class="ai-run-btn" data-key="${key}" ${tool.status === 'placeholder' ? '' : ''}>
                ${tool.status === 'ready' ? '▶ Run' : '▶ Run (shows requirement)'}
              </button>
              <div class="ai-result-slot" id="aiResult-${key}"></div>
            </div>
          `).join('')}
        </div>
      `).join('')}
    `;

    const select = container.querySelector('#aiTrackSelect');
    if (select) {
      if (state.selectedTrackId) select.value = state.selectedTrackId;
      select.addEventListener('change', () => { state.selectedTrackId = select.value; });
      if (!state.selectedTrackId && select.value) state.selectedTrackId = select.value;
    }

    container.querySelectorAll('.ai-run-btn').forEach((btn) => {
      btn.addEventListener('click', async () => runTool(btn.dataset.key));
    });
    container.querySelector('#aiComposeGenerate')?.addEventListener('click', generateMidiIdea);
    container.querySelector('#aiMusicCommandParse')?.addEventListener('click', prepareMusicCommand);
  }

  async function runTool(key) {
    const tool = AI_REGISTRY[key];
    const slot = container.querySelector(`#aiResult-${key}`);
    const buffer = currentBuffer();
    if (tool.status === 'ready' && !buffer) {
      deps.toast('Select a track with audio first.');
      return;
    }
    slot.innerHTML = '<div class="ai-result sub">Working…</div>';
    try {
      let opts;
      if (['audioToMidi', 'polyphonicAudioToMidi'].includes(key)) opts = { bpm: Number(container.querySelector('.ai-midi-bpm')?.value || 120) };
      if (key === 'vocalPitchCorrection') opts = { key: slot.closest('.ai-card')?.querySelector('.ai-vocal-key')?.value || 'C', scale: slot.closest('.ai-card')?.querySelector('.ai-vocal-scale')?.value || 'major', amount: Number(slot.closest('.ai-card')?.querySelector('.ai-vocal-amount')?.value || 0.9) };
      if (key === 'vocalHarmonyLocal') opts = { semitones: Number(slot.closest('.ai-card')?.querySelector('.ai-harmony-interval')?.value || 4) };
      const result = await runAiTool(key, buffer, opts);
      state.lastResults[key] = result;
      slot.innerHTML = renderResult(key, result);
      const midiBtn = slot.querySelector('.ai-apply-midi-btn');
      if (midiBtn) midiBtn.addEventListener('click', () => {
        const r = state.lastResults[key];
        if (!r?.clip || !deps.addMidiClip) { deps.toast('MIDI clip insertion is not connected.'); return; }
        state.compositionUndo = deps.addMidiClip(r.clip) || null;
        if (state.compositionUndo) {
          midiBtn.textContent = 'Undo MIDI insertion';
          midiBtn.addEventListener('click', () => { state.compositionUndo?.(); state.compositionUndo = null; midiBtn.disabled = true; midiBtn.textContent = 'MIDI insertion undone'; deps.toast('Audio-to-MIDI insertion undone.'); }, { once: true });
        } else { midiBtn.disabled = true; midiBtn.textContent = 'MIDI clip added'; }
        deps.toast('Transcribed MIDI clip added to the project.');
      });
      const addBtn = slot.querySelector('.ai-add-track-btn');
      if (addBtn) {
        addBtn.addEventListener('click', () => {
          const r = state.lastResults[key];
          if (r && r.buffer) {
            const suffix = ({ autoMastering: 'mastered', noiseRemoval: 'AI-voice-cleaned', clickRepair: 'click-repaired', dcOffsetRemoval: 'dc-corrected', vocalEnhancementLocal: 'vocal-enhanced', deEsser: 'de-essed', vocalPitchCorrection: 'pitch-corrected', vocalDoublerLocal: 'doubled', adaptiveNoiseGate: 'noise-reduced' })[key] || 'processed';
            deps.addBufferAsTrack(r.buffer, `${deps.getTracks().find((t) => t.id === state.selectedTrackId)?.name || 'Track'} (${suffix})`);
            deps.toast('Processed audio added as a new track.');
          }
        });
      }
      slot.querySelectorAll('.ai-add-stem-btn').forEach((stemBtn) => stemBtn.addEventListener('click', () => {
        const r = state.lastResults[key], stem = stemBtn.dataset.stem;
        if (r?.[stem] && deps.addBufferAsTrack) {
          const base = deps.getTracks().find((t) => t.id === state.selectedTrackId)?.name || 'Track';
          deps.addBufferAsTrack(r[stem], `${base} (${stem})`);
          deps.toast(`${stem} component added as a new track.`);
        }
      }));
    } catch (err) {
      slot.innerHTML = `<div class="ai-result ai-unavailable">Error: ${escapeHtml(err.message)}</div>`;
    }
  }

  function showCompositionProposal(result) {
    state.composition = result;
    const slot = container.querySelector('#aiCompositionResult');
    if (!slot) return;
    slot.innerHTML = `<div class="ai-result"><strong>${escapeHtml(result.genre)} · ${escapeHtml(result.key)} ${escapeHtml(result.scale)} · ${result.bars} bars</strong><div class="sub">${result.clip.notes.length} MIDI notes · ${result.tempo} BPM · Chords: ${result.chordNames.map(escapeHtml).join(' – ')}</div><div class="sub">${escapeHtml(result.method)}</div><button id="aiComposeApply" type="button">Apply to Piano Roll</button></div>`;
    slot.querySelector('#aiComposeApply')?.addEventListener('click', () => {
      if (!deps.addMidiClip) { deps.toast('MIDI clip insertion is not connected.'); return; }
      const clip = result.clip;
      state.compositionUndo = deps.addMidiClip(clip) || null;
      const apply = slot.querySelector('#aiComposeApply');
      if (apply) { apply.textContent = 'Undo AI MIDI insertion'; apply.id = 'aiComposeUndo'; }
      slot.querySelector('#aiComposeUndo')?.addEventListener('click', () => {
        if (state.compositionUndo) state.compositionUndo();
        state.compositionUndo = null;
        showCompositionProposal(result);
        deps.toast('AI MIDI insertion undone.');
      }, { once: true });
      deps.toast('AI composition added as a new MIDI clip.');
    });
  }

  function generateMidiIdea(overrides = {}) {
    try {
      const val = (id, fallback) => container.querySelector(`#${id}`)?.value ?? fallback;
      const result = generateComposition({
        key: overrides.key || val('aiComposeKey', 'C'), scale: overrides.scale || val('aiComposeScale', 'major'),
        genre: overrides.genre || val('aiComposeGenre', 'pop'), bars: overrides.bars || Number(val('aiComposeBars', 4)),
        tempo: overrides.tempo || Number(val('aiComposeTempo', 100))
      });
      showCompositionProposal(result);
    } catch (err) { deps.toast(err.message); }
  }

  function prepareMusicCommand() {
    const command = container.querySelector('#aiMusicCommand')?.value || '';
    const parsed = parseMusicCommand(command);
    const slot = container.querySelector('#aiCompositionResult');
    if (!parsed.supported) { if (slot) slot.textContent = parsed.reason || 'This command is not supported yet.'; return; }
    if (slot) slot.innerHTML = `<div class="ai-result"><strong>Proposal ready for review</strong><div class="sub">${escapeHtml(parsed.proposal.genre)} · ${escapeHtml(parsed.proposal.key)} ${escapeHtml(parsed.proposal.scale)} · ${parsed.proposal.bars} bars · ${parsed.proposal.tempo} BPM</div><button id="aiCommandGenerate" type="button">Generate preview</button></div>`;
    slot?.querySelector('#aiCommandGenerate')?.addEventListener('click', () => generateMidiIdea(parsed.proposal));
  }

  render();
  return { refresh: render };
}
