/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { createMarkdown, DIAGRAM_LANGS, isFrontmatterOnly, stripFrontmatter } from './markdown.js'
import { renderDiagrams, sanitizeHtml, setDiagramTypeEnabled } from './diagrams.js'

describe('markdown rendering laws', () => {
  const md = createMarkdown()
  const parse = (out) => {
    const host = document.createElement('article')
    host.innerHTML = out
    return host
  }

  it('include emission: [!p] embeds placeholder', () => {
    const out = md.render('[!inc.md]')
    expect(out).toContain('include-placeholder')
    expect(out).toContain('data-include-path="inc.md"')
  })

  it('include emission: bare [p.md] embeds (decided: single-bracket = embed, ! optional)', () => {
    const out = md.render('[target.md]')
    expect(out).toContain('include-placeholder')
    expect(out).toContain('data-include-path="target.md"')
    expect(out).not.toContain('<a ')
  })

  it('non-inclusion: labeled link stays link', () => {
    const out = md.render('[text](target.md)')
    expect(out).toContain('<a ')
    expect(out).toContain('>text</a>')
    expect(out).not.toContain('include-placeholder')
  })

  it('non-inclusion: raw link stays link', () => {
    const out = md.render('[target.md](target.md)')
    expect(out).toContain('<a ')
    expect(out).not.toContain('include-placeholder')
  })

  it('non-inclusion: images untouched', () => {
    const out = md.render('![alt](x.png)')
    expect(out).toContain('<img')
    expect(out).not.toContain('include-placeholder')
  })

  it('non-inclusion: non-include ext literal', () => {
    const out = md.render('[x.txt]')
    expect(out).not.toContain('include-placeholder')
  })

  it('bang+parens is link not embed', () => {
    const out = md.render('[!p.md](p.md)')
    expect(out).toContain('<a ')
    expect(out).not.toContain('include-placeholder')
  })

  it('heading {#id}: explicit id set and stripped', () => {
    const out = md.render('# H {#custom}')
    expect(out).toContain('id="custom"')
    expect(out).not.toContain('{#custom}')
    expect(out).toContain('>H</h1>')
  })

  it('heading {#id}: duplicate gets -1', () => {
    const out = md.render('# A {#x}\n\n# B {#x}')
    expect(out).toContain('id="x"')
    expect(out).toContain('id="x-1"')
  })

  it('heading no-attr keeps slug', () => {
    const out = md.render('# Hello World')
    expect(out).toContain('id="hello-world"')
  })

  it('heading adversarial {#}{#}{#garbage no crash', () => {
    expect(() => md.render('# H {#}{#}{#garbage')).not.toThrow()
  })

  it('heading {#id}: explicit id is verbatim, case preserved (pandoc)', () => {
    const out = md.render('## headline {#REQID-EFDC-FMEB}')
    expect(out).toContain('id="REQID-EFDC-FMEB"')
    expect(out).not.toContain('id="reqid-efdc-fmeb"')
    expect(out).not.toContain('{#REQID-EFDC-FMEB}')
    expect(out).toContain('>headline</h2>')
  })

  it('heading {#id}: explicit-id anchor link resolves case-sensitively', () => {
    const out = md.render('## Target {#REQID-ABC}\n\n[jump](#REQID-ABC)')
    const host = document.createElement('article')
    host.innerHTML = out
    document.body.appendChild(host)
    try {
      const link = host.querySelector('a[href="#REQID-ABC"]')
      expect(link).not.toBeNull()
      const target = document.getElementById('REQID-ABC')
      expect(target).not.toBeNull()
      expect(target.tagName).toBe('H2')
    } finally {
      host.remove()
    }
  })

  it('heading {#id}: duplicate explicit ids dedupe case-sensitively (-1)', () => {
    const out = md.render('# A {#REQID-ABC}\n\n# B {#REQID-ABC}\n\n# C {#reqid-abc}')
    expect(out).toContain('id="REQID-ABC"')
    expect(out).toContain('id="REQID-ABC-1"')
    // A different case is a different explicit id: not deduped.
    expect(out).toContain('id="reqid-abc"')
    expect(out).not.toContain('id="reqid-abc-1"')
  })

  it('heading {#id}: lowercase explicit and auto-slug unchanged', () => {
    expect(md.render('# H {#lower-case}')).toContain('id="lower-case"')
    expect(md.render('# Mixed Case Heading')).toContain('id="mixed-case-heading"')
  })

  const headingIds = (src) =>
    Array.from(md.render(src).matchAll(/<h[1-6][^>]*\sid="([^"]+)"/g), (m) => m[1])

  it('heading dedupe: explicit {#bar} then auto # Bar share one namespace (first wins)', () => {
    expect(headingIds('# Foo {#bar}\n\n# Bar')).toEqual(['bar', 'bar-1'])
  })

  it('heading dedupe: auto # Bar then explicit {#bar} share one namespace (first wins)', () => {
    expect(headingIds('# Bar\n\n# Foo {#bar}')).toEqual(['bar', 'bar-1'])
  })

  it('heading dedupe: auto-only duplicates still slug-dedupe as before', () => {
    expect(headingIds('# Foo\n\n# Foo\n\n# Foo')).toEqual(['foo', 'foo-1', 'foo-2'])
  })

  it('heading dedupe: no duplicate ids in either cross-path order', () => {
    for (const src of ['# Foo {#bar}\n\n# Bar', '# Bar\n\n# Foo {#bar}']) {
      const ids = headingIds(src)
      expect(new Set(ids).size).toBe(ids.length)
    }
  })

  it('sanitize: script removed', () => {
    const raw = md.render('<script>alert(1)</script>')
    const clean = sanitizeHtml(raw)
    expect(clean).not.toContain('<script')
  })

  it('sanitize: div passes', () => {
    const raw = md.render('<div>line</div>')
    const clean = sanitizeHtml(raw)
    expect(clean).toContain('<div>')
  })

  it('critic: highlight renders', () => {
    const out = md.render('{==y==}')
    expect(out).toContain('<mark>')
  })

  it('critic: comment renders', () => {
    const out = md.render('{>>x<<}')
    expect(out).toContain('critic comment')
  })

  it('critic: empty comment renders', () => {
    const out = md.render('{>> <<}')
    expect(out).toContain('critic comment')
  })

  it('adversarial paths property', () => {
    fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 12 }).filter(s => /^[a-zA-Z0-9._-]+$/.test(s)), (name) => {
      const p = name + '.md'
      const out = md.render('[!' + p + ']')
      return out.includes('data-include-path="' + p + '"')
    }), { numRuns: 300 })
  })

  it('property: render never throws on arbitrary input', () => {
    fc.assert(fc.property(fc.string({ maxLength: 60 }), (s) => {
      try { md.render(s) } catch (e) { return false }
      return true
    }), { numRuns: 500 })
  })

  it('sanitizer invariant: no script/onload/javascript in output', () => {
    fc.assert(fc.property(fc.string({ maxLength: 80 }), (s) => {
      try {
        const raw = md.render(s)
        const clean = sanitizeHtml(raw)
        const lower = clean.toLowerCase()
        return !lower.includes('<script') && !lower.includes('onload=') && !lower.includes('javascript:')
      } catch (e) { return false }
    }), { numRuns: 500 })
  })

  it('placeholder position: own-line include is block-level (not in P)', () => {
    const out = md.render('[!inc.md]')
    expect(out.trim().startsWith('<div class="include-placeholder"')).toBe(true)
  })

  it('include ordering: mid-paragraph include is a block sibling, order preserved', () => {
    const out = md.render('before\n\nmid [!inc.md] tail\n\nafter')
    const el = parse(out)
    const kids = [...el.children]
    const tags = kids.map((c) => c.tagName + (c.className ? '.' + c.className.split(' ')[0] : ''))
    // No block element may live inside a paragraph.
    expect(el.querySelector('p .include-placeholder')).toBeNull()
    expect(el.querySelector('h1 .include-placeholder, h2 .include-placeholder')).toBeNull()
    // Order: text before, include block, text after.
    const incIdx = tags.findIndex((t) => t.startsWith('DIV.include-placeholder'))
    expect(incIdx).toBeGreaterThan(0)
    expect(kids[incIdx - 1].textContent.trim()).toBe('mid')
    expect(kids[incIdx + 1].textContent.trim()).toBe('tail')
  })

  it('include containment: include inside a list item stays inside the list item', () => {
    const out = md.render('- alpha\n- item [!inc.md] tail\n- omega')
    const el = parse(out)
    const lis = [...el.querySelectorAll('li')]
    expect(lis.length).toBe(3)
    const holder = lis.find((li) => li.querySelector('.include-placeholder'))
    expect(holder).toBeTruthy()
    expect(holder.textContent).toContain('item')
    expect(holder.textContent).toContain('tail')
  })

  it('include in heading degrades to a link (block cannot live in a heading)', () => {
    const out = md.render('# Head [!inc.md] end')
    expect(out).not.toContain('include-placeholder')
    expect(out).toContain('<a ')
  })

  it('include line attr is numeric for own-line and mid-paragraph forms', () => {
    for (const src of ['[!inc.md]', 'before\n\nmid [!inc.md] tail']) {
      const out = md.render(src)
      const m = out.match(/data-include-line="([^"]*)"/)
      expect(m).toBeTruthy()
      expect(m[1]).toMatch(/^\d+$/)
    }
  })

  it('include depth>0 degrades to link (no split inside emphasis)', () => {
    const out = md.render('**a [!inc.md] b**')
    expect(out).not.toContain('include-placeholder')
    const el = parse(out)
    const strongs = [...el.querySelectorAll('strong')]
    expect(strongs.length).toBe(1)
    const txt = strongs[0].textContent
    expect(txt).toContain('a')
    expect(txt).toContain('b')
    expect(txt.indexOf('a')).toBeLessThan(txt.indexOf('b'))
    // balanced tags in raw
    const opens = (out.match(/<strong>/g) || []).length
    const closes = (out.match(/<\/strong>/g) || []).length
    expect(opens).toBe(closes)
  })

  it('include multi-line paragraph gets correct numeric line', () => {
    const src = 'a\nb\nc [!inc.md] d'
    const out = md.render(src)
    const m = out.match(/data-include-line="(\d+)"/)
    expect(m).toBeTruthy()
    expect(Number(m[1])).toBeGreaterThan(0)
    expect(Number(m[1])).toBe(2)
  })

  it('include multiple in one paragraph preserve order', () => {
    const out = md.render('x [!a.md] y [!b.md] z')
    const el = parse(out)
    const kids = [...el.children]
    const tags = kids.map((c) => c.tagName + (c.className ? '.' + c.className.split(' ')[0] : ''))
    // x paragraph, placeholder a, y paragraph, placeholder b, z paragraph
    expect(tags.filter((t) => t.startsWith('DIV.include-placeholder')).length).toBe(2)
    const firstPh = tags.findIndex((t) => t.startsWith('DIV.include-placeholder'))
    expect(kids[firstPh - 1].textContent.trim()).toBe('x')
    expect(kids[firstPh].getAttribute('data-include-path')).toBe('a.md')
    expect(kids[firstPh + 1].textContent.trim()).toBe('y')
    const secondPh = tags.findIndex((t, idx) => idx > firstPh && t.startsWith('DIV.include-placeholder'))
    expect(kids[secondPh].getAttribute('data-include-path')).toBe('b.md')
    expect(kids[secondPh + 1].textContent.trim()).toBe('z')
  })

  it('include split preserves data-source-line on new paragraphs', () => {
    const out = md.render('before\n\nmid [!inc.md] tail')
    expect(out).toMatch(/<p[^>]*data-source-line="2"[^>]*>mid\s*<\/p>/)
  })

  it('include in tight list does not leak p tags', () => {
    const out = md.render('- item [!inc.md] tail')
    expect(out).not.toContain('<p')
    expect(out).not.toContain('</p>')
    const el = parse(out)
    const li = el.querySelector('li')
    expect(li).toBeTruthy()
    const children = [...li.childNodes]
    // text "item", placeholder, text "tail"
    const texts = children.filter((c) => c.nodeType === 3).map((c) => c.textContent.trim()).filter(Boolean)
    expect(texts).toEqual(['item', 'tail'])
    expect(li.querySelector('.include-placeholder')).toBeTruthy()
  })

  it('include ordering property: placeholder never nested in p/h1 and order is prefix→include→suffix', () => {
    fc.assert(fc.property(
      fc.stringMatching(/^[a-z]{1,10}$/),
      fc.stringMatching(/^[a-z]{1,10}$/),
      (prefix, suffix) => {
        const src = prefix + ' [!i.md] ' + suffix
        const out = md.render(src)
        const el = parse(out)
        if (el.querySelector('p .include-placeholder, li > p > .include-placeholder, h1 .include-placeholder')) return false
        const inc = el.querySelector('.include-placeholder')
        if (!inc) return false
        const walk = []
        const visit = (n) => {
          for (const c of n.childNodes) {
            if (c.nodeType === 3) walk.push(c.textContent)
            else if (c.nodeType === 1) {
              if (c.classList.contains('include-placeholder')) walk.push('\u0000INC\u0000')
              visit(c)
            }
          }
        }
        visit(el)
        const flat = walk.join('')
        const iInc = flat.indexOf('\u0000INC\u0000')
        const before = flat.slice(0, iInc)
        const after = flat.slice(iInc + 5)
        return before.includes(prefix) && after.includes(suffix)
      },
    ), { numRuns: 150 })
  })

  it('non-embed law (property): labeled link never emits placeholder', () => {
    fc.assert(fc.property(
      fc.string({ minLength: 1, maxLength: 6 }).filter(s => /^[a-zA-Z0-9]+$/.test(s)),
      fc.string({ minLength: 1, maxLength: 6 }).filter(s => /^[a-zA-Z0-9]+$/.test(s)),
      (label, name) => {
        const p = name + '.md'
        const out = md.render('[' + label + '](' + p + ')')
        return !out.includes('include-placeholder')
      }
    ), { numRuns: 300 })
  })

  it('nested critic comment renders as a single chip', () => {
    const out = md.render('{>>outer {>>inner<<} out<<}')
    expect(out).toContain('critic comment')
    expect(out).not.toContain('&lt;&lt;}') 
    expect(out).not.toContain('<<}')
    const el = parse(out)
    const chips = [...el.querySelectorAll('.critic.comment')]
    expect(chips.length).toBe(1)
    expect(chips[0].getAttribute('data-tip')).toContain('outer')
    expect(chips[0].getAttribute('data-tip')).toContain('inner')
    expect(chips[0].hasAttribute('title')).toBe(false)
    expect(chips[0].textContent).not.toContain('outer')
    // chip text should not contain comment words
    expect(out).not.toContain('outer note')
  })

  it('nested critic comment property: chip only, no leak', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 3 }), fc.stringMatching(/^[a-z]{1,6}$/), (depth, word) => {
      let nested = 'INNER'
      for (let i = 0; i < depth; i++) nested = '{>>' + word + ' ' + nested + ' tail' + i + '<<}'
      const out = md.render(nested)
      if (out.includes('&lt;&lt;}') || out.includes('<<}')) return false
      // no comment words outside the data-tip attribute: check 'INNER' not in
      // text content outside the tip payload
      const noTitleText = out.replace(/data-tip="[^"]*"/g, '')
      if (noTitleText.includes('INNER')) return false
      const chips = (noTitleText.match(/comment-marker/g) || []).length
      return chips === 1
    }), { numRuns: 100 })
  })

  it('rendered links carry the href as a CSS tooltip, never a native title', () => {
    const out = md.render('[docs](https://example.com/a/b)')
    const el = parse(out)
    const link = el.querySelector('a')
    expect(link).toBeTruthy()
    expect(link.getAttribute('data-tip')).toBe('https://example.com/a/b')
    expect(link.hasAttribute('title')).toBe(false)
    expect(link.getAttribute('data-href')).toBe('https://example.com/a/b')
  })

  it('link tooltip law (property): data-tip mirrors href, title absent', () => {
    fc.assert(fc.property(
      fc.stringMatching(/^[a-z0-9/_.-]{0,30}$/),
      (path) => {
        const href = 'https://example.com/' + path
        const out = md.render('[docs](' + href + ')')
        const el = parse(out)
        const link = el.querySelector('a')
        return !!link &&
          link.getAttribute('href') === href &&
          link.getAttribute('data-tip') === href &&
          !link.hasAttribute('title')
      }
    ), { numRuns: 200 })
  })

  it('critic chip tooltip law (property): full text in data-tip, title absent', () => {
    fc.assert(fc.property(
      fc.stringMatching(/^[a-z0-9][a-z0-9 .,!?-]{0,39}$/),
      (text) => {
        const out = md.render('{>>' + text + '<<}')
        const el = parse(out)
        const chip = el.querySelector('.critic.comment')
        return !!chip &&
          chip.getAttribute('data-tip') === text.trim() &&
          !chip.hasAttribute('title') &&
          !(chip.textContent || '').includes(text.trim())
      }
    ), { numRuns: 200 })
  })

  it('determinism: same input byte-identical output', () => {
    fc.assert(fc.property(fc.string({ maxLength: 60 }), (s) => {
      return md.render(s) === md.render(s)
    }), { numRuns: 500 })
  })
})

describe('diagram fence info', () => {
  const md = createMarkdown()
  const hostOf = (out) => {
    const host = document.createElement('article')
    host.innerHTML = out
    return host
  }
  const decode = (b64) => {
    const bin = atob(b64)
    let pct = ''
    for (let i = 0; i < bin.length; i++) pct += '%' + bin.charCodeAt(i).toString(16).padStart(2, '0')
    return decodeURIComponent(pct)
  }
  const fence = (info, body) => '```' + info + '\n' + body + '\n```'

  it('promark-style args: mermaid(...) emits a placeholder and body decodes clean', () => {
    const body = 'flowchart TD\n  A --> B'
    const out = md.render(fence("mermaid('figure-label', 'figure-title')", body))
    const ph = hostOf(out).querySelector('.diagram-placeholder')
    expect(ph).toBeTruthy()
    expect(ph.getAttribute('data-diagram')).toBe('mermaid')
    const decoded = decode(ph.getAttribute('data-code'))
    expect(decoded.trim()).toBe(body)
    expect(decoded).not.toContain('figure-label')
    expect(decoded).not.toContain('figure-title')
  })

  it('law: every diagram lang accepts optional parenthesised args', () => {
    const suffixes = ['', "('a','b')", '(args)', "('figure-label', 'figure-title')"]
    fc.assert(fc.property(
      fc.constantFrom(...DIAGRAM_LANGS),
      fc.constantFrom(...suffixes),
      (lang, suffix) => {
        const out = md.render(fence(lang + suffix, 'body'))
        const ph = hostOf(out).querySelector('.diagram-placeholder')
        if (!ph) return false
        const decoded = decode(ph.getAttribute('data-code') || '')
        return (
          ph.getAttribute('data-diagram') === lang.toLowerCase() &&
          decoded.trim() === 'body' &&
          !decoded.includes('figure-label') &&
          !decoded.includes("'a'")
        )
      },
    ), { numRuns: 200 })
  })

  it('law: non-diagram fences never emit a placeholder, with or without args', () => {
    fc.assert(fc.property(
      fc.constantFrom('javascript', 'python', 'text', 'notadiagram'),
      fc.constantFrom('', "('a','b')", '(x)'),
      (lang, suffix) => {
        const out = md.render(fence(lang + suffix, 'body'))
        return !out.includes('diagram-placeholder') && out.includes('<pre')
      },
    ), { numRuns: 100 })
  })

  it('whitespace attributes after a diagram lang still emit a placeholder', () => {
    const out = md.render(fence('mermaid {#fig .wide}', 'graph TD\n  A --> B'))
    const ph = hostOf(out).querySelector('.diagram-placeholder')
    expect(ph).toBeTruthy()
    expect(ph.getAttribute('data-diagram')).toBe('mermaid')
  })
})

describe('frontmatter rendering', () => {
  const md = createMarkdown()
  const hostOf = (out) => {
    const host = document.createElement('article')
    host.innerHTML = out
    return host
  }

  it('renders a leading YAML block as a small verbatim section', () => {
    const out = md.render('---\ntitle: Fixture\ntags: [a, b]\n---\n\n# Glimpse fixture\n')
    const box = hostOf(out).querySelector('.frontmatter')
    expect(box).toBeTruthy()
    expect(box.querySelector('pre').textContent).toBe('title: Fixture\ntags: [a, b]')
    // Delimiters are structural, not content.
    expect(box.textContent).not.toContain('---')
    expect(out).not.toMatch(/<hr/)
    expect(out).toContain('>Glimpse fixture</h1>')
  })

  it('the rendered section survives the sanitize pipeline', () => {
    const out = sanitizeHtml(md.render('---\ntitle: Fixture\ntags: [a, b]\n---\n\n# H\n'))
    const box = hostOf(out).querySelector('div.frontmatter')
    expect(box).toBeTruthy()
    expect(box.querySelector('pre').textContent).toBe('title: Fixture\ntags: [a, b]')
  })

  it('escapes the YAML body so it cannot inject markup', () => {
    const out = stripFrontmatter('---\ntitle: <script>alert(1)</script> & "x"\n---\n')
    expect(out).toContain('&lt;script&gt;')
    expect(out).toContain('&amp;')
    expect(out).toContain('&quot;x&quot;')
    expect(out).not.toContain('<script>')
  })

  it('frontmatter-only document renders just the verbatim section', () => {
    const out = md.render('---\ntitle: Fixture\n---\n')
    const host = hostOf(out)
    expect(host.querySelector('.frontmatter pre')?.textContent).toBe('title: Fixture')
    expect(host.querySelector('h1')).toBeNull()
  })

  it('a `...` closer ends the block', () => {
    const out = md.render('---\ntitle: Fixture\n...\n\n# H\n')
    const host = hostOf(out)
    expect(host.querySelector('.frontmatter pre')?.textContent).toBe('title: Fixture')
    expect(out).not.toMatch(/<hr/)
    expect(out).toContain('>H</h1>')
  })

  it('unclosed opening fence is left alone', () => {
    const out = md.render('---\ntitle: Fixture\n\n# H\n')
    expect(out).toContain('title: Fixture')
    expect(out).not.toContain('class="frontmatter"')
  })

  it('a thematic break later in the document is untouched', () => {
    const out = md.render('intro\n\n---\n\nafter\n')
    expect(out).toMatch(/<hr/)
    expect(out).toContain('intro')
    expect(out).toContain('after')
    expect(out).not.toContain('class="frontmatter"')
  })

  it('CRLF frontmatter is rendered', () => {
    const out = md.render('---\r\ntitle: Fixture\r\n---\r\n\r\n# H\r\n')
    const host = hostOf(out)
    expect(host.querySelector('.frontmatter pre')?.textContent).toBe('title: Fixture')
    expect(out).not.toMatch(/<hr/)
    expect(out).toContain('>H</h1>')
  })

  it('a leading BOM does not hide the frontmatter', () => {
    const out = md.render('\uFEFF---\ntitle: Fixture\n---\n\n# H\n')
    const host = hostOf(out)
    expect(host.querySelector('.frontmatter pre')?.textContent).toBe('title: Fixture')
    expect(out).not.toMatch(/<hr/)
    expect(out).toContain('>H</h1>')
  })

  it('closing fence beyond the scan window leaves the block alone', () => {
    const body = Array.from({ length: 60 }, (_, i) => 'key' + i + ': v').join('\n')
    const out = md.render('---\n' + body + '\n---\n\n# H\n')
    expect(out).toContain('key0: v')
    expect(out).toMatch(/<hr/)
    expect(out).not.toContain('class="frontmatter"')
  })

  it('keeps data-source-line aligned with the raw file', () => {
    const src = '---\ntitle: Fixture\n---\n\n# H\n'
    const out = md.render(src)
    // The heading sits on raw line 4 (0-based). The rendered block occupies
    // line 0 and the closer lines stay blank: review ranges slice the raw
    // on-disk text by data-source-line, so the number must not shift.
    expect(out).toMatch(/data-source-line="4"/)
    expect(out).toContain('id="h"')
  })

  it('law: stripFrontmatter never touches a document without a leading fence', () => {
    fc.assert(fc.property(
      fc.stringMatching(/^[a-z]{1,8}$/),
      (word) => {
        const src = word + '\n\n---\n\n' + word
        return stripFrontmatter(src) === src
      },
    ), { numRuns: 100 })
  })

  it('law: a closed frontmatter block renders its body and preserves line positions', () => {
    const bodyLine = fc.stringMatching(/^[a-z0-9_ .:-]{0,24}$/).map((s) => 'k: ' + s)
    fc.assert(fc.property(
      fc.array(bodyLine, { minLength: 1, maxLength: 8 }),
      (yamlLines) => {
        const closer = yamlLines.length + 1
        const srcLines = ['---', ...yamlLines, '---', '', '# H', '']
        const outLines = stripFrontmatter(srcLines.join('\n')).split('\n')
        if (outLines.length !== srcLines.length) return false
        if (!outLines[0].startsWith('<div class="frontmatter"><pre>')) return false
        if (!outLines[0].endsWith('</pre></div>')) return false
        for (let j = 1; j <= closer; j++) if (outLines[j] !== '') return false
        const host = document.createElement('article')
        host.innerHTML = outLines[0]
        if (host.querySelector('pre')?.textContent !== yamlLines.join('\n')) return false
        return outLines.slice(closer + 1).join('\n') === srcLines.slice(closer + 1).join('\n')
      },
    ), { numRuns: 200 })
  })

  it('law: isFrontmatterOnly iff there is no content after a recognised block', () => {
    fc.assert(fc.property(
      fc.boolean(),
      (hasBody) => {
        const src = '---\ntitle: x\n---\n' + (hasBody ? '\n# H\n' : '\n  \n')
        return isFrontmatterOnly(src) === !hasBody
      },
    ), { numRuns: 100 })
  })
})

describe('disabled diagram banner', () => {
  it('renders the shared ditaa-banner note class', async () => {
    const host = document.createElement('article')
    const ph = document.createElement('div')
    ph.className = 'diagram-placeholder'
    ph.setAttribute('data-diagram', 'nomnoml')
    ph.setAttribute('data-code', btoa('verbatim source'))
    host.appendChild(ph)
    setDiagramTypeEnabled('nomnoml', false)
    try {
      await renderDiagrams(host)
    } finally {
      setDiagramTypeEnabled('nomnoml', true)
    }
    expect(ph.querySelector('.ditaa-banner')).not.toBeNull()
    expect(ph.querySelector('pre code').textContent).toBe('verbatim source')
  })
})

// Dead-export hygiene: comment visibility is set through the exported
// setters and read by the renderer itself; the mirrored getters had no
// callers and must not come back as a second read path. The HTML-comment
// setter went with them: its value had no reader (the app gates HTML-comment
// cards from its own settings), so the store was write-only.
describe('markdown module surface', () => {
  it('does not re-export comment-visibility getters or the write-only HTML setter', async () => {
    const mod = await import('./markdown.js')
    for (const name of ['getShowCriticComments', 'getShowObsidianComments', 'getShowHtmlComments', 'setShowHtmlComments']) {
      expect(name in mod).toBe(false)
    }
  })
})
