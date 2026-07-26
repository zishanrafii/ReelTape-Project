// Phase 5 — AI Studio panel. Renders one card per AI_REGISTRY entry.
// 'ready' tools run for real against the selected track's buffer.
// 'placeholder' tools render disabled with their documented model
// requirement, exactly as reported by the registry — no fake results
// are ever displayed here.
import { AI_REGISTRY, runAiTool } from '../ai/index.js';

function fmtSec(s) {
  const m = Math.floor(s / 60);
  const sec = (s % 60).toFixed(1);
  return `${m}:${sec.padStart(4, '0')}`;
}

function renderResult(key, result) {
  if (result.available === false) {
    return `<div class="ai-result ai-unavailable">${result.reason} <span class="sub">(${result.requiresModel.format})</span></div>`;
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
  const state = { selectedTrackId: null, lastResults: {} };

  function trackOptionsHtml() {
    const tracks = deps.getTracks();
    if (!tracks.length) return '<option value="">No tracks yet — record or import audio first</option>';
    return tracks.map((t) => `<option value="${t.id}">${t.name}</option>`).join('');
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
      ${cats.map((cat) => `
        <h3 class="ai-category">${cat.name}</h3>
        <div class="ai-grid">
          ${cat.tools.map(([key, tool]) => `
            <div class="ai-card" data-key="${key}">
              <div class="row between">
                <strong>${tool.label}</strong>
                <span class="badge ${tool.status === 'ready' ? 'badge-ready' : 'badge-placeholder'}">
                  ${tool.status === 'ready' ? 'Ready' : 'Placeholder'}
                </span>
              </div>
              <p class="sub">${tool.description}</p>
              <p class="sub"><em>Input:</em> ${tool.input}<br><em>Output:</em> ${tool.output}</p>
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
      const result = await runAiTool(key, buffer);
      state.lastResults[key] = result;
      slot.innerHTML = renderResult(key, result);
      const addBtn = slot.querySelector('.ai-add-track-btn');
      if (addBtn) {
        addBtn.addEventListener('click', () => {
          const r = state.lastResults[key];
          if (r && r.buffer) {
            deps.addBufferAsTrack(r.buffer, `${deps.getTracks().find((t) => t.id === state.selectedTrackId)?.name || 'Track'} (mastered)`);
            deps.toast('Mastered result added as a new track.');
          }
        });
      }
    } catch (err) {
      slot.innerHTML = `<div class="ai-result ai-unavailable">Error: ${err.message}</div>`;
    }
  }

  render();
  return { refresh: render };
}
