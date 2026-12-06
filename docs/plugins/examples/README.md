# Plugin Example Catalog

The source examples in `src/plugins/examples/` are working reference implementations, not placeholder cards:

| Example | Type | Demonstrates |
|---|---|---|
| `ringModulatorPlugin.js` | Effect | AudioWorklet effect with declared parameters and presets |
| `bellSynthPlugin.js` | Instrument | Worker-computed patch data and AudioContext voice factory |
| `sunsetThemePlugin.js` | Theme | Declarative CSS custom-property theme |
| `midiTransposePlugin.js` | MIDI processor | Note transformation with bounded pitch |
| `peakAnalysisPlugin.js` | Analysis | Per-channel sample peak and RMS measurement |
| `normalizeUtilityPlugin.js` | Utility | Non-destructive normalized AudioBuffer copy |
| `inspectorExtensionPlugin.js` | UI extension | Slot mounting and cleanup lifecycle |

For third-party packaging, start with `../THIRD_PARTY_PLUGIN_WORKFLOW.md` and adapt the matching example. Keep sample code deterministic and declare the exact runtime trust level.
