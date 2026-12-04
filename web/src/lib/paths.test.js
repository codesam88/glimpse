import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { dirname, normalizePath, resolvePathAgainst } from './paths.js'

describe('dirname', () => {
  it('resolves POSIX parents and leaves bare names alone', () => {
    expect(dirname('/home/user/doc.md')).toBe('/home/user')
    expect(dirname('docs/inc.md')).toBe('docs')
    expect(dirname('doc.md')).toBe('')
    expect(dirname('')).toBe('')
  })

  it('resolves Windows drive parents', () => {
    expect(dirname('C:\\a\\b.md')).toBe('C:\\a')
    expect(dirname('C:\\a\\b\\c.md')).toBe('C:\\a\\b')
    expect(dirname('C:\\doc.md')).toBe('C:')
  })

  it('law: the parent is the exact prefix before the last separator', () => {
    fc.assert(fc.property(
      fc.array(fc.stringMatching(/^[a-z]{1,6}$/), { minLength: 1, maxLength: 4 }),
      fc.stringMatching(/^[a-z]{1,6}\.md$/),
      fc.constantFrom('/', '\\'),
      (dirs, file, sep) => dirname(dirs.join(sep) + sep + file) === dirs.join(sep),
    ), { numRuns: 200 })
  })
})

describe('normalizePath', () => {
  it('collapses dot segments and duplicate separators', () => {
    expect(normalizePath('a//b/./c')).toBe('a/b/c')
    expect(normalizePath('a/../b')).toBe('b')
    expect(normalizePath('/a/b/')).toBe('/a/b')
  })

  it('law: idempotent and never emits dot segments', () => {
    fc.assert(fc.property(
      fc.array(fc.constantFrom('a', 'b', '.', '..', '', 'c.md'), { maxLength: 6 }),
      fc.boolean(),
      (parts, absolute) => {
        const raw = (absolute ? '/' : '') + parts.join('/')
        const once = normalizePath(raw)
        const twice = normalizePath(once)
        return once === twice && !/(^|\/)\.{1,2}(\/|$)/.test(once) && !once.includes('//')
      },
    ), { numRuns: 200 })
  })
})

describe('resolvePathAgainst', () => {
  it('resolves relative links against the document directory', () => {
    expect(resolvePathAgainst('docs', 'inc.md')).toBe('docs/inc.md')
    expect(resolvePathAgainst('docs/deep', '../inc.md')).toBe('docs/inc.md')
  })

  it('absolute links ignore the base; fragments and queries are dropped', () => {
    expect(resolvePathAgainst('docs', '/root/inc.md')).toBe('/root/inc.md')
    expect(resolvePathAgainst('docs', 'inc.md#heading')).toBe('docs/inc.md')
    expect(resolvePathAgainst('docs', 'inc.md?v=1')).toBe('docs/inc.md')
  })

  it('law: resolved paths never keep fragments or queries', () => {
    fc.assert(fc.property(
      fc.constantFrom('', 'docs', '/abs'),
      fc.stringMatching(/^[a-z]{1,6}\.md$/),
      fc.option(fc.stringMatching(/^[a-z]{1,6}$/), { nil: undefined }),
      (base, file, suffix) => {
        const out = resolvePathAgainst(base, file + (suffix ? '#' + suffix : ''))
        return out.endsWith(file) && !out.includes('#') && !out.includes('?')
      },
    ), { numRuns: 100 })
  })
})
