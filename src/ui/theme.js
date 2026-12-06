// src/ui/theme.js
//
// Dark/light theme toggle, extended in Phase 11 so theme *plugins* (see
// src/plugins/adapters/themePluginAdapter.js) can add more entries to the
// same cycle. Everything below still behaves exactly as before when no
// plugin theme is registered — THEME_LIST just starts as ['dark', 'light'].

const STORAGE_KEY = 'reeltape-theme';

// Ordered list of theme ids toggleTheme() cycles through. 'dark' and
// 'light' are built in; registerTheme()/unregisterTheme() (called by the
// theme plugin adapter) add/remove further entries.
const THEME_LIST = ['dark', 'light'];
const THEME_LABELS = new Map([['dark', 'Dark'], ['light', 'Light']]);

// ---- pure helpers (no DOM; unit-tested) ----
// Saved choice wins if it is a known theme; otherwise follow the OS preference.
export function resolveInitialTheme(saved, prefersLight, available = THEME_LIST) {
  if (saved && available.includes(saved)) return saved;
  return prefersLight ? 'light' : 'dark';
}
// Next theme in the cycle; unknown/missing current starts the cycle at the first entry.
export function nextTheme(current, list = THEME_LIST) {
  const idx = list.indexOf(current);
  return list[(idx >= 0 ? idx + 1 : 0) % list.length] || 'dark';
}

function readSaved() { try { return localStorage.getItem(STORAGE_KEY); } catch (_) { return null; } }
function writeSaved(v) { try { localStorage.setItem(STORAGE_KEY, v); } catch (_) { /* private mode: theme still applies for this session */ } }

export function initTheme() {
  const prefersLight = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
  const theme = resolveInitialTheme(readSaved(), prefersLight);
  applyTheme(theme);
  return theme;
}

export function applyTheme(theme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  writeSaved(theme);
  // Keep the browser UI colour (address bar) in step with the app background.
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const bg = getComputedStyle(root).getPropertyValue('--surface-app').trim() || getComputedStyle(root).getPropertyValue('--bg').trim();
    if (bg) meta.setAttribute('content', bg);
  }
  // Canvas-drawn UI (waveform, piano roll, timeline) listens to repaint with the new palette.
  window.dispatchEvent(new CustomEvent('reeltape:themechange', { detail: { theme } }));
}

export function toggleTheme() {
  const next = nextTheme(currentTheme());
  applyTheme(next);
  return next;
}

export function currentTheme() {
  return document.documentElement.getAttribute('data-theme') || 'dark';
}

// Called by themePluginAdapter.js when a theme plugin activates/deactivates.
// Registering an id that's already present is a no-op (idempotent).
export function registerTheme(id, label) {
  if (!THEME_LIST.includes(id)) THEME_LIST.push(id);
  THEME_LABELS.set(id, label || id);
}

export function unregisterTheme(id) {
  const idx = THEME_LIST.indexOf(id);
  if (idx > 1) THEME_LIST.splice(idx, 1); // never removes the built-in dark/light pair
  THEME_LABELS.delete(id);
  if (currentTheme() === id) applyTheme('dark');
}

export function listThemes() {
  return THEME_LIST.map((id) => ({ id, label: THEME_LABELS.get(id) || id }));
}
