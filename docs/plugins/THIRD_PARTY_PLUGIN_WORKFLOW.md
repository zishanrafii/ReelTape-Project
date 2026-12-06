# Third-party Plugin Development Workflow

ReelTape plugins use the browser Plugin API (`1.0.0`) and manifest version `1`. This is a Web Audio/browser extension contract, **not** a native VST/AU ABI.

## 1. Choose a plugin type

Supported types: `effect`, `instrument`, `theme`, `midiProcessor`, `analysis`, `utility`, and `uiExtension`. Keep the plugin focused on one type and declare the smallest possible parameter/input/output contract.

## 2. Create and validate a manifest

Use the SDK helpers from `src/plugins/sdk.js`:

```js
import { createPluginManifest } from './src/plugins/sdk.js';

export default createPluginManifest({
  id: 'acme-midi-humanizer',
  type: 'midiProcessor',
  name: 'MIDI Humanizer',
  version: '1.0.0',
  author: 'Acme Audio',
  description: 'Applies a small deterministic timing and velocity variation.',
  category: 'MIDI',
  processNotes(notes, context = {}) {
    const amount = Math.max(0, Math.min(0.25, Number(context.amount) || 0));
    return notes.map((note, index) => ({
      ...note,
      startBeat: Math.max(0, note.startBeat + (index % 2 ? amount : -amount)),
      velocity: Math.max(0, Math.min(1, note.velocity * (index % 2 ? 0.98 : 1.02)))
    }));
  }
});
```

The example is intentionally deterministic so projects and tests remain reproducible. The plugin host validates returned MIDI notes, but developers should still validate their own inputs and avoid mutating caller-owned objects.

## 3. Understand runtime trust

- Worklet effects execute in an AudioWorkletGlobalScope. This is a separate audio execution context, not a complete security boundary.
- `sandboxedPatch` instruments compute patch data in a Worker; their `build()` factory still runs on the main thread because AudioNodes must be created against the host AudioContext.
- Ordinary function plugins, themes, and UI extensions are trusted main-thread code. They can affect the page and must only be installed from sources the user trusts.
- Do not embed secrets, request broad permissions, or make network calls during module evaluation. Permission grants currently apply to supported Worker-compute instrument plugins only.

## 4. Test before distribution

1. Validate the manifest with `validateManifest()` / `inspectPluginCompatibility()`.
2. Test the plugin's normal, boundary, malformed, and empty inputs.
3. Test activate/deactivate and verify all registrations and UI resources are cleaned up.
4. Run `benchmarkPluginTask()` with representative input sizes. Record device/browser, input size, iteration count, average, median, p95, and maximum duration; compare on the target devices.
5. Test both enabled and disabled states and confirm projects still open when a plugin is unavailable.
6. For audio plugins, listen to live playback and offline export separately; numerical unit tests alone do not prove audible parity.

Example benchmark:

```js
import { benchmarkPluginTask } from './src/plugins/diagnostics.js';
const report = await benchmarkPluginTask(
  (notes) => plugin.processNotes(notes),
  { iterations: 250, warmup: 20, inputFactory: () => makeRepresentativeNotes(256) }
);
console.table(report);
```

The benchmark reports the supplied function's elapsed time only. It does not measure total browser CPU, memory, audio glitches, or real-time deadline misses. Run heavy workloads in a Worker where the plugin contract permits it.

## 5. Package and distribute

- Publish the ES module and its manifest together; pin immutable release URLs and use semantic versions.
- Include a README, changelog, license, supported ReelTape Plugin API range, permissions requested, known limitations, and reproducible test instructions.
- Avoid mutable `latest` URLs for production installs. Verify checksums/signatures out of band when distributing binaries or code.
- Users should review the publisher and source before installing. A module imported into the page has page privileges; a compatibility report is not a security review.
- Uninstall/deactivate cleanly and remove listeners, timers, nodes, styles, and other resources your plugin created.

## Compatibility matrix

| Capability | Requirement |
|---|---|
| Manifest/API | Manifest v1, Plugin API 1.x (host currently 1.0.0) |
| Effect Worklet | Browser AudioWorklet support and secure context where required |
| Worker-compute instrument | Web Worker support; AudioContext-bound voice factory remains on main thread |
| Theme/UI extension | DOM-enabled browser runtime; trusted main-thread code |
| MIDI/analysis/utility | Supported host adapter and valid function contract |
| Native VST/AU | Not supported by this browser plugin API; future Desktop Bridge is separate work |
