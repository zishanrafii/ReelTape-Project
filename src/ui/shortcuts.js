// Keyboard shortcuts. Kept as a single declarative map so app.js just wires
// intents to functions instead of scattering keydown listeners everywhere.
// Pure: should a global shortcut be ignored for this event target?
// Typing fields always win. Space/Enter on a focused control must keep activating
// that control (keyboard users), so the global Space = play shortcut steps aside there.
export function shouldIgnoreShortcut(tag, role, isContentEditable, key) {
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isContentEditable) return true;
  const activatable = tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || ['button', 'tab', 'switch', 'menuitem', 'checkbox', 'radio'].includes(role || '');
  return activatable && (key === ' ' || key === 'enter');
}

export function installShortcuts(map) {
  window.addEventListener('keydown', (e) => {
    const t = e.target || {};
    if (shouldIgnoreShortcut(t.tagName || '', t.getAttribute ? t.getAttribute('role') : '', !!t.isContentEditable, (e.key || '').toLowerCase())) return;
    if (e.defaultPrevented) return;

    const key = (e.ctrlKey || e.metaKey ? 'mod+' : '') + (e.shiftKey ? 'shift+' : '') + e.key.toLowerCase();
    const handler = map[key];
    if (handler) {
      e.preventDefault();
      handler(e);
    }
  });
}

export const DEFAULT_SHORTCUT_HINTS = [
  ['Space', 'Play / Pause'],
  ['R', 'Record'],
  ['M', 'Mute selected track'],
  ['S', 'Solo selected track'],
  ['Mod+Z', 'Undo'],
  ['Mod+Shift+Z', 'Redo'],
  ['Mod+S', 'Save project']
];
