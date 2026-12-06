import { escapeHtml } from '../utils/escapeHtml.js';

// <option> list for the MIDI clip picker. Clip name and id are user/import
// controlled, so both are escaped (text and attribute context).
export function midiClipOptionsHtml(clips) {
  return clips.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
}
