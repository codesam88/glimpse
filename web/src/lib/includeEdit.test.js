import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { blockRangeInLines } from './includeEdit.js'

// Laws for the include-scoped block range: the same next-block-end semantics
// as App.blockSourceRange, but computed against the *included* file's lines
// (its own [data-source-line] sequence within one .include-root) instead of
// the parent text.
describe('blockRangeInLines laws', () => {
  it('returns null for an out-of-range index', () => {
    expect(blockRangeInLines([0, 2, 5], -1, 6)).toBeNull()
    expect(blockRangeInLines([0, 2, 5], 3, 6)).toBeNull()
    expect(blockRangeInLines([], 0, 4)).toBeNull()
  })

  const rangeInput = () =>
    fc.array(fc.integer({ min: 0, max: 40 }), { minLength: 1, maxLength: 12 }).chain((srcLines) =>
      fc.record({
        srcLines: fc.constant(srcLines),
        idx: fc.integer({ min: 0, max: srcLines.length - 1 }),
        extra: fc.integer({ min: 0, max: 10 }),
      }))

  it('preserves the target start line', () => {
    fc.assert(fc.property(
      rangeInput(),
      ({ srcLines, idx }) => {
        const r = blockRangeInLines(srcLines, idx, 60)
        if (!Number.isInteger(srcLines[idx])) return r === null
        return r !== null && r.startLine === srcLines[idx]
      },
    ), { numRuns: 500 })
  })

  it('end line is always past the start line and within the file', () => {
    fc.assert(fc.property(
      rangeInput(),
      ({ srcLines, idx, extra }) => {
        // Faithful inputs: the total covers every emitted source line.
        const total = Math.max(...srcLines, 0) + 1 + extra
        const r = blockRangeInLines(srcLines, idx, total)
        if (r === null) return !Number.isInteger(srcLines[idx])
        return r.endLine > r.startLine && r.endLine <= total
      },
    ), { numRuns: 500 })
  })

  it('end line is the next block start, or the file end for the last block', () => {
    expect(blockRangeInLines([0, 4, 9], 0, 12)).toEqual({ startLine: 0, endLine: 4 })
    expect(blockRangeInLines([0, 4, 9], 1, 12)).toEqual({ startLine: 4, endLine: 9 })
    expect(blockRangeInLines([0, 4, 9], 2, 12)).toEqual({ startLine: 9, endLine: 12 })
  })

  it('a truncated next line (wrong coordinate space) falls back to startLine + 1', () => {
    // Mirrors the parent truncate branch: a next element at/below the start
    // line (e.g. a foreign 0-based line leaking in) must not widen the chunk
    // backwards — it collapses to the single start line.
    expect(blockRangeInLines([7, 0], 0, 12)).toEqual({ startLine: 7, endLine: 8 })
    expect(blockRangeInLines([7, 7], 0, 12)).toEqual({ startLine: 7, endLine: 8 })
  })

  it('single-block include spans to the file end', () => {
    expect(blockRangeInLines([3], 0, 10)).toEqual({ startLine: 3, endLine: 10 })
  })
})
