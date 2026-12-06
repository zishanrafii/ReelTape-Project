// Turns whatever IndexedDB/the browser throws while saving into something a person can act on.
// Pure and dependency-free so it is unit-tested directly (tests/saveReliability.test.js).

// Heuristic for an unexplained storage failure on a LARGE project. (Phase 3 Prompt 03 correction: the earlier
// audit attributed such failures to a 128 MB per-record limit in Chromium. Re-testing showed that limit only
// exists in ephemeral/private profiles (a storage cap), not in normal profiles, and audio is now stored in
// <= 8 MiB chunks anyway, so this label is rarely reached. It stays as a last-resort explanation.)
export const LARGE_RECORD_HINT_BYTES = 96 * 1024 * 1024;

const nameOf = (e) => (e && typeof e.name === 'string' ? e.name : '');
const msgOf = (e) => (e && typeof e.message === 'string' ? e.message : '');

export function isQuotaError(err) {
  if (!err) return false;
  const n = nameOf(err);
  if (n === 'QuotaExceededError' || n === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
  if (err.code === 22 || err.code === 1014) return true; // legacy DOMException codes (Safari/Firefox)
  if (/quota/i.test(msgOf(err))) return true;
  return !!err.cause && err.cause !== err && isQuotaError(err.cause);
}

// -> { kind: 'quota'|'too-large'|'storage-unavailable'|'unknown', title, message, retryable }
export function classifySaveError(err, { audioBytes } = {}) {
  // Explicit option wins; otherwise use the size the app attached to the error (persistProject).
  const bytes = Number.isFinite(audioBytes) ? audioBytes : (err && Number.isFinite(err.audioBytes) ? err.audioBytes : 0);
  if (isQuotaError(err)) {
    return {
      kind: 'quota', retryable: true,
      title: 'Your device is out of storage space',
      message: 'ReelTape could not save because the browser has no storage left for it. Free up space (delete old projects or other site data) or export a .rtzip backup, then retry.'
    };
  }
  const n = nameOf(err);
  if (n === 'AssetError' && (err.code === 'content-conflict' || err.code === 'size-conflict')) {
    // Deterministic, so retrying is pointless; the error text already says what happened and what to do.
    return { kind: 'asset-conflict', retryable: false, title: 'Audio conflict: nothing was overwritten', message: err.message };
  }
  if (n === 'AssetError') {
    return {
      kind: 'asset-storage', retryable: err.code !== 'size-conflict',
      title: 'Audio could not be stored safely',
      message: `ReelTape could not write this project's audio to storage and verify it (${err.code || 'unknown problem'}). Nothing was overwritten: the last saved version is intact and your work is still open. ReelTape will retry; you can also export a .rtzip backup.`
    };
  }
  if (bytes >= LARGE_RECORD_HINT_BYTES && ['InvalidStateError', 'UnknownError', 'DataCloneError', 'AbortError', 'TransactionInactiveError'].includes(n)) {
    return {
      kind: 'too-large', retryable: false,
      title: 'This large project could not be saved',
      message: `The browser refused to store this project's audio (${Math.round(bytes / 1048576)} MB) and gave no specific reason, which usually means the device or private-browsing storage is full or limited. Your work is still open: export a .rtzip backup now, free up space or leave private browsing, then retry.`
    };
  }
  if (['SecurityError', 'NotAllowedError'].includes(n) || /indexeddb.*(not available|unavailable|disabled)|not supported/i.test(msgOf(err)) || (err && err.unavailable)) {
    return {
      kind: 'storage-unavailable', retryable: false,
      title: 'Browser storage is unavailable',
      message: 'The browser is blocking ReelTape from using its storage (private browsing or a site-data setting). Your work is still open: export a .rtzip backup to keep it.'
    };
  }
  return {
    kind: 'unknown', retryable: true,
    title: "Couldn't save the project",
    message: `An unexpected storage error occurred${n ? ` (${n})` : ''}. Your work is still open. ReelTape will retry; you can also export a .rtzip backup.`
  };
}

// Total bytes of audio inside a project record (for explaining size-related save failures).
export function audioBytesOf(project) {
  const list = project && Array.isArray(project.audio) ? project.audio : [];
  return list.reduce((sum, a) => {
    const d = a && (a.data || a.blob);
    return sum + (d && Number.isFinite(d.byteLength) ? d.byteLength : (d && Number.isFinite(d.size) ? d.size : (a && Number.isFinite(a.byteLength) ? a.byteLength : 0)));
  }, 0);
}
