---
status: open
priority: p1
area: web
type: feature
---

# Composite / virtual document model for transclusion

## 1. Problem / purpose

Transcluded files (`!INCLUDE`) are DOM-injected by `fillIncludes()` into `.include-root` containers, but every position consumer still assumes a single parent-file coordinate system. `refreshSidebar()` collects ALL `h1–h6` under `#rendered` — parent headings carry parent `data-source-line`, included headings carry the *included file's* lines — producing one `outlineItems` list in two mixed coordinate systems. Meanwhile all scroll/sync helpers (`getPreviewTopSourceLine`, `captureAnchor`/`restoreAnchor`, `findAnchorForLine`, `syncEditorToPreview`) explicitly filter *out* `.include-root`, so scroll position lives in parent coordinates.

Symptoms (verified in `web/src/App.svelte`):

- Outline highlight (`updateSidebarActive`) compares mixed-system `h.line` against parent-system `topLine` → highlight is wrong after the first included heading.
- Click-to-heading (`scrollToHeading`) scrolls geometrically to the right element but stamps `activeHeadingLine` with child coords → the next `handlePreviewScroll` snaps the highlight back.
- `findAnchorForLine` fallback for comments inside includes (critic/obsidian/HTML cards in `refreshSidebar`) resolves to a parent element, so `scrollToComment` and `activeCommentId` drift near includes.
- Editor sync (`syncEditorToPreview` / `syncPreviewToEditor`) ignores included content entirely, so editing near an include desyncs the preview.

Purpose: build one in-memory flattened/virtual copy as the actual positional reference, with an exact `virtual line → (source path, source line)` mapping covering headline (and comment) locations. All consumers — outline, scroll anchors, comments, editor sync — consume the mapping. Phased delivery. Assumption: a toolbar worker is concurrently editing `App.svelte`, so every phase starts with a rebase and keeps diffs narrow/conflict-local.

## 2. Data model

### 2.1 Structure

New pure module `web/src/lib/virtualDoc.js` (no DOM, no Tauri, no new deps — CSP/offline/DOMPurify-neutral):

```js
// Segment: one contiguous run of virtual lines from one source file.
{ virtualStart, virtualEnd, path, srcStart, srcEnd, includeDepth, ownerKey }
// Map:
{
  segments: Segment[],        // sorted, non-overlapping, covers parent + expanded includes
  headings: [{ virtualLine, path, srcLine, level, text, elKey }],
  virtualLength: number,
  revision: number
}
```

- Parent file is `segments[0]`-anchored at `virtualStart 0`; each resolved include splices its file's line-range at the placeholder's parent line. Unresolvable includes (cycle / depth / too-large / unreadable / ditaa-or-disabled placeholder) contribute a zero-length marker segment `{ virtualStart == virtualEnd, error }` so ordering stays stable without fabricating lines.
- `elKey` is a stable DOM join key (placeholder `data-include-line` + heading index), never a line number, so the second `renderDiagrams` pass and `diagramCache` keys don't perturb the map.
- `.mmd` includes map as one virtual block (fenced ` ```mermaid ` wrapper lines are synthetic, flagged `synthetic: true` and excluded from editor-sync targets).

### 2.2 Ownership and lifecycle

- Owner: `App.svelte` state `let virtualDoc = null` (+ `virtualRev`). Pure builder `buildVirtualDoc(parentText, includeTree) : VirtualDoc` lives in `virtualDoc.js`; `App.svelte` only calls it and reads from it.
- `fillIncludes` return shape changes from `string[]` to `{ paths: string[], tree: IncludeNode[] }` where `IncludeNode = { path, parentLine, srcText, children: IncludeNode[], error? }`. It already recurses with `(innerDiv, depth+1, nestedVisited, nestedBaseDir)` — it records the splice point (`data-include-line`) it already has. Callers that only need paths (`currentIncludedPaths`, `watchIncluded`) read `.paths`.
- (Re)build triggers: after `fillIncludes` completes in `loadText` (before `refreshSidebar`); after settings/embed toggle that changes placeholder expansion; after parent edit (debounced `schedulePreview` path — rebuild from the already-fetched include texts where unchanged, re-read only changed files); after included-file watch fires (`watchIncluded` → `loadText`).
- Invalidation: `revision++` on every rebuild; consumers capturing anchors store `{ virtualLine, frac, revision }` and drop restores across revisions (fall back to nearest surviving segment). No incremental mutation in v1 — rebuild is O(total lines), which is already bounded by existing guards.

### 2.3 Consistency protocol (edits, saves, external changes)

The virtual doc is strictly derived state: parent text + included file texts
in, immutable mapping out. It is never written back. Correctness rests on
four rules:

- Single writer, atomic swap. Only `rebuildVirtualDoc()` creates a mapping.
  It builds the full new snapshot off to the side, then swaps the reference
  with `revision++`. Consumers hold `{ snapshot, revision }`; any anchor
  carrying an older revision resolves via nearest surviving segment or is
  dropped. No incremental line patching in v1 — rebuild is O(total expanded
  lines), already bounded by the depth-5 / 512 KB / cycle guards, so
  line-number shifts from edits are absorbed by construction, not patched.
- Trigger matrix (every path that can desync the map rebuilds it):
  parent keystrokes → debounced with the preview rebuild (reuse cached
  include texts, re-fetch only paths whose `hashText` changed); included-file
  watcher fire → re-read that file, rebuild, restore anchor by virtual line;
  embed on/off or diagram toggles → rebuild or retag pass;
  `openPath`/`loadFixture` → full rebuild from scratch.
- Races: overlapping async re-reads carry a generation counter; a rebuild
  that finishes stale is discarded, never swapped in. External change to the
  parent while dirty keeps today's conflict-banner flow — the map rebuilds
  only after the user picks Reload / Keep editing, never underneath a dirty
  editor.
- Write-back boundary: autosave writes the parent path only; the editor pane
  holds parent text only; includes stay read-only in the parent view. There
  is no cross-file write mapping in v1 — opening an included file for edit
  means `openPath` on it, which builds a fresh virtual doc rooted there
  (clean recursion, same code path as any file open).
- Test face: Phase-0 laws gain `rebuild determinism` (same inputs →
  deep-equal snapshots), `anchor stability` (no-op rebuild preserves every
  virtual line), and `external-change simulation` (mutate one include text →
  only its segments shift, all parent segments identical).

## 3. Consumers migration (phased)
### Phase 0 — Test harness first (pins the bug)

- Scope: failing-first coverage only, no behavior change. Add `web/src/lib/virtualDoc.test.js` (vitest) + Playwright pins in `e2e/verify.js` (or scratch → promote): (a) outline highlight follows scroll across an include boundary; (b) click-to-heading scrolls to the right element and highlight sticks after a scroll event; (c) mixed parent+included headings order correctly (DOM order == virtual order).
- Unit laws (fast-check, per AGENTS.md): roundtrip `virtual→(path,src)→virtual`; totality (every virtual line maps); ordering (segments sorted, headings in virtual order); idempotence (rebuild on unchanged inputs is deep-equal); hygiene (error placeholders contribute zero lines, never shift siblings).
- Done: new suites fail on current code (mutation check: break builder → laws fail), pass after Phase 1. Left-outs: no App.svelte behavior edits.

### Phase 1 — Outline (`refreshSidebar`, `updateSidebarActive`, `scrollToHeading`)

- Scope: `refreshSidebar` builds `outlineItems` from `virtualDoc.headings` (sort by `virtualLine`, keep DOM `el` ref by `elKey`), storing both `vLine` and `{ path, srcLine }`. `updateSidebarActive` compares `getPreviewTopSourceLine().vLine` against `h.vLine`. `scrollToHeading` scrolls geometrically (unchanged) but stamps `activeHeadingLine = item.vLine`.
- Done: the three Phase-0 e2e pins pass; highlight stable across include boundary in both scroll directions. Left-outs: anchors, comments, editor sync still on old path.

### Phase 2 — Scroll sync / anchors (`getPreviewTopSourceLine`, `captureAnchor`/`restoreAnchor`, `noteRestAnchor`)

- Scope: stop filtering out `.include-root`; tag each `[data-source-line]` element at refresh time with its `data-virtual-line` (parent elements: identity; included: looked up via owning segment + `srcLine`). `getPreviewTopSourceLine`/`captureAnchor` return `{ vLine, frac }`; `restoreAnchor` resolves `vLine → element` (nearest surviving segment on stale revision). `programmaticScroll`/`syncUntil` discipline unchanged.
- Done: reload/scroll-position restore works when the anchor is inside an include; `noteRestAnchor` survives include edits. Left-outs: comment cards, editor sync.

### Phase 3 — Comments (`refreshSidebar` critic/obsidian/HTML builders, `findAnchorForLine`, `scrollToComment`, `updateSidebarActive` comment half)

- Scope: audit + migrate the three builders: critic `line` (currently parent-`text` offset only) gains `path` resolution — comments lexed from parent text stay parent-pathed; HTML-comment regex and obsidian `closest('[data-source-line]')` inside `.include-root` resolve via the owning segment to `(path, srcLine, vLine)`. `findAnchorForLine(line)` → `findAnchorForVirtualLine(vLine)`; `scrollToComment` and comment half of `updateSidebarActive` compare `vLine`.
- Done: comment highlight tracks scroll across includes; clicking a comment inside an include scrolls to its rendered chip/anchor. Left-outs: editor sync; read-only editing of includes unchanged.

### Phase 4 — Editor sync (`syncEditorToPreview`, `syncPreviewToEditor`)

- Scope: `syncEditorToPreview` maps editor `srcLine → vLine` (parent path only) then brackets in virtual space so preview scrolls past includes proportionally; `syncPreviewToEditor` maps `vLine → (path, srcLine)` and only scrolls the editor when `path == currentPath`, otherwise no-ops (or flashes the include header — per open question Q2).
- Done: editing the parent scrolls the preview monotonically through included regions; preview→editor never jumps to a wrong parent line when the preview top is inside an include. Left-outs: click-to-edit inside includes (stays read-only), virtual gutter rendering.

## 4. Strategy — rejected alternatives + verified blockers

- (a) Pure-geometric highlight (order index only: active = last heading above viewport top, no lines). Rejected: fixes highlight flicker but leaves every line-consuming feature broken — `findAnchorForLine` fallbacks, `syncPreviewToEditor`, comment `line` sorting, and any future click-to-edit still mix coordinate systems. Ordering without identity also breaks under the second `renderDiagrams` pass (diagram placeholders change geometry without changing order keys).
- (b) Parent-anchor stamping (placeholder line + fractional offset for included headings). Rejected: fragile — offsets invalidate on any parent edit above the placeholder, on include-file growth, and on collapsed/disabled embeds; nested includes need recursive fractions; `restoreAnchor` across file-watch reloads has no stable target. Cheap now, permanent drift later.
- Composite/virtual won (user decision): one exact mapping all consumers share; headings, comments, and anchors become total functions of `vLine`. Cost is the `fillIncludes` return-shape change and the `data-virtual-line` tagging pass — both conflict-local to the toolbar worker's `App.svelte` edits (rebase per phase; keep `virtualDoc.js` DOM-free so it never conflicts).

Verified blockers (read from tree, not assumed): `loadText` double-`renderDiagrams` sandwich around `fillIncludes` (lines 155–160); depth guard `depth >= 5`, 512 KB cap, `visited` cycle set, `.mmd`-as-fenced-mermaid wrap (lines 1123–1149); `.include-root` filter-outs in all five scroll/sync helpers (lines 204, 218, 234, 259, 300); mixed-system `outlineItems` build (line 339) vs parent-system `topLine` compare (line 317); `scrollToHeading` stamping child coords (line 449–455).

## 5. Risks / blockers

- Performance: mapping build is linear in total expanded lines; existing guards (depth 5, 512 KB/file, `visited` set) bound it. Mitigation: rebuild debounced with preview (350 ms path), skip re-read of unchanged includes via `hashText` memo, cap `data-virtual-line` tagging to one pass in `refreshSidebar`.
- Nested includes: recursion already threads `nestedVisited`/`nestedBaseDir` — builder mirrors that order (pre-order splice). Risk ispath resolution drift (`resolvePathAgainst`) — reuse its result, never re-resolve.
- Cycles / errors / ditaa-disabled placeholders: zero-length error segments preserve ordering; headings never emitted for them.
- Second `renderDiagrams` pass + `diagramCache`: keyed on code text, unaffected by virtual lines; `elKey` join (not line numbers) keeps heading↔element linkage stable when diagrams resize.
- Toolbar-worker rebase: `App.svelte` churn is the top conflict risk. Mitigation: new logic in `virtualDoc.js`; `App.svelte` diffs limited to call sites listed in §3; land Phase 0 (no behavior change) first.

## 6. Open questions for the user (max 3)

1. Click-to-edit on included headings is read-only today — keep read-only (Phase 4 no-ops/flashes header), or open the included file at `srcLine`?
2. When preview-top is inside an include, should `syncPreviewToEditor` hold the editor at the placeholder line or freeze editor sync until preview returns to parent content?
3. Should the outline show source-file badges per heading (e.g. `basename(path)` chip for included headings), or stay visually flat in v1?

## 7. Decisions (recorded 2026-12-04 — supersede §6 where they overlap)

- **Editor pane removed (user decision).** Glimpse becomes viewer + review
  annotator; markup only via the rendered view mapped onto source files.
  No freeform typing. Consequences: DELETE composite Phase 4 (editor sync)
  — do not build it; virtual-doc consumers are outline, scroll anchors,
  comments only; drop the editor-sync rows from §2.3; remove CodeMirror
  deps (`@codemirror/*`, `svelte-codemirror-editor`), `viewMode` state +
  toggle + keybinding + persisted value (normalize stored `'split'` to
  preview), both scroll-sync functions, gutter theme, editor-selection
  markup paths and the Review menu "(editor)" variants; replace
  editor-case e2e pins with preview-only equivalents. Autosave/conflict/
  save stay (transforms still dirty the file). Sequencing: editor removal
  lands BEFORE composite Phases 1–3 (it deletes half the consumers).
  Blocked behind the toolbar worker (same-file conflict).
- **Comment/annotation dialogs unified (user decision).** Add/reply/insert
  already use the popup dialog (`commentDialog` modes); *editing* an
  existing comment is still an inline sidebar textarea (`startEditComment`/
  `saveEditComment`). Unify: route edit through the same dialog (mode
  `'edit'`, prefilled author + text), so every annotation write — add,
  reply, edit, insert — is one dialog component mapped to source lines via
  the virtual doc. Rendered-view CRUD stays complete without the editor:
  click/​select placement, dialog authoring, context-menu + card actions.
  E2E: extend dialog focus/tab-cycle pins to edit mode.
- §6 Q1/Q2 (click-to-edit, editor-hold) are dissolved by editor removal —
  included headings stay read-only, preview-only. Q3 (outline file badges)
  stands; default stays flat in v1.
