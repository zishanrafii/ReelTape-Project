// src/plugins/adapters/effectPluginAdapter.js
//
// Bridges an effect plugin manifest into EFFECT_REGISTRY — the same
// object src/effects/index.js's own 18 built-in effects live in, and the
// same object app.js reads to build the "add effect" dropdown and the FX
// rack (see effects/index.js's comment: "adding a new effect never
// requires bespoke UI code"). A plugin effect gets that for free.
import { EFFECT_REGISTRY } from '../../effects/index.js';
import { createSandboxedWorkletEffect } from '../sandbox/workletSandbox.js';
import { pluginManager } from '../pluginManager.js';

export const effectPluginAdapter = {
  activate(manifest) {
    EFFECT_REGISTRY[manifest.id] = {
      label: manifest.name,
      category: manifest.category,
      paramSchema: manifest.paramSchema,
      pluginId: manifest.id,
      create(ctx) {
        return manifest.worklet
          ? createSandboxedWorkletEffect(ctx, manifest, (error) => pluginManager.reportRuntimeError(manifest.id, error))
          : manifest.create(ctx);
      }
    };
  },
  deactivate(manifest) {
    delete EFFECT_REGISTRY[manifest.id];
  }
};
