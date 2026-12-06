// src/ui/ds/themeColors.js
// Canvas drawing cannot use CSS variables directly, so canvas code reads its
// palette from the live design tokens here. This keeps waveforms, the piano
// roll and meters in step with the theme (dark / light / plugin themes).
// Values are cached and invalidated whenever the theme changes.
let cache = null;

const TOKENS = {
  bg: '--waveform-bg', line: '--waveform-line', lineIdle: '--waveform-line-idle',
  grid: '--grid-line', gridStrong: '--grid-line-strong', rowShade: '--row-shade', rowTint: '--row-tint',
  accent: '--accent', accentText: '--accent-text', noteSelected: '--note-selected',
  text: '--text', textMuted: '--text-muted', playhead: '--playhead',
  midi: '--color-midi', audio: '--color-audio', automation: '--color-automation',
  danger: '--danger', success: '--success', warning: '--warning'
};

// Custom properties come back as raw text (e.g. "color-mix(in srgb, …)" for plugin
// themes). Resolving each token through a probe element's computed `color` gives
// a concrete colour every canvas implementation understands.
export function getThemeColors() {
  if (cache) return cache;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
  document.body.appendChild(probe);
  const out = {};
  for (const [k, v] of Object.entries(TOKENS)) {
    probe.style.color = '';
    probe.style.color = `var(${v})`;
    out[k] = getComputedStyle(probe).color;
  }
  probe.remove();
  cache = out;
  return out;
}

export function invalidateThemeColors() { cache = null; }

if (typeof window !== 'undefined') window.addEventListener('reeltape:themechange', invalidateThemeColors);
