// Keyboard shortcuts. Kept as a single declarative map so app.js just wires
// intents to functions instead of scattering keydown listeners everywhere.
export function installShortcuts(map) {
  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;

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
