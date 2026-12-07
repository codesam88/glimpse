---
status: in-progress
priority: p1
area: web
---

# Selection-first review actions

## Problem
Armed review modes (click Highlight, then select text) are the wrong
interaction: marking should apply to the current selection, Insert/Comment
should open at the click point. Modes also forced badge/dismiss machinery
and editor-selection wrap paths that no longer fit a reader app.

## Decision (user-confirmed)
- Highlight/Delete act on the current preview selection, immediately. No
  selection (or collapsed) → status hint, no-op.
- Insert/Comment are click-to-place: open the dialog anchored at the click
  (collapsed selections included); existing selections are NOT consumed.
- Insert with a selection strikes first, then the dialog appends the
  addition right after (`{--old--}{++new++}`); cancel keeps the deletion.
- `reviewMode` state machine, mode badge, Escape-cancels-mode removed.
  Keyboard shortcuts keep their keys, run the new direct paths.
- Keep: transform/mapping machinery, include routing, undo, conflict
  guards, comment edit/reply/delete, dialogs, focus/tab-trap, e2e suite
  rewritten around the new flow (every mode-based pin replaced).

## Left-outs
- `wrapWithMarkers` unchanged; first-occurrence matching untouched (ledgered).
