# Phase 5 Prompt 06 — Technical Audit

## Audio processing

1. Pitch estimation is monophonic normalized autocorrelation over overlapping windows.
2. Notes are snapped to the selected scale and grouped into stable note regions.
3. Each region is shifted using an STFT phase-vocoder time stretch followed by resampling, then blended with 25 ms edge fades. The output sample count and sample rate remain unchanged.
4. This is a practical DSP pitch-correction implementation; artifacts may occur on breathy, noisy, polyphonic, or rapidly changing vocals. Always audition before committing.
5. The doubler uses modulated short delay taps and does not claim to synthesize a human take.
6. Harmony uses fixed-interval pitch shifting; it does not infer context-aware harmony or generate a new singer timbre.

## Model-dependent features

Neural dereverberation and learned vocal restoration are not marked ready because no validated weights/runtime are included. A model should only be enabled after licensing, input sample-rate/channel contract, memory footprint, inference latency, and output quality have been tested.

## Security

The deliverable intentionally contains no `.env` file and no API secret. `.env.example` has blank credentials. Do not commit `.env` or distribute API keys in ZIP archives.

## QA boundaries

Automated tests cover pitch correction against a known synthetic tone, duration preservation, fixed-interval pitch shifting, stereo doubling, harmony layer output, registry exposure, and validation errors. Automated tests do not establish production build success, real-world vocal quality, or browser/device compatibility.

## Executed checks

- Full automated suite: 305 passed, 0 failed.
- Syntax checks: 178 JavaScript/MJS files, 0 failures.
- Compared all 15 CSS files with the Prompt 05 configured ZIP: no differences.
- Production build command attempted; Vite executable is unavailable in this environment, so build status remains unverified.
