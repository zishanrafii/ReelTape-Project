// src/ui/ds/tabs.js
// Accessible tab semantics for the main nav WITHOUT changing how tabs switch:
// app.js still owns switching (clicks / swipes / switchTab()). This adds
// role=tablist/tab/tabpanel, aria-selected, aria-controls, roving tabindex and
// the standard arrow/Home/End keyboard model, and re-syncs on every change.

// Pure keyboard model (unit-tested). Returns the new index, or null if the key is not handled.
export function nextTabIndex(key, index, count) {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowRight': case 'ArrowDown': return (index + 1) % count;
    case 'ArrowLeft': case 'ArrowUp': return (index - 1 + count) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

export function initTabs(nav, { panelFor }) {
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-label', 'Studio sections');
  const tabs = () => [...nav.querySelectorAll('button[data-tab]')];
  tabs().forEach((b) => {
    b.setAttribute('role', 'tab');
    b.id = b.id || `tab-${b.dataset.tab}`;
    const panel = panelFor(b.dataset.tab);
    if (panel) {
      b.setAttribute('aria-controls', panel.id);
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', b.id);
    }
  });

  function sync() {
    tabs().forEach((b) => {
      const on = b.classList.contains('active');
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;                      // roving tabindex: one Tab stop for the whole list
    });
  }
  new MutationObserver(sync).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class'] });
  sync();

  nav.addEventListener('keydown', (e) => {
    const list = tabs();
    const idx = list.indexOf(document.activeElement);
    if (idx < 0) return;
    const next = nextTabIndex(e.key, idx, list.length);
    if (next === null) return;
    e.preventDefault();
    list[next].focus();
    list[next].click();                              // automatic activation, like native tabs
  });
  return { sync };
}
