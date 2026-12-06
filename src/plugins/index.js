// src/plugins/index.js
//
// Phase 11 — Plugin Architecture: public entry point.
//
// Call initPlugins() once, early during app bootstrap (before anything
// reads EFFECT_REGISTRY / INSTRUMENT_PRESETS to build a dropdown — see
// app.js) so the bundled example plugins are already wired in by the time
// the rest of the UI renders. Everything else in this module is for the
// Plugin Manager panel (src/ui/pluginPanel.js): listing plugins, toggling
// them, and loading custom ones.
import { pluginManager } from './pluginManager.js';
import { effectPluginAdapter } from './adapters/effectPluginAdapter.js';
import { instrumentPluginAdapter } from './adapters/instrumentPluginAdapter.js';
import { themePluginAdapter } from './adapters/themePluginAdapter.js';
import { midiProcessorPluginAdapter } from './adapters/midiProcessorPluginAdapter.js';
import { analysisPluginAdapter } from './adapters/analysisPluginAdapter.js';
import { utilityPluginAdapter } from './adapters/utilityPluginAdapter.js';
import { uiExtensionPluginAdapter } from './adapters/uiExtensionPluginAdapter.js';
import { validateManifest, PluginValidationError } from './manifest.js';
import { createSandboxedWorkletEffect } from './sandbox/workletSandbox.js';

import { ringModulatorPlugin } from './examples/ringModulatorPlugin.js';
import { bellSynthPlugin } from './examples/bellSynthPlugin.js';
import { sunsetThemePlugin } from './examples/sunsetThemePlugin.js';
import { midiTransposePlugin } from './examples/midiTransposePlugin.js';
import { peakAnalysisPlugin } from './examples/peakAnalysisPlugin.js';
import { normalizeUtilityPlugin } from './examples/normalizeUtilityPlugin.js';
import { inspectorExtensionPlugin } from './examples/inspectorExtensionPlugin.js';

const BUNDLED_PLUGINS = [ringModulatorPlugin, bellSynthPlugin, sunsetThemePlugin, midiTransposePlugin, peakAnalysisPlugin, normalizeUtilityPlugin, inspectorExtensionPlugin];

let initialized = false;

export function initPlugins() {
  if (initialized) return pluginManager;
  initialized = true;

  pluginManager.registerAdapter('effect', effectPluginAdapter);
  pluginManager.registerAdapter('instrument', instrumentPluginAdapter);
  pluginManager.registerAdapter('theme', themePluginAdapter);
  pluginManager.registerAdapter('midiProcessor', midiProcessorPluginAdapter);
  pluginManager.registerAdapter('analysis', analysisPluginAdapter);
  pluginManager.registerAdapter('utility', utilityPluginAdapter);
  pluginManager.registerAdapter('uiExtension', uiExtensionPluginAdapter);

  for (const manifest of BUNDLED_PLUGINS) {
    try {
      pluginManager.register(manifest, { enabledByDefault: manifest.enabledByDefault !== false });
    } catch (e) {
      console.error('[plugins] failed to register bundled plugin', manifest?.id, e);
    }
  }
  return pluginManager;
}

// ---------- Loading custom (non-bundled) plugins ----------
//
// Two supported paths, matching the two sandbox mechanisms:
//
// 1. registerCustomWorkletEffectPlugin — the user pastes raw
//    AudioWorkletProcessor source. It runs in a real AudioWorkletGlobalScope
//    sandbox (no DOM/window access), same as the bundled Ring Modulator.
//
// 2. registerCustomModulePlugin — the user supplies a URL to an ES module
//    that default-exports a manifest. This uses a real dynamic import() —
//    which is NOT sandboxed. A plugin loaded this way runs with full
//    page/main-thread privileges, the same trust level as adding any other
//    <script> to the page. The Plugin Manager UI must make this distinction
//    visible rather than imply every plugin is equally isolated.

export function registerCustomWorkletEffectPlugin({ id, name, description, processorCode, processorName, paramSchema, presets }) {
  if (!processorCode || !processorCode.includes('registerProcessor')) {
    throw new PluginValidationError('Worklet source must call registerProcessor(...)', { id });
  }
  const manifest = {
    id, type: 'effect', name: name || id, version: '1.0.0',
    description: description || 'Custom sandboxed effect plugin.',
    category: 'Custom',
    worklet: { code: processorCode, processorName },
    paramSchema: paramSchema || [],
    presets: presets || {}
  };
  validateManifest(manifest);
  return pluginManager.register(manifest, { enabledByDefault: true });
}

// Dynamic import of a user-supplied module URL. Explicitly NOT sandboxed —
// see the note above. Kept separate from the worklet path so the "real
// isolation" and "full trust" mechanisms are never conflated in the UI.
export async function registerCustomModulePlugin(moduleUrl) {
  const mod = await import(/* @vite-ignore */ moduleUrl);
  const manifest = mod.default || mod.manifest;
  if (!manifest) throw new PluginValidationError('Module must default-export (or export "manifest" as) a plugin manifest', { moduleUrl });
  validateManifest(manifest);
  return pluginManager.register(manifest, { enabledByDefault: true });
}

/** Install a standalone ES module selected from the user's device.
 * Local-file modules are imported from a temporary blob URL and are not persisted.
 * They execute with page privileges; only install code you trust. */
export async function registerCustomModuleFile(file) {
  if (!file || typeof file.text !== 'function' || !/\.(mjs|js)$/i.test(file.name || '')) {
    throw new PluginValidationError('Choose a JavaScript .js or .mjs plugin module file', { fileName: file?.name });
  }
  const source = await file.text();
  if (!source.trim()) throw new PluginValidationError('Plugin module file is empty', { fileName: file.name });
  const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    const mod = await import(/* @vite-ignore */ blobUrl);
    const manifest = mod.default || mod.manifest;
    if (!manifest) throw new PluginValidationError('Module must default-export (or export "manifest" as) a plugin manifest', { fileName: file.name });
    validateManifest(manifest);
    return pluginManager.register(manifest, { enabledByDefault: true });
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export { pluginManager, createSandboxedWorkletEffect };
export { MIDI_PROCESSOR_REGISTRY, UTILITY_PLUGIN_REGISTRY, UI_EXTENSION_REGISTRY, processMidiNotes, runUtilityPlugin, mountUiExtensions } from './typeRegistry.js';
export { definePlugin, createPluginManifest, validatePluginParams, PLUGIN_API_VERSION, PLUGIN_MANIFEST_VERSION } from './sdk.js';
export { PLUGIN_PERMISSIONS, DEFAULT_PLUGIN_LIMITS, normalizePluginPermissions, getPluginRuntimeTrust, validateRuntimeMessage } from './security.js';
export { inspectPluginCompatibility, benchmarkPluginTask } from './diagnostics.js';
