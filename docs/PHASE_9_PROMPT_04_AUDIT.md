# Phase 9 Prompt 04 — Metadata & Artwork Audit

## Existing state inspected
- The export screen supported WAV, MP3, browser-native OGG/WEBM/AAC, but no release metadata editor or cover-art pipeline existed.
- The project record already had an additive JSON shape suitable for optional metadata; older records remain valid when the new property is absent.
- The bundled MP3 encoder is `lamejs`; the export layer returns WAV/MP3 blobs and browser-native MediaRecorder blobs for other formats.
- No additional third-party metadata or image codec dependency was required.

## Implementation approach
- Add a bounded, validated `releaseMetadata` object to saved project data.
- Store artwork as a constrained PNG/JPEG/WebP data URL (2 MB source-file limit) and preserve it on project load/save.
- Embed ID3v2.3 text frames and APIC cover art in MP3 output.
- Embed RIFF INFO title/artist/album/genre/year fields in WAV output and update the RIFF size.
- Do not claim metadata embedding for browser-native OGG/WEBM/AAC; disclose that limitation in the UI and export status.
- Preserve the existing design system and CSS; no paid API, cloud dependency or external library added.
