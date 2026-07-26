// Singer mode: a distraction-free view showing only the current line (huge
// text) and the next line (dimmed, smaller) — the layout singers actually
// look at on stage, as opposed to teleprompter mode's continuous scroll of
// the whole lyric sheet. Chords are hidden by default (toggle-able).

export class SingerModeController {
  constructor(doc) {
    this.doc = doc;
  }

  // Returns { currentIdx, currentText, nextText } for the given elapsed
  // playback time. Falls back to the first/second non-empty lines if
  // nothing is tagged yet, so the mode is still usable while writing.
  getDisplayLines(elapsed) {
    const lines = this.doc.lines;
    let currentIdx = this.doc.isTagged ? this.doc.activeIndexForElapsed(elapsed) : -1;
    if (currentIdx === -1) currentIdx = this.doc.nextUntaggedIndex(0);
    if (currentIdx === -1) return { currentIdx: -1, currentText: '', nextText: '' };

    let nextIdx = this.doc.nextUntaggedIndex(currentIdx + 1);
    return {
      currentIdx,
      currentText: lines[currentIdx] ? lines[currentIdx].text : '',
      nextText: nextIdx >= 0 && lines[nextIdx] ? lines[nextIdx].text : ''
    };
  }
}

// Fullscreen helpers — standard Fullscreen API, with vendor-prefixed
// fallbacks removed on purpose (all evergreen browsers Reeltape targets
// support the unprefixed API), and a clear result flag rather than a
// silent no-op if fullscreen is denied (some mobile browsers restrict it
// outside a direct user gesture, or in an iframe).
export async function enterFullscreen(el) {
  if (!el.requestFullscreen) return { ok: false, reason: 'Fullscreen API not supported on this browser.' };
  try {
    await el.requestFullscreen();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message || 'Fullscreen request was denied.' };
  }
}

export function exitFullscreen() {
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen();
}

// Screen Wake Lock — keeps the display from sleeping mid-performance.
// Genuinely feature-detected: if unsupported (e.g. desktop Safari, older
// browsers), we say so rather than pretending it's active.
let wakeLockSentinel = null;

export async function requestWakeLock() {
  if (!('wakeLock' in navigator)) {
    return { ok: false, reason: 'Screen Wake Lock API not supported on this browser — screen may dim/sleep during performance.' };
  }
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message || 'Wake lock request failed.' };
  }
}

export async function releaseWakeLock() {
  if (wakeLockSentinel) {
    try { await wakeLockSentinel.release(); } catch { /* already released */ }
    wakeLockSentinel = null;
  }
}
