import { MIDI_PROCESSOR_REGISTRY } from '../typeRegistry.js';
import { pluginManager } from '../pluginManager.js';
export const midiProcessorPluginAdapter = {
  activate(manifest) {
    MIDI_PROCESSOR_REGISTRY.set(manifest.id, {
      processNotes: manifest.processNotes,
      onError: (error) => pluginManager.reportRuntimeError(manifest.id, error)
    });
  },
  deactivate(manifest) { MIDI_PROCESSOR_REGISTRY.delete(manifest.id); }
};
