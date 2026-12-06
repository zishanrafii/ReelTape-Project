// Phase 7 Prompt 02 — searchable Plugin Manager.
// Keeps the existing card styling while adding install, discovery, version,
// category and compatibility controls. Module plugins are trusted code, not sandboxed.
import {
  pluginManager,
  registerCustomWorkletEffectPlugin,
  registerCustomModulePlugin,
  registerCustomModuleFile,
  mountUiExtensions
} from '../plugins/index.js';

let rootEl = null;
let mounted = false;
let extensionCleanup = () => {}; 
const filters = { query: '', type: 'all', category: 'all', status: 'all', sort: 'name' };

export function mountPluginPanel(el) {
  rootEl = el;
  if (!mounted) {
    mounted = true;
    pluginManager.on('change', () => renderPluginPanel());
  }
  renderPluginPanel();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function makeSelect(options, value, onChange) {
  const select = document.createElement('select');
  select.style.minWidth = '120px';
  select.style.maxWidth = '100%';
  options.forEach(([label, optionValue]) => {
    const option = document.createElement('option');
    option.value = optionValue;
    option.textContent = label;
    select.appendChild(option);
  });
  select.value = value;
  select.addEventListener('change', () => { onChange(select.value); renderPluginPanel(); });
  return select;
}

export function renderPluginPanel() {
  if (!rootEl) return;
  extensionCleanup();
  extensionCleanup = () => {};
  rootEl.innerHTML = '';
  rootEl.appendChild(renderManagerToolbar());

  const plugins = pluginManager.list(filters);
  const summary = element('div', 'plugin-card-desc', `${plugins.length} plugin${plugins.length === 1 ? '' : 's'} shown · Plugin API ${pluginManager.getApiInfo().apiVersion}`);
  summary.style.margin = '4px 0 10px';
  rootEl.appendChild(summary);

  const listWrap = element('div');
  if (!plugins.length) {
    listWrap.appendChild(element('p', 'plugin-card-desc', 'No plugins match these filters. Try another search or category.'));
  } else {
    plugins.forEach((plugin) => listWrap.appendChild(renderPluginCard(plugin)));
  }
  rootEl.appendChild(listWrap);
  rootEl.appendChild(renderInstallPanel());
  rootEl.appendChild(renderCustomWorkletForm());
  const extensionSlot = element('div', 'plugin-extension-slot');
  extensionSlot.setAttribute('data-plugin-extension-slot', 'plugin-manager-footer');
  rootEl.appendChild(extensionSlot);
  extensionCleanup = mountUiExtensions('plugin-manager-footer', extensionSlot, { pluginManager });
}

function renderManagerToolbar() {
  const panel = element('div', 'plugin-card');
  const heading = element('div', 'plugin-card-title', '🧩 Plugin Library');
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Search plugins, authors, categories…';
  search.value = filters.query;
  search.setAttribute('aria-label', 'Search plugins');
  search.style.width = '100%';
  search.addEventListener('input', () => {
    filters.query = search.value;
    const cursor = search.selectionStart;
    renderPluginPanel();
    const replacement = rootEl.querySelector('input[type="search"]');
    replacement?.focus();
    replacement?.setSelectionRange(cursor, cursor);
  });
  const row = element('div');
  row.style.display = 'flex'; row.style.flexWrap = 'wrap'; row.style.gap = '8px';
  row.append(
    makeSelect([['All types', 'all'], ['Effects', 'effect'], ['Instruments', 'instrument'], ['Themes', 'theme'], ['MIDI Processors', 'midiProcessor'], ['Analysis', 'analysis'], ['Utilities', 'utility'], ['UI Extensions', 'uiExtension']], filters.type, (v) => { filters.type = v; }),
    makeSelect([['All categories', 'all'], ...pluginManager.getCategories().map((c) => [c, c])], filters.category, (v) => { filters.category = v; }),
    makeSelect([['All states', 'all'], ['Enabled', 'enabled'], ['Disabled', 'disabled'], ['Errors', 'error']], filters.status, (v) => { filters.status = v; }),
    makeSelect([['Sort: Name', 'name'], ['Sort: Version', 'version']], filters.sort, (v) => { filters.sort = v; })
  );
  panel.append(heading, search, row);
  return panel;
}

function sandboxLabel(sandbox) {
  if (sandbox === 'audioworklet') return 'AudioWorklet isolated thread (not a security sandbox)';
  if (sandbox === 'worker') return 'Worker compute stage (main-thread factory remains trusted code)';
  return 'trusted module / no isolation';
}

function statusLabel(status) {
  if (status === 'active') return 'Enabled';
  if (status === 'activating') return 'Starting…';
  if (status === 'error') return 'Error';
  return 'Disabled';
}

function renderPluginCard(plugin) {
  const card = element('div', `plugin-card${plugin.status !== 'active' ? ' inactive' : ''}${plugin.status === 'error' ? ' error' : ''}`);
  const header = element('div', 'plugin-card-header');
  const title = element('div', 'plugin-card-title');
  const typeIcon = { effect: '✦', instrument: '🎹', theme: '🎨', midiProcessor: '🎼', analysis: '📊', utility: '🛠', uiExtension: '🧩' }[plugin.type] || '🧩';
  title.append(`${typeIcon} ${plugin.name} `);
  const badge = element('span', `badge${plugin.status === 'active' ? ' badge-ready' : ''}${plugin.status === 'error' ? ' roadmap' : ''}`, statusLabel(plugin.status));
  title.appendChild(badge);

  const switchWrap = element('label', 'plugin-switch');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = plugin.status === 'active' || plugin.status === 'activating';
  checkbox.disabled = plugin.status === 'activating' || !plugin.compatibility.compatible;
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) {
      try { pluginManager.activate(plugin.id); } catch (error) { alert(error.message); checkbox.checked = false; }
    } else pluginManager.deactivate(plugin.id);
  });
  switchWrap.append(checkbox, document.createTextNode(' enabled'));
  header.append(title, switchWrap);

  const desc = element('div', 'plugin-card-desc', plugin.description || '');
  const meta = element('div', 'plugin-card-meta', `v${plugin.version} · API ${plugin.apiVersion || 'legacy'} · ${plugin.type} · ${plugin.category} · ${sandboxLabel(plugin.sandbox)}${plugin.builtin ? ' · bundled example' : ' · custom'}`);
  card.append(header, desc, meta);
  if (plugin.runtimeTrust) {
    const trustText = plugin.runtimeTrust === 'audio-worklet-isolated-thread-not-security-boundary'
      ? 'Runtime boundary: AudioWorklet has no DOM/window, but it is not a complete security sandbox.'
      : plugin.runtimeTrust === 'worker-compute-with-main-thread-factory'
        ? 'Runtime boundary: patch calculation runs in a Worker; the instrument factory runs on the main thread and must be trusted.'
        : 'Runtime boundary: plugin code runs with page privileges. Install and enable only code you trust.';
    card.appendChild(element('div', 'plugin-card-desc', trustText));
  }
  if (plugin.requestedPermissions?.length) {
    const permissions = element('div', 'plugin-card-desc');
    permissions.appendChild(element('strong', '', 'Requested permissions'));
    plugin.requestedPermissions.forEach((permission) => {
      const row = element('div');
      row.style.display = 'flex'; row.style.alignItems = 'center'; row.style.justifyContent = 'space-between'; row.style.gap = '8px';
      const granted = plugin.grantedPermissions?.includes(permission);
      row.appendChild(element('span', '', `${permission} · ${granted ? 'Granted' : 'Not granted'}`));
      const action = element('button', 'ghost', granted ? 'Revoke' : 'Grant');
      action.addEventListener('click', () => {
        if (!granted && !confirm(`Grant ${permission} to ${plugin.name}? This permission applies to its Worker compute stage only.`)) return;
        const next = new Set(plugin.grantedPermissions || []);
        if (granted) next.delete(permission); else next.add(permission);
        try { pluginManager.setGrantedPermissions(plugin.id, [...next]); }
        catch (error) { alert(`Could not update permission: ${error.message}`); }
      });
      row.appendChild(action); permissions.appendChild(row);
    });
    card.appendChild(permissions);
  }

  const compatibility = element('div', 'plugin-card-desc', plugin.compatibility.compatible
    ? `✓ Compatible with ReelTape Plugin API ${plugin.compatibility.apiVersion}`
    : `⚠ Incompatible: ${plugin.compatibility.reason}`);
  compatibility.style.color = plugin.compatibility.compatible ? 'var(--success-text)' : 'var(--danger-text)';
  card.appendChild(compatibility);

  if (plugin.error) card.appendChild(element('div', 'plugin-card-desc', `Error: ${plugin.error}`));
  if (!plugin.builtin) {
    const remove = element('button', 'ghost', '🗑 Remove plugin');
    remove.style.alignSelf = 'flex-start';
    remove.addEventListener('click', () => {
      if (confirm(`Remove ${plugin.name} from this session?`)) pluginManager.unregister(plugin.id);
    });
    card.appendChild(remove);
  }
  return card;
}

function renderInstallPanel() {
  const panel = element('div', 'plugin-card');
  panel.appendChild(element('div', 'plugin-card-title', '➕ Install plugin module'));
  panel.appendChild(element('div', 'plugin-card-desc', 'Install a JavaScript ES module from your device or a URL. Module code runs with full page privileges; it is not sandboxed. Only install code from developers you trust. Local-file installs are session-only and must be reinstalled after reload.'));

  const fileInput = document.createElement('input');
  fileInput.type = 'file'; fileInput.accept = '.js,.mjs,text/javascript';
  fileInput.setAttribute('aria-label', 'Choose plugin module file');
  const fileButton = element('button', 'primary', 'Install selected file');
  fileButton.addEventListener('click', async () => {
    const file = fileInput.files?.[0];
    if (!file) { alert('Choose a .js or .mjs plugin file first.'); return; }
    if (!confirm('This plugin module executes with full page privileges and is not sandboxed. Install only code you trust. Continue?')) return;
    fileButton.disabled = true;
    try { await registerCustomModuleFile(file); fileInput.value = ''; }
    catch (error) { alert(`Could not install plugin: ${error.message}`); }
    finally { fileButton.disabled = false; }
  });

  const urlInput = document.createElement('input');
  urlInput.type = 'url'; urlInput.placeholder = 'https://example.com/my-reeltape-plugin.js'; urlInput.style.width = '100%';
  const urlButton = element('button', 'primary', 'Install from URL');
  urlButton.addEventListener('click', async () => {
    const url = urlInput.value.trim();
    if (!/^https:\/\//i.test(url)) { alert('Use a valid HTTPS module URL.'); return; }
    if (!confirm('This remote module executes with full page privileges and is not sandboxed. Install only code you trust. Continue?')) return;
    urlButton.disabled = true;
    try { await registerCustomModulePlugin(url); urlInput.value = ''; }
    catch (error) { alert(`Could not install plugin: ${error.message}`); }
    finally { urlButton.disabled = false; }
  });
  panel.append(fileInput, fileButton, urlInput, urlButton);
  return panel;
}

function renderCustomWorkletForm() {
  const panel = element('div', 'plugin-card');
  panel.appendChild(element('div', 'plugin-card-title', '➕ Add a sandboxed AudioWorklet effect'));
  panel.appendChild(element('div', 'plugin-card-desc', 'Paste AudioWorkletProcessor source that calls registerProcessor(...). It runs in an AudioWorkletGlobalScope without DOM/window access, but AudioWorklet is not a complete security sandbox. Only install code you trust.'));
  const idInput = mkTextInput('Plugin id, e.g. myEffectPlugin');
  const nameInput = mkTextInput('Display name');
  const procNameInput = mkTextInput('processorName passed to registerProcessor(...)');
  const codeArea = document.createElement('textarea');
  codeArea.className = 'plugin-code';
  codeArea.placeholder = 'class MyProcessor extends AudioWorkletProcessor {\n  process(inputs, outputs) { /* ... */ return true; }\n}\nregisterProcessor("my-processor", MyProcessor);';
  const button = element('button', 'primary', 'Install AudioWorklet plugin');
  button.addEventListener('click', () => {
    try {
      registerCustomWorkletEffectPlugin({ id: idInput.value.trim(), name: nameInput.value.trim() || idInput.value.trim(), processorName: procNameInput.value.trim(), processorCode: codeArea.value });
      idInput.value = ''; nameInput.value = ''; procNameInput.value = ''; codeArea.value = '';
    } catch (error) { alert(`Could not install plugin: ${error.message}`); }
  });
  panel.append(idInput, nameInput, procNameInput, codeArea, button);
  return panel;
}

function mkTextInput(placeholder) {
  const input = document.createElement('input');
  input.type = 'text'; input.placeholder = placeholder; input.style.width = '100%'; input.style.marginBottom = '4px';
  return input;
}
