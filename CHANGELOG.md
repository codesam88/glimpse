# Changelog

All notable changes to Glimpse. Format based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning: semver.

## [Unreleased]

### Fixed

- **Scroll position no longer jumps after zoom or resize** — the
  resize-debounce restored a stale scroll anchor captured before background
  rendering settled, parking the viewport at the wrong line with no further
  correction. It now re-asserts a freshly captured anchor once layout
  settles (and yields to an in-flight user scroll).
- **Frontmatter shown, not hidden** — a leading YAML frontmatter block now
  renders as a small verbatim section at the top of the document instead of
  disappearing. The `---` delimiters are structural and excluded; the source
  file keeps the metadata verbatim so saves never lose it. A frontmatter-only
  file still opens as "nothing to read".
- **Reader, not an editor** — the CodeMirror editor pane and split view are
  gone; Glimpse is a reader with Acrobat-style review. Markup is made on the
  rendered view and written back to the source file; autosave, conflict
  protection and the four review actions are unchanged.
- **Toolbar tooltips leave no stale box** — the quickbar used native `title`
  tooltips, whose WebKitGTK windows left dark frames behind. All quickbar
  controls now share one CSS-only tooltip (`data-tip`, no JS, no new deps)
  with keyboard (`focus-visible`) support and full `aria-label` coverage.
- **Toolbar reorganised** — Back/Forward lead at the very left with Open/Save
  as one navigation group; the URI field flexes between the icon groups
  (200px floor, ellipsis); review actions, zoom stepper and sidebar form a
  right hotbar. Icons are slightly larger with denser padding.
- **Promark-style diagram fences** — fences like
  ```` ```mermaid('label', 'title') ```` now render as diagrams; trailing
  parenthesised args and whitespace attributes are ignored for rendering.
- **Disabled diagram note toned down** — the disabled/ditaa banner is now a
  subtle neutral surface note instead of a strong amber alert.
- **Diagrams in transcluded content** — markdown and `.mmd` includes are
  injected after the first render pass, so their diagram placeholders were
  never processed and stayed blank. A second pass renders included diagrams;
  already-rendered placeholders are skipped.
- **Diagram rendering stopped after a disabled type** — the render loop
  returned instead of skipping when a diagram type was disabled, so one
  unchecked type (persisted from earlier sessions) left every later
  placeholder unrendered. Disabled types now show their source while all
  other diagrams render normally.
- **Menu checkmarks read as multi-select** — checked menu rows are no longer
  painted with a filled highlight; selection is signalled by the checkmark
  alone, so the theme preset list stays visibly single-choice.
- **Comments are sidebar-only** — critic comments (`{>> <<}`) no longer render
  their text inline; they appear as a marker chip (like HTML comments) and
  their text lives in the comments sidebar, with nested replies threaded under
  the parent card. Nested comments no longer mangle the preview. Comment focus
  after adding now lands on the new comment via a dialog.
- **Review modes exposed in UI** — highlight/comment/delete modes were
  keyboard-only (Ctrl+H/N/D); the toolbar icons and Review menu ran
  editor-selection wraps instead, so marking text in the preview did nothing
  in preview view. Quickbar icons and the Review menu now enter the
  preview-marking modes (icons toggle); all markup is applied to the rendered
  preview and mapped back onto source lines (reader with review functions,
  no editor view).
- **Transclusion ordering** — a `[!file.md]` / `[file.md]` include written
  mid-paragraph, inside a list item or inside a blockquote now renders its
  content as a block **at the anchor position**; previously the placeholder
  was hoisted out of the enclosing `<p>`/`<li>`, appending included content
  out of order and orphaning trailing text. Includes inside headings, table
  cells or inline emphasis (`**…**`) degrade to links instead of producing
  invalid DOM; `data-include-line` is always numeric (fixes anchoring inside
  includes).
- **Menu popovers** — File/View/Review dropdown menus were clipped by the
  toolbar (`overflow: hidden`) and painted under the preview. Popovers now
  use fixed positioning from the trigger rect, clamp/flip within the
  viewport, scroll internally when too tall, and close on scroll/resize.
- **Settings dialog invisible** — the settings dialog reused `.diagram-modal`
  which had no surface styling, so it was transparent. `.diagram-modal` now
  has a real dialog surface (background, border, padding, shadow).
- **HTML comments read-only routing** — `<!-- -->` comments are invisible in
  the viewer and sidebar-only (gated, default off); their context menu no
  longer offers Edit/Reply/Delete and the mutation helpers early-return with
  "HTML comments are read-only".

### Changed

- **Selection-first Highlight/Delete, armed Insert/Comment** — Highlight and
  Delete act on the current preview selection as soon as the button, Review
  menu item or shortcut (`Ctrl+H` / `Ctrl+D`) is used. Insert (`Ctrl+I`) and
  Comment (`Ctrl+N`) arm a mode instead: the button toggles it (Comment also
  opens the sidebar comments tab on arming), and the next click or drag in the
  preview anchors the dialog — a collapsed caret places the mark, a selection
  is annotated (Insert over a selection substitutes `{--old--}{++new++}`).
  Escape or the same button cancels the armed mode; Highlight/Delete never
  arm. With no selection, the action says what it needs in the status line
  instead of dead-ending silently.
- **Removed global diagrams toggle** — the View-menu "Diagrams: on/off" master
  switch is gone; per-type toggles (Mermaid, PlantUML, Graphviz/DOT,
  WaveDrom, Nomnoml) remain and always render when enabled. View menu items
  reordered: Back, Forward, Split view, Embed linked markdown, then the
  per-type diagram toggles and themes.
- **Two-row full-bleed header** — the app header now spans the full window
  width and reaches the top edge (no body padding, no border radius). File /
  View / Review menus form a separate menubar row above a quick-access
  toolbar row, with a header background distinct from the window background
  across all themes.
- **Theme system replaced by Skeleton presets** — the five hand-rolled themes
  (GitHub Light/Dark, VS Light/Dark, Discord) are gone. The View menu now
  offers three Skeleton presets (Cerberus, Rose Pine, Terminus) plus an
  independent Dark mode toggle; the choice persists. Diagram palettes are
  derived from the active preset at render time instead of being hand-authored
  per theme. Existing installs keep their light/dark mode across the upgrade.

### Added

- **File → Debug menu** — `Load fixture` and `Load review fixture` moved from
  the retired `<details>` menu into the File menu. The section appears when
  the app is started with `--debug` (or `?debug=1`, or `localStorage.debug`),
  so the bundled diagram/markdown examples are reachable from the desktop
  app.
- **Comment dialog** — adding a comment or reply now opens a dialog with
  author (auto-filled and persisted) and text, OK/Cancel; Enter submits,
  Shift+Enter inserts a newline, Escape/backdrop cancels.
- **Three comment-visibility toggles** — `Show CriticMarkup comments`
  (default on), `Show Obsidian %% comments` (default on), `Show HTML
  comments` (default off) in the Review menu; gated rendering in both
  viewer and sidebar, merged defaults for old installs. Removed the old
  master `hideComments`/`Comments: muted/hidden` toggle.

## [0.1.0] — 2026-11-26

First release. Standalone offline markdown viewer for Linux — local files,
live refresh, diagram rendering with zero servers (no Java/Docker/network).

### Added

- **Viewer core** — Tauri v2 + Svelte; markdown-it pipeline (GFM tables,
  task lists, footnotes, definition lists, frontmatter stripping); bundled
  KaTeX (local fonts) + highlight.js; DOMPurify sanitization + strict CSP.
- **Diagrams, fully offline** — mermaid 12 (theme-variable palettes for all
  5 themes, SVG-text labels, sequence actor/note GitHub-flavored styling),
  PlantUML via @plantuml/core TeaVM-JS (no Java), Graphviz via @viz-js/viz,
  wavedrom, nomnoml; ditaa shown verbatim (deferred).
- **Per-diagram controls** — full-width toggle + fullscreen modal
  (viewBox-based scaling for all engines).
- **Review workflow** — CriticMarkup render + accept/reject; highlight /
  note / delete modes directly on rendered text (Ctrl+H / Ctrl+N / Ctrl+D);
  comments in a sidebar (Outline + Comments tabs) with author tags,
  edit/reply/delete per card, nested sub-comments, context menu.
- **Transclusion** — `[path.md](path.md)` inlines local files recursively
  (depth/cycle guards, per-file base dir + slug scoping, error blocks);
  included content is read-only in the parent view.
- **`{#id}` heading refs** — pandoc-style explicit heading anchors,
  GitHub-slug fallback, anchor links.
- **Link handling** — type-routed clicks (anchors, http/mailto → system
  opener, local docs open in-app, other files via system handler,
  `javascript:`/`data:` inert); tooltips with full URL; autolink display
  shortening.
- **Editing** — CodeMirror 6 split view (default off, Preview-first);
  click-point comment placement; autosave (2s/5s/10s) + auto-reload on
  external changes, both configurable via settings dialog; disk-conflict
  guard (Reload / Keep editing).
- **5 themes** — GitHub Light/Dark, VS Light/Dark (Dark+), Discord;
  chrome + code + diagram palettes; native `color-scheme` support.
- **Key bindings layer** — configurable (`window.setKeybinding`),
  persisted; Ctrl+wheel proportional zoom, Ctrl+P view, Ctrl+B sidebar,
  Alt+1/2 tabs, Ctrl+S save, Ctrl+O open.
- **Desktop integration** — single instance, `.md`/`.markdown` file
  association, CLI arg opening, `--debug` flag.

### Packaging / DevOps

- Debian Trixie `.deb` (floor) + Ubuntu 24.04 `.deb` (rolling/test) +
  Trixie AppImage (tags); GitHub Releases with per-distro filenames +
  `sha256sums.txt`; rolling releases `vX.Y.Z+head.<ref>` from main.
- CI: unit tests (property-based, fast-check: keymap/reviewTransforms/slug
  laws), ESLint + svelte-check, clippy + rustfmt, actionlint + shellcheck,
  cargo-deny + cargo audit + npm audit, license gate, CodeQL, Dependabot,
  offline-egress checks; all actions SHA-pinned.
- MIT license; SECURITY.md with threat model + accepted-risk ledger.
