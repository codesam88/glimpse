---
status: in-progress
priority: p1
area: web
---

# Skeleton adoption: library + preset theming (v5 line, not v3)

## 1. Problem / purpose

Owner decision: current hand-rolled styling is not worth keeping; adopt a
component library *and its theming* instead of restyling primitives with our
own tokens. Goal is a coherent out-of-the-box look (light + dark) across app
chrome: menubar/quickbar menus, dialogs, sidebar tabs, buttons, inputs,
cards, banners. Markdown pipeline, CriticMarkup, diagram engines,
transclusion, CodeMirror editing, Tauri shell, and CSP are NOT part of this
change (only chrome gets restyled; CodeMirror gutter var + diagram palettes
need explicit mapping decisions, see §7).

## 2. Verified blockers (spike 2026-12-02, scratch evidence has expired)

Viability spike ran a stock Skeleton app on our exact toolchain
(vite 8.3.8, svelte 5.59.1, @sveltejs/vite-plugin-svelte 7.3.2, Node 24):

- **Target the v5 line, not v3.** `@skeletonlabs/skeleton-svelte@5.0.7` /
  `@skeletonlabs/skeleton@5.0.6` (both Nov 2026, MIT). The "v3" product
  (`skeleton@3.2.2` + `skeleton-svelte@1.5.3`) has NO Menu/DropdownMenu and
  no Dialog (only a snippet-API Modal) — it fails our component inventory.
  v5 has Dialog + Menu in-package (one dependency family).
- **Q1 Vite 8: PASS.** `vite build` unmodified on 8.3.8 (rolldown-vite);
  peers accept us (`@tailwindcss/vite` allows `^5||^6||^7||^8`;
  skeleton-svelte wants `svelte ^5.40.0`). Docs' install snippet wrongly
  imports `@vitejs/plugin-svelte` — must be `@sveltejs/vite-plugin-svelte`.
- **Q2 TypeScript: NOT required.** Build passes with no `typescript`
  devDependency; svelte-check still type-checks via its own transitive
  `typescript` copy. Consequence: no toolchain change, no source rewrite —
  the TS question is closed and independent of this migration.
- **Q3 SvelteKit leakage: none.** Zero `$app/` / `sveltekit` hits in
  package sources or the built bundle (949 files scanned). BUT: export-map
  strictness — deep imports (`…/dist/components/…`) are rejected at build;
  import from the package root only.
- **Q4 Theming + dark toggle: works.** Stock `cerberus` preset via
  `data-theme`, `data-mode="dark"` flips surfaces
  (`oklch(0.99 0 0)` → `oklch(0.18 0 0)`), menu (3 menuitems, Esc closes)
  and dialog open/close by role, zero runtime errors, zero build warnings
  about themes. REQUIRED integration detail: `data-mode` is inert until
  the app declares `@custom-variant dark (&:where([data-mode=dark],
  [data-mode=dark] *))` (position-independent, after the imports).
- **Footprint:** 60 new transitive packages (34× `@zag-js/*` @1.49.0,
  `@floating-ui/*`, `@internationalized/date`), ALL MIT except 2×
  Apache-2.0 (`@internationalized/date`, `@swc/helpers`) — passes a
  permissive-only license gate. Spike `dist/`: 316K total
  (CSS 129K/gzip 13K, JS 188K/gzip 60K). Zero peer-dependency warnings.
- **CSP:** built `index.html` is clean (one external stylesheet, no inline
  `<style>`, no remote URLs, offline-safe). Caveat: zag positioners write
  inline `style` *attributes* at runtime — covered by the existing
  `style-src 'unsafe-inline'`, no policy change needed.
- **Two structural gotchas for implementation:** (a) Portal renders into
  `document.body`, outside `#app` — e2e selectors and any DOM-sanitization
  assumptions must account for it. (b) Tailwind v4 auto content-detection
  scans the Vite project root — stray vendored `.svelte`/`.html` under
  `web/` (fixtures, scratch) silently inflate the bundle; use explicit
  `@source` control, not the default scan.

## 3. Strategy

Phase 0 — pipeline + preset + shell (no behavior change): Tailwind v4 via
`@tailwindcss/vite` (plugin order per docs: tailwind before svelte),
preset theme + `data-mode` dark toggle wired, one screen rendered.
Done when: build green, theme + toggle verified in e2e, old visuals still
live side-by-side behind no flag (chrome-first migration, see below).

Phase 1 — menubar/quickbar Menu → Skeleton menu (hardest hand-rolled code;
Floating-UI collision handling replaces manual rect math; existing e2e
menu/popover checks must pass unchanged).

Phase 2 — dialogs (settings/comment/insert) → Skeleton Dialog
(portal + focus trap + proper Escape; keep dialog copy/behavior identical).
DONE 2026-12-02: comment dialog (add/reply/insert) + settings dialog on
installed `Dialog`/`Portal`/`Dialog.Backdrop/Positioner/Content/Title/
CloseTrigger` (root-only imports; no `Dialog.Root`, Backdrop not Overlay).
Controlled via existing state, closes through existing paths,
`initialFocusEl` pins the textarea; only dead `.settings-modal` label/h3
rules removed (fullscreen viewer keeps `.diagram-modal*`). New e2e:
focus-on-open + Tab-trap laws (mutation-checked).

Phase 3 — sidebar tabs, icon buttons, inputs, comment cards, banners.

Phase 4 — delete dead CSS (`app.css` chrome rules, Menu.svelte,
`themes.js` if presets fully replace it — see §6 decisions) and
confirm no orphaned vars/tokens.

Status 2026-12-02: Phase 0 DONE (commit `0cf974b`, e2e ALL GREEN incl.
new theme/dark-toggle/heading pins). One deviation handled in-phase:
Tailwind preflight flattens UA content typography that app.css never
defined, so a TEMP `#rendered`-scoped UA guard + e2e heading pin hold
the reading view until preset typography lands in Phase 3 (guard says
DELETE in Phase 3). Status 2026-12-02: Phase 1 DONE (menubar menus on Skeleton Menu:
root + Trigger + Positioner + Content + Item + Separator; hand-rolled
rect measurement, window listeners and old popover CSS deleted; Floating-UI
flip/slide/overflowPadding/fitViewport replaces it; `{#if open}` kept so
closed menus contribute no duplicate testids; installed API has no
per-item onSelect (root dispatches via value) and no `avoidCollisions`
flag (flip/slide/overflowPadding used instead); new ArrowDown e2e pin,
all prior menu/viewport/hit-test/Escape checks green).
Phase 2 next: dialogs. Status 2026-12-02: Phase 3 DONE (sidebar Tabs
with manual activation + native tab roles, preset classes for icon
buttons/comment cards/inputs/banners/mode-badge; testIds + class hooks
kept; old-theme vars untouched for Phase 4; new ArrowRight/Enter tab
pin mutation-checked; full suite green). Phase 4 next: deletion. Status 2026-12-02: Phase 4a DONE (dead-CSS
sweep with two-source proof per rule; TEMP guard resolved as permanent
scoped rules — installed Skeleton has no prose preset, only class
utilities; heading pin + mutation check hold it). Phase 4b DONE 2026-12-02:
`themes.js` deleted; View menu carries the three presets + an explicit Dark
mode item (`data-theme`/`data-mode`, persisted as `theme`/`dark`); every
`html.dark` reader (app.css CodeMirror + critic rules, App note shadow,
PlantUML) migrated to `data-mode`/paired preset tokens; mermaid
`themeVariables` derived per render from live `--color-surface-*`/
`--color-primary-*`/`--color-warning-*` tokens (oklch→hex, light+dark,
mutation-checked e2e legibility pin); all `--app-*`/`--md-*`/`--code-*`/
`--table-*`/`--link-color` vars removed with their consumers rewritten to
preset tokens. Remaining: nothing but docs prose (README/CHANGELOG still
describe the five old themes).

Rejected alternatives: shadcn-svelte vendored subset (theming would still
be ours — contradicts the purpose); Skeleton v3 line (no Menu/Dialog);
SMUI (9.2MB/43 deps, solo maintainer, Sass vs CSS vars); Flowbite
(Tailwind + SvelteKit-dashboard surface, wrong shape); bits-ui-only
(kept as fallback if v5 migration stalls — it solves behavior without a
look, which is no longer the goal).

## 4. Steps (scope + done-criteria)

- P0: pipeline + preset + dark toggle on a shell screen. Done: build
  green, e2e asserts theme attr + toggle flips surface, zero new lint/type
  errors, versions recorded in the pinning doc.
- P1: menu migration. Done: all existing menu e2e checks green
  (visibility, viewport clamping, Escape/outside-click, single-open).
- P2: dialogs. Done: dialog e2e (open/save/cancel/reply/focus) green.
- P3: remaining chrome. Done: full e2e ALL GREEN, no visual leftovers.
- P4: deletion + dead-code sweep. Done: `git grep` for old tokens/classes
  returns nothing; bundle size recorded before/after.
- Left out (explicit): custom theme design beyond preset choice + minimal
  token mapping; `.mmd`/diagram palettes; CodeMirror theme (except the
  gutter var — decided in §7); packaging/AppImage; TS rewrite.

## 5. Out of scope

- TS source rewrite (answered by spike: not required; separate track).
- Any change to markdown pipeline, review semantics, transclusion,
  diagram engines, Tauri shell, CSP.
- Visual QA beyond preset + mapping (no bespoke design work in this plan).

## 6. Decisions (recorded 2026-12-02 — ready to execute)

1. Preset set: ship three — `cerberus` (default; neutral Geist-like tool
   aesthetic, proven in spike), `rosepine` (warm popular alternative),
   `terminus` (dark-first distinctive option). Each adapts to light/dark
   via `data-mode`; the existing mode toggle is kept. Swapping a preset is
   a one-line import change if any of these disappoint.
2. Old themes: DELETED. `themes.js` and the app.css chrome rules go away
   in Phase 4; no fallback, no compat layer.
3. CodeMirror gutter: remap, don't leave. Today's coupling is two
   `html.dark`-scoped gutter rules over otherwise-default CodeMirror
   (`extensions` is empty). Migration: (a) move the dark selector to
   `data-mode="dark"` (the `html.dark` hook dies with the old themes —
   silent fallback to defaults if missed), (b) add a tiny
   `EditorView.theme()` extension reading the active preset's CSS vars for
   gutter/caret/selection, so the editor follows any preset automatically.
4. Diagrams: derive, don't duplicate. Only mermaid has per-theme palettes
   today (`themeVariables` ×5); plantuml/graphviz/wavedrom/nomnoml already
   run engine defaults. Migration: build mermaid `themeVariables` at
   runtime from the active preset via `getComputedStyle` — one function,
   correct for every preset including future customs. Other engines stay
   on defaults (status quo, no regression).
5. Surfaces + order: menubar/quickbar menu → dialogs → sidebar/tabs,
   inputs, comment cards, banners → Phase 4 dead-code deletion.
   One-way per surface; old and new styling never coexist.

## 7. Post-migration desktop fixes (2026-12-02)

Four reported desktop issues, all reproduced or explained in the Chromium/
Firefox proxy before changing code. WebKitGTK is unavailable on the dev box,
so the user's desktop remains the final verification.

1. **Diagrams showed source, then only placeholders.** `renderDiagrams`
   `return`ed from the whole function when a placeholder's type was disabled,
   so a persisted disabled type (likely Mermaid, from the multi-select
   confusion) left every later placeholder untouched. Fix: `continue`.
   e2e now disables PlantUML and asserts every other type still renders,
   then re-enables and asserts PlantUML comes back.
2. **Menus looked multi-select.** `checked` added `active preset-tonal-primary`,
   a filled row. Selection is now checkmark-only, with the check span always
   present so labels align. Presets were already single-choice; the filled
   rows made the mutual exclusion unreadable. e2e asserts exactly one preset
   is checked and no checked row carries the filled class.
3. **Debug fixtures unreachable.** The old `<details>` debug menu was dropped
   during the menu migration. File menu now carries a `Debug` heading with
   `Load fixture` / `Load review fixture` actions (`debug.loadFixture`,
   `debug.loadReviewFixture`), gated by the existing debug flag
   (`--debug`, `?debug=1`, or `localStorage.debug`); the Tauri
   `get_debug_flag` command is consulted again at startup. The obsolete
   keyboard-only `debug.toggle`/`debug.forceToggle` actions are removed, and
   e2e pins both the hidden state and the flagged state.
4. **Settings updates were not reactive.** Diagram/comment toggles mutated
   `settings` in place; Svelte 5 does not see nested mutation, so checked
   states could lag. A `patchSettings()` helper now reassigns the touched
   level, and `toggleDiagramType()` is the single path for the five toggles.

Done: web unit 102 pass, lint, svelte-check 0 errors, types, build; preview +
e2e ALL GREEN locally, including the four new pins above.

## 8. Diagram follow-up: transclusion + test harness (2026-12-02)

Red/green cycle for the remaining "diagrams not showing" report:

- **Bug found by test:** `loadText` ran `renderDiagrams` before
  `fillIncludes` injected included markdown/`.mmd`, so diagram placeholders
  introduced by transclusion never rendered. A fixture pair
  (`include-diagrams.md` + `diagram-child.md` + `flow.mmd`) failed with
  `svgs: 0, unrendered: 2`; after adding a second render pass it reports
  `svgs: 2, unrendered: 0`.
- **Harness:** `e2e/harness.mjs` now owns preview start, readiness, test
  execution, process-group teardown and a post-run port sweep.
  `npm --prefix e2e test` is the single entry point locally and in CI; the
  old ad-hoc `vite preview` invocations (15 strays found) are gone.
  `harness.test.mjs` pins free-port selection and straggler cleanup.
- **Cross-engine:** `verify.js` honours `E2E_BROWSER`; CI runs Chromium and
  WebKit so Tauri's engine family is exercised in the browser suite.
- **Matrix pins:** all enabled placeholders render with nonzero SVG size;
  Mermaid/PlantUML disable-enable cycles keep other types rendered; a
  persisted disabled type shows source while the rest render at startup.

Open: if the desktop report is not the transclusion path, the WebKit run
and a desktop console/screenshot are the next discriminators.
