// Plain-language warning text for effects that were skipped during playback or rendering
// (see buildEffectChain / Mixer.onEffectsSkipped). Pure, so it is unit-tested.
const unique = (arr) => [...new Set(arr)];

export function describeSkippedEffects(skipped, phase = 'play') {
  if (!Array.isArray(skipped) || !skipped.length) return '';
  const missing = skipped.filter((s) => s.reason !== 'failed');
  const failed = skipped.filter((s) => s.reason === 'failed');
  const where = (list) => unique(list.map((s) => `“${s.type}” on ${s.ownerName}`)).slice(0, 3).join(', ')
    + (unique(list.map((s) => `${s.type}|${s.ownerId}`)).length > 3 ? ', …' : '');
  const parts = [];
  if (missing.length) parts.push(`${missing.length} effect${missing.length > 1 ? 's' : ''} unavailable (${where(missing)})`);
  if (failed.length) parts.push(`${failed.length} effect${failed.length > 1 ? 's' : ''} failed to start (${where(failed)})`);
  const lead = phase === 'render' ? 'This mixdown/export was made WITHOUT' : 'Playing without';
  const tail = phase === 'render'
    ? ' It will sound different from your mix. Settings are kept; re-enable the plugin and export again.'
    : ' Their settings are kept — re-enable the plugin (Plugins tab) to bring them back.';
  return `${lead} ${parts.join(' and ')}.${tail}`;
}
