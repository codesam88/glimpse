// @ts-check
// Include-scoped block ranges for review writes inside transcluded regions.
//
// The parent `blockSourceRange` (App.svelte) derives a block's
// { startLine, endLine } from the next `[data-source-line]` element in the
// whole preview. Inside an `.include-root` that coordinate space is the
// *included* file's, so the same next-block-end logic must run against the
// included file's own line sequence and total — never the parent text. This
// module is that pure computation: DOM-free, unit-checked with fast-check
// laws, reused by every include write path (marking, comments, accept/reject).

/**
 * Next-block-end range within one included file.
 *
 * @param {number[]} allSrcLines data-source-line values in DOM order within
 *   a single `.include-root`
 * @param {number} index position of the target block in `allSrcLines`
 * @param {number} totalLines number of lines in the included file
 * @returns {{ startLine: number, endLine: number } | null}
 */
export function blockRangeInLines(allSrcLines, index, totalLines) {
  if (!Array.isArray(allSrcLines) || !Number.isInteger(index) || index < 0 || index >= allSrcLines.length) {
    return null
  }
  const startLine = allSrcLines[index]
  if (!Number.isInteger(startLine)) return null
  let endLine = totalLines
  if (index < allSrcLines.length - 1) {
    endLine = allSrcLines[index + 1]
  }
  if (!Number.isInteger(endLine) || endLine <= startLine) {
    // Truncated next line (foreign coordinate space leaking in, or a
    // last-line block): collapse to the single start line, mirroring the
    // parent truncate branch.
    endLine = startLine + 1
  }
  return { startLine, endLine }
}
