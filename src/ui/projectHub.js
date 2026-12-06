// src/ui/projectHub.js
// The Creative Home: "continue creating", start something new, and all projects.
// DOM is built with createElement/textContent only (project names are untrusted).
// All side effects are injected (`actions`), so the Hub never touches the audio
// engine, storage or the workspace directly and opening it never asks for the mic.
import { filterAndSort, describeProject, formatRelativeTime, visualBars, visualColorIndex, TEMPLATES, SORTS } from '../storage/projectSummary.js';
import { emptyState, errorState, loadingState } from './ds/state.js';
import { openMenu } from './ds/menu.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// One <path> per visual (not one element per bar): cheap even with 100+ cards.
export function visualSvg(summary, { bars = 32, width = 160, height = 56 } = {}) {
  const heights = visualBars(summary, bars);
  const gap = 2, bw = (width - gap * (bars - 1)) / bars;
  let d = '';
  heights.forEach((h, i) => {
    const bh = Math.max(2, Math.round(h * (height - 4)));
    const x = +(i * (bw + gap)).toFixed(2), y = Math.round((height - bh) / 2);
    d += `M${x} ${y}h${+bw.toFixed(2)}v${bh}h-${+bw.toFixed(2)}z`;
  });
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`); svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
  svg.classList.add('project-visual-svg', `vc-${visualColorIndex(summary)}`);
  const path = document.createElementNS(SVG_NS, 'path'); path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}

export function accessibleDescription(s, now) {
  const parts = [s.name, ...describeProject(s), `Edited ${formatRelativeTime(s.updatedAt, now)}`];
  if (s.favorite) parts.push('Favorite');
  return parts.join('. ');
}

export class ProjectHub {
  // root: container element. actions: { newProject(templateId), open(id), rename(id), duplicate(id), exportProject(id),
  //   history(id), remove(id), toggleFavorite(id), importFile(file), listSummaries() }
  constructor(root, actions) {
    this.root = root; this.actions = actions;
    this.state = { query: '', sort: 'recent', favoritesOnly: false, summaries: [], loaded: false, busyId: null };
    this._build();
  }

  _build() {
    const r = this.root; r.textContent = '';
    const head = el('div', 'home-head');
    const titles = el('div');
    this.titleEl = el('h2', 'home-title', 'Your studio'); this.titleEl.id = 'homeTitle'; this.titleEl.tabIndex = -1;
    titles.append(this.titleEl, el('p', 'home-sub', 'Write, record, produce and export — in one place.'), el('p', 'home-meta', 'Local workspace · Cloud account optional'));
    const actions = el('div', 'toolbar');
    this.newBtn = el('button', 'primary lg', '＋ New Project'); this.newBtn.type = 'button'; this.newBtn.id = 'homeNewBtn';
    this.newBtn.addEventListener('click', () => this._guard(() => this.actions.newProject('blank')));
    this.importBtn = el('button', 'lg', '📂 Import project'); this.importBtn.type = 'button'; this.importBtn.id = 'homeImportBtn';
    this.importInput = el('input'); this.importInput.type = 'file'; this.importInput.accept = '.rtzip,.zip'; this.importInput.hidden = true; this.importInput.id = 'homeImportInput';
    this.importInput.setAttribute('aria-label', 'Import a ReelTape project file');
    this.importBtn.addEventListener('click', () => this.importInput.click());
    this.importInput.addEventListener('change', async () => { const f = this.importInput.files[0]; if (!f) return; await this._guard(() => this.actions.importFile(f)); this.importInput.value = ''; });
    actions.append(this.newBtn, this.importBtn, this.importInput);
    head.append(titles, actions);

    this.statusEl = el('div', 'home-status'); this.statusEl.id = 'homeStatus';
    this.continueEl = el('section', 'home-continue'); this.continueEl.setAttribute('aria-labelledby', 'continueTitle');
    this.newSection = this._buildTemplates();
    this.projectsSection = this._buildProjects();
    r.append(head, this.statusEl, this.continueEl, this.newSection, this.projectsSection);
  }

  _buildTemplates() {
    const sec = el('section', 'home-section'); sec.setAttribute('aria-labelledby', 'startTitle');
    const h = el('h3', 'home-h3', 'Start something new'); h.id = 'startTitle';
    const list = el('ul', 'template-list'); list.setAttribute('role', 'list');
    TEMPLATES.forEach((t) => {
      const li = el('li');
      const b = el('button', 'template-card'); b.type = 'button'; b.dataset.template = t.id;
      b.append(el('span', 'template-name', t.label), el('span', 'template-desc', t.description));
      b.addEventListener('click', () => this._guard(() => this.actions.newProject(t.id)));
      li.appendChild(b); list.appendChild(li);
    });
    sec.append(h, list); return sec;
  }

  _buildProjects() {
    const sec = el('section', 'home-section'); sec.setAttribute('aria-labelledby', 'projectsTitle');
    const bar = el('div', 'home-toolbar');
    this.projectsTitle = el('h3', 'home-h3', 'Projects'); this.projectsTitle.id = 'projectsTitle';
    const controls = el('div', 'toolbar');
    const searchWrap = el('div', 'field search-field');
    const sl = el('label', 'sr-only', 'Search projects'); sl.htmlFor = 'homeSearch';
    this.search = el('input'); this.search.type = 'search'; this.search.id = 'homeSearch'; this.search.placeholder = 'Search projects…'; this.search.autocomplete = 'off';
    this.search.addEventListener('input', () => { this.state.query = this.search.value; this._renderGrid(); });
    searchWrap.append(sl, this.search);
    const sortWrap = el('div', 'field');
    const sortLabel = el('label', 'sr-only', 'Sort projects'); sortLabel.htmlFor = 'homeSort';
    this.sortSel = el('select'); this.sortSel.id = 'homeSort';
    [['recent', 'Recently edited'], ['name', 'Name'], ['duration', 'Longest']].forEach(([v, t]) => { const o = el('option', null, t); o.value = v; this.sortSel.appendChild(o); });
    this.sortSel.addEventListener('change', () => { this.state.sort = SORTS.includes(this.sortSel.value) ? this.sortSel.value : 'recent'; this._renderGrid(); });
    sortWrap.append(sortLabel, this.sortSel);
    this.favBtn = el('button', 'ghost', '★ Favorites'); this.favBtn.type = 'button'; this.favBtn.id = 'homeFavBtn'; this.favBtn.setAttribute('aria-pressed', 'false');
    this.favBtn.addEventListener('click', () => { this.state.favoritesOnly = !this.state.favoritesOnly; this.favBtn.setAttribute('aria-pressed', String(this.state.favoritesOnly)); this._renderGrid(); });
    controls.append(searchWrap, sortWrap, this.favBtn);
    bar.append(this.projectsTitle, controls);
    this.resultsLive = el('div', 'sr-only'); this.resultsLive.setAttribute('role', 'status'); this.resultsLive.setAttribute('aria-live', 'polite');
    this.grid = el('ul', 'project-grid'); this.grid.setAttribute('role', 'list');
    this.gridEmpty = el('div'); this.gridEmpty.hidden = true;
    sec.append(bar, this.resultsLive, this.grid, this.gridEmpty);
    return sec;
  }

  // Runs an action; a thrown error becomes a visible, non-technical message.
  async _guard(fn) {
    if (this.state.busyId) return;
    try { await fn(); } catch (err) { console.error('Project Hub action failed:', err); this.showError({ title: "That didn't work", text: `${err && err.userMessage ? err.userMessage : 'Something went wrong.'} Your projects are safe.` }); }
  }

  // ------- status area (Phase 1 state primitives) -------
  clearStatus() { this.statusEl.textContent = ''; }
  showLoading(title) { this.statusEl.textContent = ''; this.statusEl.appendChild(loadingState({ title })); }
  showError({ title, text, retry }) {
    this.statusEl.textContent = '';
    const actions = [{ label: 'Back to Projects', primary: !retry, onClick: () => { this.clearStatus(); this.focusFirst(); } }];
    if (retry) actions.unshift({ label: 'Try again', primary: true, onClick: () => { this.clearStatus(); retry(); } });
    this.statusEl.appendChild(errorState({ title, text, actions }));
  }
  setBusy(id) {
    this.state.busyId = id;
    this.root.toggleAttribute('aria-busy', !!id);
    [...this.root.querySelectorAll('button')].forEach((b) => { if (id) { b.dataset.wasDisabled = b.disabled ? '1' : ''; b.disabled = true; } else { b.disabled = b.dataset.wasDisabled === '1'; delete b.dataset.wasDisabled; } });
  }
  focusFirst() { const t = this.root.querySelector('#homeNewBtn'); if (t) t.focus(); }

  // ------- data -------
  async refresh() {
    try {
      this.state.summaries = await this.actions.listSummaries();
      this.state.loaded = true;
    } catch (err) {
      console.error('Could not read projects:', err);
      this.state.summaries = []; this.state.loaded = false;
      this.showError({ title: "Couldn't read your projects", text: "ReelTape could not access this browser's storage. You can still create a project, but it may not be saved.", retry: () => this.refresh() });
      this._renderContinue(); this._renderGrid(); return;
    }
    this._renderContinue(); this._renderGrid();
  }

  _renderContinue() {
    const c = this.continueEl; c.textContent = '';
    const list = this.state.summaries;
    if (!this.state.loaded) return;
    if (!list.length) {
      c.appendChild(emptyState({ title: 'Your next song starts here.', text: 'Create a blank project or pick a starting point below, then start making music.', actions: [{ label: '＋ New Project', primary: true, onClick: () => this._guard(() => this.actions.newProject('blank')) }] }));
      return;
    }
    const s = list[0]; const now = Date.now();
    const h = el('h3', 'home-h3', 'Continue creating'); h.id = 'continueTitle';
    const card = el('div', `hero-card${s.isEmpty ? ' is-empty' : ''}`);
    const visual = el('div', 'hero-visual'); visual.appendChild(visualSvg(s, { bars: 48, width: 240, height: 88 }));
    const info = el('div', 'hero-info');
    const name = el('div', 'hero-name', s.name);
    const meta = el('div', 'hero-meta', describeProject(s).join(' · '));
    const edited = el('div', 'hero-edited', `Edited ${formatRelativeTime(s.updatedAt, now)}${s.savedBy === 'auto' ? ' · Autosaved' : ''}`);
    const btns = el('div', 'toolbar');
    const cont = el('button', 'primary lg', 'Continue'); cont.type = 'button'; cont.id = 'homeContinueBtn';
    cont.setAttribute('aria-label', `Continue ${s.name}`);
    cont.addEventListener('click', () => this._guard(() => this.actions.open(s.id)));
    const more = this._menuButton(s);
    btns.append(cont, more);
    info.append(name, meta, edited, btns);
    card.append(visual, info);
    c.append(h, card);
  }

  _menuButton(s) {
    const b = el('button', 'ghost square-icon project-menu-btn', '⋯'); b.type = 'button';
    b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-label', `More actions for ${s.name}`);
    b.addEventListener('click', () => {
      const run = (fn) => () => this._guard(() => fn(s.id));
      openMenu(b, [
        { label: 'Open', onSelect: run(this.actions.open) },
        { label: 'Rename…', onSelect: run(this.actions.rename) },
        { label: 'Duplicate', onSelect: run(this.actions.duplicate) },
        { label: s.favorite ? 'Remove from favorites' : 'Add to favorites', onSelect: run(this.actions.toggleFavorite) },
        { label: 'Export (.rtzip)', onSelect: run(this.actions.exportProject) },
        { label: 'Version history', onSelect: run(this.actions.history) },
        { label: 'Delete…', danger: true, onSelect: run(this.actions.remove) }
      ]);
    });
    return b;
  }

  _renderGrid() {
    const st = this.state; const now = Date.now();
    const shown = filterAndSort(st.summaries, { query: st.query, sort: st.sort, favoritesOnly: st.favoritesOnly });
    this.projectsTitle.textContent = st.summaries.length ? `Projects (${st.summaries.length})` : 'Projects';
    this.grid.textContent = ''; this.gridEmpty.textContent = ''; this.gridEmpty.hidden = true;
    this.projectsSection.hidden = !st.loaded || st.summaries.length === 0;
    if (!st.summaries.length) { this.resultsLive.textContent = ''; return; }
    shown.forEach((s) => {
      const li = el('li', `project-card${s.isEmpty ? ' is-empty' : ''}`); li.dataset.id = s.id;
      const open = el('button', 'project-open'); open.type = 'button';
      open.setAttribute('aria-label', `Open ${accessibleDescription(s, now)}`);
      const vis = el('div', 'project-visual'); vis.appendChild(visualSvg(s));
      const name = el('span', 'project-name');
      if (s.favorite) name.appendChild(el('span', 'project-fav', '★ '));
      name.appendChild(document.createTextNode(s.name));
      if (s.favorite) name.appendChild(el('span', 'sr-only', ' (favorite)'));
      const meta = el('span', 'project-meta', describeProject(s).join(' · ') || '—');
      const edited = el('span', 'project-edited', `Edited ${formatRelativeTime(s.updatedAt, now)}${s.savedBy === 'auto' ? ' · Autosaved' : ''}`);
      open.append(vis, name, meta, edited);
      open.addEventListener('click', () => this._guard(() => this.actions.open(s.id)));
      li.append(open, this._menuButton(s));
      this.grid.appendChild(li);
    });
    const n = shown.length;
    this.resultsLive.textContent = (st.query || st.favoritesOnly) ? `${n} ${n === 1 ? 'project' : 'projects'} found` : '';
    if (!n) {
      this.gridEmpty.hidden = false;
      this.gridEmpty.appendChild(emptyState({
        title: st.favoritesOnly && !st.query ? 'No favorites yet' : 'No projects match',
        text: st.favoritesOnly && !st.query ? 'Add a project to favorites from its ⋯ menu.' : 'Try a different search, or clear the filters.',
        actions: [{ label: 'Clear filters', onClick: () => { st.query = ''; st.favoritesOnly = false; this.search.value = ''; this.favBtn.setAttribute('aria-pressed', 'false'); this._renderGrid(); } }]
      }));
    }
  }
}
