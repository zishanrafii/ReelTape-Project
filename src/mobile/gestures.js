// Phase 9 — Mobile Experience: real touch-gesture primitives.
// No frameworks, no gesture library — plain Pointer/Touch events, kept
// generic so any view (Timeline, Piano Roll, etc.) can opt in.

/**
 * Attach two-finger pinch-to-zoom on an element. Calls onZoom(scaleFactor)
 * continuously while pinching (scaleFactor is relative to the pinch's
 * starting distance, so callers multiply their current zoom level by it),
 * and onZoomEnd() once the gesture finishes. Passive:false is required so
 * we can preventDefault() the native page-zoom/scroll during the gesture.
 */
export function attachPinchZoom(el, { onZoom, onZoomEnd } = {}) {
  if (!el) return () => {};
  let startDist = null;
  let lastFactor = 1;

  function dist(touches) {
    const [a, b] = touches;
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }

  function onTouchStart(e) {
    if (e.touches.length === 2) {
      startDist = dist(e.touches);
      lastFactor = 1;
    }
  }
  function onTouchMove(e) {
    if (e.touches.length === 2 && startDist) {
      e.preventDefault();
      const d = dist(e.touches);
      const factor = d / startDist;
      // Only report meaningful deltas so callers aren't spammed with noise.
      if (Math.abs(factor - lastFactor) > 0.01) {
        lastFactor = factor;
        if (onZoom) onZoom(factor);
      }
    }
  }
  function onTouchEnd(e) {
    if (e.touches.length < 2 && startDist !== null) {
      startDist = null;
      lastFactor = 1;
      if (onZoomEnd) onZoomEnd();
    }
  }

  el.addEventListener('touchstart', onTouchStart, { passive: true });
  el.addEventListener('touchmove', onTouchMove, { passive: false });
  el.addEventListener('touchend', onTouchEnd, { passive: true });
  el.addEventListener('touchcancel', onTouchEnd, { passive: true });

  // Returns a detach function so callers can clean up (e.g. view teardown).
  return () => {
    el.removeEventListener('touchstart', onTouchStart);
    el.removeEventListener('touchmove', onTouchMove);
    el.removeEventListener('touchend', onTouchEnd);
    el.removeEventListener('touchcancel', onTouchEnd);
  };
}

/**
 * Attach horizontal swipe-to-navigate on an element. Ignores gestures that
 * start on an interactive/draggable node (so it never steals a clip-drag,
 * fader-drag, or piano key press) via `excludeSelector`.
 */
export function attachSwipeNav(el, {
  onSwipeLeft, onSwipeRight, threshold = 70, restraint = 100, excludeSelector = null,
} = {}) {
  if (!el) return () => {};
  let startX = 0, startY = 0, startT = 0, tracking = false;

  function onTouchStart(e) {
    if (e.touches.length !== 1) { tracking = false; return; }
    if (excludeSelector && e.target.closest(excludeSelector)) { tracking = false; return; }
    const t = e.touches[0];
    startX = t.clientX; startY = t.clientY; startT = Date.now();
    tracking = true;
  }
  function onTouchEnd(e) {
    if (!tracking) return;
    tracking = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;
    const dt = Date.now() - startT;
    if (dt > 700) return; // too slow to be an intentional swipe
    if (Math.abs(dx) < threshold) return;
    if (Math.abs(dy) > restraint) return; // too vertical — probably a scroll
    if (dx < 0 && onSwipeLeft) onSwipeLeft();
    if (dx > 0 && onSwipeRight) onSwipeRight();
  }

  el.addEventListener('touchstart', onTouchStart, { passive: true });
  el.addEventListener('touchend', onTouchEnd, { passive: true });

  return () => {
    el.removeEventListener('touchstart', onTouchStart);
    el.removeEventListener('touchend', onTouchEnd);
  };
}

/** True if the browser is a coarse-pointer (touch) device — used to decide
 * whether to offer touch-only affordances like the floating panels. */
export function isTouchDevice() {
  return window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
}
