import MarkdownIt from 'markdown-it'
import taskLists from 'markdown-it-task-lists'
import footnote from 'markdown-it-footnote'
import deflist from 'markdown-it-deflist'
import texmath from 'markdown-it-texmath'
import markdownItCritic from 'markdown-it-critic'
import katex from 'katex'
import hljs from 'highlight.js'
import { slugify, Slugger } from './slug.js'
import { stripNestedComments } from './comments.js'

import 'katex/dist/katex.min.css'

export const DIAGRAM_LANGS = new Set([
  'mermaid', 'plantuml', 'puml', 'dot', 'graphviz', 'wavedrom', 'nomnoml', 'ditaa'
])

// Fence info may be followed by markdown-it whitespace attributes
// (```dot {#id}) or Promark-style parenthesised args
// (```mermaid('label', 'title')). Only the leading identifier selects the
// renderer; trailing args are ignored (never injected into the HTML).
function diagramLang(info) {
  const m = /^\s*([A-Za-z0-9_-]+)/.exec(info || '')
  return m ? m[1].toLowerCase() : ''
}

function sourceLinePlugin(md) {
  md.core.ruler.after('inline', 'source_line', (state) => {
    for (const token of state.tokens) {
      if (!token.map) continue
      const t = token.type
      if (t === 'paragraph_open' || t === 'heading_open' || t === 'fence' || t === 'code_block' ||
          t === 'blockquote_open' || t === 'list_item_open' || t === 'hr' || t === 'table_open' ||
          t === 'html_block' || t === 'dl_open' || t === 'dt_open' || t === 'dd_open') {
        try { token.attrSet('data-source-line', String(token.map[0])) } catch (e) {}
      }
    }
  })
}

function diagramPlugin(md) {
  const defaultFence = md.renderer.rules.fence
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx]
    const lang = diagramLang(token.info)
    if (DIAGRAM_LANGS.has(lang)) {
      const code = token.content
      const id = 'diag-' + Math.random().toString(36).slice(2)
      const b64 = btoa(unescape(encodeURIComponent(code)))
      const sl = token.attrGet('data-source-line')
      const slAttr = sl != null ? ' data-source-line="' + sl + '"' : ''
      return '<div class="diagram-placeholder" data-diagram="' + lang + '" data-code="' + b64 + '" data-id="' + id + '"' + slAttr + '></div>\n'
    }
    return defaultFence ? defaultFence(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)
  }
}

export function shortenLinkLabel(href, text) {
  const h = String(href || '').trim()
  const t = String(text || '').trim()
  // only auto-shorten when display text equals the href (autolink case)
  const normalized = h.replace(/^[a-z][a-z0-9+.-]*:/i, '')
  if (t !== h && t !== normalized) return t
  if (/^https?:\/\//i.test(h)) {
    try {
      const u = new URL(h)
      let host = u.hostname
      if (u.port && u.port !== '80' && u.port !== '443') host += ':' + u.port
      return host || t
    } catch (e) { return t }
  }
  if (/^mailto:/i.test(h)) return h.replace(/^mailto:/i, '')
  // file:// or local path -> basename
  const pathPart = h.replace(/^file:\/\//i, '')
  const parts = pathPart.split(/[\\/]/)
  const base = parts[parts.length - 1]
  return base || t
}

function linkEnhancePlugin(md) {
  md.core.ruler.after('linkify', 'link_enhance', (state) => {
    const processChildren = (children) => {
      if (!children) return
      for (let i = 0; i < children.length; i++) {
        const t = children[i]
        if (t.type !== 'link_open') continue
        const href = t.attrGet('href') || ''
        try { t.attrSet('title', href) } catch (e) {}
        try { t.attrSet('data-href', href) } catch (e) {}
        if (t.info !== 'auto') continue
        let j = i + 1
        const textTokens = []
        let textContent = ''
        while (j < children.length && children[j].type !== 'link_close') {
          if (children[j].type === 'text') {
            textTokens.push(children[j])
            textContent += children[j].content
          }
          j++
        }
        const label = shortenLinkLabel(href, textContent)
        if (textTokens.length && label && label !== textContent) {
          textTokens[0].content = label
          for (let k = 1; k < textTokens.length; k++) textTokens[k].content = ''
        }
      }
    }
    for (const tok of state.tokens) {
      if (tok.type === 'inline' && tok.children) processChildren(tok.children)
    }
  })
}


let includeEmbedMode = true
export function setIncludeEmbedMode(v) {
  includeEmbedMode = !!v
}
export function getIncludeEmbedMode() {
  return includeEmbedMode
}

let showCriticComments = true
let showObsidianComments = true
let showHtmlComments = false
export function setShowCriticComments(v) { showCriticComments = !!v }
export function setShowObsidianComments(v) { showObsidianComments = !!v }
export function setShowHtmlComments(v) { showHtmlComments = !!v }
export function getShowCriticComments() { return showCriticComments }
export function getShowObsidianComments() { return showObsidianComments }
export function getShowHtmlComments() { return showHtmlComments }

function includePlaceholderPlugin(md) {
  // Single-bracket include forms: [!foo.md] (bang) and [foo.md] (bare) both
  // embed; labeled [text](foo.md) and reference-style [foo][bar] stay links.
  md.inline.ruler.before('link', 'include_placeholder', (state, silent) => {
    const pos = state.pos
    if (state.src.charCodeAt(pos) !== 0x5B) return false
    let contentStart = pos + 1
    if (state.src.charCodeAt(contentStart) === 0x21) contentStart++ // optional !
    const end = state.src.indexOf(']', contentStart)
    if (end < 0) return false
    // full links [text](url) belong to the link rule
    if (state.src.charCodeAt(end + 1) === 0x28) return false
    // reference-style [foo][bar] stays a reference link
    if (state.src.charCodeAt(end + 1) === 0x5B) return false
    const content = state.src.slice(contentStart, end).trim()
    if (!content) return false
    const ext = (content.split('.').pop() || '').toLowerCase()
    if (!['md', 'markdown', 'mmd'].includes(ext)) return false
    if (silent) return true
    if (!includeEmbedMode) {
      const esc = md.utils.escapeHtml(content)
      const token = state.push('html_inline', '', 0)
      token.content = '<a href="' + esc + '" data-href="' + esc + '">' + esc + '</a>'
      state.pos = end + 1
      return true
    }
    const escPath = md.utils.escapeHtml(content)
    const token = state.push('html_inline', '', 0)
    token.content = '<div class="include-placeholder" data-include-path="' + escPath + '" data-include-line="' + state.line + '"></div>'
    token.meta = { includePath: content, offset: pos }
    state.pos = end + 1
    return true
  })
}

function countNewlines(s) {
  return (String(s || '').match(/\n/g) || []).length
}

// A YAML frontmatter block must sit on line 0 and close within the first 50
// lines; anything else is ordinary markdown (a thematic break). A recognised
// block renders as one small verbatim section: line 0 becomes the block's
// markup (a single HTML block line) and the closer lines stay blank. Blanking
// rather than deleting keeps markdown-it's data-source-line values aligned
// with the raw on-disk text that review ranges slice.
const FRONTMATTER_MAX_LINES = 50
const FRONTMATTER_OPEN = /^(?:\uFEFF)?---[ \t]*\r?$/
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)[ \t]*\r?$/

function frontmatterCloseIndex(lines) {
  if (!FRONTMATTER_OPEN.test(lines[0] || '')) return -1
  const scanEnd = Math.min(lines.length, FRONTMATTER_MAX_LINES)
  for (let i = 1; i < scanEnd; i++) {
    if (FRONTMATTER_CLOSE.test(lines[i])) return i
  }
  return -1
}

function escapeFrontmatter(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // The block must stay on one physical line so markdown-it sees a single
    // html_block token and the blanked lines keep data-source-line aligned.
    .replace(/\n/g, '&#10;')
}

export function stripFrontmatter(source) {
  const src = String(source ?? '')
  const lines = src.split('\n')
  const close = frontmatterCloseIndex(lines)
  if (close < 0) return src
  // Delimiters are structural. Normalise CRLF within the verbatim body.
  const body = lines
    .slice(1, close)
    .map((line) => line.replace(/\r$/, ''))
    .join('\n')
  const out = lines.slice()
  out[0] = '<div class="frontmatter"><pre>' + escapeFrontmatter(body) + '</pre></div>'
  for (let j = 1; j <= close; j++) out[j] = ''
  return out.join('\n')
}

// A recognised block with nothing after it is still "nothing to read":
// validation rejects it even though stripFrontmatter now emits markup.
export function isFrontmatterOnly(source) {
  const lines = String(source ?? '').split('\n')
  const close = frontmatterCloseIndex(lines)
  if (close < 0) return false
  return lines.slice(close + 1).join('\n').trim() === ''
}

function degradeInclude(md, token) {
  const path = token.meta && token.meta.includePath ? token.meta.includePath : ''
  const esc = md.utils.escapeHtml(path)
  token.content = '<a href="' + esc + '" data-href="' + esc + '">' + esc + '</a>'
  token.meta = null
}

function includeSplitPlugin(md) {
  md.core.ruler.after('heading_ids', 'include_split', (state) => {
    const tokens = state.tokens
    let i = 0
    while (i < tokens.length) {
      const open = tokens[i]
      // Contexts that cannot hold a block: degrade includes to links.
      if (open && (open.type === 'heading_open' || open.type === 'th_open' || open.type === 'td_open' || open.type === 'dt_open')) {
        const inline = tokens[i + 1]
        if (inline && inline.type === 'inline' && Array.isArray(inline.children)) {
          for (const c of inline.children) {
            if (c.type === 'html_inline' && c.meta && c.meta.includePath) degradeInclude(md, c)
          }
        }
        i++
        continue
      }
      if (!open || open.type !== 'paragraph_open') { i++; continue }
      const inline = tokens[i + 1]
      const close = tokens[i + 2]
      if (!inline || inline.type !== 'inline' || !close || close.type !== 'paragraph_close') { i++; continue }
      const children = Array.isArray(inline.children) ? inline.children : []
      const hasInclude = children.some((c) => c.type === 'html_inline' && c.meta && c.meta.includePath)
      if (!hasInclude) { i++; continue }

      const replacement = []
      let segment = []
      let depth = 0
      for (const child of children) {
        const isInclude = child.type === 'html_inline' && child.meta && child.meta.includePath
        if (isInclude) {
          if (depth > 0) {
            degradeInclude(md, child)
            segment.push(child)
            continue
          }
          if (segment.length > 0) {
            const po = new state.Token('paragraph_open', 'p', 1)
            const inl = new state.Token('inline', '', 0)
            const pc = new state.Token('paragraph_close', 'p', -1)
            if (open.map) {
              po.map = [open.map[0], open.map[1]]
              inl.map = [open.map[0], open.map[1]]
            }
            if (open.attrs) {
              po.attrs = open.attrs.map((a) => [a[0], a[1]])
            }
            po.hidden = open.hidden
            pc.hidden = open.hidden
            inl.children = segment
            inl.content = segment.map((c) => c.content || '').join('')
            replacement.push(po, inl, pc)
            segment = []
          }
          const hb = new state.Token('html_block', '', 0)
          const lineNo = (open.map && open.map[0] != null ? open.map[0] : 0) + countNewlines(inline.content.slice(0, child.meta.offset))
          const phHtml = String(child.content).replace(/data-include-line="[^"]*"/, 'data-include-line="' + lineNo + '"')
          hb.content = phHtml + '\n'
          if (open.map) hb.map = [open.map[0], open.map[1]]
          replacement.push(hb)
          continue
        }
        if (child.type && String(child.type).endsWith('_open')) depth++
        else if (child.type && String(child.type).endsWith('_close')) depth = Math.max(0, depth - 1)
        segment.push(child)
      }
      if (segment.length > 0) {
        const po = new state.Token('paragraph_open', 'p', 1)
        const inl = new state.Token('inline', '', 0)
        const pc = new state.Token('paragraph_close', 'p', -1)
        if (open.map) {
          po.map = [open.map[0], open.map[1]]
          inl.map = [open.map[0], open.map[1]]
        }
        if (open.attrs) {
          po.attrs = open.attrs.map((a) => [a[0], a[1]])
        }
        po.hidden = open.hidden
        pc.hidden = open.hidden
        inl.children = segment
        inl.content = segment.map((c) => c.content || '').join('')
        replacement.push(po, inl, pc)
      }

      if (replacement.length === 0) { i++; continue }
      tokens.splice(i, 3, ...replacement)
      i += replacement.length
    }
  })
}

function headingIdPlugin(md) {
  md.core.ruler.after('source_line', 'heading_ids', (state) => {
    const slugger = new Slugger()
    // Explicit pandoc-style `{#id}` ids are used verbatim (case preserved),
    // deduped case-sensitively. Only auto-generated ids are slugified.
    const explicitSeen = new Set()
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i]
      if (token.type !== 'heading_open') continue
      const inline = state.tokens[i + 1]
      const text = (inline && inline.type === 'inline') ? inline.content : ''
      const m = text.match(/\s*\{#([^}]+)\}\s*$/)
      if (m) {
        const base = m[1].trim()
        const stripped = text.replace(/\s*\{#[^}]+\}\s*$/, '')
        if (inline) {
          inline.content = stripped
          if (inline.children && inline.children.length) {
            const last = inline.children[inline.children.length - 1]
            if (last && last.type === 'text') last.content = last.content.replace(/\s*\{#[^}]+\}\s*$/, '')
          }
        }
        let id = base
        if (explicitSeen.has(id)) {
          let n = 1
          while (explicitSeen.has(id + '-' + n)) n++
          id = id + '-' + n
        }
        explicitSeen.add(id)
        try { token.attrSet('id', id) } catch (e) {}
      } else {
        try { token.attrSet('id', slugger.slug(slugify(text))) } catch (e) {}
      }
    }
  })
}

export function createMarkdown() {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: true,
    highlight(str, lang) {
      if (lang && hljs.getLanguage(lang)) {
        try {
          return hljs.highlight(str, { language: lang }).value
        } catch (e) {
          // fall through
        }
      }
      return md.utils.escapeHtml(str)
    }
  })

  // Frontmatter is authoring metadata, not document content.
  md.core.ruler.after('normalize', 'frontmatter_strip', (state) => {
    state.src = stripFrontmatter(state.src)
  })

  md.use(taskLists, { enabled: true, label: true, labelAfter: true })
  md.use(footnote)
  md.use(deflist)
  md.use(texmath, { engine: katex, delimiters: 'dollars' })
  try {
    md.linkify.add('file:', {
      validate: (text, pos, _self) => {
        if (!text.slice(pos).startsWith('///')) return 0
        const m = text.slice(pos).match(/^\/\/\/\S+/)
        return m ? m[0].length : 0
      },
      normalize: (match, self) => self.normalize(match)
    })
    // file schema added
  } catch (e) { console.log('file schema add failed', e) }
  // allow file: links to render (default markdown-it blocks file: protocol)
  const _origValidate = md.validateLink.bind(md)
  md.validateLink = (url) => {
    const str = String(url || '').trim().toLowerCase()
    if (str.startsWith('file:')) return true
    return _origValidate(url)
  }
  md.use(markdownItCritic)
  // Nesting-aware critic comment rule: runs before markdown-it-critic's
  // 'critic_comment' rule and wins the {>> position.
  md.inline.ruler.before('critic_comment', 'critic_comment_nested', (state, silent) => {
    const start = state.pos
    if (!state.src.startsWith('{>>', start)) return false
    if (!showCriticComments) {
      // skip rendering entirely: advance past the whole comment
      let depth = 0
      let closeIndex = -1
      let i = start
      while (i < state.src.length) {
        if (state.src.startsWith('{>>', i)) { depth++; i += 3; continue }
        if (state.src.startsWith('<<}', i)) {
          depth--
          if (depth === 0) { closeIndex = i; break }
          i += 3
          continue
        }
        i++
      }
      if (closeIndex === -1) return false
      state.pos = closeIndex + 3
      return true
    }
    let depth = 0
    let closeIndex = -1
    let i = start
    while (i < state.src.length) {
      if (state.src.startsWith('{>>', i)) { depth++; i += 3; continue }
      if (state.src.startsWith('<<}', i)) {
        depth--
        if (depth === 0) { closeIndex = i; break }
        i += 3
        continue
      }
      i++
    }
    if (closeIndex === -1) return false
    if (silent) return true
    const rawInner = state.src.slice(start + 3, closeIndex)
    const nestedCount = (rawInner.match(/\{>>/g) || []).length
    const threadCount = nestedCount + 1
    const fullText = stripNestedComments(rawInner).trim()
    const maxPos = state.posMax
    const openToken = state.push('critic_comment_open', 'span', 1)
    openToken.meta = { threadCount, fullText }
    // do not tokenize inner content: comments are sidebar-only (chip only)
    state.pos = closeIndex + 3
    state.posMax = maxPos

    return true
  })
  md.renderer.rules.critic_comment_open = (tokens, idx) => {
    const t = tokens[idx]
    const rc = (t.meta && t.meta.threadCount) ? t.meta.threadCount : 1
    const title = md.utils.escapeHtml((t.meta && t.meta.fullText) || '')
    const chip = rc > 1 ? '💬' + rc : '💬'
    return '<span class="critic comment comment-marker" title="' + title + '">' + chip + '</span>'
  }
  // markdown-it-critic's inline rules return true in `silent` mode without
  // advancing state.pos, which crashes markdown-it when validating inside
  // link labels/emphasis. Wrap the registered critic rules so silent mode
  // still consumes input. (See docs/review-step0.md / Step 0.)
  const criticMarkers = {
    critic_addition: { open: '{++', close: '++}' },
    critic_deletion: { open: '{--', close: '--}' },
    critic_highlight: { open: '{==', close: '==}' },
    critic_comment: { open: '{>>', close: '<<}' },
  }
  for (const rule of md.inline.ruler.__rules__) {
    const m = criticMarkers[rule.name]
    if (!m) continue
    const orig = rule.fn
    rule.fn = (state, silent) => {
      const start = state.pos
      if (!state.src.startsWith(m.open, start)) return orig(state, silent)
      if (rule.name === 'critic_substitution') return orig(state, silent)
      const closeIndex = state.src.indexOf(m.close, start + m.open.length)
      if (closeIndex === -1) return false
      if (silent) {
        state.pos = closeIndex + m.close.length
        return true
      }
      return orig(state, silent)
    }
  }
  // substitution: handle silent pos advancement separately
  const subRule = md.inline.ruler.__rules__.find((r) => r.name === 'critic_substitution')
  if (subRule) {
    const orig = subRule.fn
    subRule.fn = (state, silent) => {
      const start = state.pos
      if (!state.src.startsWith('{~~', start)) return orig(state, silent)
      const midIndex = state.src.indexOf('~>', start + 3)
      if (midIndex === -1) return false
      const closeIndex = state.src.indexOf('~~}', midIndex + 2)
      if (closeIndex === -1) return false
      if (silent) {
        state.pos = closeIndex + 3
        return true
      }
      return orig(state, silent)
    }
  }
  // Obsidian %% comments: render as muted spans (inline %%...%% and block %%%%...%%%%).
  const obsidianCommentMarkers = [
    { open: '%%%%', close: '%%%%', block: true },
    { open: '%%', close: '%%', block: false },
  ]
  md.inline.ruler.push('obsidian_comment', (state, silent) => {
    const start = state.pos
    let marker = null
    for (const m of obsidianCommentMarkers) {
      if (state.src.startsWith(m.open, start)) { marker = m; break }
    }
    if (!marker) return false
    const closeIndex = state.src.indexOf(marker.close, start + marker.open.length)
    if (closeIndex === -1) return false
    if (!showObsidianComments) {
      state.pos = closeIndex + marker.close.length
      return true
    }
    if (silent) { state.pos = closeIndex + marker.close.length; return true }
    const inner = state.src.slice(start + marker.open.length, closeIndex)
    const cls = marker.block
      ? 'obsidian-comment obsidian-comment-block'
      : 'obsidian-comment'
    const tag = 'span'
    const token = state.push('html_inline', '', 0)
    token.content = '<' + tag + ' class="' + cls + '">' + md.utils.escapeHtml(inner) + '</' + tag + '>'
    state.pos = closeIndex + marker.close.length
    return true
  })

  md.use(sourceLinePlugin)
  md.use(headingIdPlugin)
  includePlaceholderPlugin(md)
  includeSplitPlugin(md)
  linkEnhancePlugin(md)
  md.use(diagramPlugin)

  return md
}
