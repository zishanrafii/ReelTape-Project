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

export function initTheme() {
  const saved = localStorage.getItem(STORAGE_KEY);
  const theme = saved || (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  applyTheme(theme);
  return theme;
}

export function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem(STORAGE_KEY, theme);
}

export function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  const idx = THEME_LIST.indexOf(current);
  const next = THEME_LIST[(idx >= 0 ? idx + 1 : 0) % THEME_LIST.length] || 'dark';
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
