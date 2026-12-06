// Centralized HTML escaping. Pure string function (no DOM) so it is safe in
// element content AND double/single-quoted attribute values, and unit-testable.
// Rule of thumb for this codebase: any user-controlled text (names, lyrics,
// chords, imported metadata, error messages) that goes through innerHTML must
// pass through escapeHtml(); prefer textContent when no markup is needed.
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"'`]/g, (ch) => MAP[ch]);
}
