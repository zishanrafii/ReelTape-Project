// Phase 9 — Mobile Experience: swipe-to-switch-tab navigation and
// orientation-aware layout class toggling.
import { attachSwipeNav } from './gestures.js';

const INTERACTIVE_SELECTOR = [
  'input', 'select', 'textarea', 'button', 'canvas', 'a',
  '.clip', '.clip-handle', '.loop-region', '.loop-handle',
  '#pianoKeyboard', '.piano-key', '.ch-fader-row', '.vert',
  '[draggable="true"]', '.floating-panel',
].join(', ');

/**
 * Wires left/right swipe gestures on every `.view` section to move to the
 * previous/next tab button, the same way a native app's paged tab bar
 * would behave. Swipes that begin on an interactive control (a slider, a
 * clip, a piano key, a floating panel, ...) are ignored so real editing
 * gestures are never hijacked.
 */
export function initMobileSwipeTabs(tabsSelector = '#tabs', viewSelector = '.view') {
  const tabsNav = document.querySelector(tabsSelector);
  if (!tabsNav) return () => {};
  const detachers = [];

  document.querySelectorAll(viewSelector).forEach((view) => {
    const detach = attachSwipeNav(view, {
      excludeSelector: INTERACTIVE_SELECTOR,
      onSwipeLeft: () => stepTab(tabsNav, 1),
      onSwipeRight: () => stepTab(tabsNav, -1),
    });
    detachers.push(detach);
  });

  return () => detachers.forEach((d) => d());
}

function stepTab(tabsNav, dir) {
  const buttons = Array.from(tabsNav.querySelectorAll('button'));
  const activeIndex = buttons.findIndex((b) => b.classList.contains('active'));
  if (activeIndex === -1) return;
  const nextIndex = Math.max(0, Math.min(buttons.length - 1, activeIndex + dir));
  if (nextIndex !== activeIndex) buttons[nextIndex].click();
}

/**
 * Keeps a `landscape`/`portrait` class on <body> in sync with the real
 * viewport orientation, so responsive.css / mobile.css can lay out the
 * floating panels and timeline differently per orientation. Returns a
 * cleanup function.
 */
export function bindOrientationClass() {
  const apply = () => {
    const landscape = window.matchMedia('(orientation: landscape)').matches;
    document.body.classList.toggle('is-landscape', landscape);
    document.body.classList.toggle('is-portrait', !landscape);
  };
  apply();
  window.addEventListener('resize', apply);
  window.addEventListener('orientationchange', apply);
  return () => {
    window.removeEventListener('resize', apply);
    window.removeEventListener('orientationchange', apply);
  };
}
