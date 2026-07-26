// Animates the VU needle SVG based on a peak value (0-1).
export function updateVuNeedle(needleEl, peak01) {
  const deg = Math.min(peak01 * 4, 1) * 100 - 50;
  needleEl.setAttribute('transform', `rotate(${deg} 60 68)`);
}
