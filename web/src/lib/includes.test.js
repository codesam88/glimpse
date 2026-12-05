import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import {
  INCLUDE_MAX_BYTES,
  INCLUDE_MAX_DEPTH,
  includeInnerMarkdown,
  includeNestedBaseDir,
  includeSizeError,
  includeTraversalError,
} from './includes.js'

describe('include guard laws', () => {
  it('cycle law: a visited path is rejected before any other check', () => {
    fc.assert(fc.property(
      fc.string({ minLength: 1 }),
      fc.integer({ min: 0, max: INCLUDE_MAX_DEPTH - 1 }),
      (resolved, depth) => {
        const visited = new Set(['other.md', resolved])
        return includeTraversalError(resolved, visited, depth) === 'cycle: ' + resolved
      },
    ), { numRuns: 300 })
  })

  it('cycle law: an unvisited path is not reported as a cycle', () => {
    fc.assert(fc.property(
      fc.string({ minLength: 1 }),
      fc.integer({ min: 0, max: INCLUDE_MAX_DEPTH - 1 }),
      (resolved, depth) => includeTraversalError(resolved, new Set(['other.md']), depth) === null,
    ), { numRuns: 300 })
  })

  it('depth law: depth >= max is rejected, below max is allowed', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 20 }), (depth) => {
      const atLimit = depth >= INCLUDE_MAX_DEPTH
      const err = includeTraversalError('a.md', new Set(), depth)
      return atLimit
        ? err === 'max depth exceeded: a.md'
        : err === null
    }), { numRuns: 300 })
  })

  it('depth boundary: depth === maxDepth is the first rejected level', () => {
    expect(includeTraversalError('a.md', new Set(), INCLUDE_MAX_DEPTH - 1)).toBe(null)
    expect(includeTraversalError('a.md', new Set(), INCLUDE_MAX_DEPTH)).toBe('max depth exceeded: a.md')
  })

  it('size law: only content larger than the cap is rejected', () => {
    fc.assert(fc.property(
      fc.string({ maxLength: 2048 }),
      fc.integer({ min: 0, max: 2048 }),
      (content, maxBytes) => {
        const tooLarge = content.length > maxBytes
        const err = includeSizeError('a.md', content, maxBytes)
        return tooLarge ? err === 'file too large: a.md' : err === null
      },
    ), { numRuns: 300 })
  })

  it('size boundary: exactly maxBytes is allowed', () => {
    const exact = 'x'.repeat(INCLUDE_MAX_BYTES)
    expect(includeSizeError('a.md', exact)).toBe(null)
    expect(includeSizeError('a.md', exact + 'x')).toBe('file too large: a.md')
  })

  it('mmd law: .mmd content is fenced as mermaid, all other extensions are unchanged', () => {
    fc.assert(fc.property(fc.string(), fc.string({ minLength: 1 }), (resolved, content) => {
      const ext = (resolved.split('.').pop() || '').toLowerCase()
      const out = includeInnerMarkdown(resolved, content)
      return ext === 'mmd' ? out === '```mermaid\n' + content + '\n```' : out === content
    }), { numRuns: 300 })
  })

  it('mmd boundary: extension matching is case-insensitive', () => {
    expect(includeInnerMarkdown('flow.MMD', 'A-->B')).toBe('```mermaid\nA-->B\n```')
    expect(includeInnerMarkdown('flow.mmd', 'A-->B')).toBe('```mermaid\nA-->B\n```')
    expect(includeInnerMarkdown('flow.md', 'A-->B')).toBe('A-->B')
  })

  it('nested base dir keeps the trailing separator the resolver joins against', () => {
    expect(includeNestedBaseDir('docs/a.md')).toBe('docs/')
    expect(includeNestedBaseDir('a.md')).toBe('')
    expect(includeNestedBaseDir('docs\\sub\\a.md')).toBe('docs\\sub\\')
  })
})
