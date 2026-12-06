// src/ui/ds/menu.js
// One accessible action menu (role=menu) used for project "More" menus.
//   openMenu(anchorButton, [{ label, onSelect, danger?, disabled?, checked? }, …])
// Keyboard: ↑/↓/Home/End move, Enter/Space select, Esc closes and returns focus
// to the anchor, Tab closes. Pointer/touch: click an item, or click/tap outside
// to dismiss. Only one menu is open at a time. Text via textContent only.

// Pure (unit-tested): next enabled index for a key, skipping disabled items.
export function nextMenuIndex(key, index, enabled) {
  const n = enabled.length;
  if (!n || !enabled.some(Boolean)) return null;
  const step = (from, dir) => { let i = from; for (let c = 0; c < n; c++) { i = (i + dir + n) % n; if (enabled[i]) return i; } return null; };
  switch (key) {
    case 'ArrowDown': return step(index, 1);
    case 'ArrowUp': return step(index < 0 ? 0 : index, -1);
    case 'Home': return enabled.findIndex(Boolean);
    case 'End': return n - 1 - [...enabled].reverse().findIndex(Boolean);
    default: return null;
  }
}

let openState = null;

export function closeMenu({ restoreFocus = true } = {}) {
  if (!openState) return;
  const { el, anchor, cleanup } = openState;
  openState = null;
  cleanup();
  el.remove();
  anchor.setAttribute('aria-expanded', 'false');
  if (restoreFocus && document.contains(anchor)) anchor.focus();
}

export function openMenu(anchor, items) {
  closeMenu({ restoreFocus: false });
  const el = document.createElement('div');
  el.className = 'popover menu';
  el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', anchor.getAttribute('aria-label') || 'Actions');
  const buttons = items.map((item) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `menu-item ghost${item.danger ? ' danger-text' : ''}`;
    b.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
    if (item.checked !== undefined) b.setAttribute('aria-checked', String(!!item.checked));
    b.textContent = item.label;
    b.disabled = !!item.disabled; b.tabIndex = -1;
    // Focus goes back to the anchor BEFORE the action runs, so a dialog opened by the action
    // restores focus to the anchor when it closes (keyboard users never lose their place).
    b.addEventListener('click', () => { closeMenu({ restoreFocus: true }); item.onSelect && item.onSelect(); });
    el.appendChild(b);
    return b;
  });
  document.body.appendChild(el);
  anchor.setAttribute('aria-expanded', 'true');

  // Position below the anchor, flip above / clamp when there is no room. Re-run on scroll/resize
  // so the menu follows its button instead of closing under the user's finger or wheel.
  const place = () => {
    if (!document.contains(anchor)) { closeMenu({ restoreFocus: false }); return; }
    const r = anchor.getBoundingClientRect(); const m = el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    const left = Math.min(Math.max(8, r.right - m.width), vw - m.width - 8);
    let top = r.bottom + 4; if (top + m.height > vh - 8) top = Math.max(8, r.top - m.height - 4);
    el.style.left = `${Math.round(left + window.scrollX)}px`; el.style.top = `${Math.round(top + window.scrollY)}px`;
  };
  place();

  const focusAt = (i) => { if (i !== null && buttons[i]) buttons[i].focus(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); return; }
    if (e.key === 'Tab') { closeMenu({ restoreFocus: false }); return; }
    const cur = buttons.indexOf(document.activeElement);
    const next = nextMenuIndex(e.key, cur, buttons.map((b) => !b.disabled));
    if (next !== null) { e.preventDefault(); focusAt(next); }
  };
  const onDown = (e) => { if (!el.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) closeMenu({ restoreFocus: false }); };
  const onScroll = () => place();
  el.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', onDown, true);
  window.addEventListener('resize', onScroll);
  window.addEventListener('scroll', onScroll, true);
  openState = { el, anchor, cleanup: () => { document.removeEventListener('pointerdown', onDown, true); window.removeEventListener('resize', onScroll); window.removeEventListener('scroll', onScroll, true); } };
  focusAt(buttons.findIndex((b) => !b.disabled));
  return el;
}
