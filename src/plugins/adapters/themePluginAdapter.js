// src/plugins/adapters/themePluginAdapter.js
//
// Theme plugins are purely declarative (a map of CSS custom properties) —
// no plugin code ever executes for a theme, so there's no sandbox to
// discuss here (unlike the effect/instrument adapters). Activating one
// injects a real <style> block scoped to [data-theme="<plugin-id>"],
// using the exact same custom-property names src/css/variables.css
// defines for the built-in dark/light themes, and adds the id to the
// theme cycle (ui/theme.js) so the existing theme-toggle button reaches it.
import { registerTheme, unregisterTheme } from '../../ui/theme.js';

function styleTagId(pluginId) {
  return `plugin-theme-style-${pluginId}`;
}

export const themePluginAdapter = {
  activate(manifest) {
    const cssVars = Object.entries(manifest.vars)
      .map(([k, v]) => `  ${k.startsWith('--') ? k : `--${k}`}: ${v};`)
      .join('\n');
    const styleEl = document.createElement('style');
    styleEl.id = styleTagId(manifest.id);
    styleEl.textContent = `[data-theme="${manifest.id}"] {\n${cssVars}\n}`;
    document.head.appendChild(styleEl);
    registerTheme(manifest.id, manifest.name);
  },
  deactivate(manifest) {
    document.getElementById(styleTagId(manifest.id))?.remove();
    unregisterTheme(manifest.id);
  }
};
