// Design-system guardrails, run against the real CSS files (no browser needed):
//  - WCAG contrast of every text / UI-boundary pair in BOTH themes
//  - every var(--x) used in CSS is defined (the old code used undefined --fg)
//  - feature/primitive CSS contains no raw colours or px font sizes
//  - focus, reduced-motion and breakpoint foundations exist
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { fileURLToPath } from 'node:url';
const CSS_DIR = fileURLToPath(new URL('../src/css/', import.meta.url));
const read = (f) => fs.readFileSync(path.join(CSS_DIR, f), 'utf8');
const variables = read('variables.css');

function block(css, selectorStart) {
  const i = css.indexOf(selectorStart); assert.ok(i >= 0, `block ${selectorStart} missing`);
  const open = css.indexOf('{', i); let depth = 0;
  for (let j = open; j < css.length; j++) { if (css[j] === '{') depth++; if (css[j] === '}' && --depth === 0) return css.slice(open + 1, j); }
  throw new Error('unterminated block');
}
const vars = (txt) => Object.fromEntries([...txt.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1], m[2]]));
const dark = vars(block(variables, ':root,'));
const light = { ...dark, ...vars(block(variables, '[data-theme="light"]')) }; // light overrides dark where it redefines

function lum(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

// [foreground token, background token, minimum ratio, why]
const PAIRS = [
  ['--cream', '--bg', 4.5, 'body text on app bg'], ['--cream', '--panel', 4.5, 'text on panel'], ['--cream', '--panel-2', 4.5, 'text on controls'],
  ['--cream-dim', '--panel', 4.5, 'secondary text'], ['--cream-dim', '--panel-2', 4.5, 'secondary text on controls'], ['--cream-dim', '--bg', 4.5, 'secondary text on bg'],
  ['--text-muted', '--panel', 4.5, 'muted text'], ['--text-muted', '--panel-2', 4.5, 'muted text on controls'],
  ['--accent-text', '--panel', 4.5, 'accent used as text'], ['--accent-text', '--bg', 4.5, 'accent text on bg'],
  ['--accent-fg', '--amber', 4.5, 'label on primary button'],
  ['--on-danger', '--red', 4.5, 'label on danger button'], ['--on-danger', '--rec', 4.5, 'label on record button'],
  ['--danger-text', '--panel', 4.5, 'error text'], ['--success-text', '--panel', 4.5, 'success text'], ['--warning-text', '--panel', 4.5, 'warning text'], ['--info-text', '--panel', 4.5, 'info text'],
  ['--border-strong', '--panel', 3, 'control boundary (WCAG 1.4.11)'], ['--border-strong', '--bg', 3, 'control boundary on bg'],
  ['--focus-ring-color', '--panel', 3, 'focus ring'], ['--focus-ring-color', '--bg', 3, 'focus ring on bg'],
  ['--rec', '--panel', 3, 'recording indicator'],
  ['--color-audio', '--surface-inset', 3, 'audio waveform on canvas'], ['--color-midi', '--surface-inset', 3, 'MIDI notes on canvas'],
  ['--color-drum', '--surface-inset', 3, 'drum colour on canvas'], ['--color-automation', '--surface-inset', 3, 'automation line on canvas'],
  ['--monitor', '--surface-inset', 3, 'idle waveform on canvas'],
  ['--track-1', '--panel', 3, 'track colour 1'], ['--track-2', '--panel', 3, 'track colour 2'], ['--track-3', '--panel', 3, 'track colour 3'], ['--track-4', '--panel', 3, 'track colour 4'],
  ['--track-5', '--panel', 3, 'track colour 5'], ['--track-6', '--panel', 3, 'track colour 6'], ['--track-7', '--panel', 3, 'track colour 7'], ['--track-8', '--panel', 3, 'track colour 8']
];
for (const [themeName, theme] of [['dark', dark], ['light', light]]) {
  test(`${themeName} theme: all text/UI colour pairs meet WCAG contrast`, () => {
    const failures = [];
    for (const [fg, bg, min, why] of PAIRS) {
      assert.ok(theme[fg] && theme[bg], `${themeName}: ${fg} or ${bg} not defined as a hex value`);
      const r = ratio(theme[fg], theme[bg]);
      if (r < min) failures.push(`${fg} on ${bg} (${why}) = ${r.toFixed(2)} < ${min}`);
    }
    assert.deepEqual(failures, []);
  });
}

test('light theme is a real theme, not an inverted dark one (separately tuned values)', () => {
  for (const k of ['--bg', '--panel', '--cream', '--accent-text', '--border-strong', '--color-midi', '--shadow-alpha-2']) {
    const lightOnly = vars(block(variables, '[data-theme="light"]'));
    assert.ok(k in lightOnly || k === '--shadow-alpha-2', `light theme must define ${k} itself`);
  }
  assert.ok(lum(light['--bg']) > 0.5 && lum(dark['--bg']) < 0.1);
});

const files = fs.readdirSync(CSS_DIR).filter((f) => f.endsWith('.css'));
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

test('every var(--x) used anywhere in CSS is defined somewhere', () => {
  const all = files.map((f) => stripComments(read(f))).join('\n');
  const defined = new Set([...all.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const used = new Set([...all.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
  // --word-progress is set per element by karaoke JS and always has a fallback in the var() call
  const undefinedVars = [...used].filter((v) => !defined.has(v) && v !== '--word-progress');
  assert.deepEqual(undefinedVars, [], 'undefined CSS variables');
});

test('component/primitive/layout/mobile CSS uses tokens: no raw colours, no px font sizes', () => {
  for (const f of ['base.css', 'layout.css', 'primitives.css', 'components.css', 'home.css', 'responsive.css', 'mobile.css', 'neon-redesign.css', 'desktop-workspace.css', 'mixer-effects-studio.css', 'midi-lyrics-ai-studio.css', 'phase6-mobile-polish.css']) {
    const css = stripComments(read(f));
    assert.deepEqual(css.match(/#[0-9a-fA-F]{3,8}\b/g) || [], [], `${f}: raw hex colour`);
    assert.deepEqual(css.match(/\brgba?\(/g) || [], [], `${f}: raw rgb()/rgba()`);
    assert.deepEqual(css.match(/font-size:\s*\d+px/g) || [], [], `${f}: raw px font-size`);
  }
});

test('focus, reduced-motion, forced-colors and touch foundations exist', () => {
  const base = read('base.css');
  assert.match(base, /:focus-visible[\s\S]*outline:\s*var\(--focus-ring-width\)/, 'global focus-visible ring');
  assert.match(base, /prefers-reduced-motion:\s*reduce/);
  assert.match(base, /forced-colors:\s*active/);
  assert.match(read('tokens.css'), /prefers-reduced-motion:\s*reduce[\s\S]*--motion-fast:\s*0\.01ms/, 'motion tokens collapse under reduced motion');
  assert.match(read('primitives.css'), /pointer:\s*coarse[\s\S]*min-height:\s*var\(--touch-target\)/);
  // no outline is removed without a replacement
  for (const f of files) assert.doesNotMatch(stripComments(read(f)), /outline:\s*none/, `${f} removes an outline`);
});

test('required token groups are defined', () => {
  const tokens = stripComments(read('tokens.css')) + stripComments(variables);
  const need = ['--surface-app', '--surface-workspace', '--surface-panel', '--surface-elevated', '--surface-hover', '--surface-active', '--surface-selected', '--border', '--border-control',
    '--text', '--text-secondary', '--text-muted', '--text-disabled', '--accent', '--accent-hover', '--success', '--warning', '--danger', '--info', '--focus-ring-color',
    '--color-audio', '--color-midi', '--color-automation', '--rec', '--monitor',
    '--font-display', '--font-body', '--font-mono', '--text-display-size', '--text-title-size', '--text-section-size', '--text-panel-size', '--text-body-size', '--text-compact-size', '--text-caption-size', '--text-meta-size', '--text-button-size', '--text-tab-size', '--text-value-size',
    '--space-2', '--space-4', '--space-6', '--space-8', '--space-12', '--space-16', '--space-20', '--space-24', '--space-32', '--space-40', '--space-48', '--space-64',
    '--radius-sm', '--radius-md', '--radius-lg', '--radius-panel', '--radius-pill',
    '--shadow-subtle', '--shadow-low', '--shadow-medium', '--shadow-high', '--shadow-modal',
    '--motion-instant', '--motion-fast', '--motion-normal', '--motion-slow', '--z-tooltip', '--z-modal', '--z-toast', '--bp-mobile', '--bp-compact'];
  const missing = need.filter((t) => !new RegExp(`${t}\\s*:`).test(tokens));
  assert.deepEqual(missing, []);
});

test('documented breakpoints match the media queries actually used', () => {
  const tokens = read('tokens.css');
  const bpMobile = tokens.match(/--bp-mobile:\s*(\d+)px/)[1];
  const bpCompact = tokens.match(/--bp-compact:\s*(\d+)px/)[1];
  const resp = read('responsive.css') + read('primitives.css');
  assert.match(resp, new RegExp(`max-width:\\s*${bpMobile}px`));
  assert.match(resp, new RegExp(`min-width:\\s*${bpCompact}px`));
});

test('theme-plugin contract: legacy palette variables are still defined for dark and light', () => {
  const legacy = ['--bg', '--panel', '--panel-raised', '--panel-2', '--cream', '--cream-dim', '--amber', '--amber-dim', '--red', '--teal', '--green', '--line'];
  for (const name of legacy) { assert.ok(name in dark, `dark ${name}`); assert.ok(name in light, `light ${name}`); }
});
