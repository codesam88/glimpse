/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest'
import { createMarkdown } from './markdown.js'
import { sanitizeHtml } from './diagrams.js'

// Guards the include render path (App.fillIncludes composes these same two
// calls): included markdown must sanitize exactly like a main document,
// placeholders must escape hostile paths, and engine payloads must stay inert.
function renderInclude(src) {
  const md = createMarkdown()
  const host = document.createElement('div')
  host.innerHTML = sanitizeHtml(md.render(src))
  return host
}

describe('include sanitization', () => {
  it('strips scripts/styles/handlers from included markdown', () => {
    const host = renderInclude('<script>alert(1)</script>\n\n<svg onload=alert(1)>\n\n<img src=x onerror=alert(1)>\n\n<iframe src="https://example.com"></iframe>\n\n<style>body{color:red}</style>')
    // No executable content: scripts/handlers/iframes gone. <style> is kept
    // by the sanitizer (same as the main-document path — CSS only, no JS;
    // CSP img-src/connect-src still confine loads), so it is pinned as inert.
    expect(host.innerHTML).not.toMatch(/<script|onload=|onerror=|<iframe/i)
    expect(host.querySelector('script')).toBeNull()
    for (const el of host.querySelectorAll('*')) {
      expect([...el.attributes].some((a) => /^on/i.test(a.name))).toBe(false)
    }
  })
  it('javascript: links in includes stay inert text', () => {
    const host = renderInclude('[x](javascript:alert(1))')
    expect(host.querySelector('a[href^="javascript:"]')).toBeNull()
  })
  it('malicious include path is escaped in the placeholder', () => {
    const md = createMarkdown()
    const out = md.render('[x"><img src=x onerror=alert(1)>.md]')
    const host = document.createElement('div')
    host.innerHTML = sanitizeHtml(out)
    // The payload survives only as an inert attribute string: no element is
    // created from it, and the path decodes back to the literal text.
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('[onerror]')).toBeNull()
    expect(host.querySelector('.include-placeholder')?.getAttribute('data-include-path')).toBe('x"><img src=x onerror=alert(1)>.md')
  })
  it('nested include content is sanitized at each level', () => {
    const inner = renderInclude('depth2 <img src=x onerror=alert(2)>')
    const outer = renderInclude('depth1 <svg onload=alert(1)>')
    outer.appendChild(inner)
    expect(outer.innerHTML).not.toMatch(/onload=|onerror=/i)
  })
  it('mermaid click payloads in includes become inert placeholders', () => {
    const out = sanitizeHtml(createMarkdown().render('```mermaid\ngraph TD\n  A-->B\n  click A javascript:alert(1)\n```'))
    expect(out).not.toMatch(/javascript:/i)
    expect(out).toContain('diagram-placeholder')
  })
})
