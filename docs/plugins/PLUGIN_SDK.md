# ReelTape Plugin SDK — v1.0.0

ReelTape plugins are browser-hosted extensions. The current host supports seven plugin types: `effect`, `instrument`, declarative `theme`, `midiProcessor`, `analysis`, `utility`, and `uiExtension`. This contract is **not** a native VST2/VST3/AU ABI; native plugin hosting requires a future desktop host/bridge.

## Authoring

Import `definePlugin` (or `createPluginManifest`) from `src/plugins/sdk.js`. A manifest contains:

- `id`: stable plugin identifier (`[A-Za-z0-9._-]`, starting with an alphanumeric character)
- `type`: one of `effect`, `instrument`, `theme`, `midiProcessor`, `analysis`, `utility`, or `uiExtension`
- `name`, `version`: display name and semantic version (`major.minor.patch`)
- `manifestVersion`: currently `1`
- `apiVersion`: currently `1.0.0`
- type-specific implementation fields (see below)
- optional `author`, `description`, `category`, `capabilities`, and `presets`

The host normalizes older manifests by supplying manifest/API version 1 defaults, preserving bundled and existing user plugins. A future incompatible API major version will be rejected at registration.

### Effect

An effect supplies `category`, `paramSchema`, and exactly one implementation path: `create(ctx)` or `worklet: { url|code, processorName, options? }`. `paramSchema` entries have unique `name` values and optional finite numeric `min`, `max`, `step`, and `default` values. AudioWorklet is a browser-enforced DSP execution boundary; a regular `create(ctx)` callback executes on the page's main thread and is trusted code.

### Instrument

An instrument supplies `make(ctx, destination, options)` or `sandboxedPatch: { workerSource, build, args? }`. The Worker computes structured-cloneable patch data only. AudioNodes still have to be constructed against the owning AudioContext in the page context.

### Theme

A theme supplies `vars`, a map of CSS custom properties. Values are restricted to plain CSS token values; rule delimiters/braces are rejected.

### MIDI Processor

A MIDI processor supplies `processNotes(notes, context)`, returning a new array of note events. Each event must contain `pitch` (0–127), `velocity` (0–1), `startBeat` (non-negative), and `durationBeats` (positive). ReelTape applies enabled processors in registry order to copied note data during MIDI clip playback and offline bounce; the source clip is not mutated. A failing processor is reported and skipped for that pass. The bundled Octave Transpose example is disabled by default so it cannot unexpectedly change existing sessions.

### Analysis

An analysis plugin supplies `run(input, options?)` and is exposed through the existing AI Studio registry. Declare optional human-readable `input` and `output` contract strings (maximum 160 characters each). The function executes as trusted main-thread module code.

### Utility

A utility plugin supplies `run(input, options?)`. Call it through `runUtilityPlugin(pluginId, input, options?)` from the public plugin entry point. Utilities should return a new result rather than mutate project/audio input unless their own API explicitly documents that behavior.

### UI Extension

A UI extension supplies a `slot` and `mount(container, api)` function. The current host exposes the `plugin-manager-footer` slot. `mount` may append DOM nodes and should return a cleanup function. UI extension code is trusted main-thread code; it is not sandboxed.

## Example

```js
import { definePlugin } from './src/plugins/sdk.js';

export default definePlugin({
  id: 'example-gain',
  type: 'effect',
  name: 'Example Gain',
  version: '1.0.0',
  category: 'Utility',
  paramSchema: [{ name: 'gain', label: 'Gain', min: 0, max: 2, step: 0.01, default: 1 }],
  create(ctx) {
    const input = ctx.createGain();
    const output = ctx.createGain();
    input.connect(output);
    return { input, output, setParam(name, value) { if (name === 'gain') output.gain.value = value; }, setParams(values) { if ('gain' in values) output.gain.value = values.gain; } };
  }
});
```

`validatePluginParams(manifest, params)` checks finite numeric values and declared ranges. Pass `{ allowUnknown: true }` only when forward-compatible metadata is intentionally accepted.

## Lifecycle and host behavior

`pluginManager.register()` validates and stores a plugin; `activate()` delegates to the type adapter; `deactivate()` removes its live registry/theme contribution; `unregister()` removes it from the local registry. `on(event, callback)` returns an unsubscribe function. Events include `register`, `activate`, `deactivate`, `unregister`, `error`, and `change`. Enable state is persisted locally. Registration does not imply code isolation.

## Trust and compatibility

- `worklet` effects run in AudioWorkletGlobalScope; Worker-based instrument patch generation runs in a Worker but the `build` callback remains trusted page code.
- `create(ctx)`, `make(ctx, ...)`, and remote ES module plugins execute with page privileges. Only load trusted code. The URL module loader is not a sandbox.
- Themes are declarative and do not execute plugin JavaScript. MIDI processors, analysis, utility and UI extensions are trusted main-thread callbacks; UI extensions are mounted only into the declared host slot.
- Plugin settings in projects remain descriptors; unavailable plugins are skipped without deleting saved settings.
- No network service, paid API, local AI model, or native plugin runtime is required.

## Runtime limits and optional Worker permissions

For `instrument` manifests using `sandboxedPatch`, the Worker computes patch data only; its `build(ctx, destination, patchData, options)` factory remains trusted main-thread code. Such manifests may optionally declare `permissions: ['network.fetch', 'storage.indexeddb']`. Grants are opt-in in the Plugin Manager and apply only to the Worker compute stage. Ungranted `fetch`, IndexedDB and Cache APIs are blocked on a best-effort basis; `XMLHttpRequest`, `WebSocket`, `EventSource` and `importScripts` are blocked by the Worker prelude. Worker tasks have a 5-second default deadline, a bounded pending queue, and a 256 KiB serialized message limit.

These controls are defense-in-depth, not a hardened sandbox. Worker and AudioWorklet contexts are not OS/process boundaries, browser behavior and Content Security Policy still matter, and untrusted main-thread module/factory code retains page privileges. Do not pass secrets to plugins. AudioWorklet processors do not receive a hard CPU quota; processor failure is surfaced to the Plugin Manager and attempts a dry-path fallback.
