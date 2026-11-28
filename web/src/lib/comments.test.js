import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { parseCommentTree, flattenComments, replaceOuterContent, removeOuter, insertReplyInside, findCommentNodeAtOffset, stripNestedComments, ownCommentText, findObsidianAt, maskCodeBlocks } from './comments.js'

describe('comments scanner laws', () => {
  it('totality: parseCommentTree never throws on adversarial input', () => {
    fc.assert(fc.property(fc.string(), (s) => {
      try { parseCommentTree(s) } catch (e) { return false }
      return true
    }), { numRuns: 500 })
  })

  it('roundtrip: flatten indices cover all outer markers', () => {
    const src = 'a {>> x <<} b {>> y {>> z <<} <<} c'
    const tree = parseCommentTree(src)
    const flat = flattenComments(tree)
    expect(flat.length).toBe(3)
  })

  it('roundtrip serialize: replaceOuterContent with same inner is identity', () => {
    fc.assert(fc.property(fc.string().filter(s => /^[a-zA-Z0-9]+$/.test(s)), (t) => {
      const src = 'pre {>>' + t + '<<} post'
      const out = replaceOuterContent(src, 0, t)
      return out === src
    }), { numRuns: 500 })
  })

  it('reply then delete: insertReplyInside then removeOuter of reply', () => {
    const src = 'x {>> a <<} y'
    const withReply = insertReplyInside(src, 0, '{>> <<}')
    // reply inserted before closing; outer still one top-level
    const tree = parseCommentTree(withReply)
    expect(flattenComments(tree).length).toBe(2)
    // remove outer removes sub-comments too
    const removed = removeOuter(withReply, 0)
    expect(removed).toBe('x  y')
  })

  it('delete top removes sub-comments', () => {
    const src = 'x {>> outer {>> inner <<} <<} y'
    const out = removeOuter(src, 0)
    expect(out).toBe('x  y')
    expect(parseCommentTree(out).length).toBe(0)
  })

  it('nested 3-deep parses without throw', () => {
    const src = '{>> a {>> b {>> c <<} <<} <<}'
    const tree = parseCommentTree(src)
    expect(tree.length).toBe(1)
    expect(tree[0].children.length).toBe(1)
    expect(tree[0].children[0].children.length).toBe(1)
  })

  it('unbalanced markers do not throw', () => {
    const src = '{>> unbalanced << and {>> another'
    expect(() => parseCommentTree(src)).not.toThrow()
  })

  it('findCommentNodeAtOffset: exact start matches node', () => {
    const src = 'x {>> c <<} y'
    const node = findCommentNodeAtOffset(src, src.indexOf('{>>'))
    expect(node).not.toBeNull()
    expect(node.start).toBe(src.indexOf('{>>'))
  })

  it('findCommentNodeAtOffset: inside nested returns deepest', () => {
    const src = '{>> outer {>> inner <<} out <<}'
    const innerStart = src.indexOf('{>> inner')
    const node = findCommentNodeAtOffset(src, innerStart + 3)
    expect(node).not.toBeNull()
    expect(node.inner.trim()).toBe('inner')
  })

  it('findCommentNodeAtOffset: outside any comment returns null', () => {
    const src = 'hello {>> c <<} world'
    const node = findCommentNodeAtOffset(src, 0)
    expect(node).toBeNull()
  })

  it('findCommentNodeAtOffset totality', () => {
    fc.assert(fc.property(fc.string(), fc.integer(), (s, o) => {
      try { findCommentNodeAtOffset(s, o) } catch (e) { return false }
      return true
    }), { numRuns: 500 })
  })

  it('stripNestedComments: removes markers keeps text', () => {
    const out = stripNestedComments('outer {>> inner <<} out')
    expect(out).toContain('outer')
    expect(out).toContain('inner')
    expect(out).toContain('out')
    expect(out).not.toContain('{>>')
    expect(out).not.toContain('<<}')
  })

  it('ownCommentText: parent excludes nested, keeps own', () => {
    const src = 'x {>> outer {>> inner <<} out <<} y'
    const tree = parseCommentTree(src)
    expect(ownCommentText(tree[0])).toBe('outer  out'.replace(/\s+/g,' ').trim())
    expect(ownCommentText(tree[0])).not.toContain('inner')
  })

  it('ownCommentText: 3-deep', () => {
    const src = '{>> a {>> b {>> c <<} <<} <<}'
    const tree = parseCommentTree(src)
    expect(ownCommentText(tree[0])).toBe('a')
  })

  it('stripNestedComments totality', () => {
    fc.assert(fc.property(fc.string(), (s) => {
      try { stripNestedComments(s) } catch (e) { return false }
      return true
    }), { numRuns: 500 })
  })

  it('ownCommentText totality', () => {
    fc.assert(fc.property(fc.string(), (s) => {
      try { const t = parseCommentTree(s); if (t.length) ownCommentText(t[0]) } catch (e) { return false }
      return true
    }), { numRuns: 500 })
  })

  it('maskCodeBlocks masks inline code spans', () => {
    const src = 'a `{>> not a comment <<}` b {>> real <<}'
    const masked = maskCodeBlocks(src)
    expect(masked).not.toContain('{>> not')
    // real comment still present
    expect(masked).toContain('{>> real')
  })

  it('findObsidianAt: inline and block', () => {
    const src = 'a %%inline%% b %%%%block%%%%'
    const n0 = findObsidianAt(src, 0)
    const n1 = findObsidianAt(src, 1)
    expect(n0).not.toBeNull()
    expect(n0.block).toBe(false)
    expect(n1).not.toBeNull()
    expect(n1.block).toBe(true)
  })
})