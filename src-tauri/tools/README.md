# Vendored Tauri bundler tooling

## `gstreamer-1.0/x86_64/libgsttauriasset.so`

Prebuilt `asset://` GStreamer plugin from
https://github.com/tauri-apps/tauri-gstreamer-plugin/releases/download/gst-plugin-tauri-v0.0.2/libgsttauriasset-x86_64.so
(fetched 2026-11-30).

- SHA256: `7E94585BD146E20022DF4FEE574F10967840BAE9DED3B5099A13B182CDB0D2F8`
  (matches the hash pinned by `@tauri-apps/cli@2.13.0` in
  `crates/tauri-bundler/src/bundle/linux/gst_plugin.rs`).

### Why is this vendored?

Since CLI 2.13.0 the bundler downloads this plugin for **every** Linux `deb`
bundle (unconditionally on x86_64/aarch64 — there is no opt-out config, even
though Glimpse never uses the `asset://` protocol) and aborts the whole build
when the download fails hash verification. Our CI release builds started
failing with `failed to download libgsttauriasset-x86_64.so: hash mismatch of
downloaded file` even though the upstream file is byte-identical to the pinned
hash (verified 2026-11-30) — i.e. a CI-egress/CDN download-corruption problem,
not an upstream problem.

CI (`build-deb.yml`, "Seed Tauri GStreamer plugin cache" step) copies this file
into the bundler tools cache (`~/.cache/tauri/gstreamer-1.0/x86_64/`) after
verifying its SHA256, so the bundler uses the cache and never hits the network
for it. If a future CLI pins a *new* hash, the cached copy fails the bundler's
own verification and it falls back to downloading (today's behavior) — and the
CI seed step fails loudly first, telling you to refresh this copy.

### Update procedure (when the CLI pin is bumped)

1. Read the new pinned hash + release URL from the CLI tag's
   `crates/tauri-bundler/src/bundle/linux/gst_plugin.rs`.
2. Download the asset, verify `sha256sum` against the new pin.
3. Replace the file here, update the hash in this README **and** in the seed
   step in `.github/workflows/build-deb.yml`.
4. Re-run the release workflow.
