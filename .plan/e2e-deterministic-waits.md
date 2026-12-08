# E2E deterministic waits (no magic timeouts)

status: open (SUPERSEDED by .plan/playwright-test-migration.md — the
hand-rolled STEP_TIMEOUT_MS conversion was fully implemented and green
locally, then discarded in favor of the runner's built-in retry; its
sleep→predicate mapping feeds the migration)
priority: high
area: e2e

## Problem / purpose

`e2e/verify.js` (3141 lines) contains 156 `waitForTimeout(...)` calls with
~20 distinct magic durations (200/800/1200/1500/300/600/...) plus ad-hoc
`Date.now()` polling loops with literal budgets. Every one is a bet that a
fixed delay is long enough on every machine and short enough to keep the
suite fast. CI already lost that bet more than once (context-menu corner
position measured pre-settle; WebKit-only corner failure earlier). The
suite must wait for *completion* (observable app state), not for time to
pass, with a single general timeout as the only duration in the file.

## Strategy

Keep the `check(name, ok, detail)` report-and-continue style (exit code is
the gate; a single failure must not abort later checks). Replace every
duration-based wait with a state-based wait through a tiny helper set
defined once at the top of `verify.js`, all governed by one constant:

- `STEP_TIMEOUT_MS = 5000` — the only duration literal in the file (matches
  the existing dominant `waitForSelector` timeout convention). Polling
  cadence stays inside Playwright's own auto-retry (`waitForSelector` /
  `waitForFunction`), so no poll-interval constant is needed.
- Appearance: `waitForSelector(sel, { state: 'visible', timeout: STEP })`
  (already the pattern in ~15 places — extend it everywhere).
- Disappearance: `waitForSelector(sel, { state: 'hidden'|'detached',
  timeout: STEP })`.
- Arbitrary app state (source text contains a marker, badge count, check
  state, menu box inside viewport): `page.waitForFunction(fn, arg,
  { timeout: STEP })` wrapped in try/catch → timeout yields a falsy value
  that `check()` reports as FAIL. Absence ("no dialog opens") is proven by
  the positive opposite settling (hint visible / aria-pressed true) plus a
  full-STEP hidden-state wait — expiry-as-evidence is inherent to absence,
  the duration just stops being magic-per-test.
- Boot: `goto(..., { waitUntil: 'networkidle' })` stays; the 15s `#rendered`
  wait and the 2500ms blind sleep become `waitForFunction` on rendered
  content (same STEP budget). Risk: slow CI boot — CI green is the final
  gate; if boot flakes, raise the single constant, never add a special one.

Verification of the refactor itself: `grep -c waitForTimeout e2e/verify.js`
is 0; no `Date.now()` loops with literal budgets; exactly one `*_MS`
literal; then unit/lint/check/build green, local harness ALL GREEN, CI
green on the branch. Mutation pin: temporarily revert one app behavior
(e.g. the Sidebar menu item) and show the corresponding pins go red,
then restore — the suite must detect, not just pass.

Rejected alternatives:

- Centralizing durations into named constants per step: still
  time-dependent, keeps the flakes, only renames the magic.
- Migrating to `@playwright/test` expect auto-retry: rewrites the
  check-and-continue harness and all reporting; far bigger blast radius
  for the same determinism.
- Per-check custom timeouts: exactly what the requirement forbids.

## Steps

1. Scope: classify all 156 `waitForTimeout` sites + the `Date.now()`
   settle loop into: post-action settle, post-load settle,
   debounce/autosave settle, absence proof, boot. Done: every site mapped
   to a target end-state predicate; left-out: `harness.mjs` (no timeouts
   there), `check()` semantics, any app code.
2. Helpers: add `STEP_TIMEOUT_MS` + `until(fn)`/`settled*` wrappers near
   `check()`; ban new `waitForTimeout` (grep gate in the same commit
   message discipline — done when `grep -c` is 0). Left-out: new deps.
3. Convert: rewrite each site to its end-state wait, one category at a
   time, keeping every check name and its detail payload. Done: file has
   one duration literal; every converted check still reports the same
   evidence on failure.
4. Mutation pin + gates: show red on a reverted behavior, restore, then
   full gates (unit/lint/check/build, local e2e ALL GREEN, CI green).
   Done-criteria met when CI is green with zero magic waits.

## Open problems

- Whether 5000ms covers cold CI boot (currently 15s + 2.5s sleep) —
  decided by the CI run in step 4, fallback is raising the single
  constant.
- Absence proofs inherently consume the full STEP budget each — suite
  runtime may grow; acceptable if CI stays within its current envelope.
