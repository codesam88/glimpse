# Glimpse local launcher. CI calls the raw commands explicitly (see
# .github/workflows); this file mirrors them for local DX. Keep in sync.

default:
	@just --list

# First-time dev environment check: report what is missing, then run the fix it prints.
setup-dev: setup-dev-system setup-dev-js setup-dev-rust
	#!/usr/bin/env bash
	set -euo pipefail
	echo "==> setup-dev done. Next: just verify (full gates) or just test (runtime checks)"

# System libs for Tauri native deps (webkit2gtk/gtk3/librsvg/cairo): report missing, do not install.
setup-dev-system:
	#!/usr/bin/env bash
	set -euo pipefail
	# NOTE: apt list mirrors .github/workflows/build-deb.yml (minus AppImage-only fuse); keep in sync.
	missing=""
	for cmd in pkg-config curl wget git gcc make; do command -v "$cmd" >/dev/null 2>&1 || missing="$missing$cmd(command) "; done
	for pc in webkit2gtk-4.1 gtk+-3.0 librsvg-2.0 cairo; do pkg-config --exists "$pc" 2>/dev/null || missing="$missing$pc(lib) "; done
	if [ -n "$missing" ]; then
		echo "missing: $missing"
		echo "example: sudo apt-get update && sudo apt-get install -y --no-install-recommends ca-certificates curl wget git build-essential pkg-config file xz-utils libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev patchelf libssl-dev libdbus-1-dev libxdo-dev"
		exit 1
	fi
	echo "system deps OK"

# Node toolchain (.nvmrc pin) + npm deps + Playwright browsers (no system changes).
setup-dev-js:
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{justfile_directory()}}"
	WANT_NODE="$(tr -d '[:space:]' < .nvmrc)"
	HAVE_NODE="$(node --version 2>/dev/null || echo none)"
	if [ "$HAVE_NODE" != "v$WANT_NODE" ]; then echo "node is $HAVE_NODE, want v$WANT_NODE (try: fnm use $WANT_NODE)"; fi
	npm --prefix web ci
	npm --prefix e2e ci
	npx --prefix e2e playwright install chromium webkit
	echo "web deps OK (node $(node --version))"

# Rust toolchain + crate deps. Fails fast if cargo or the native libs are missing.
setup-dev-rust:
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{justfile_directory()}}/src-tauri"
	command -v cargo >/dev/null 2>&1 || { echo "error: no cargo (install rustup: https://rustup.rs), then re-run"; exit 1; }
	cargo metadata --locked --format-version 1 >/dev/null
	cargo fetch
	for pc in webkit2gtk-4.1 gtk+-3.0 librsvg-2.0 cairo; do
		pkg-config --exists "$pc" || { echo "error: missing system lib for Tauri build: $pc (see setup-dev-system)"; exit 1; }
	done
	echo "rust deps OK ($(cargo --version))"

# All static checks: linters + type checks
check:
	npm --prefix web run lint
	npm --prefix web run check
	npm --prefix web run types
	cd src-tauri && cargo fmt --check
	cd src-tauri && cargo clippy -- -D warnings

# All runtime checks: web unit tests + e2e
test: web-test web-e2e

# All audits: licenses, deps, actions
audit:
	cd src-tauri && cargo deny check licenses bans sources
	node scripts/check-licenses.mjs
	cd src-tauri && cargo audit || true

# Full gate suite: static + runtime + audits
verify: check test audit

# Web unit + property tests (vitest)
web-test:
	npm --prefix web test

# Vite production build
build:
	npm --prefix web run build

# Vite dev server (foreground)
dev:
	npm --prefix web run dev

# Vite preview server (foreground)
preview:
	npm --prefix web run preview

# Full Playwright run with preview server
web-e2e:
	#!/usr/bin/env bash
	set -euo pipefail
	npm --prefix web ci
	npm --prefix web run build
	npm --prefix e2e ci
	npx --prefix e2e playwright install chromium
	node --test e2e/harness.test.mjs
	# The harness owns the preview server: free port, readiness poll,
	# process-group teardown, and a port sweep for orphaned listeners.
	# E2E_BROWSER=webkit selects a different engine.
	npm --prefix e2e test
