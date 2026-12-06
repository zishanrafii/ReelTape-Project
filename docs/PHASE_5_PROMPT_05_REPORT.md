# Phase 5 Prompt 05 — Real Hosted AI Provider Integration

## Implemented
- Added a Node built-in HTTP proxy so provider secrets remain server-side.
- Integrated ElevenLabs `POST /v1/music/stem-separation` with `six_stems_v1` for real hosted six-stem separation.
- Added browser ZIP parsing and audio decoding so returned stem audio becomes separate ReelTape tracks.
- Integrated ElevenLabs `POST /v1/audio-isolation` for voice/speech noise isolation. This is not advertised as full-song vocal-vs-instrument separation.
- Added `/api/ai/status` provider configuration status.
- Added `.env.example`; `.env` is ignored by Git.
- Added Vite `/api` proxy and `npm run ai-proxy` script.
- Existing local DSP and transcription tools remain unchanged. Unintegrated model-dependent tools remain explicitly unavailable rather than faked.

## Setup
1. Create an ElevenLabs account: https://elevenlabs.io/
2. Create an API key in the ElevenLabs dashboard: https://elevenlabs.io/app/settings/api-keys
3. Copy `.env.example` to `.env` and set `ELEVENLABS_API_KEY=...`.
4. Terminal 1: `npm run ai-proxy`
5. Terminal 2: `npm run dev`
6. Open AI Studio. The stem and voice-noise tools show `API Connected` only when the server sees the key.

Do not put the key in `VITE_*` variables, frontend code, project files, or public Git repositories. Never send the secret through chat. Use a private server environment variable in production.

## Hosting
This project previously builds as a static PWA. Hosted AI calls require the Node proxy to be deployed as a private backend on the same origin (or behind a configured reverse proxy). Static-only hosting such as GitHub Pages cannot securely run this API proxy by itself.

## Honest limits
- The live provider could not be called in this environment because no user-owned API key was available. Integration is verified with mocked upstream responses, not live model inference.
- ElevenLabs usage may consume account credits and can have high latency for long tracks. Check the provider dashboard and plan before processing large files.
- Provider stem outputs depend on the service's supported stem variation and returned archive contents. Only returned audio files are added; no missing stem is synthesized.
- Voice isolation is speech/vocal noise isolation, not a promise of separating a lead singer from a full instrumental mix.
