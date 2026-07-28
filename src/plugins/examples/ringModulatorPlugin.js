// src/plugins/examples/ringModulatorPlugin.js
//
// Bundled example of an effect plugin, proving the Phase 11 plugin
// architecture end-to-end with a real, audible effect rather than a stub.
// Ring modulation is genuine per-sample DSP (see ../processors/
// ringModulatorProcessor.js) running inside an isolated AudioWorklet
// sandbox — not faked with a plain BiquadFilter or a no-op.
import processorUrl from '../processors/ringModulatorProcessor.js?url';

export const ringModulatorPlugin = {
  id: 'ringModulatorPlugin',
  type: 'effect',
  name: 'Ring Modulator (plugin)',
  version: '1.0.0',
  author: 'Reeltape examples',
  description: 'Classic ring modulation — multiplies the signal by an internal sine carrier for metallic/robotic tones. Runs sandboxed in an AudioWorklet.',
  builtin: true,
  category: 'Plugin',
  worklet: {
    url: processorUrl,
    processorName: 'ring-modulator-plugin-processor'
  },
  paramSchema: [
    { name: 'carrierFreq', label: 'Carrier Freq', min: 1, max: 2000, step: 1, unit: 'Hz', default: 440 },
    { name: 'mix', label: 'Mix', min: 0, max: 1, step: 0.01, unit: '', default: 1 }
  ],
  presets: {
    'Robot Voice': { carrierFreq: 55, mix: 0.85 },
    'Metallic Bell': { carrierFreq: 1200, mix: 0.6 },
    'Subtle Shimmer': { carrierFreq: 6, mix: 0.25 }
  }
};
