# Dependency pinning policy

Release builds take **zero unpinned inputs** except the documented exceptions
below. Every channel has a recorded pin and a documented update path.

| Channel | Pin mechanism | Where recorded | Update path |
|---|---|---|---|
| npm (web) | `package-lock.json` (committed) + exact `engines.node` | `web/package-lock.json`, `web/package.json` | Dependabot (weekly, grouped) + manual PR; verify `npm ci` + `npm test` + `npm run build` |
| npm (e2e) | `package-lock.json` (committed) + exact `engines.node` | `e2e/package-lock.json`, `e2e/package.json` | Dependabot (weekly) + manual PR; verify `npm ci` |
| `tailwindcss` (web, CSS engine) | exact devDependency `4.3.5` | `web/package.json`, `web/package-lock.json` | Dependabot (npm, weekly grouped) + manual PR; verify `npm ci` + `npm run build` |
| `@tailwindcss/vite` (web, Vite plugin) | exact devDependency `4.3.5` | `web/package.json`, `web/package-lock.json` | Dependabot (npm, weekly grouped) + manual PR; verify `npm ci` + `npm run build` |
| `@skeletonlabs/skeleton` (web, core CSS) | exact devDependency `5.0.7` | `web/package.json`, `web/package-lock.json` | Dependabot (npm, weekly grouped) + manual PR; verify `npm ci` + `npm run build` |
| `@skeletonlabs/skeleton-svelte` (web, components) | exact devDependency `5.0.7` | `web/package.json`, `web/package-lock.json` | Dependabot (npm, weekly grouped) + manual PR; verify `npm ci` + `npm run build` |
| Cargo (src-tauri) | `Cargo.lock` (committed) | `src-tauri/Cargo.lock` | Dependabot (weekly, grouped) + manual PR; gate `cargo metadata --locked` |
| Tauri CLI | exact version in workflow | `.github/workflows/build-deb.yml` (`@tauri-apps/cli@2.13.0`) | Manual bump; verify deb build |
| Container images (debian/ubuntu) | digest `@sha256:<amd64 digest>` | `.github/workflows/release.yml` | Monthly drift-check workflow (`.github/workflows/digest-drift.yml`) + manual bump; Dependabot does NOT cover workflow `image:` fields; verify deb build on both distros |
| apt packages inside image | Debian stable (float, accepted) | `.github/workflows/build-deb.yml` | Floor set by image digest; accepted float |
| Rust toolchain | `rust-toolchain.toml` channel (minor track) | `src-tauri/rust-toolchain.toml` | Manual minor bump; `rustup show active-toolchain` auto-installs |
| Node | `.nvmrc` exact version | `.nvmrc` (root) | Manual bump; update `engines.node` in web/e2e package.json; verify `npm ci` + build + test |
| GitHub Actions | SHA-pinned (with version comment) | `.github/workflows/*.yml` | Dependabot github-actions (weekly) |
| actionlint | exact version in curl URL | `.github/workflows/build-deb.yml` | Manual bump |
| cargo-deny | exact `--version` in workflow | `.github/workflows/build-deb.yml` | Manual bump; verify installed version exists on crates.io |
| cargo-audit | exact `--version` in workflow | `.github/workflows/build-deb.yml` | Manual bump (non-blocking) |
| just (local launcher) | exact version 1.59.0 | `justfile`, `docs/dependency-pinning.md` | `cargo install just --locked --version 1.59.0`; verify `just --list` |
| license-checker | exact devDependency version | `web/package.json` | Manual bump; run `npx license-checker` locally |
| husky (git hooks) | exact devDependency version 9.1.7 | `web/package.json`, `web/package-lock.json` | Manual bump; verify `npm ci --prefix web` installs hooks (`prepare` script) and `just --list`/hooks still pass |
| zizmor | pinned release binary in CI | `.github/workflows/build-deb.yml` | Manual bump of recorded version |
| Bundled GStreamer plugin | hash-pinned vendored file | `src-tauri/tools/...` + workflow check | Manual refresh per `src-tauri/tools/README.md` |
| linuxdeploy (AppImage) | accepted residual — hash-pinned upstream (unverified) | n/a | Manual; claim not yet verified in bundler source |
| e2e Playwright browsers | CI-installed per lockfile version, cached | `.github/workflows/ci.yml` (e2e job) | `npx playwright install chromium --with-deps` in CI; cache key hashes `e2e/package-lock.json`; no version drift beyond lockfile |

## Zizmor waivers (audited, keep minimal)

Inline `# zizmor: ignore[...]` suppressions are a last resort — prefer fixing.
Each waiver below was verified against the raw finding:

- `unpinned-images` (`build-deb.yml` container image): the image is a
  required `workflow_call` input; the pin lives at the call sites in
  `release.yml` (digest-pinned, monthly drift-checked). Parameterizing is the
  point — accepted.
- `cache-poisoning` (`ci.yml` setup-node npm cache + Playwright browser
  cache): accepted. Poisoning would require planting a cache entry that a
  privileged run later restores — but Actions caches are branch-isolated:
  fork-PR runs can only write fork-scoped entries, which `main` runs never
  restore. (Solo repo; no same-repo contributor branches exist.)
- `self-repository` (`release.yml` local `uses: ./...`): WAIVED, not fixed.
  The `$/.github/...` syntax is real (GitHub since July 2026, strictly
  better) but our blocking actionlint gate rejects it — verified on v1.7.7
  and latest v1.7.12. Adopting it would red every release build. Revisit
  when actionlint accepts the syntax. Residual risk here is nil: no step
  mutates the working tree before the reusable workflow is resolved.

## Rule

Release builds take no unpinned inputs except the documented exceptions above
(Debian stable apt packages inside the digest-pinned image, and linuxdeploy/
Playwright browsers which are local-only or AppImage-only). Any new dependency
channel must be pinned and added to this table before it can feed a release.