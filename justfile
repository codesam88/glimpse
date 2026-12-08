# Glimpse local launcher. CI calls the raw commands explicitly (see
# .github/workflows); this file mirrors them for local DX. Keep in sync.

default:
	@just --list

# First-time dev environment: system libs (needs sudo), pinned Node, npm deps, Playwright browsers, Rust deps. Safe to re-run; prerequisites: just setup-dev-system setup-dev-js setup-dev-rust (or all three via setup-dev).
setup-dev: setup-dev-system setup-dev-js setup-dev-rust
	#!/usr/bin/env bash
	set -euo pipefail
	echo "==> setup-dev done. Next: just verify (full gates) or just test (runtime checks)"

# System libs for Tauri native deps (webkit2gtk/gtk3/librsvg/cairo). Apt list mirrors .github/workflows/build-deb.yml (minus AppImage-only fuse); keep in sync with CI. Fails fast with the manual command when there is no privilege; JUST_SKIP_SYSTEM=1 skips the step (install the packages manually instead).
setup-dev-system:
	#!/usr/bin/env bash
	set -euo pipefail
	if [ "${JUST_SKIP_SYSTEM:-0}" = "1" ]; then echo "(skipping system setup: JUST_SKIP_SYSTEM=1)"; exit 0; fi
	if [ "$(id -u)" -ne 0 ] && ! sudo -n true 2>/dev/null; then
		echo "error: no passwordless sudo and not root; cannot install system packages."
		cat <<-'EOF'
		run this manually, then re-run just setup-dev (system step skipped if already installed):
		  sudo apt-get update && sudo apt-get install -y --no-install-recommends ca-certificates curl wget git build-essential pkg-config file xz-utils libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev patchelf libssl-dev libdbus-1-dev libxdo-dev
		EOF
		exit 1
	fi
	SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO="sudo"
	$SUDO apt-get update
	$SUDO apt-get install -y --no-install-recommends ca-certificates curl wget git build-essential pkg-config file xz-utils libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev patchelf libssl-dev libdbus-1-dev libxdo-dev
	for pc in webkit2gtk-4.1 gtk+-3.0 librsvg-2.0 cairo; do
		pkg-config --exists "$pc" || { echo "error: pkg-config cannot find $pc after install"; exit 1; }
	done
	echo "system packages OK (webkit2gtk/gtk3/librsvg/cairo present)"

# Node toolchain (.nvmrc pin) + npm deps. Uses fnm or nvm when present; warns and continues otherwise (CI pins the version, npm only warns EBADENGINE).
setup-dev-js:
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{justfile_directory()}}"
	WANT_NODE="$(tr -d '[:space:]' < .nvmrc)"
	HAVE_NODE="$(node --version 2>/dev/null || echo none)"
	if [ "$HAVE_NODE" != "v$WANT_NODE" ]; then
		echo "node is $HAVE_NODE, want v$WANT_NODE"
		if [ -x "$HOME/.local/share/fnm/fnm" ]; then
			eval "$("$HOME/.local/share/fnm/fnm" env --shell bash)"
			fnm use --install-if-missing "$WANT_NODE"
			echo "note: run 'fnm use' in new shells (or 'fnm default $WANT_NODE' to make it permanent)"
		elif [ -s "$HOME/.nvm/nvm.sh" ]; then
			# shellcheck disable=SC1091
			. "$HOME/.nvm/nvm.sh"
			nvm install "$WANT_NODE"
			nvm use "$WANT_NODE"
			echo "note: run 'nvm use' in new shells (or 'nvm alias default $WANT_NODE' to make it permanent)"
		else
			echo "warning: no fnm/nvm found; continuing with $HAVE_NODE (CI pins v$WANT_NODE)"
		fi
	fi
	echo "node: $(node --version)"
	npm --prefix web ci
	npm --prefix e2e ci
	if sudo -n true 2>/dev/null || [ "$(id -u)" -eq 0 ]; then
		npx --prefix e2e playwright install chromium webkit --with-deps
	else
		npx --prefix e2e playwright install chromium webkit
		echo "warning: installed browsers without system libs; e2e needs them (playwright install-deps requires sudo)"
	fi

# Rust toolchain (rust-toolchain.toml pin) + crate deps. Fails fast with the manual rustup command instead of installing toolchains silently.
setup-dev-rust:
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{justfile_directory()}}/src-tauri"
	if ! command -v cargo >/dev/null 2>&1; then
		echo "error: cargo not found; install rustup first:"
		echo "  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain none"
		exit 1
	fi
	cargo metadata --locked --format-version 1 >/dev/null
	cargo fetch
	for pc in webkit2gtk-4.1 gtk+-3.0 librsvg-2.0 cairo; do
		pkg-config --exists "$pc" || { echo "error: missing system lib for Tauri build: $pc (re-run just setup-dev-system)"; exit 1; }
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
