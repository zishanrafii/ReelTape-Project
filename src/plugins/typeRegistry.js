// Registries and safe data contracts for the non-audio-graph plugin types.
export const MIDI_PROCESSOR_REGISTRY = new Map();
export const UTILITY_PLUGIN_REGISTRY = new Map();
export const UI_EXTENSION_REGISTRY = new Map();

export function processMidiNotes(notes, context = {}) {
  let current = Array.isArray(notes) ? notes.map((note) => ({ ...note })) : [];
  for (const [id, processor] of MIDI_PROCESSOR_REGISTRY) {
    let next;
    try {
      next = processor.processNotes(current.map((note) => ({ ...note })), { ...context, pluginId: id });
      if (!Array.isArray(next)) throw new TypeError(`MIDI processor "${id}" must return an array of notes`);
      current = next.map((note) => {
        if (!note || !Number.isFinite(note.pitch) || note.pitch < 0 || note.pitch > 127
          || !Number.isFinite(note.velocity) || note.velocity < 0 || note.velocity > 1
          || !Number.isFinite(note.startBeat) || note.startBeat < 0
          || !Number.isFinite(note.durationBeats) || note.durationBeats <= 0) {
          throw new TypeError(`MIDI processor "${id}" returned an invalid note`);
        }
        return { ...note, pitch: Math.round(note.pitch) };
      });
    } catch (error) {
      processor.onError?.(error);
    }
  }
  return current;
}

export async function runUtilityPlugin(id, input, context = {}) {
  const plugin = UTILITY_PLUGIN_REGISTRY.get(id);
  if (!plugin) throw new Error(`Unknown or disabled utility plugin: ${id}`);
  return plugin.run(input, context);
}

export function mountUiExtensions(slot, container, api = {}) {
  const cleanups = [];
  for (const [id, extension] of UI_EXTENSION_REGISTRY) {
    if (extension.slot !== slot) continue;
    try {
      const cleanup = extension.mount(container, { ...api, pluginId: id });
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    } catch (error) {
      api.onError?.(id, error);
    }
  }
  return () => cleanups.reverse().forEach((cleanup) => { try { cleanup(); } catch { /* isolate extension cleanup */ } });
}
