// @ts-check
// Pure helpers for CriticMarkup comments ({>> ... <<}), depth-aware.
//
// parseCommentTree(source): array of top-level comment nodes:
//   { start, end, innerStart, innerEnd, inner, children: [...] }
// where start/end are offsets in source (inclusive of markers).
//
// Code blocks (fenced) are masked so markers inside them are ignored.

/**
 * @param {string} src
 * @returns {string}
 */
export function maskCodeBlocks(src) {
  return src.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, /** @param {string} block */ (block) => block.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, /** @param {string} block */ (block) => block.replace(/[^\n]/g, ' '))
}

/**
 * @typedef {{ start: number, end: number, innerStart: number, innerEnd: number, inner: string, children: CommentNode[] }} CommentNode
 * @param {string} source
 * @returns {CommentNode[]}
 */
export function parseCommentTree(source) {
  const src = maskCodeBlocks(String(source || ''))
  const roots = []
  /** @type {any[]} */
  const stack = []
  let i = 0
  while (i < src.length) {
    if (src.startsWith('{>>', i)) {
      stack.push({ start: i, innerStart: i + 3, children: [] })
      i += 3
    } else if (src.startsWith('<<}', i)) {
      if (stack.length) {
        const top = stack.pop()
        if (!top) { i += 3; continue }
        const node = {
          start: top.start,
          end: i + 3,
          innerStart: top.innerStart,
          innerEnd: i,
          inner: src.slice(top.innerStart, i),
          children: top.children || [],
        }
        if (stack.length) {
          const parent = stack[stack.length - 1]
          if (parent) parent.children.push(node)
        } else roots.push(node)
      }
      i += 3
    } else {
      i++
    }
  }
  return roots
}

/**
 * @param {string} inner
 * @returns {string}
 */
export function stripNestedComments(inner) {
  return String(inner || '').replace(/\{>>/g, '').replace(/<<\}/g, '')
}

/**
 * @param {CommentNode} node
 * @returns {string}
 */
export function ownCommentText(node) {
  if (!node) return ''
  const inner = String(node.inner || '')
  const children = Array.isArray(node.children) ? node.children : []
  // remove each child's range from inner, then collapse whitespace at seams
  const ranges = children.map((c) => [c.start - node.innerStart, c.end - node.innerStart]).sort((a, b) => a[0] - b[0])
  let result = ''
  let last = 0
  for (const [s, e] of ranges) {
    result += inner.slice(last, s)
    last = Math.max(last, e)
  }
  result += inner.slice(last)
  // collapse whitespace (including newlines) at seams
  result = result.replace(/[ \t]*\n[ \t]*/g, ' ').replace(/\s{2,}/g, ' ').trim()
  return result
}

/**
 * @param {string} source
 * @param {number} occurrence
 * @returns {{start:number,end:number,innerStart:number,innerEnd:number,inner:string,block:boolean}|null}
 */
export function findObsidianAt(source, occurrence) {
  const masked = maskCodeBlocks(source)
  let count = 0
  let i = 0
  while (i < masked.length) {
    let open = null
    let block = false
    if (masked.startsWith('%%%%', i)) { open = '%%%%'; block = true }
    else if (masked.startsWith('%%', i)) { open = '%%'; block = false }
    if (open) {
      const closeIndex = masked.indexOf(open, i + open.length)
      if (closeIndex !== -1) {
        if (count === occurrence) {
          return {
            start: i,
            end: closeIndex + open.length,
            innerStart: i + open.length,
            innerEnd: closeIndex,
            inner: source.slice(i + open.length, closeIndex),
            block,
          }
        }
        count++
        i = closeIndex + open.length
        continue
      }
    }
    i++
  }
  return null
}

/**
 * @param {string} source
 * @param {number} occurrence
 * @param {string} newInner
 * @returns {string}
 */
export function replaceObsidianAt(source, occurrence, newInner) {
  const node = findObsidianAt(source, occurrence)
  if (!node) return source
  return source.slice(0, node.innerStart) + newInner + source.slice(node.innerEnd)
}

/**
 * @param {string} source
 * @param {number} occurrence
 * @returns {string}
 */
export function removeObsidianAt(source, occurrence) {
  const node = findObsidianAt(source, occurrence)
  if (!node) return source
  return source.slice(0, node.start) + source.slice(node.end)
}

/**
 * @param {CommentNode[]} nodes
 * @param {CommentNode[]} [out]
 * @returns {CommentNode[]}
 */
export function flattenComments(nodes, out = []) {
  for (const n of nodes || []) {
    out.push(n)
    flattenComments(n.children, out)
  }
  return out
}

/**
 * @param {string} source
 * @param {number} pairIndex
 * @returns {CommentNode | null}
 */
export function findOuterAt(source, pairIndex) {
  const roots = parseCommentTree(source)
  const flat = flattenComments(roots)
  return flat[pairIndex] || null
}

/**
 * @param {string} source
 * @param {number} offset
 * @returns {CommentNode | null}
 */
export function findCommentNodeAtOffset(source, offset) {
  const roots = parseCommentTree(source)
  const flat = flattenComments(roots)
  let found = null
  for (const n of flat) {
    if (n.start <= offset && offset < n.end) found = n
  }
  return found
}

/**
 * @param {string} source
 * @param {number} pairIndex
 * @param {string} newInner
 * @returns {string}
 */
export function replaceOuterContent(source, pairIndex, newInner) {
  const node = findOuterAt(source, pairIndex)
  if (!node) return source
  return source.slice(0, node.innerStart) + newInner + source.slice(node.innerEnd)
}

/**
 * @param {string} source
 * @param {number} pairIndex
 * @returns {string}
 */
export function removeOuter(source, pairIndex) {
  const node = findOuterAt(source, pairIndex)
  if (!node) return source
  return source.slice(0, node.start) + source.slice(node.end)
}

/**
 * @param {string} source
 * @param {number} pairIndex
 * @param {string} [inner]
 * @returns {string}
 */
export function insertReplyInside(source, pairIndex, inner = '{>> <<}') {
  const node = findOuterAt(source, pairIndex)
  if (!node) return source
  return source.slice(0, node.innerEnd) + ' ' + inner + source.slice(node.innerEnd)
}