# Dependency pinning policy

Release builds take **zero unpinned inputs** except the documented exceptions
below. Every channel has a recorded pin and a documented update path.

| Channel | Pin mechanism | Where recorded | Update path |
|---|---|---|---|
| npm (web) | `package-lock.json` (committed) + exact `engines.node` | `web/package-lock.json`, `web/package.json` | Dependabot (weekly, grouped) + manual PR; verify `npm ci` + `npm test` + `npm run build` |
| npm (e2e) | `package-lock.json` (committed) + exact `engines.node` | `e2e/package-lock.json`, `e2e/package.json` | Dependabot (weekly) + manual PR; verify `npm ci` |
| Cargo (src-tauri) | `Cargo.lock` (committed) | `src-tauri/Cargo.lock` | Dependabot (weekly, grouped) + manual PR; gate `cargo metadata --locked` |
| Tauri CLI | exact version in workflow | `.github/workflows/build-deb.yml` (`@tauri-apps/cli@2.13.0`) | Manual bump; verify deb build |
| Container images (debian/ubuntu) | digest `@sha256:<amd64 digest>` | `.github/workflows/release.yml` | Dependabot docker ecosystem (weekly) bump PRs; verify deb build on both distros |
| apt packages inside image | Debian stable (float, accepted) | `.github/workflows/build-deb.yml` | Floor set by image digest; accepted float |
| Rust toolchain | `rust-toolchain.toml` channel (minor track) | `src-tauri/rust-toolchain.toml` | Manual minor bump; `rustup show active-toolchain` auto-installs |
| Node | `.nvmrc` exact version | `.nvmrc` (root) | Manual bump; update `engines.node` in web/e2e package.json; verify `npm ci` + build + test |
| GitHub Actions | SHA-pinned (with version comment) | `.github/workflows/*.yml` | Dependabot github-actions (weekly) |
| actionlint | exact version in curl URL | `.github/workflows/build-deb.yml` | Manual bump |
| cargo-deny | exact `--version` in workflow | `.github/workflows/build-deb.yml` | Manual bump; verify installed version exists on crates.io |
| cargo-audit | exact `--version` in workflow | `.github/workflows/build-deb.yml` | Manual bump (non-blocking) |
| license-checker | exact devDependency version | `web/package.json` | Manual bump; run `npx license-checker` locally |
| zizmor | pinned release binary in CI | `.github/workflows/build-deb.yml` | Manual bump of recorded version |
| Bundled GStreamer plugin | hash-pinned vendored file | `src-tauri/tools/...` + workflow check | Manual refresh per `src-tauri/tools/README.md` |
| linuxdeploy (AppImage) | accepted residual — hash-pinned upstream (unverified) | n/a | Manual; claim not yet verified in bundler source |
| e2e Playwright browsers | local-only float | n/a | Installed locally via `npx playwright install`; not part of release builds |

## Rule

Release builds take no unpinned inputs except the documented exceptions above
(Debian stable apt packages inside the digest-pinned image, and linuxdeploy/
Playwright browsers which are local-only or AppImage-only). Any new dependency
channel must be pinned and added to this table before it can feed a release.