// @ts-check
// Composite / virtual document model (Phase 0/1).
//
// Pure module: no DOM, no Tauri, no deps. It builds one in-memory flattened
// copy of the parent document with transcluded includes spliced in, and maps
// every virtual line back to its (source path, source line).
//
// Replacement semantics mirror fillIncludes: a resolved include *replaces*
// its parent placeholder line with the included file's lines (recursively);
// an unresolvable include (cycle / depth / too-large / unreadable) keeps the
// parent line as identity and records a zero-length marker, preserving order
// without fabricating lines.
// `.mmd` includes map as one synthetic block (no headings).
//
// The snapshot is immutable and strictly derived: App.svelte rebuilds it from
// scratch after fillIncludes and atomically swaps the reference (revision++).
// No incremental patching in v1.

let docRevision = 0

/** @param {string} p */
export function isMmdPath(p) {
  return (String(p || '').split('.').pop() || '').toLowerCase() === 'mmd'
}

/**
 * @param {string} srcText
 * @param {string} path
 * @returns {{ srcLine: number, level: number, text: string, path: string }[]}
 */
export function parseHeadings(srcText, path) {
  const lines = String(srcText ?? '').split('\n')
  // Mirror markdown.js stripFrontmatter: metadata lines are blanked for
  // rendering, so they must not lex as headings (or shift alignment — they
  // don't, blanking preserves line numbers; we just skip the range).
  let fmEnd = -1
  if (/^(?:\uFEFF)?---[ \t]*\r?$/.test(lines[0] || '')) {
    const scanEnd = Math.min(lines.length, 50)
    for (let i = 1; i < scanEnd; i++) {
      if (/^---[ \t]*\r?$/.test(lines[i])) { fmEnd = i; break }
    }
  }
  const out = []
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  // Last text line eligible as a setext underline target.
  let candidate = null
  for (let i = 0; i < lines.length; i++) {
    if (i <= fmEnd) continue
    const raw = lines[i].replace(/\r$/, '')
    const fenceM = raw.match(/^(\s{0,3})(`{3,}|~{3,})/)
    if (fenceM) {
      const ch = fenceM[2][0]
      const len = fenceM[2].length
      if (!inFence) {
        inFence = true
        fenceChar = ch
        fenceLen = len
      } else if (ch === fenceChar && len >= fenceLen) {
        inFence = false
        fenceChar = ''
        fenceLen = 0
      }
      candidate = null
      continue
    }
    if (inFence) continue
    if (!raw.trim()) {
      candidate = null
      continue
    }
    const stripped = raw.replace(/^(\s{0,3}>\s?)+/, '')
    // Setext underline applies to the pending candidate text line.
    const setextM = raw.match(/^\s{0,3}(=+|-+)\s*$/)
    if (setextM && candidate) {
      out.push({
        srcLine: candidate.index,
        level: setextM[1][0] === '=' ? 1 : 2,
        text: candidate.text,
        path,
      })
      candidate = null
      continue
    }
    const atxM = stripped.match(/^ {0,3}(#{1,6})(?:\s+|$)(.*)$/)
    if (atxM) {
      const text = atxM[2].replace(/\s+#+\s*$/, '').trim()
      out.push({ srcLine: i, level: atxM[1].length, text, path })
      candidate = null
      continue
    }
    candidate = { index: i, text: stripped.trim() }
  }
  return out
}

/**
 * @typedef {object} VirtualDoc
 * @property {{ virtualStart: number, virtualEnd: number, path: string, srcStart: number, srcEnd: number, error?: string, synthetic?: boolean }[]} segments
 * @property {{ virtualLine: number, path: string, srcLine: number, level: number, text: string }[]} headings
 * @property {number} virtualLength
 * @property {number} revision
 * @property {string} path
 */

/**
 * @typedef {object} IncludeNode
 * @property {string} path
 * @property {number} parentLine
 * @property {string | null} srcText
 * @property {string | null} [error]
 * @property {IncludeNode[]} [children]
 */

/**
 * @param {string} text
 * @param {string} path
 * @param {IncludeNode[]} nodes
 * @returns {{ segments: VirtualDoc['segments'], headings: VirtualDoc['headings'], length: number }}
 */
function spliceText(text, path, nodes) {
  const lines = String(text ?? '').split('\n')
  const byLine = new Map()
  for (const node of nodes || []) {
    let line = Number(node.parentLine)
    if (!Number.isFinite(line)) line = lines.length
    line = Math.max(0, Math.min(lines.length, Math.floor(line)))
    if (!byLine.has(line)) byLine.set(line, [])
    byLine.get(line).push(node)
  }
  const ownByLine = new Map()
  for (const h of parseHeadings(text, path)) {
    if (!ownByLine.has(h.srcLine)) ownByLine.set(h.srcLine, [])
    ownByLine.get(h.srcLine).push(h)
  }
  const segments = /** @type {VirtualDoc['segments']} */ ([])
  const headings = /** @type {VirtualDoc['headings']} */ ([])
  let v = 0
  /** @param {number} from @param {number} to */
  const flushIdentity = (from, to) => {
    if (to <= from) return
    segments.push({ virtualStart: v, virtualEnd: v + (to - from), path, srcStart: from, srcEnd: to })
    for (let j = from; j < to; j++) {
      for (const h of ownByLine.get(j) || []) {
        headings.push({ virtualLine: v + (j - from), path: h.path, srcLine: h.srcLine, level: h.level, text: h.text })
      }
    }
    v += to - from
  }
  let runStart = 0
  for (let i = 0; i <= lines.length; i++) {
    const at = byLine.get(i)
    if (i < lines.length && !at) continue
    flushIdentity(runStart, i)
    if (at) {
      // A resolved include replaces its placeholder line; an error keeps the
      // parent line as identity and only records a zero-length marker, so
      // error placeholders never shift siblings.
      const anyResolved = at.some((/** @type {IncludeNode} */ n) => !n.error && typeof n.srcText === 'string')
      if (i < lines.length) runStart = anyResolved ? i + 1 : i
      for (const node of at) {
        if (node.error || typeof node.srcText !== 'string') {
          segments.push({
            virtualStart: v,
            virtualEnd: v,
            path: node.path,
            srcStart: 0,
            srcEnd: 0,
            error: node.error || 'unreadable',
          })
          continue
        }
        if (isMmdPath(node.path)) {
          const count = String(node.srcText).split('\n').length
          segments.push({
            virtualStart: v,
            virtualEnd: v + count,
            path: node.path,
            srcStart: 0,
            srcEnd: count,
            synthetic: true,
          })
          v += count
          continue
        }
        const child = spliceText(node.srcText, node.path, node.children || [])
        for (const s of child.segments) {
          segments.push({ ...s, virtualStart: s.virtualStart + v, virtualEnd: s.virtualEnd + v })
        }
        for (const h of child.headings) {
          headings.push({ ...h, virtualLine: h.virtualLine + v })
        }
        v += child.length
      }
    }
    if (i >= lines.length) break
  }
  return { segments, headings, length: v }
}

/**
 * @param {string} parentText
 * @param {IncludeNode[]} includeTree
 * @param {string} [parentPath]
 */
export function buildVirtualDoc(parentText, includeTree, parentPath) {
  const rootPath = parentPath || 'parent'
  const { segments, headings, length } = spliceText(parentText, rootPath, includeTree || [])
  docRevision += 1
  return { segments, headings, virtualLength: length, revision: docRevision, path: rootPath }
}

/**
 * Nearest surviving virtual line: clamps a possibly-stale anchor (older
 * revision after edits) into the live range. Segments cover
 * [0, virtualLength) contiguously — error markers are zero-length, never
 * holes — so clamping is the total fallback. Null on empty/non-finite input.
 *
 * @param {VirtualDoc} doc
 * @param {number} vLine
 */
export function clampVirtualLine(doc, vLine) {
  if (!doc || !Number.isFinite(vLine) || !(doc.virtualLength > 0)) return null
  return Math.max(0, Math.min(doc.virtualLength - 1, Math.floor(vLine)))
}

/**
 * @param {VirtualDoc} doc
 * @param {number} vLine
 */
export function resolveVirtualLine(doc, vLine) {
  if (!doc || !Number.isInteger(vLine) || vLine < 0 || vLine >= doc.virtualLength) return null
  for (const s of doc.segments) {
    if (s.virtualStart <= vLine && vLine < s.virtualEnd) {
      return { path: s.path, srcLine: s.srcStart + (vLine - s.virtualStart) }
    }
  }
  return null
}

/**
 * Every virtual line carrying (path, srcLine), ascending. Occurrence index
 * into this array joins duplicate includes (same file spliced twice).
 *
 * @param {VirtualDoc} doc
 * @param {string} path
 * @param {number} srcLine
 */
export function resolveAllSourceLines(doc, path, srcLine) {
  if (!doc || typeof srcLine !== 'number' || isNaN(srcLine)) return []
  const out = []
  for (const s of doc.segments) {
    if (s.path === path && s.srcStart <= srcLine && srcLine < s.srcEnd && s.virtualStart < s.virtualEnd) {
      out.push(s.virtualStart + (srcLine - s.srcStart))
    }
  }
  return out
}

/**
 * @param {VirtualDoc} doc
 * @param {string} path
 * @param {number} srcLine
 */
export function resolveSourceLine(doc, path, srcLine) {
  const all = resolveAllSourceLines(doc, path, srcLine)
  return all.length ? all[0] : null
}
