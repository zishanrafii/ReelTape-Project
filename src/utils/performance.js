/**
 * Choose a refresh cadence for the shared mixer/automation UI loop.
 * Playback automation stays responsive even when its tab is not visible;
 * idle background tabs back off aggressively to reduce needless CPU wakeups.
 */
export function getMeterLoopDelay({ isPlaying = false, isMixerVisible = false, isDocumentVisible = true } = {}) {
  if (isPlaying) return 16;
  if (!isDocumentVisible) return 1000;
  return isMixerVisible ? 16 : 250;
}
