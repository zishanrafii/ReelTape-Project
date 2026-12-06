// src/ui/ds/toast.js
// Unified feedback: toast(message, { type, duration }) where type is
// info | success | warning | error. One live region, a small visible queue,
// textContent only (messages may contain user-controlled text), errors stay
// longer and are announced assertively. Replaces the old single-element toast.

export const TOAST_TYPES = ['info', 'success', 'warning', 'error'];
export const MAX_VISIBLE = 3;

export function toastDuration(type, message) {
  const base = { info: 2600, success: 2600, warning: 5000, error: 7000 }[type] || 2600;
  return base + Math.min(4000, Math.max(0, String(message).length - 40) * 40); // longer text, longer read time
}

export function normalizeType(type) { return TOAST_TYPES.includes(type) ? type : 'info'; }

const ICONS = { info: 'ℹ', success: '✓', warning: '⚠', error: '✕' };
let region = null;

function ensureRegion() {
  if (region && document.body.contains(region)) return region;
  region = document.createElement('div');
  region.className = 'toast-region';
  region.setAttribute('role', 'region');
  region.setAttribute('aria-label', 'Notifications');
  document.body.appendChild(region);
  return region;
}

function dismiss(el) {
  if (!el.isConnected || el.classList.contains('leaving')) return;
  el.classList.add('leaving');
  const done = () => el.remove();
  el.addEventListener('transitionend', done, { once: true });
  setTimeout(done, 400);
}

export function showToast(message, { type = 'info', duration } = {}) {
  type = normalizeType(type);
  const host = ensureRegion();
  // identical message already showing: refresh it instead of stacking duplicates
  const dup = [...host.children].find((c) => c.dataset.msg === String(message) && c.dataset.type === type);
  if (dup) { clearTimeout(Number(dup.dataset.timer)); dup.dataset.timer = String(setTimeout(() => dismiss(dup), duration ?? toastDuration(type, message))); return dup; }

  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.dataset.msg = String(message);
  el.dataset.type = type;
  el.setAttribute('role', type === 'error' || type === 'warning' ? 'alert' : 'status');
  const icon = document.createElement('span'); icon.className = 'toast-icon'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = ICONS[type];
  const msg = document.createElement('span'); msg.className = 'toast-msg'; msg.textContent = String(message);
  const close = document.createElement('button'); close.className = 'toast-close ghost'; close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss notification'); close.textContent = '✕';
  close.addEventListener('click', () => dismiss(el));
  el.append(icon, msg, close);
  host.appendChild(el);
  while (host.children.length > MAX_VISIBLE) host.firstElementChild.remove();
  el.dataset.timer = String(setTimeout(() => dismiss(el), duration ?? toastDuration(type, message)));
  return el;
}
