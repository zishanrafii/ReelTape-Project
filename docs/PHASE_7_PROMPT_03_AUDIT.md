# Phase 7 Prompt 03 — Plugin Runtime & Security Audit

## Base
`ReelTape_Phase7_Prompt02_Plugin_Manager_Complete.zip`

## Findings
- Worker-based instrument patch calculation had no hard execution deadline, pending-task cap, or message-size budget. A hung worker could leave activation pending indefinitely.
- Worker messages used an ID/result envelope but did not validate payload size or handle `messageerror` explicitly.
- Permission declarations/grants were not modeled by the Plugin Manager.
- AudioWorklet processor failure was not surfaced into plugin lifecycle state, and the effect had no explicit dry-path fallback on processor failure.
- Existing runtime labels could be read as stronger security guarantees than the browser actually provides. A Worker has no DOM/window but can expose other browser APIs; an AudioWorklet is an isolated execution context, not a complete hostile-code security boundary. The instrument `build()` factory still runs on the main thread.

## Changes
- Added allowlisted `network.fetch` and `storage.indexeddb` permission declarations for Worker-compute instrument plugins, with per-plugin persisted grants and grant/revoke UI.
- Worker runtime now applies best-effort API guards for ungranted network/storage APIs, validates serialized message size, caps pending tasks, enforces execution deadlines, and terminates/rejects pending work after timeout, crash, or message decoding failure.
- Added runtime trust classification and explicit UI explanations for AudioWorklet, Worker-compute-plus-main-thread-factory, and trusted main-thread modules.
- AudioWorklet `processorerror` now triggers plugin runtime failure reporting and attempts to switch the effect to its dry path.
- Plugin Manager now marks runtime-failed plugins as errors/disabled and supports manual reactivation through its existing enable control.
- Added effect parameter range checks at the AudioWorklet adapter boundary and exported runtime policy helpers.

## Security boundaries and limitations
- Worker guards are defense-in-depth, not a hardened security sandbox. Browser API availability and host CSP still matter; malicious code may find platform-specific escape routes. Never pass secrets to plugin code.
- `network.fetch` and `storage.indexeddb` grants apply only to the Worker compute stage. No host bridge grants arbitrary filesystem, MIDI, notification, or device access.
- The instrument `sandboxedPatch.build()` callback executes on the main thread and must be trusted. Only the patch-data calculation runs in the Worker.
- AudioWorklet code has no DOM/window access, but this is not equivalent to a process/container boundary and no hard CPU budget can be imposed on an individual processor by this implementation.
- Dynamic ES module plugins continue to execute with full page privileges and require trust confirmation.
- Browser CSP, real-browser Worker/AudioWorklet crash behavior, and device-level audio recovery remain to be validated.

## Scope preservation
- No CSS files changed; the existing redesign is preserved.
- No project format, IndexedDB schema, or audio asset migration.
- No paid API, local AI runtime, or model download.
- No existing features or tests removed.
