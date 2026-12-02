# Brief: Svelte 5 component library for an offline Tauri desktop app

Researched: 2026-12-02 | Versions: bits-ui 2.22.0, @skeletonlabs/skeleton-svelte 5.0.4 / @skeletonlabs/skeleton 5.0.6, shadcn-svelte 1.8.2, flowbite-svelte 1.33.1, svelte-material-ui 9.0.6, Tailwind CSS v4, Svelte 5.57 peer range | Overall confidence: high on versions/licenses/APIs (npm registry + official docs read in full); medium on churn forecasts (single primary sources, marked where load-bearing)

## 1. Baseline

A Svelte 5 UI can be built from three kinds of pieces, and they compose:

- **Headless primitives** (behavior without styling: focus trap, keyboard nav, ARIA wiring, portals, floating positioning). Example: `bits-ui` — compound components (`Root`/`Trigger`/`Portal`/`Content`/`Item` …), unstyled except where function demands it, styled via plain `class` props.
- **Vendored styled components** (copy-paste source you own and restyle). Example: `shadcn-svelte` — a CLI copies component files into the project; behavior comes from the headless layer underneath, styling is ordinary classes you can rewrite.
- **Full design systems** (tokens + styled components + theming, adopted wholesale). Example: `Skeleton` — preset themes, Tailwind-based utilities, framework component packages.

All serious options are MIT-licensed, Svelte-5-native (runes, snippets, `onclick`), and install from npm so they bundle offline like any other dependency. None requires runtime network access. The decision is therefore not "which is allowed" but how much change each one drags in: a styling engine (Tailwind), a language toolchain (TypeScript sources), a theme remap, or nothing at all.

## 2. What research adds

- **Skeleton's overlay components are explicitly transitional — do not adopt Skeleton for menus, dialogs, or popovers.** Its own v3 migration guide states the Zag.js-powered popover/modal/toast set is a bridge solution that "will be replaced with a dedicated guide" around Floating UI Svelte later, supported through v3.x but already deprecated in direction. Adopting Skeleton today buys API churn exactly in overlay components — the hardest custom UI code in any desktop app. Its component packages also moved to major version 5 (`@skeletonlabs/skeleton-svelte@5.0.4`, Nov 2026) with ~20 `@zag-js/*` runtime deps plus a hard Tailwind v4 peer. None of this disqualifies the system, but it makes Skeleton a *redesign-scale* choice, not a consistency fix. (Primary source: Skeleton v3 migration guide; single source for the churn forecast — treat as `lead`.)
- **Bits UI v2 already contains the positioning engine hand-rolled popovers lack.** `DropdownMenu.Content` / `Popover.Content` / `Dialog` / `Tooltip` expose `side`, `sideOffset`, `align`, `avoidCollisions` (default true), `collisionBoundary`, `sticky`, `hideWhenDetached`, `strategy: fixed|absolute`, and `Portal` — implemented on Floating UI (`flip`/`shift` middleware, `autoUpdate` on scroll/resize/content change). This is the complete replacement for manual `getBoundingClientRect` + viewport-clamp + flip code, including the close-on-scroll case (`hideWhenDetached`). Verified in the current API reference, not a blog claim.
- **shadcn-svelte is two migrations disguised as one.** Current releases are runes-native on `bits-ui ^1` and expect Tailwind v4; components ship as TypeScript styled with Tailwind classes. Adopting even a subset means (a) adopting Tailwind's build pipeline and authoring model, (b) TypeScript component sources in the tree (the `typescript` flag in `components.json` suggests JS output is possible — verify before committing), and (c) restyling each copied component from Tailwind classes to the project's own tokens, component by component. The payoff is real (readable, owned starting points for complex pieces like command palettes or data tables), but for menus/dialogs/tooltips/tabs it is strictly more work than styling headless primitives directly.
- **Tailwind v4 is CSP-neutral when compiled, toxic via CDN.** The Vite plugin emits a static stylesheet at build time — no runtime injection, no new CSP burden beyond an already-typical `style-src`. Only the browser/Play-CDN build injects styles at runtime and forces `unsafe-inline`. Rule: Tailwind is a build tool or it doesn't ship. (Secondary sources converge; matches CSP spec behavior for static stylesheets.)
- **Reject SMUI and Flowbite for this context, for different reasons.** SMUI (Apache-2.0, allowed) is 9.2 MB / 43 dependencies, solo-maintained with breaking API churn across v8→v9, and themes through Sass — a second theming engine fighting a CSS-variable system. Flowbite-Svelte (MIT) requires Tailwind 4, ships a 1.3 MB/721-file surface aimed at SvelteKit dashboards, and buys far more component surface than a desktop chrome needs.
- **Styling consistency is a tokens problem first, a components problem second.** The recurring defect class in hand-rolled UI (e.g. a dialog surface with no background/border because no surface token existed) is fixed by auditing hardcoded colors/spacing/radii into CSS variables — no library required. Do the token pass before swapping any primitive, or new components inherit the same ad-hoc values.
- **When NOT to adopt anything:** if the remaining UI surface is menus, one dialog, tabs, and static cards, a token pass plus the existing hand-rolled code is cheaper than any dependency. Adopt primitives at the point where behavior (not styling) is being re-implemented: focus traps, arrow-key navigation, typeahead, collision-aware placement, ARIA wiring.

Recommended approach for this context (offline Tauri + Svelte 5 + CSS-variable themes + strict CSP + small JS codebase): **bits-ui headless primitives, styled with the project's own tokens; no Tailwind, no design-system swap.** Adopt per component in this order: menu/popover (hardest hand-rolled code, biggest correctness win) → dialog (focus trap + portal) → context menu/tooltip/tabs. Keep every existing CSS variable and visual design; the change is behavior/robustness, not looks. Revisit shadcn-svelte vendoring only for complex net-new surfaces (palette/table); revisit Skeleton only alongside a deliberate full visual redesign.

## 3. Worker checklist

- Do: pin the exact version in `package.json` + lockfile per the repo's pinning policy; adopt one component at a time behind the existing visual design (screenshot-diff the before/after).
- Do: verify the chosen primitive compiles with the repo's toolchain *before* refactoring call sites — specifically, whether `bits-ui`'s TS sources need a `typescript` devDependency the repo may not have; add it pinned if the build complains.
- Do: confirm no new CSP burden — grep the new dependency's shipped code for runtime `style` injection and `<style>` insertion; compiled CSS files are fine, anything dynamic is a blocker.
- Do: check the peer range (`svelte ^5.33.0` at time of writing) still matches the repo's Svelte version after any Svelte bump.
- Do: keep theming on CSS variables; map each primitive's `class` props to existing tokens, never hardcode values in the new components.
- Do: run the repo's full gate suite (unit, lint, check, e2e) after each component swap; extend the e2e menu/popover checks to the new implementation (visibility, viewport clamping, Escape/outside-click).
- Don't: adopt Tailwind to style one or two components; don't vendor shadcn-svelte TS output into a JS-only tree without confirming the `typescript: false` path; don't replace the theme system with library presets as a side effect.
- Validate: keyboard-only walkthrough of each swapped component (arrow keys, Enter/Escape, focus return on dialog close); narrow-viewport overflow test for every popover.

## 4. Sources

- bits-ui Dialog + DropdownMenu API references (bits-ui.com) — positioning/collision props, portal/focus behavior; primary, read in full.
- Skeleton v3 announcement + Vite+Svelte install + v2→v3 migration guide (skeleton.dev, maintainer posts) — Svelte 5 rewrite, Tailwind v4 requirement, transitional overlay story; primary.
- shadcn-svelte Svelte-5 migration guide + intro docs + npm metadata — runes-native status, bits-ui/Tailwind deps, copy-paste model; primary.
- npm registry entries for bits-ui 2.22.0, @skeletonlabs/skeleton-svelte 5.0.4, shadcn-svelte 1.8.2, flowbite-svelte 1.33.1, svelte-material-ui 9.0.6 — versions, licenses, peer deps, sizes; primary data.
- CSP + Tailwind writeups (csp-examples.com Mar 2026; Tailwind CSP discussions) — compiled-vs-CDN distinction; secondary, convergent.
- faun.dev Flowbite-vs-SMUI comparison 2026 — SMUI solo-maintainer/churn/size figures; secondary, used only for rejection rationale.
