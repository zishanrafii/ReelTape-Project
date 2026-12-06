// src/ui/ds/state.js
// Builders for the shared empty / loading / error / success state blocks.
// All text goes through textContent. Never fakes progress: `loadingState`
// shows a labelled indeterminate bar unless a real 0..1 `progress` is given.

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function build(kind, { icon, title, text, actions = [] }) {
  const root = el('div', `state ${kind}`);
  if (kind === 'error') root.setAttribute('role', 'alert'); else root.setAttribute('role', 'status');
  if (icon) { const i = el('div', 'state-icon', icon); i.setAttribute('aria-hidden', 'true'); root.appendChild(i); }
  if (title) root.appendChild(el('div', 'state-title', title));
  if (text) root.appendChild(el('div', 'state-text', text));
  if (actions.length) {
    const a = el('div', 'state-actions');
    actions.forEach(({ label, onClick, primary }) => {
      const b = el('button', primary ? 'primary' : '', label); b.type = 'button'; b.addEventListener('click', onClick); a.appendChild(b);
    });
    root.appendChild(a);
  }
  return root;
}

export const emptyState = (o) => build('empty', { icon: '♪', ...o });
export const errorState = (o) => build('error', { icon: '⚠', ...o });        // title = what happened, text = what to do
export const successState = (o) => build('success', { icon: '✓', ...o });

export function loadingState({ title = 'Working…', text, progress } = {}) {
  const root = build('loading', { title, text });
  const bar = el('div', 'progress'); bar.setAttribute('role', 'progressbar');
  const fill = el('div', 'progress-bar'); bar.appendChild(fill);
  if (typeof progress === 'number' && progress >= 0 && progress <= 1) {
    fill.style.width = `${Math.round(progress * 100)}%`;
    bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
  } else {
    bar.classList.add('indeterminate');            // honest: no known percentage
  }
  root.appendChild(bar);
  return root;
}

// Loading state for a single button: spinner + aria-busy, restores itself.
export function setButtonLoading(btn, loading) {
  if (loading) { btn.setAttribute('aria-busy', 'true'); btn.disabled = true; }
  else { btn.removeAttribute('aria-busy'); btn.disabled = false; }
}
