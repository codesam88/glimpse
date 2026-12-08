# Glimpse

Glimpse is a desktop markdown viewer for Linux. Open any local `.md` file and
read it fully rendered — typography, math, code highlighting, and diagrams —
with **no network, no servers, no Java, no Docker**. Every diagram engine runs
inside the app. When you (or your editor) change the file on disk, the view
refreshes in under a second.

Glimpse is also a lightweight **review surface**: highlight, strike through,
insert, and comment directly on the rendered text (CriticMarkup), manage
comments in a sidebar, and navigate documents through links, includes, and an
outline.

## Features

- **Fully offline rendering** — [mermaid](https://mermaid.js.org) (flowcharts,
  sequence, gantt, mindmaps…), PlantUML via a JavaScript build (no Java),
  Graphviz (WASM), wavedrom, nomnoml. Math via bundled KaTeX; code via
  highlight.js. See [docs/markdown-flavor.md](docs/markdown-flavor.md) for the
  exact markdown flavor and supported syntax.
- **Live view** — file watching with debounced refresh; scroll position
  preserved; included files are watched too.
- **Review on the rendered view** — highlight (`Ctrl+H`), insert (`Ctrl+I`),
  note (`Ctrl+N`), strike (`Ctrl+D`); comments live in a sidebar (with outline
  tab) supporting author tags, replies, edit/delete, and accept/reject with
  undo/redo.
- **Transclusion** — embed other local documents with `[!path/to/file.md]`
  (or `[path/to/file.md]`); recursive up to 5 levels with cycle detection;
  included content is read-only in the parent view.
- **Navigation** — link routing (anchors, local docs, system handlers for
  everything else), back/forward history, heading anchors via `{#id}`.
- **Reader, not an editor** — no source editor pane: markup happens on the
  rendered view and is written back to the source file. Autosave, auto-reload,
  and conflict protection, all configurable in Settings.
- **3 themes + dark mode** — Skeleton presets (Cerberus, Rose Pine,
  Terminus) are a content choice (they drive diagram palettes and code
  themes); the app chrome follows the OS light/dark signal by default with
  neutral system-style surfaces. One light/dark toggle flips chrome and
  content together and overrides the OS default.
- **Configurable keybindings** — `window.setKeybinding()`; sensible defaults
  everywhere (shortcuts shown in the menus).

## Review & comments

Glimpse supports three comment syntaxes in markdown. All *new* markup created
from the UI (insert `{++ ++}`, delete `{-- --}`, highlight `{== ==}`, comment
`{>> <<}`) is written as CriticMarkup.

| Syntax | Viewer | Sidebar (default) | Created by Glimpse |
|---|---|---|---|
| HTML `<!-- -->` | invisible (stripped) | off | never (read-only) |
| CriticMarkup `{>> <<}` (and `{++}`, `{--}`, `{==}`) | chip only | on | yes — all review actions |
| Obsidian `%% %%` / `%%%% %%%%` | muted span | on | never (read/edit compat) |

The sidebar visibility of each kind is controlled by the Review menu toggles
`Show CriticMarkup comments`, `Show Obsidian %% comments`, and `Show HTML
comments` (defaults above). Accept (`Accept all`/`Accept sel`) keeps
additions/highlights content, drops deletions and comments, and keeps the new
side of substitutions; Reject does the inverse (keeps deletions, drops
additions, keeps highlights, drops comments, keeps the old side of
substitutions).

## Install

Grab a bundle from [Releases](https://github.com/codesam88/glimpse/releases):

| File | For |
|---|---|
| `glimpse-vX.Y.Z-trixie_amd64.deb` | Debian 13 / Trixie (supported floor) |
| `glimpse-vX.Y.Z-ubuntu24.04_amd64.deb` | Ubuntu 24.04+ |
| `glimpse-vX.Y.Z-trixie_amd64.AppImage` | any recent amd64 Linux (FUSE or `--appimage-extract-and-run`) |

`sha256sums.txt` covers every artifact. A rolling (pre-release) build from
the current main branch is published as the `rolling` release.

## Development

Self-contained: nothing resolves dependencies outside this repo.

### Launcher (optional)

A `justfile` at the repo root mirrors the CI commands for local DX. Install
`just` exactly:

```
cargo install just --locked --version 1.59.0
```

Then `just --list` shows the public recipes: the concern groups
(`check`, `test`, `audit`, `verify`), the runtime suites (`web-test`,
`web-e2e`) and lifecycle (`build`, `dev`, `preview`). No tool-level
recipes — groups call the tools directly. CI keeps calling the raw commands explicitly by design; the
justfile must mirror them — if you change a CI step, update the matching
recipe in the same change.

### Raw commands

```
just setup-dev               # first-time setup: system libs, Node toolchain, npm + cargo deps, Playwright browsers
npm --prefix web install     # frontend deps (or: npm --prefix web ci for a clean install)
npm --prefix web run dev     # dev server http://127.0.0.1:5173
npm --prefix web run build   # production build -> web/dist
npm --prefix web test        # unit + property tests (vitest + fast-check)
npm --prefix web run lint    # eslint
npm --prefix web run check   # svelte-check (0 errors required)
npm --prefix web run types   # tsc on the pure modules (JSDoc-typed)
npm --prefix e2e install     # playwright
npm --prefix e2e test        # canonical e2e (starts/tears down its own preview)
cd src-tauri && cargo build  # desktop shell (system webkit libs needed)
```

### Git hooks

Hooks auto-install on `npm ci --prefix web` (via the `prepare` script, which
runs husky from the repo root). What each hook runs:

- `pre-commit`: `git diff --check` (whitespace errors) + full eslint
  (`npm --prefix web run lint`). No auto-fix; failures print the eslint
  output.
- `pre-push`: full eslint again (cheap; catches amended commits). svelte-check
  and cargo stay CI-only.

If `web/node_modules` is missing the hook fails with a one-line message
telling you to run `npm ci --prefix web` instead of silently skipping. Hooks
invoke binaries through `npm` (no network fetch); `--no-verify` is available
as an emergency escape hatch, but a bypassed push must be followed by green CI
before anything else stacks on it.

See [AGENTS.md](AGENTS.md) for the development workflows, quality gates, and
conventions.

## Credits

Built on: [Tauri](https://tauri.app), [Svelte](https://svelte.dev) +
[Vite](https://vite.dev), [markdown-it](https://github.com/markdown-it/markdown-it),
[KaTeX](https://katex.org), [highlight.js](https://highlightjs.org),
[DOMPurify](https://github.com/cure53/DOMPurify).

Icons: [Material Design Icons](https://github.com/Templarian/MaterialDesign) (Apache-2.0).

Diagrams, all rendered locally: [mermaid](https://mermaid.js.org),
[@plantuml/core](https://github.com/plantuml/plantuml) (PlantUML → JS, no
Java/server), [@viz-js/viz](https://github.com/mdaines/viz-js) (Graphviz),
[wavedrom](https://wavedrom.com), [nomnoml](https://nomnoml.com).

Design inspiration: [Markdown Preview Enhanced](https://github.com/shd101wyy/markdown-preview-enhanced),
[Kroki](https://kroki.io). Glimpse is [MIT](LICENSE); all bundled
dependencies are permissive or dual-licensed.
