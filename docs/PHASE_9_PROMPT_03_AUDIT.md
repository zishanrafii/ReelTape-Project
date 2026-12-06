# Phase 9 Prompt 03 — MIDI & Video Export Audit

## Starting point
- Base archive: `ReelTape_Phase9_Prompt02_Advanced_Stem_Export_Complete.zip`.
- Existing MIDI export already generated Standard MIDI Files (SMF Type 0/1) from the current MIDI clips. It did not include a project title/clip track-name metadata and had a velocity-default conversion defect for notes with no explicit velocity.
- Existing video export generated a genuine browser-native WebM waveform visualizer, but exposed no mode, resolution or frame-rate controls. It did not render the arrangement timeline or lyrics.
- Existing lyrics data stores line timestamps and optional word timestamps. The current request scope is line-synchronized lyrics video; word-level karaoke animation is not claimed.
- Existing design system and CSS were reviewed and left untouched.

## Implementation decisions
- Reuse the existing SMF codec; no third-party MIDI dependency.
- Reuse browser-native Canvas capture + MediaRecorder for WebM. No external encoder, paid API, server or extra package is introduced.
- Support four named canvas presets (landscape 720p/1080p, portrait 720p and square 1080p) and 24/25/30/50/60 FPS.
- Provide three real video modes: waveform/audio visualization, project timeline with track clips/waveforms and playhead, and timestamped lyrics video.
- Lyrics mode requires at least one valid timestamp. It reports an actionable error rather than exporting an empty/untimed lyrics video.
- Exported video includes the rendered mixdown audio. Output is WebM; MP4 is not claimed because no verified browser-native MP4 encoder or licensed bundled encoder is available in this project.
- MIDI Type 1 writes project title and per-clip track names. Type 0 remains a single merged SMF track. Missing note velocity now uses the intended default velocity instead of becoming a zero-valued note-on event.

## Verification scope
- Automated tests cover MIDI metadata/round-trip, Type 0 multi-channel merge, video preset validation, unsupported frame-rate/dimension rejection and lyric active-line timing.
- The browser's actual MediaRecorder/canvas capture and audio/video playback could not be exercised in this environment because Playwright/Puppeteer and a browser runtime are not installed.
