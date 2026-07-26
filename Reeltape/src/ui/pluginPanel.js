// src/ui/pluginPanel.js
//
// Renders the "🧩 Plugins" tab: every registered effect/instrument/theme
// plugin with an enable/disable switch, plus two forms for loading custom
// plugins at runtime — one genuinely sandboxed (AudioWorklet), one not
// (dynamic import of a module URL). The distinction is shown to the user
// rather than glossed over, per this project's honesty policy.
import { pluginManager, registerCustomWorkletEffectPlugin, registerCustomModulePlugin } from '../plugins/index.js';

let rootEl = null;
let mounted = false;

export function mountPluginPanel(el) {
  rootEl = el;
  if (!mounted) {
    mounted = true;
    pluginManager.on('change', () => renderPluginPanel());
  }
  renderPluginPanel();
}

function sandboxLabel(sandbox) {
  if (sandbox === 'audioworklet') return 'AudioWorklet sandbox';
  if (sandbox === 'worker') return 'Worker sandbox';
  return 'declarative, no code runs';
}

function statusLabel(status) {
  if (status === 'active') return 'Active';
  if (status === 'activating') return 'Starting…';
  if (status === 'error') return 'Error';
  return 'Disabled';
}

export function renderPluginPanel() {
  if (!rootEl) return;
  rootEl.innerHTML = '';

  const plugins = pluginManager.list();
  const listWrap = document.createElement('div');
  if (!plugins.length) {
    const empty = document.createElement('p');
    empty.className = 'plugin-card-desc';
    empty.textContent = 'No plugins registered yet.';
    listWrap.appendChild(empty);
  } else {
    plugins.forEach((p) => listWrap.appendChild(renderPluginCard(p)));
  }
  rootEl.appendChild(listWrap);
  rootEl.appendChild(renderCustomWorkletForm());
  rootEl.appendChild(renderCustomModuleForm());
}

function renderPluginCard(p) {
  const card = document.createElement('div');
  card.className = 'plugin-card' + (p.status !== 'active' ? ' inactive' : '') + (p.status === 'error' ? ' error' : '');

  const header = document.createElement('div');
  header.className = 'plugin-card-header';

  const title = document.createElement('div');
  title.className = 'plugin-card-title';
  const typeIcon = { effect: '✦', instrument: '🎹', theme: '🎨' }[p.type] || '🧩';
  title.append(`${typeIcon} ${p.name} `);
  const statusBadge = document.createElement('span');
  statusBadge.className = 'badge' + (p.status === 'active' ? ' badge-ready' : '') + (p.status === 'error' ? ' roadmap' : '');
  statusBadge.textContent = statusLabel(p.status);
  title.appendChild(statusBadge);

  const switchWrap = document.createElement('label');
  switchWrap.className = 'plugin-switch';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = p.status === 'active' || p.status === 'activating';
  cb.disabled = p.status === 'activating';
  cb.addEventListener('change', () => {
    if (cb.checked) {
      try { pluginManager.activate(p.id); } catch (e) { alert(e.message); cb.checked = false; }
    } else {
      pluginManager.deactivate(p.id);
    }
  });
  switchWrap.append(cb, document.createTextNode(' enabled'));

  header.append(title, switchWrap);

  const desc = document.createElement('div');
  desc.className = 'plugin-card-desc';
  desc.textContent = p.description || '';

  const meta = document.createElement('div');
  meta.className = 'plugin-card-meta';
  meta.textContent = `v${p.version} · ${p.type} · ${sandboxLabel(p.sandbox)}${p.builtin ? ' · bundled example' : ' · custom'}`;

  card.append(header, desc, meta);

  if (p.error) {
    const err = document.createElement('div');
    err.className = 'plugin-card-desc';
    err.style.color = 'var(--red)';
    err.textContent = `Error: ${p.error}`;
    card.appendChild(err);
  }

  if (!p.builtin) {
    const removeBtn = document.createElement('button');
    removeBtn.className = 'ghost';
    removeBtn.style.alignSelf = 'flex-start';
    removeBtn.textContent = '🗑 Remove';
    removeBtn.addEventListener('click', () => pluginManager.unregister(p.id));
    card.appendChild(removeBtn);
  }

  return card;
}

function mkTextInput(placeholder) {
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = placeholder;
  input.style.width = '100%';
  input.style.marginBottom = '4px';
  return input;
}

function renderCustomWorkletForm() {
  const panel = document.createElement('div');
  panel.className = 'plugin-card';

  const h = document.createElement('div');
  h.className = 'plugin-card-title';
  h.textContent = '➕ Add a sandboxed effect plugin';

  const desc = document.createElement('div');
  desc.className = 'plugin-card-desc';
  desc.textContent = 'Paste AudioWorkletProcessor source (must call registerProcessor(...)). It runs isolated in an AudioWorkletGlobalScope — no DOM or window access, same real sandbox the bundled Ring Modulator plugin uses.';

  const idInput = mkTextInput('Plugin id, e.g. myEffectPlugin');
  const nameInput = mkTextInput('Display name');
  const procNameInput = mkTextInput('processorName string passed to registerProcessor(...)');
  const codeArea = document.createElement('textarea');
  codeArea.className = 'plugin-code';
  codeArea.placeholder = 'class MyProcessor extends AudioWorkletProcessor {\n  process(inputs, outputs) { /* ... */ return true; }\n}\nregisterProcessor("my-processor", MyProcessor);';

  const btn = document.createElement('button');
  btn.className = 'primary';
  btn.textContent = 'Load plugin';
  btn.addEventListener('click', () => {
    try {
      registerCustomWorkletEffectPlugin({
        id: idInput.value.trim(),
        name: nameInput.value.trim() || idInput.value.trim(),
        processorName: procNameInput.value.trim(),
        processorCode: codeArea.value
      });
      idInput.value = ''; nameInput.value = ''; procNameInput.value = ''; codeArea.value = '';
    } catch (e) {
      alert('Could not load plugin: ' + e.message);
    }
  });

  panel.append(h, desc, idInput, nameInput, procNameInput, codeArea, btn);
  return panel;
}

function renderCustomModuleForm() {
  const panel = document.createElement('div');
  panel.className = 'plugin-card';

  const h = document.createElement('div');
  h.className = 'plugin-card-title';
  h.textContent = '🔗 Load a plugin module from a URL';

  const desc = document.createElement('div');
  desc.className = 'plugin-card-desc';
  desc.textContent = 'Not sandboxed — a module loaded this way runs with full page privileges, the same trust level as any other script. Only load URLs you trust.';

  const urlInput = mkTextInput('https://example.com/my-reeltape-plugin.js');
  const btn = document.createElement('button');
  btn.className = 'primary';
  btn.textContent = 'Load module';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await registerCustomModulePlugin(urlInput.value.trim());
      urlInput.value = '';
    } catch (e) {
      alert('Could not load plugin module: ' + e.message);
    } finally {
      btn.disabled = false;
    }
  });

  panel.append(h, desc, urlInput, btn);
  return panel;
}
