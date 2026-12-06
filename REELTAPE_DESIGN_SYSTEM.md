# REELTAPE_DESIGN_SYSTEM.md — Reeltape Design System 2.0 (Phase 1)

Vanilla CSS + small vanilla JS primitives. **Components read tokens; tokens hold values.** Live gallery of everything below: run `npm run dev` and open `/design-system.html` (dev-only, not in the production build).

## 1. File layout (load order)
| File | Role |
|---|---|
| `src/css/variables.css` | **Theme palettes** (dark, light, plugin-derived). The legacy palette (`--bg … --line`) is the public contract that theme plugins override; extra exact values (`--accent-text`, `--border-strong`, `--rec`, content colours…) live next to it. |
| `src/css/tokens.css` | Theme-independent scales + **semantic roles** (`--surface-*`, `--text-*`, `--accent*`, typography, spacing, radius, elevation, motion, z-index, controls, breakpoints). |
| `src/css/base.css` | Reset, type-role classes, **focus system**, `.sr-only`, skip link, reduced-motion and forced-colors rules. |
| `src/css/layout.css` | App shell: header, **tabs**, views, grids, **transport**. |
| `src/css/primitives.css` | Reusable primitives: panel, buttons, inputs, slider, switch/segmented, kbd, toast, alert, states, tooltip, popover, dialog/drawer, command rows, track visual language, touch sizing. |
| `src/css/components.css` | Feature areas (VU, timeline, mixer, MIDI, lyrics, AI…) — tokens only. |
| `responsive.css`, `mobile.css` | Base breakpoints, floating panels and orientation behavior. |
| `phase6-mobile-polish.css` | Final responsive shell, tablet/phone navigation, safe-area transport, contained work surfaces, touch and accessibility refinements (loaded last). |
| `src/ui/ds/*.js` | Behaviour: `tooltip`, `toast`, `tabs`, `dialog`, `state`, `themeColors`. |

**Rule:** no raw colours, px font sizes or magic z-indexes in `base/layout/primitives/components/responsive/mobile`. Enforced by `tests/designTokens.test.js`.

## 2. Colour
Never use a hex in a component. Use a role:
| Role | Tokens |
|---|---|
| Surfaces | `--surface-app` (page) · `--surface-workspace` · `--surface-panel` · `--surface-elevated` (transport, popovers) · `--surface-control` (buttons/inputs) · `--surface-hover` · `--surface-active` · `--surface-selected` · `--surface-inset` (canvases) |
| Borders | `--border` (subtle) · `--border-control` (3:1 control boundary) |
| Text | `--text` · `--text-secondary` · `--text-muted` · `--text-disabled` · `--accent-text` (amber *as text*) · `--on-danger` · `--accent-fg` (label on accent) |
| Accent | `--accent` (brand amber) · `--accent-hover` · `--accent-pressed` · `--accent-subtle` · `--accent-dim` |
| Status | `--success` `--warning` `--danger` `--info` (+ `--*-text` variants for text) |
| Focus | `--focus-ring-color` · `--focus-ring-width` · `--focus-ring-offset` |
| Musical | `--rec` (recording) · `--monitor` (input monitoring) · `--color-audio` · `--color-midi` · `--color-drum` · `--color-automation` · `--track-1…8` (track palette) · `--playhead` · `--waveform-*` · `--meter-*` · `--note-selected` |
Both themes are tuned separately (light is **not** inverted dark): e.g. light `--accent-text` is a darker amber because the brand amber is only ~3.4:1 on white. Every text/UI pair is verified ≥ 4.5:1 (text) or ≥ 3:1 (UI/graphics) in both themes by a test.

## 3. Typography
Families: `--font-display` (Space Grotesk), `--font-body` (Inter), `--font-mono` (JetBrains Mono, for audio values). Roles (size / line-height / weight / tracking tokens + utility classes):
`display 28 · title 20 · section 16 · panel 13 · body 13 · compact 12 · caption 11 · meta 10 (mono, uppercase) · button 13 · tab 12 (mono) · value 13 (mono, tabular) · timecode 28`. Use `.t-title`, `.t-panel`, `.t-caption`, `.t-value`… or the `--text-<role>-size|lh|weight|ls` tokens. Smallest text is 10 px (was 8–9).

## 4. Spacing · radius · elevation · layers
- Spacing: `--space-2 4 6 8 12 16 20 24 32 40 48 64`; semantic: `--gutter`, `--panel-pad`, `--stack-gap`.
- Radius: `--radius-sm 4` (chips, steps) · `--radius-md 6` (buttons, inputs, clips) · `--radius-lg 8` (panels, dialogs) · `--radius-pill`. DAW-style: small radii, no pill cards.
- Elevation: `--shadow-subtle` (1px border) · `-low` · `-medium` · `-high` · `-modal`. Panels use *low*; transport *medium*; toasts/popovers *high*; dialogs *modal*. Shadows are theme-aware (lighter on light).
- Z-index: `--z-sticky 10 · -transport 40 · -dropdown 100 · -tooltip 300 · -floating 400 · -modal 450 · -overlay 500 · -toast 600`.

## 5. Motion
`--motion-instant 60ms · fast 120 · normal 200 · slow 320`, easings `--ease-standard/-enter/-exit`, composed transitions `--transition-hover/-press/-select/-panel`. Motion communicates **state** (hover, press, view change, toast in/out, recording pulse) — nothing decorative loops except the recording pulse. `@media (prefers-reduced-motion: reduce)` collapses all motion tokens to ~0 **and** forces animation/transition duration to ~0 globally; the recording state remains visible without motion (REC text label).

## 6. Components
**Buttons** `button` (secondary) · `.primary` · `.ghost` · `.danger` · `.success` · `.icon-btn` / `.icon-btn.record` · `.square-icon` · sizes `.sm .lg` · state `.on` / `[aria-pressed=true]` · loading `[aria-busy=true]` (spinner; `setButtonLoading(btn, bool)`) · disabled variants always read as disabled.
**Inputs** `text number search email url select textarea` with default / hover / **focus** / filled / **error** (`aria-invalid` or `.field-error`, with ⚠ text, never colour-only) / disabled; `.field` + `label` + `.field-hint` / `.field-error-text`.
**Controls** slider (`input[type=range]`, `.slider-row`), checkbox/radio (accent-coloured), `.switch` (real checkbox inside), `.segmented` (`aria-pressed`), `kbd` / `.shortcut`.
**Containers** `.panel` (+`.flat`), `.toolbar`, `.popover` + `.menu-item`, `dialog.dialog` (+`.drawer`), `.tabs`.
**Feedback** `showToast(msg, {type})` (`info|success|warning|error`, queue of 3, `role=status|alert`, dedupes, `textContent` only; app's `toast(msg, type)` now routes here) · `.alert` inline · `emptyState / loadingState / errorState / successState` builders (error = what happened + what to do; loading shows real progress only when given, otherwise a labelled indeterminate bar) · `confirmDialog()` (native `<dialog>`; focus trap, Esc, restore; destructive defaults focus to Cancel).
**Menu** `openMenu(anchorButton, items)` (`ui/ds/menu.js`): `role=menu`, ↑/↓/Home/End (skips disabled), Esc → focus back to the anchor, Tab/outside-click closes, follows the anchor on scroll/resize, one open at a time; items can be `danger`. Selecting an item restores focus to the anchor *before* the action runs, so a dialog it opens returns focus there.
**Prompt dialog** `promptDialog({title,label,value,validate})` → validated string or `null`; inline `aria-invalid` + described error, Enter submits, Esc cancels.
**Home / project cards** (`home.css`, `ui/projectHub.js`): `.hero-card`, `.template-card`, `.project-card` (one primary `.project-open` button + one `⋯` menu button), `.project-visual` (single-path SVG, `--track-N` colour, flat when empty).
**Tooltip** one shared element via delegation: `data-tooltip="Label"` + optional `data-shortcut="Mod+Z"` (platform glyphs). Shown on hover (350 ms) and **keyboard focus**, hidden on Esc/scroll/press, never on touch; sets `aria-describedby`. Icon-only controls must also have `aria-label`.
**Tabs** `initTabs(nav, {panelFor})` adds `tablist/tab/tabpanel`, `aria-selected`, `aria-controls`, roving `tabindex`, ←/→/Home/End; app.js still owns switching.
**Command palette primitives** `.command-group-label`, `.command-row` (`aria-selected`), `.command-hint`, `kbd` — visual only; the palette itself is a later phase.
**Undo/redo** presented as `.ghost.square-icon` buttons with `aria-label`, disabled state, and `data-shortcut` hints (`Mod+Z`, `Mod+Shift+Z`) — behaviour unchanged.

## 7. Track & audio visual language
Classes `.track-audio|midi|drum|automation` set `--track-accent` + a 3 px left rule; states `.is-selected` (fill + ring), `.is-muted` (dim + "(muted)"), `.is-solo` ("(solo)"), `.is-armed` (● + red ring), `.is-monitoring` (◉). **State is never colour-only** (text/glyph/outline accompany colour). Canvas drawing (`waveform.js`, `pianoRoll.js`) reads tokens through `getThemeColors()` (resolved via a probe element, cached, invalidated on `reeltape:themechange`), so waveforms, grid lines, notes, playhead follow the theme including plugin themes. Meters use `--meter-low/mid/hot`. Transport: recording shows `● REC` text + ring + pulse.

## 8. Accessibility rules
Native semantics first (`<button>`, `<select>`, `<dialog>`, `<main>`, labelled fields). Every interactive element has a visible `:focus-visible` ring (2 px, ≥3:1, offset or inset in clipped rows); mouse clicks don't show it. Skip link + `<main id="main">`. Icon-only buttons: `aria-label` (+ optional tooltip). Tooltips never replace names. Global shortcuts yield to typing fields **and** to Space/Enter on focused controls. Reduced motion and forced-colors supported. Touch (`pointer: coarse`): ≥ 44 px targets, larger slider thumbs. Status is conveyed by text/icon + colour.

## 9. Themes
`data-theme` on `<html>`: `dark` (default), `light`, plus plugin themes. Saved choice → else OS preference. Switching updates all tokens, `meta[theme-color]`, and repaints canvases (`reeltape:themechange`). **Plugin themes** only supply the legacy palette; `variables.css` derives every additional token from it with `color-mix()` so they get coherent results. To add a built-in theme: define `[data-theme="x"]` in `variables.css` with the legacy palette + the extra exact values, then add its pairs to the contrast test.

## 10. Responsive foundation
Base breakpoints remain **mobile ≤ 480 px**, **compact/tablet ≤ 900 px**, and **desktop > 900 px**. The desktop workspace switches to its left-rail layout at 1200 px; Phase 6 adds a single-column tablet/phone shell below 1200 px, a compact phone layout at 640 px, and a narrow-phone refinement at 360 px. The content width is capped by `--content-max` (1600 px). `pointer: coarse` handles touch sizing independently of viewport width. Timeline, mixer, piano-roll and drum-grid surfaces scroll inside their own work areas; the mobile transport accounts for safe-area insets.

## 11. Usage examples
```html
<button class="primary">Export</button>          <button class="ghost square-icon" aria-label="Undo" data-tooltip="Undo" data-shortcut="Mod+Z">↺</button>
<div class="field field-error"><label for="sr">Sample rate</label><input id="sr" aria-invalid="true" aria-describedby="sr-e"><span id="sr-e" class="field-error-text">Choose 44100 or 48000 Hz.</span></div>
<div class="demo-track track-midi is-selected"><span class="track-name">Piano</span></div>
```
```js
showToast('Project saved', { type: 'success' });
const ok = await confirmDialog({ title: `Delete "${name}"?`, message: 'This cannot be undone.', confirmLabel: 'Delete', destructive: true });
container.append(errorState({ title: "Export couldn't complete", text: 'Your project is safe. Try again.', actions: [{ label: 'Try again', primary: true, onClick: retry }] }));
```

## 12. Contributing rules
Add a token before adding a literal. New component → primitives.css (generic) or components.css (feature), using tokens only; run `npm test` (token guardrails will fail on raw hex / px font sizes / undefined variables / `outline: none`). User-controlled text: `textContent`, or `escapeHtml()` when HTML is unavoidable.

## 7. Futuristic Neon UI layer (ReelTape 2.1.0)
The app now loads `src/css/neon-redesign.css` after the existing responsive/mobile styles. This is a presentation-only override layer: it styles the established app shell, tabs, panels, Project Hub cards, timeline, mixer strips, MIDI surfaces and transport without replacing feature modules or DOM hooks.

### Built-in palettes
- **Dark / Neon:** deep navy surfaces with cyan as the primary accent, violet as the secondary accent, and the existing musical track colour roles retained as distinct readable hues.
- **Light / Neon:** cool neutral surfaces with a darker cyan primary accent and violet secondary accent. It remains separately tuned rather than being an inverted dark palette.
- The legacy `--bg … --line` palette contract remains available to theme plugins. Plugin themes derive `--accent-secondary` from their legacy `--teal` value when they do not supply a secondary accent.

### New semantic tokens
`--accent-secondary`, `--surface-glass`, `--accent-gradient`, `--glow-accent`, `--glow-accent-strong`, and `--border-accent` provide the neon treatment without embedding raw colours in component stylesheets. The neon layer respects `prefers-reduced-motion`, safe-area insets and the existing coarse-pointer touch target rules.

### Responsive presentation
The application shell expands to the available desktop width (capped at the 1600px content token). The top navigation remains horizontally scrollable and becomes a translucent sticky workspace bar. On narrow screens the header and transport compact, MIDI canvases scroll within their own workspace, and drum steps receive touch-sized hit areas inside a horizontally scrollable grid.

### Preservation rule
The neon stylesheet must not change audio processing, project state, persistence, storage formats, asset identity checks, routing, MIDI event handling, or plugin execution. The original IDs and event hooks remain authoritative. Any future layout restructuring must continue to use this separation.

## 13. Phase 2 desktop workspace frame
At desktop widths (≥1200 px), `desktop-workspace.css` changes the app shell to a two-column studio frame: the brand header spans the full width, the existing 11-tab navigation becomes a sticky left rail, and the active workspace occupies the main content column. Home uses a wider continue-creating feature, four-column template row and denser project grid. Below 1200 px the Phase 1 horizontal navigation remains in place. This is a layout-only change: tab IDs, view IDs, handlers, storage and audio modules are not replaced.

## 14. Phase 4 Mixer & Effects presentation
`mixer-effects-studio.css` is the final presentation layer after the Phase 1–3 styles. It styles the existing channel strips, stereo meters, buses, master strip, insert FX cards and processing controls. Mixer/effect DOM IDs and app.js event handlers remain authoritative. This layer must not introduce audio graph changes, mutate effect parameters independently, or change project serialization. Compact screens collapse the Effects workspace to one column and keep mixer strips horizontally scrollable; reduced-motion is respected.


## 15. Phase 6 final mobile, touch and accessibility polish
`phase6-mobile-polish.css` loads after the Phase 1–5 presentation layers. Below 1200 px it restores a single-column application shell and a horizontally scrollable sticky tab rail; tablet widths retain two-column control grids where useful, while phones use a denser single-column layout. The transport remains fixed above the device safe area. Mixer strips, timeline, piano roll and drum steps scroll within their own workspaces rather than widening the page. Coarse-pointer controls use the shared 44 px touch target token. Reduced-motion and forced-colors modes receive explicit fallbacks. This phase changes CSS presentation and release metadata only; all original navigation/view IDs, transport hooks and feature handlers remain authoritative.
