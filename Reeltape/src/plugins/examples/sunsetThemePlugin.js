// src/plugins/examples/sunsetThemePlugin.js
//
// Bundled example of a theme plugin — purely declarative CSS custom
// property overrides, using the exact variable names src/css/variables.css
// defines for the built-in dark/light themes (see themePluginAdapter.js).
export const sunsetThemePlugin = {
  id: 'sunsetTheme',
  type: 'theme',
  name: 'Sunset',
  version: '1.0.0',
  author: 'Reeltape examples',
  description: 'A warm dusk palette — deep plum background with amber/coral accents.',
  builtin: true,
  vars: {
    '--bg': '#241522',
    '--panel': '#2E1B2B',
    '--panel-raised': '#3A2233',
    '--panel-2': '#42283A',
    '--cream': '#F7E6D8',
    '--cream-dim': '#CBAA9B',
    '--amber': '#E8703D',
    '--amber-dim': '#8A4423',
    '--red': '#C0392B',
    '--teal': '#7C5C9B',
    '--green': '#9B6E4A',
    '--line': '#4A2E42'
  }
};
