// src/plugins/adapters/instrumentPluginAdapter.js
//
// Bridges an instrument plugin manifest into INSTRUMENT_PRESETS — the
// same object src/midi/instruments.js's synth/bass/guitar/orchestra
// patches live in. createInstrument(id, ctx, dest) (used by both the live
// MIDI keyboard and MidiEngine's clip playback/render) picks these up
// exactly like a built-in instrument, no special-casing anywhere else.
import { INSTRUMENT_PRESETS } from '../../midi/instruments.js';
import { createWorkerSandbox } from '../sandbox/workerSandbox.js';

// Patch data computed by a sandboxedPatch plugin is static (it doesn't
// depend on the AudioContext), so it's computed once at activation and
// cached — the Worker itself is torn down right after, since nothing
// further needs it.
const patchCache = new Map(); // manifest.id -> computed patch data

export const instrumentPluginAdapter = {
  async activate(manifest) {
    let makeFn = manifest.make;

    if (!makeFn && manifest.sandboxedPatch) {
      const { workerSource, build, args } = manifest.sandboxedPatch;
      const sandbox = createWorkerSandbox(workerSource, {
        permissions: manifest.grantedPermissions || [],
        timeoutMs: 5000, maxPending: 2, maxMessageBytes: 256 * 1024
      });
      let patchData;
      try {
        patchData = await sandbox.run(args || {}, { timeoutMs: 5000 });
      } finally {
        sandbox.terminate();
      }
      patchCache.set(manifest.id, patchData);
      makeFn = (ctx, dest, opts) => build(ctx, dest, patchCache.get(manifest.id), opts);
    }

    INSTRUMENT_PRESETS[manifest.id] = { label: manifest.name, make: makeFn };
  },
  deactivate(manifest) {
    delete INSTRUMENT_PRESETS[manifest.id];
    patchCache.delete(manifest.id);
  }
};
