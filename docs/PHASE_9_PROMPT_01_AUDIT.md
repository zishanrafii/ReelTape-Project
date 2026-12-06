# Phase 9 Prompt 01 — Pre-implementation Audit

## Existing behavior
- WAV was a genuine 16-bit PCM encoder only.
- MP3 used the vendored `lamejs` encoder.
- OGG/Opus, WEBM/Opus and AAC were browser-native MediaRecorder paths with runtime capability detection.
- FLAC was explicitly unavailable; there was no FLAC codec bundled.
- Export UI selected only a format; no sample-rate, bit-depth, channel or loudness controls existed.

## Risks and decisions
- Never relabel WAV/another codec as FLAC; keep FLAC unavailable until a verified codec and license review are completed.
- Resampling/channel conversion must operate on PCM samples before encoding.
- MP3 has encoder-specific sample-rate and mono/stereo constraints; reject unsupported settings clearly.
- Browser MediaRecorder codec and sample-rate behavior is implementation-dependent; do not promise a specific encoded output rate for AAC/OGG.
- Loudness is implemented as a clearly labelled whole-file RMS dBFS target, not LUFS. Peak ceiling is hard clipping, not a limiter. Standards-compliant loudness metering/limiting remains backlog.
- Preserve the approved redesign and all existing features/tests.
