# REELTAPE_DESIGN_SYSTEM_AUDIT.md
Phase 1 pre-implementation audit of the **actual repository** at the start of Phase 1 (git state after Phase 0.6). Everything below was measured or read from the code, not assumed.

## 1. Inventory
- Stack: vanilla JS + 5 CSS files (`variables.css` 36 lines, `layout.css` ~100, `components.css` ~330, `responsive.css` ~30, `mobile.css` ~120) + one 619-line `index.html` with 10 inline views. No framework, no icon library (emoji + Unicode glyphs as icons).
- Theme: `ui/theme.js` toggles `data-theme="dark|light"` on `<html>`, persisted in `localStorage('reeltape-theme')`; theme **plugins** add ids to the cycle and override the legacy palette variables (`--bg --panel --panel-raised --panel-2 --cream --cream-dim --amber --amber-dim --red --teal --green --line`). That palette is a public contract and had to keep working.

## 2. Existing design tokens (before)
Colours: 12 palette variables for dark, 12 for light (`--red`, `--teal`, `--green` were **identical in both themes**; `--amber-dim` was reused as a hover border, a gradient stop and a text colour). Radii: `--radius: 10px`, `--radius-sm: 6px`. Shadow: one `--shadow-panel`. Transitions: two (`--transition-fast/med`). Fonts: three families. **Nothing else** — no type scale, no spacing scale, no semantic roles, no z-index scale, no motion tokens, no track/state colours.

## 3. Findings (measured)
| # | Finding | Evidence |
|---|---|---|
| D1 | **Undefined CSS variable** `--fg` used for select text in mixer strips and FX cards (renders as inherited/black on dark) | `grep var(--fg)` → 2 uses, no definition |
| D2 | **No focus styles anywhere.** 0 `:focus` / `:focus-visible` rules; range inputs set `outline: none`; tab buttons had no keyboard state | all CSS |
| D3 | **No reduced-motion support** (0 `prefers-reduced-motion`), while pulse/fade/toast animations ran unconditionally | all CSS |
| D4 | **Hard-coded colours in CSS**: `#0F0D0A`/`#EFEAD9` (canvas/inset surfaces, duplicated per theme), `#fff`, `#1A1409`, `#14120F`, `#06201d`, `#080705`, `#111`, `#000`, `#3fa66a`, `#e8c93d`, 15+ `rgba()` values | grep |
| D5 | **Hard-coded colours in JS canvases**: waveform `#0F0D0A/#E8A33D/#3E7C7C`; piano roll `rgba(255,255,255,…)` grid, `#ffd166` selection, `#ff5555` playhead, `#6FA8DC` notes — **white grid lines on the light theme's pale canvas** (near invisible) | `waveform.js`, `pianoRoll.js` |
| D6 | **Type scale is ad-hoc**: 13 distinct raw px font sizes (8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 26, 28) — 8–9 px text in mixer strips/clips | grep |
| D7 | **Radii**: 2, 3, 4, 6, 8, 10, 12, 14 px and 50%/999px used inconsistently; panels 10px vs transport 14px vs dialogs 8px | grep |
| D8 | **Spacing**: padding/margin/gap values 3, 5, 7, 9, 10, 14, 18 px mixed with the 4/8 grid; no tokens | grep |
| D9 | **Buttons**: one global style; hierarchy via `.primary`, `.on`, `.danger`, `.ghost`; no size scale, no loading state; hover only changes border to the *dim* amber (invisible on light); `.on` text hard-coded `#1A1409`; `button.icon-btn` 40px (touch override 46px) | CSS |
| D10 | **Inputs**: text/number/select styled; **no `textarea`, search, checkbox, radio, switch, error or disabled styling**; native checkbox/radio unstyled | CSS |
| D11 | **Tabs** (10): plain `<button>`s, **no `role=tablist/tab/tabpanel`, no `aria-selected`, no roving tabindex, no arrow keys**; active state = amber text + underline only | `index.html`, `app.js` |
| D12 | **Feedback**: one global single-element `.toast` (replaced, not queued; no live region; no variants; same style for errors and successes); 17 native `alert/confirm/prompt` (out of scope until later phase) | `app.js` |
| D13 | **Accessibility**: 0 `aria-*` attributes in `index.html`; 17 icon-only/emoji buttons rely on `title` alone; no skip link, no `<main>` landmark; recording state conveyed by colour/pulse of a dot only | `index.html` |
| D14 | **Space shortcut hijack**: the global `Space = play` handler fired even when a *button/tab was focused*, so keyboard users could not activate controls with Space | `ui/shortcuts.js` |
| D15 | **Transport**: fixed bar, `z-index: 40`, magic z-index values elsewhere (60, 400, 500, 2, 3, 5); transport icon buttons had no accessible names beyond `title` | CSS/HTML |
| D16 | **Inline styles**: 78 `style="…"` attributes in `index.html` (layout one-offs, `display:none` toggles) | grep |
| D17 | **Theme plugin contract is dark-biased**: a plugin theme only provides the legacy palette, so any new token would silently fall back to dark-theme values | `themePluginAdapter.js` |
| D18 | `meta[name=theme-color]` fixed to dark `#14120F` regardless of theme | `index.html` |
| D19 | Light theme: `--amber #C97F1F` is **below 4.5:1 as text** on panels (≈3.4:1) but was used as text everywhere; `--cream-dim` fine | computed |
| D20 | Responsive: 3 breakpoints implied (640 / 900 / 480) but undocumented; touch sizing duplicated between `responsive.css` and `mobile.css` | CSS |

## 4. Desktop vs mobile differences (existing)
Mobile gets: horizontally scrolling tabs, floating mixer/piano panels (`mobile.css`), swipe-between-tabs, 46px icon buttons on coarse pointers, 20px slider thumbs. The *layout* is the desktop one shrunk (known: MIDI tab overflows 91 px at 820 px width; drum cells blocked at 390 px). **Out of scope for Phase 1** (Phase 10); recorded, not fixed.

## 5. Existing component patterns worth keeping
`.panel`, `.row/.stack/.grid-*`, `.slider-row`, `.badge`, `.take-item`, `.channel-strip`, `.timeline-*`, `.clip`, `.fx-card`, floating panels. These keep their class names; only their values moved to tokens.

## 6. Baseline recorded before changes
Tests 43/43 · production build NOT RUN (npm 403) · screenshots of all 10 tabs × dark/light × desktop(1280×860)/mobile(390×844) captured · 0 page errors in all 40 captures · overflow at 820 px MIDI = 91 px, 390 px drum tap blocked (both pre-existing).
