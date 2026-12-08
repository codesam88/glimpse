# Migrate e2e to @playwright/test (runner-native waits)

status: done (landed on chore/setup-dev; CI green on the stacked branch)
priority: high
area: e2e

## Problem / purpose

`e2e/verify.js` (3141 lines, 156 magic `waitForTimeout`s) plus the bespoke
`harness.mjs` lifecycle re-implements what the already-installed test
runner provides. Weight question settled: `playwright/test` resolves from
the pinned `playwright ^1.65.1` devDependency (5.1 MB, already installed,
full API: test/expect/defineConfig/devices) — zero new dependencies, zero
lockfile churn, browsers already provisioned. The migration *is* the
deterministic-waits fix: auto-retrying `expect` replaces every sleep
structurally, and the only timeouts left are the general ones in config.

## Strategy

Idiomatic adoption, least-lossy mapping of current behavior:

- `e2e/playwright.config.js` (ESM; e2e has no TS toolchain so `.js`, not
  `.ts`): `testDir ./tests`, `webServer` starts `vite preview` on
  `E2E_PORT || 4173` with `reuseExistingServer: !process.env.CI`
  (replaces `harness.mjs` port-reserve/spawn/kill/sweep and the standalone
  `node verify.js <url>` mode), `projects: [chromium, webkit]` (replaces
  the `E2E_BROWSER` switch), `timeout: 60000` per test and
  `expect: { timeout: 5000 }` — the single general assertion timeout.
  `retries: 0`, `reporter: [['list']]`.
- `e2e/fixtures.js`: shared `test.extend` — goto baseURL, per-test
  pageerror + egress collectors. A page error fails its own test (hard
  expect at test end), keeping the current zero-tolerance gate.
- `e2e/tests/*.spec.js` grouped by area (menubar, review highlight/
  delete, review armed insert/comment, dialogs, comments, transclusion,
  diagrams, sidebar/outline, keybindings, settings/themes, egress...).
  `test.step()` per migrated check (titles mirror old check names),
  `expect.soft` inside steps — preserves the check-and-continue property
  (runner still executes everything; exit code gates). Load/fixture
  helpers (`loadReviewDoc`, `selectPreviewText`, dialog fill/confirm,
  source readers) move to `e2e/helpers.js`.
- Delete `verify.js`, `harness.mjs`, `harness-lib.mjs`, `harness.test.mjs`.
  Update call sites: `e2e/package.json` (`test` → `playwright test`,
  drop `verify`/`test:harness`), CI `e2e` job (one step runs both
  projects; drop the harness self-test step), `justfile` e2e recipe,
  `AGENTS.md` e2e paragraph. `npm --prefix e2e test` stays the canonical
  command locally and in CI.
- Sleep→expect mapping (from the discarded hand-rolled conversion, which
  was green): post-load settle → expect visible/text; post-action →
  expect end-state; debounce/autosave → expect hidden + source predicate;
  absence → expect hidden with the full expect timeout; boot →
  networkidle + expect rendered content.

Verification: no `waitForTimeout` in `e2e/`; per-test + expect timeouts
are the only timeout config; `npm --prefix e2e test` runs both projects
green locally; unit/lint/check/build green; CI green. Mutation pin:
revert the Sidebar menu item → sidebar specs fail; restore → green.

Rejected alternatives:

- Hand-rolled `STEP_TIMEOUT_MS` conversion (was implemented, green, then
  discarded): same determinism, but permanent bespoke infrastructure to
  maintain versus the maintained runner. Its predicate mapping is reused
  above.
- Keeping `verify.js` alongside specs: two sources of truth, double
  maintenance.
- One `test()` per check (~220 page loads): rewrites the incremental
  state flow and multiplies runtime; steps + soft expects keep the
  checklist shape.

## Steps

1. Infra: config + fixtures + helpers + one migrated spec (menubar),
   green on chromium via `playwright test --project=chromium <file>`.
   Done: lifecycle (server up/down, no stragglers) proven.
2. Bulk convert remaining areas to specs; shared helpers for repeated
   flows. Done: every old check name exists as a step; `grep -c
   waitForTimeout e2e/` is 0.
3. Call-site updates (package.json scripts, CI job, justfile, AGENTS.md)
   + delete harness files. Left-out: sharding, HTML reports, traces.
4. Mutation pin + full gates (unit/lint/check/build, local both-engine
   run, CI green). Done when CI is green with zero magic waits.

## Open problems

- Single CI step for both engines lengthens that job vs the old split —
  accepted unless the 20-minute job timeout complains.
- `reuseExistingServer` + fixed default port vs the old free-port
  reservation: strictPort fails fast on collision; documented in the
  config comment.
