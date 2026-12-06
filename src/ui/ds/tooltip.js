// src/ui/ds/tooltip.js
// ONE shared tooltip element for the whole app, driven by event delegation:
// any element with data-tooltip="Label" (optional data-shortcut="Space") gets a
// tooltip on hover and keyboard focus. Tooltips never replace accessible names:
// icon-only controls must also carry aria-label. Esc dismisses; nothing here
// runs per-element, so DOM and listener cost stay constant.

const SHOW_DELAY_MS = 350;
const GAP = 8;
const MARGIN = 8;

// Pure placement: prefer above the target, flip below if there is no room,
// clamp horizontally into the viewport. Unit-tested.
export function computeTooltipPosition(target, tip, viewport) {
  const cx = target.left + target.width / 2;
  let left = cx - tip.width / 2;
  left = Math.max(MARGIN, Math.min(left, viewport.width - tip.width - MARGIN));
  let placement = 'top';
  let top = target.top - tip.height - GAP;
  if (top < MARGIN) { placement = 'bottom'; top = target.top + target.height + GAP; }
  top = Math.min(top, viewport.height - tip.height - MARGIN);
  return { left: Math.round(left), top: Math.round(top), placement };
}

// "Mod+Z" -> platform glyphs; returned as an array of key labels.
export function formatShortcut(shortcut, isMac = false) {
  if (!shortcut) return [];
  return shortcut.split('+').map((k) => {
    const key = k.trim();
    if (/^mod$/i.test(key)) return isMac ? '⌘' : 'Ctrl';
    if (/^shift$/i.test(key)) return isMac ? '⇧' : 'Shift';
    if (/^alt$/i.test(key)) return isMac ? '⌥' : 'Alt';
    return key.length === 1 ? key.toUpperCase() : key;
  });
}

export function initTooltips(root = document) {
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.id = 'ds-tooltip';
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  let timer = null;
  let current = null;

  function show(el) {
    const label = el.getAttribute('data-tooltip');
    if (!label) return;
    tip.textContent = label;                       // textContent: never HTML
    formatShortcut(el.getAttribute('data-shortcut'), isMac).forEach((k) => {
      const kb = document.createElement('kbd'); kb.textContent = k; tip.appendChild(kb);
    });
    tip.style.left = '0px'; tip.style.top = '0px';
    const t = el.getBoundingClientRect(); const r = tip.getBoundingClientRect();
    const pos = computeTooltipPosition({ left: t.left, top: t.top, width: t.width, height: t.height },
      { width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight });
    tip.style.left = pos.left + 'px'; tip.style.top = pos.top + 'px';
    tip.classList.add('visible');
    el.setAttribute('aria-describedby', tip.id);
    current = el;
  }
  function hide() {
    clearTimeout(timer);
    tip.classList.remove('visible');
    if (current) { current.removeAttribute('aria-describedby'); current = null; }
  }
  const find = (e) => (e.target instanceof Element ? e.target.closest('[data-tooltip]') : null);

  root.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;          // no hover on touch; long-press is not a tooltip
    const el = find(e); if (!el || el === current) return;
    hide(); timer = setTimeout(() => show(el), SHOW_DELAY_MS);
  });
  root.addEventListener('pointerout', (e) => { if (find(e)) hide(); });
  root.addEventListener('focusin', (e) => { const el = find(e); if (el && e.target.matches(':focus-visible')) { hide(); show(el); } });
  root.addEventListener('focusout', hide);
  root.addEventListener('pointerdown', hide);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
  window.addEventListener('scroll', hide, true);
  return { show, hide };
}
