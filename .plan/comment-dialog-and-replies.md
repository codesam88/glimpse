---
status: in-progress
priority: p1
area: web
---

# Comments: nested replies, dialog-based add, focus fix

## Problem

1. **Nested comments mangle the preview.** markdown-it-critic's comment rule
   is not nesting-aware: `{>>outer {>>inner<<} out<<}` renders
   `<span class="critic comment">outer <span …>inner</span></span> out&lt;&lt;} end`
   — the outer span closes early and ` out<<}` leaks as literal text. The
   parent comment box shows the nested content inline plus garbage.
2. **Sidebar shows everything flat and inline.** `refreshSidebar` reads
   `el.textContent` (nested text included) into one flat card list sorted by
   line — a comment embedded in a comment is not distinguishable as a reply.
3. **Focus lands on the wrong card after adding.** Comment ids are
   regenerated (`c-0…c-n`) on every refresh, so
   `commentItems.find((c) => !beforeIds.has(c.id))` collides with old ids and
   the fallback `filter((c) => c.line >= blockLine).pop()` picks the *last*
   comment at/below the block — often not the new one.
4. **Adding a comment has no entry UX.** Current flow inserts an empty
   `{>> <<}` and force-opens an inline textarea on some card (often the wrong
   one). User asks: dialog with author auto-filled, text field, OK/Cancel.

## Design

- **Preview rendering:** new depth-aware inline rule `critic_comment`
  (registered before markdown-it-critic's comment rule so it wins the
  `{>>` position): pre-scan for the matching `<<}` with a depth counter
  (code spans/fences already masked by the tokenizer); push
  `critic_comment_open`/`_close` tokens and let the parser recurse into the
  inner content, so nested comments become nested spans — no marker leakage.
  A stray `<<}` with no open comment stays literal; an unmatched `{>>`
  renders literal. Keep markdown-it-critic for insert/delete/mark/sub.
- **Sidebar threading:** top-level comments are `.critic.comment` not
  contained in another; nested ones become `replies: []` on the parent card.
  Parent excerpt excludes nested text (clone + strip). Flattened pre-order
  array kept in parallel for pair-index math (`criticIndexFor`).
- **Stable focus:** the add flow knows the absolute source offset of the
  inserted `{>>` marker; after applying, the focused card is the flattened
  comment node whose `start === markerOffset` (pure helper
  `findCommentNodeAtOffset` in comments.js). No id-diff heuristics.
- **Comment dialog:** modal (author + text, OK/Cancel; Enter = OK,
  Shift+Enter newline, Esc/backdrop = cancel). Author pre-filled from
  localStorage `commentAuthor`, persisted on OK. Used by note-mode placement
  and by Reply. Cancel = no document change. Empty text = OK disabled.
  Inline editing of existing cards unchanged.

## Out of scope

- Editing via dialog (inline edit stays), comment export, MRSF sidecars.
- Review of included files (still read-only in parent by design).

## Revision 2 — unified action routing (user decision)

One action per markup kind (`review.insert/strike/highlight/comment`); no
separate editor vs viewer variants anywhere (buttons, menu, shortcuts).

**Target routing** — evaluated when the action runs:
- Editor target iff the editor pane is visible (`viewMode === 'split'`) AND
  the CodeMirror view had focus at interaction start. Focus is snapshotted on
  window `pointerdown` (capture) — it fires before the click blurs the
  editor — and refreshed on keydown, so shortcuts behave the same way.
- Editor target → `wrapSelection(kind)` (existing: wrap selection; collapsed
  cursor inserts the placeholder pair and selects the placeholder text).
- Otherwise → preview target: engage the corresponding preview mode
  (highlight / delete / note=comment / insert), user marks text (or clicks,
  for note/insert) in the rendered pane; comment and insert open the dialog
  (§ Design); mouse click anywhere outside the preview text aborts the mode
  (except the mode-toggle buttons, badge ✕, and the comment dialog itself).
- Preview-only view stays fully functional in split view: preview marking
  works whenever the editor does not hold focus.

**Shortcut rebind**: Ctrl+H → `review.highlight`, Ctrl+N → `review.comment`,
Ctrl+D → `review.strike` (mode-only ids `review.highlightMode/noteMode/
deleteMode` are removed from keymap/META/runners).

**UI**: quickbar has the four markup icons (context-routed, active mode
highlighted); Review menu: Undo/Redo | Insert/Strike/Highlight/Comment |
Accept/Reject sel+all. The "Editor: …" group is dropped.

## Gates

Unit laws (nested render, offset lookup) with mutation checks; e2e for
nested display, dialog add/cancel/reply, and focus-on-new-card; full gate
set green.
