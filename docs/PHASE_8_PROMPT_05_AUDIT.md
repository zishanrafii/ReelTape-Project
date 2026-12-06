# Phase 8 Prompt 05 — Security & Reliability Audit

## Scope
Add a server-side collaboration authority foundation without selecting or deploying an external identity provider, database, WebSocket vendor, or paid service. Preserve the browser DAW's local-first operation and current redesign.

## Implementation
- `server/collaborationAuthority.js` requires host-provided token verification and trusted membership resolution; client-supplied user identity and role are not trusted.
- Optional strict origin allowlist.
- Authenticated project/workspace scoped rooms and server-derived owner/editor/viewer roles.
- Server-side write permission checks, optional operation policy hook, frame size bounds, operation ID validation, per-client rate limits.
- Server-assigned monotonically increasing sequence numbers and operation idempotency.
- Bounded operation history, reconnect replay, and explicit snapshot-required response when a cursor is older than retained history.
- Client revocation and membership cleanup.

## Security boundary
This module is an authority component to be called by a real server transport. It is not itself a WebSocket server, token verifier, persistent authorization database, or deployed service. Production must wire real implementations for `verifyToken` and `resolveMembership`, enforce TLS, persist membership/operation history as appropriate, and perform deployment-level testing. The client-side collaboration module remains untrusted and is not treated as an authorization boundary.

## Compatibility
- No IndexedDB migration.
- No CSS or redesign changes.
- No local project/audio storage changes.
- No mandatory account, cloud provider, paid API, or local AI runtime.
