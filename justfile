# Glimpse local launcher. CI calls the raw commands explicitly (see
# .github/workflows); this file mirrors them for local DX. Keep in sync.

default:
	@just --list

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
	export PATH="$PWD/web/node_modules/.bin:$PATH"
	# Same binary the "preview" npm script runs, launched in web/ so it
	# serves web/dist. exec keeps $! as the server itself: teardown is
	# one exact kill (no pkill patterns).
	(cd web && exec vite preview --port 4173 --host 127.0.0.1) &
	PREVIEW_PID=$!
	trap 'kill "$PREVIEW_PID" 2>/dev/null || true' EXIT INT TERM
	for _ in $(seq 1 60); do
		if curl -sf http://127.0.0.1:4173/ >/dev/null; then
			echo "preview ready"
			break
		fi
		sleep 1
	done
	if ! curl -sf http://127.0.0.1:4173/ >/dev/null; then
		echo "preview did not start" >&2
		exit 1
	fi
	npm --prefix e2e test
