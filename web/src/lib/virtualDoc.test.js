import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import {
  buildVirtualDoc,
  clampVirtualLine,
  isMmdPath,
  parseHeadings,
  resolveAllSourceLines,
  resolveSourceLine,
  resolveVirtualLine,
} from './virtualDoc.js'

// A doc is parent lines plus include slots. Text lines are heading-safe by
// construction ('para ...' can never lex as ATX/setext/fence/frontmatter).
const textLineArb = fc.base64String({ minLength: 1, maxLength: 12 }).map((s) => 'para ' + s)
const headLineArb = fc.integer({ min: 0, max: 999 }).map((n) => '# Heading ' + n)
const subLineArb = fc.integer({ min: 0, max: 999 }).map((n) => '## Sub ' + n)
const lineArb = fc.oneof(
  { weight: 3, arbitrary: textLineArb },
  { weight: 1, arbitrary: fc.constant('') },
  { weight: 2, arbitrary: headLineArb },
  { weight: 1, arbitrary: subLineArb },
)

const docArb = fc.record({
  parentLines: fc.array(lineArb, { minLength: 1, maxLength: 30 }),
  includes: fc.array(
    fc.record({
      slot: fc.integer({ min: 0, max: 29 }),
      name: fc.base64String({ minLength: 1, maxLength: 6 }),
      childLines: fc.array(lineArb, { minLength: 1, maxLength: 10 }),
      error: fc.boolean(),
      nested: fc.boolean(),
      gslot: fc.integer({ min: 0, max: 9 }),
      grandChildLines: fc.array(lineArb, { minLength: 1, maxLength: 6 }),
    }),
    { maxLength: 3 },
  ),
})

// Realistic inputs: a placeholder always sits on its own `[...]` line (the
// markdown split plugin degrades includes inside headings to links, so a
// placeholder line is never a heading line). Slots are rewritten to
// placeholder text; nested children get the same treatment.
function docToInputs(doc) {
  const parentLines = doc.parentLines.slice()
  const slotOf = (i) => ((doc.includes[i].slot % parentLines.length) + parentLines.length) % parentLines.length
  const tree = doc.includes.map((inc, i) => {
    const path = 'inc-' + i + '-' + inc.name + '.md'
    const childLines = inc.childLines.slice()
    let children = []
    if (!inc.error && inc.nested && childLines.length > 0 && inc.grandChildLines.length > 0) {
      const gslot = ((inc.gslot % childLines.length) + childLines.length) % childLines.length
      childLines[gslot] = '[!sub-' + i + '.md]'
      children = [
        {
          path: 'sub-' + i + '.md',
          parentLine: gslot,
          srcText: inc.grandChildLines.join('\n'),
          error: null,
          children: [],
        },
      ]
    }
    return {
      path,
      parentLine: slotOf(i),
      srcText: inc.error ? null : childLines.join('\n'),
      error: inc.error ? 'could not read: ' + path : null,
      children,
    }
  })
  const atSlot = new Map()
  tree.forEach((node) => {
    if (!atSlot.has(node.parentLine)) atSlot.set(node.parentLine, [])
    atSlot.get(node.parentLine).push('[!' + node.path + ']')
  })
  for (const [slot, refs] of atSlot) parentLines[slot] = refs.join(' ')
  return { text: parentLines.join('\n'), tree }
}

const stripRevision = (doc) => ({ ...doc, revision: 0 })

describe('virtualDoc builder laws', () => {
  it('roundtrip law: every virtual line resolves to (path, src) and back', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const { text, tree } = docToInputs(doc)
        const vd = buildVirtualDoc(text, tree, 'parent.md')
        for (let v = 0; v < vd.virtualLength; v++) {
          const loc = resolveVirtualLine(vd, v)
          if (!loc) return false
          const back = resolveAllSourceLines(vd, loc.path, loc.srcLine)
          if (!back.includes(v)) return false
        }
        return true
      }),
      { numRuns: 300 },
    )
  })

  it('totality law: every virtual line in range maps to a real location', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const { text, tree } = docToInputs(doc)
        const vd = buildVirtualDoc(text, tree, 'parent.md')
        for (let v = 0; v < vd.virtualLength; v++) {
          if (resolveVirtualLine(vd, v) === null) return false
        }
        return true
      }),
      { numRuns: 300 },
    )
  })

  it('ordering law: segments are sorted and non-overlapping, headings ascend', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const { text, tree } = docToInputs(doc)
        const vd = buildVirtualDoc(text, tree, 'parent.md')
        for (let i = 1; i < vd.segments.length; i++) {
          const prev = vd.segments[i - 1]
          const cur = vd.segments[i]
          if (prev.virtualStart > cur.virtualStart) return false
          if (prev.virtualEnd > cur.virtualStart) return false
          if (cur.virtualStart > cur.virtualEnd) return false
        }
        for (let i = 1; i < vd.headings.length; i++) {
          if (vd.headings[i - 1].virtualLine >= vd.headings[i].virtualLine) return false
        }
        return vd.headings.every((h) => h.virtualLine >= 0 && h.virtualLine < vd.virtualLength)
      }),
      { numRuns: 300 },
    )
  })

  it('idempotence law: rebuilding on unchanged inputs is deep-equal modulo revision', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const { text, tree } = docToInputs(doc)
        const a = buildVirtualDoc(text, tree, 'parent.md')
        const b = buildVirtualDoc(text, tree, 'parent.md')
        return b.revision === a.revision + 1 && JSON.stringify(stripRevision(a)) === JSON.stringify(stripRevision(b))
      }),
      { numRuns: 300 },
    )
  })

  it('hygiene law: error placeholders contribute zero lines and shift nothing', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const { text, tree: full } = docToInputs(doc)
        const dropped = full.filter((n) => !n.error)
        const a = buildVirtualDoc(text, full, 'parent.md')
        const b = buildVirtualDoc(text, dropped, 'parent.md')
        if (a.virtualLength !== b.virtualLength) return false
        if (JSON.stringify(a.headings) !== JSON.stringify(b.headings)) return false
        // Mapping equality per virtual line: siblings resolve identically
        // whether or not the error marker sits between the segments.
        for (let v = 0; v < a.virtualLength; v++) {
          if (JSON.stringify(resolveVirtualLine(a, v)) !== JSON.stringify(resolveVirtualLine(b, v))) return false
        }
        return true
      }),
      { numRuns: 300 },
    )
  })

  it('length accounting law: virtualLength is exactly parent minus replaced plus spliced', () => {
    const expectedLength = (text, nodes) => {
      const lines = String(text ?? '').split('\n')
      let len = lines.length
      const byLine = new Map()
      for (const n of nodes || []) {
        if (!byLine.has(n.parentLine)) byLine.set(n.parentLine, [])
        byLine.get(n.parentLine).push(n)
      }
      for (const ns of byLine.values()) {
        const resolved = ns.filter((n) => !n.error && typeof n.srcText === 'string')
        if (resolved.length === 0) continue
        len -= 1 // the placeholder line is replaced by the splice
        for (const n of resolved) {
          len += isMmdPath(n.path)
            ? String(n.srcText).split('\n').length
            : expectedLength(n.srcText, n.children || [])
        }
      }
      return len
    }
    fc.assert(
      fc.property(docArb, (doc) => {
        const { text, tree } = docToInputs(doc)
        const vd = buildVirtualDoc(text, tree, 'parent.md')
        return vd.virtualLength === expectedLength(text, tree)
      }),
      { numRuns: 300 },
    )
  })

  it('anchor stability law: a no-op rebuild preserves every virtual line mapping', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const { text, tree } = docToInputs(doc)
        const a = buildVirtualDoc(text, tree, 'parent.md')
        const b = buildVirtualDoc(text, tree, 'parent.md')
        for (let v = 0; v < a.virtualLength; v++) {
          if (JSON.stringify(resolveVirtualLine(a, v)) !== JSON.stringify(resolveVirtualLine(b, v))) return false
        }
        return true
      }),
      { numRuns: 300 },
    )
  })

  it('external-change law: mutating one include shifts only its own segments', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const { text, tree } = docToInputs(doc)
        const target = tree.find((n) => !n.error && typeof n.srcText === 'string')
        if (!target) return true // vacuous only when nothing resolved; filtered below
        const before = buildVirtualDoc(text, tree, 'parent.md')
        target.srcText = target.srcText + '\npara appended\nextra tail'
        const after = buildVirtualDoc(text, tree, 'parent.md')
        const sig = (vd, path) =>
          vd.segments
            .filter((s) => s.path === path)
            .map((s) => [s.srcStart, s.srcEnd, s.virtualEnd - s.virtualStart])
        // every other file keeps identical src ranges and lengths
        for (const n of tree) {
          if (n === target || n.error) continue
          if (JSON.stringify(sig(before, n.path)) !== JSON.stringify(sig(after, n.path))) return false
        }
        // parent keeps identical src ranges and lengths (only offsets shift)
        if (JSON.stringify(sig(before, 'parent.md')) !== JSON.stringify(sig(after, 'parent.md'))) return false
        // the mutated file grew
        return after.virtualLength > before.virtualLength
      }),
      { numRuns: 300 },
    )
  })

  it('anchor clamp law: nearest surviving line is in range, identity when live', () => {
    fc.assert(
      fc.property(docArb, fc.integer({ min: -50, max: 100 }), (doc, v) => {
        const { text, tree } = docToInputs(doc)
        const vd = buildVirtualDoc(text, tree, 'parent.md')
        const c = clampVirtualLine(vd, v)
        if (c == null || !Number.isInteger(c)) return false
        if (c < 0 || c >= vd.virtualLength) return false
        if (v >= 0 && v < vd.virtualLength && c !== v) return false
        if (v < 0 && c !== 0) return false
        if (v >= vd.virtualLength && c !== vd.virtualLength - 1) return false
        // The clamped target always resolves: segments cover the live range
        // contiguously (error markers are zero-length, never holes).
        return resolveVirtualLine(vd, c) !== null
      }),
      { numRuns: 300 },
    )
  })

  it('anchor clamp boundary: null on empty docs and non-finite input', () => {
    expect(clampVirtualLine({ virtualLength: 0 }, 3)).toBe(null)
    expect(clampVirtualLine(null, 3)).toBe(null)
    const vd = buildVirtualDoc('# A', [], 'p.md')
    expect(clampVirtualLine(vd, NaN)).toBe(null)
    expect(clampVirtualLine(vd, 0)).toBe(0)
    expect(clampVirtualLine(vd, 999)).toBe(vd.virtualLength - 1)
  })

  it('boundary: empty parent with no includes is one empty line', () => {
    const vd = buildVirtualDoc('', [], 'parent.md')
    expect(vd.virtualLength).toBe(1)
    expect(vd.segments).toHaveLength(1)
    expect(vd.headings).toHaveLength(0)
    expect(resolveVirtualLine(vd, 0)).toEqual({ path: 'parent.md', srcLine: 0 })
  })

  it('boundary: nested includes splice in pre-order, deepest headings resolve', () => {
    const tree = [
      {
        path: 'a.md',
        parentLine: 2,
        srcText: '# A one\n\na body',
        error: null,
        children: [{ path: 'b.md', parentLine: 2, srcText: '# B deep\n\nb body', error: null, children: [] }],
      },
    ]
    const vd = buildVirtualDoc('# Top\n\n[!a.md]\n\n# Tail', tree, 'parent.md')
    expect(vd.headings.map((h) => h.text)).toEqual(['Top', 'A one', 'B deep', 'Tail'])
    expect(vd.headings.map((h) => h.path)).toEqual(['parent.md', 'a.md', 'b.md', 'parent.md'])
    const deep = vd.headings.find((h) => h.text === 'B deep')
    expect(resolveSourceLine(vd, 'b.md', 0)).toBe(deep.virtualLine)
    expect(resolveVirtualLine(vd, deep.virtualLine)).toEqual({ path: 'b.md', srcLine: 0 })
  })

  it('boundary: duplicate includes resolve per occurrence', () => {
    const tree = [
      { path: 'dup.md', parentLine: 1, srcText: '# Dup\n\nbody', error: null, children: [] },
      { path: 'dup.md', parentLine: 3, srcText: '# Dup\n\nbody', error: null, children: [] },
    ]
    const vd = buildVirtualDoc('# P\n\n[!dup.md]\n\n[!dup.md]', tree, 'parent.md')
    const hits = resolveAllSourceLines(vd, 'dup.md', 0)
    expect(hits).toHaveLength(2)
    expect(hits[0]).toBeLessThan(hits[1])
    expect(vd.headings.filter((h) => h.text === 'Dup')).toHaveLength(2)
  })

  it('boundary: .mmd includes contribute a synthetic block with no headings', () => {
    const tree = [{ path: 'flow.mmd', parentLine: 1, srcText: 'A-->B', error: null, children: [] }]
    const vd = buildVirtualDoc('# P\n\n[!flow.mmd]\n\n# Q', tree, 'parent.md')
    expect(vd.headings.map((h) => h.text)).toEqual(['P', 'Q'])
    const synth = vd.segments.filter((s) => s.path === 'flow.mmd')
    expect(synth).toHaveLength(1)
    expect(synth[0].synthetic).toBe(true)
  })

  it('boundary: headings inside fenced code and frontmatter are not headings', () => {
    const text = '---\ntitle: x\n---\n\n# Real\n\n```\n# Not a heading\n```\n\nSetext?\n===\n\n#nope\n\n# Yes'
    const heads = parseHeadings(text, 'p.md')
    expect(heads.map((h) => h.text)).toEqual(['Real', 'Setext?', 'Yes'])
    expect(heads.map((h) => h.srcLine)).toEqual([4, 10, 15])
  })
})
