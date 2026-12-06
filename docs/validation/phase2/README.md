# Phase 2 browser validation scripts (reference — not part of `npm test`)

Python-Playwright scripts that drove real Chromium 141 against the Hub. They ran through
`devserver.mjs`, a tiny static server standing in for `vite dev` (Vite could not be installed in
the authoring sandbox: npm registry returned 403). Paths inside are for that sandbox
(`/home/claude/...`); change `REPO` in `lib.py` to reuse them. `smoke2.py` also needs the
pre-Phase-0.5 source tree (git `3577f1e`) to create a genuine DB v2 profile for the migration check.

- smoke1: launch / empty state · create · templates · reload · rename (incl. hostile + open-project) · delete (incl. open-project)
- smoke2: Hub export · import (library entry, same-id → copy) · corrupt file · corrupt stored project · missing audio asset · DB v2→v3 migration
- smoke3: themes · keyboard/menus/dialogs · search/favourites/duplicate/history · reduced motion · responsive + touch targets (1440/1024/820/390 × dark/light)
- smoke4: performance (100 / 300 projects) · regression (mic gating, record, playback, MIDI/drum/sampler, generated audio, WAV/MP3/.rtzip export) · design-system gallery
