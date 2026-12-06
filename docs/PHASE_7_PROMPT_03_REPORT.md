# Phase 7 Prompt 03 — Plugin Runtime & Security Report

## Delivered
- Allowlisted plugin permission declarations: `network.fetch` and `storage.indexeddb` for Worker-compute instrument plugins.
- Persisted per-plugin permission grants with explicit grant/revoke controls in the existing Plugin Manager panel.
- Worker execution deadline (default 5 seconds), pending-task cap (default 8), and serialized message budget (default 256 KiB).
- Best-effort Worker API guards for network and IndexedDB/cache access unless explicitly granted; importScripts, XMLHttpRequest, WebSocket and EventSource are blocked by the runtime prelude.
- Message envelope handling, payload-size checks, `messageerror` handling, crash propagation, and termination/rejection of pending tasks.
- Runtime trust labels that accurately distinguish AudioWorklet isolation, Worker compute plus trusted main-thread factory, and fully trusted main-thread modules.
- AudioWorklet processor-error reporting, plugin disable/error state, and best-effort dry-path fallback.
- AudioWorklet parameter name/type/range validation.

## Verification
- Baseline: 352 tests passed.
- New focused tests: 9 passed (permission allowlist, manifest validation, runtime trust labels, UTF-8 message budget, grant enforcement, runtime failure state, Worker timeout termination, pending-task limit/termination).
- Full `npm test`: **361 passed, 0 failed**.
- JavaScript/MJS syntax: **177 files passed, 0 failures** (`node --check` across `src`, `server`, and `tests`).
- `npm run build`: blocked (`vite: not found`, exit 127); no dependency download attempted.
- ZIP integrity and fresh-extraction verification are recorded in the final delivery summary.

## Important security notes
- Web Workers and AudioWorklets are not complete security sandboxes. The runtime adds resource limits and best-effort API guards, but it cannot provide OS/process-level isolation.
- Instrument patch data is calculated in a Worker, but its `build()` factory remains main-thread trusted code.
- Dynamic module plugins remain full-privilege page code; install only trusted modules.
- Worker permissions are opt-in and limited to network fetch and IndexedDB. They do not provide a generic capability bridge or grant filesystem/device access.
- AudioWorklet has no hard CPU quota. Processor errors trigger a dry-path fallback attempt and plugin error state.

## Not verified
- Production build if Vite is not installed.
- Real-browser CSP/Worker/AudioWorklet behavior and processor-crash recovery.
- Cross-browser security behavior, audio continuity during processor failure, and physical Android/desktop device QA.
