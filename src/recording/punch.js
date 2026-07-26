// Punch recording: re-record a specific [inSec, outSec) window of an
// existing track's AudioBuffer, splicing the new audio in and leaving the
// rest of the take untouched. Works on decoded buffers (post-take), so it
// composes with the normal take recorder rather than needing a special
// realtime path.
export function punchSplice(ctx, originalBuffer, punchBuffer, inSec, outSec) {
  const sampleRate = originalBuffer.sampleRate;
  const inSample = Math.max(0, Math.floor(inSec * sampleRate));
  const outSample = Math.min(originalBuffer.length, Math.floor(outSec * sampleRate));
  const channels = originalBuffer.numberOfChannels;

  const result = ctx.createBuffer(channels, originalBuffer.length, sampleRate);
  for (let ch = 0; ch < channels; ch++) {
    const src = originalBuffer.getChannelData(ch);
    const dst = result.getChannelData(ch);
    dst.set(src);

    const punchSrc = punchBuffer.getChannelData(Math.min(ch, punchBuffer.numberOfChannels - 1));
    const punchLen = Math.min(outSample - inSample, punchSrc.length);
    for (let i = 0; i < punchLen; i++) {
      dst[inSample + i] = punchSrc[i];
    }
  }
  return result;
}
