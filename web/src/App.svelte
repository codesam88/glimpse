<script>
  import { onMount, onDestroy, tick } from 'svelte'
  import { createMarkdown, shortenLinkLabel, stripFrontmatter, isFrontmatterOnly } from './lib/markdown.js'
  import { sanitizeHtml, renderDiagrams, setDiagramTypeEnabled } from './lib/diagrams.js'
  import { setIncludeEmbedMode, setShowCriticComments, setShowObsidianComments } from './lib/markdown.js'
  import { dirname, resolvePathAgainst } from './lib/paths.js'
  import { PRESETS, PRESET_LABELS, DEFAULT_PRESET, normalizePreset, normalizeStoredDark, resolveAppearance, systemPrefersDark, isLegacyDarkTheme, applyAppearance } from './lib/appearance.js'
  import { transformCriticMarkup, wrapWithMarkers } from './lib/reviewTransforms.js'
  // transclude runtime uses fillIncludes (no text expansion)
  import { replaceOuterContent, removeOuter, insertReplyInside, parseCommentTree, ownCommentText, findCommentNodeAtOffset, findOuterAt, flattenComments, replaceObsidianAt, removeObsidianAt, maskCodeBlocks } from './lib/comments.js'
  import { includeTraversalError, includeSizeError, includeInnerMarkdown, includeNestedBaseDir } from './lib/includes.js'
  import { buildVirtualDoc, clampVirtualLine, resolveAllSourceLines, resolveSourceLine, isMmdPath } from './lib/virtualDoc.js'
  import { blockRangeInLines } from './lib/includeEdit.js'
  import { getDefaults, findAction, mergeBindings } from './lib/keymap.js'
  import Icon from './lib/Icon.svelte'
  import Menu from './lib/Menu.svelte'
  import CommentMenu from './lib/CommentMenu.svelte'
  import { Dialog, Portal, Tabs } from '@skeletonlabs/skeleton-svelte'
  import { setRunners, setRunner, runAction as registryRunAction, getAction } from './lib/actions.js'

  let html = ''
  let themePreset = DEFAULT_PRESET
  let darkMode = false
  // Where the mode came from: 'system' (OS signal, live-tracked) or 'manual'
  // (the toggle wrote a stored choice). Stored wins; system is the default.
  let darkSource = 'system'
  let osMediaQuery = null
  let osMediaHandler = null
  let loading = true
  let error = ''
  let md
  let zoom = 1
  // Review is selection-first: actions read the preview's current selection
  // (or caret) and apply immediately. Preview mouseup snapshots it because the
  // toolbar/menu click that invokes the action moves focus off the preview and
  // drops the live document selection. `{ range, text }` or null.
  let previewSelection = null
  // Armed review modes: only Insert and Comment use these. Highlight/Delete
  // stay selection-first and never touch this state.
  let reviewMode = null // null | 'note' | 'insert'
  let statusMessage = ''
  let linkError = null
  let fullscreenDiagramHtml = null
  let includeOpenPath = null
  let currentIncludedPaths = []
  let includedUnwatch = []
  // Session overlay for review writes inside transcluded regions: path →
  // edited text. fillIncludes reads through this map first, so Tauri writes
  // (disk + overlay) and browser writes (overlay only — the browser has no
  // disk write path) share one code path. includeTexts records the last
  // successfully read text per path (overlay first, same source fillIncludes
  // renders) for the getIncludeText test surface. includeHashes records the
  // UNDERLYING source hash at the last sync (fresh read, or our own
  // write-through in Tauri) — the external-change guard compares its bypass
  // re-read against this, never against the overlay, so our own session
  // writes in the browser (where fetch can never see the overlay) do not
  // false-positive as external changes.
  let includeOverrides = new Map()
  let includeTexts = new Map()
  let includeHashes = new Map()
  let settingsOpen = false
  let settings = { autosave: true, autoReload: true, autosaveInterval: 2000, diagramTypes: { mermaid: true, plantuml: true, dot: true, wavedrom: true, nomnoml: true }, embedLinkedMarkdown: true, showHtmlComments: false, showObsidianComments: true, showCriticComments: true }  // sidebar
  let sidebarOpen = true
  let sidebarTab = 'outline'
  // Debug-only menu items. Enable with ?debug=1 (persisted to localStorage
  // 'debug'), localStorage.debug = 'true', or the Tauri --debug flag.
  let debugEnabled = false
  // keybindings
  let bindings = mergeBindings(getDefaults(), {})
  let outlineItems = []
  let commentItems = []
  let flatCommentItems = []
  let activeHeadingLine = null
  // Composite virtual document: flattened (path, srcLine) mapping for the
  // parent plus transcluded includes. Phase 1 consumers: outline highlight
  // and click-to-heading only (vLine space). Anchors/comments stay on the old
  // parent-coordinate path until Phases 2–3.
  let virtualDoc = null
  let virtualDocKey = ''
  // sidebar comment editing
  let commentDialog = null
  let commentTextareaEl = null
  // Menubar coordination: exactly one File/View/Review menu can be open.
  let openMenu = null
  // Hover-follow opens the hovered menu. A click that lands on a menu hover
  // just opened confirms it instead of toggling it shut; a second click (or
  // Escape/outside click) still closes.
  let menuOpenedByHover = false
  let menuClickConfirmsHover = false
  let activeCommentId = null
  let currentPath = ''
  let unwatch = null
  // navigation history
  let navHistory = []
  let navIndex = -1
  // review undo/redo
  let undoStack = []
  let redoStack = []
  let undoing = false
  let debounceTimer = null
  let lastHash = ''
  let storeHandle = null

  // document state
  let text = ''
  let dirty = false

  // preview pane
  let previewEl = null
  // Last block touched in the rendered view. Accept/reject-selection consumes
  // this when the menu click has already collapsed the live selection.
  let previewBlockSnapshot = null

  // disk conflict guard
  let conflict = null
  let ignoredDiskHash = null
  let externalChange = null
  // scroll sync
  let programmaticScroll = false
  let userScrolledDuringFill = false
  let resizeObserver = null
  let resizeTimer = null
  let resizeAnchor = null
  let resizeObserverEnabled = false
  // Anchor at the last settled scroll position. Geometry changes (resize,
  // zoom, sidebar, reflow) must restore THIS, never an anchor captured after
  // the layout already moved.
  let restAnchor = null
  let restAnchorTimer = null

  // save echo suppression
  let saving = false
  let lastSavedHash = null

  const isTauri = () => typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__

  async function getStore() {
    if (storeHandle) return storeHandle
    const { load } = await import('@tauri-apps/plugin-store')
    storeHandle = await load('settings.json', { autoSave: false, defaults: {} })
    return storeHandle
  }

  async function persist(key, value) {
    if (isTauri()) {
      try {
        const store = await getStore()
        await store.set(key, value)
        await store.save()
      } catch (e) { console.warn('persist failed', e) }
      return
    }
    try { localStorage.setItem(key, JSON.stringify(value)) } catch (e) { console.warn('persist failed', e) }
  }

  function hashText(s) {
    let h = 0
    for (let i = 0; i < s.length; i++) {
      h = (Math.imul(31, h) + s.charCodeAt(i)) | 0
    }
    return h + ':' + s.length
  }

  // scrollMode: 'anchor' keeps the logical position across reflows (same doc),
  // 'top' starts a freshly opened document at the top, 'none' leaves scrolling
  // to the caller (openPath with preserveScroll restores explicitly).
  async function loadText(source, scrollMode = 'anchor') {
    if (!md) md = createMarkdown()
    const baseDir = currentPath ? dirname(currentPath) : ''
    const h = hashText(source)
    if (h === lastHash && html) return
    // A re-render replaces every node under #rendered, detaching the block and
    // the range the preview snapshots point at. Keep them valid for the live
    // DOM only.
    previewBlockSnapshot = null
    previewSelection = null
    const anchor = scrollMode === 'anchor' ? captureAnchor() : null
    userScrolledDuringFill = false
    lastHash = h
    html = sanitizeHtml(md.render(source))
    await tick()
    const root = document.querySelector('#rendered')
    if (root) {
      await renderDiagrams(root)
      const included = await fillIncludes(root, 0, new Set(), baseDir)
      currentIncludedPaths = included.paths
      // Single writer, atomic swap: build the full snapshot off to the side,
      // then swap the reference. Rebuild is O(total lines), already bounded
      // by the depth-5 / 512 KB / cycle guards. Skipped when neither the
      // parent nor any include text changed (hash memo, like lastHash).
      rebuildVirtualDoc(source, included.tree)
      // Included markdown/.mmd is injected after the first pass; render the
      // placeholders it introduced (already-rendered ones are skipped).
      await renderDiagrams(root)
      await watchIncluded()
    }
    refreshSidebar()
    if (anchor && !userScrolledDuringFill) {
      requestAnimationFrame(() => restoreAnchor(anchor))
    } else if (scrollMode === 'top' && previewEl && !userScrolledDuringFill) {
      restAnchor = null
      programmaticScroll = true
      previewEl.scrollTop = 0
      requestAnimationFrame(() => { programmaticScroll = false })
    }
  }

  async function readPath(path) {
    if (isTauri()) {
      const { readTextFile } = await import('@tauri-apps/plugin-fs')
      return await readTextFile(path)
    }
    throw new Error('No file reader in browser mode')
  }

  function parentOf(p) { return p.replace(/[\\/][^\\/]*$/, '') }
  function baseOf(p) { const parts = p.split(/[\\/]/); return parts[parts.length - 1] }

  // scroll sync helpers
  // Composite rebuild trigger: every path that can desync the map rebuilds
  // it from the already-fetched include texts (no re-read here).
  function rebuildVirtualDoc(source, tree) {
    const childHashes = []
    const collect = (nodes) => {
      for (const n of nodes || []) {
        childHashes.push(n.path + ':' + (typeof n.srcText === 'string' ? hashText(n.srcText) : 'err:' + (n.error || '')))
        collect(n.children)
      }
    }
    collect(tree)
    const key = hashText(source) + '|' + childHashes.join(',')
    if (virtualDoc && key === virtualDocKey) return
    virtualDoc = buildVirtualDoc(source, tree || [], currentPath || 'parent')
    virtualDocKey = key
  }

  function getPreviewTopSourceLine() {
    if (!previewEl) return null
    const rect = previewEl.getBoundingClientRect()
    // Virtual-line space: refreshSidebar stamps every [data-source-line]
    // element — parent and included alike — with its data-virtual-line
    // (parent: identity; included: owning-segment lookup). No include-root
    // filtering: the top of the viewport may be inside an include.
    const tagged = Array.from(previewEl.querySelectorAll('[data-source-line]'))
    if (!tagged.length) return null
    let best = null
    for (const el of tagged) {
      const r = el.getBoundingClientRect()
      if (r.top >= rect.top - 2) { best = el; break }
    }
    if (!best) best = tagged[tagged.length - 1]
    const src = parseInt(best.getAttribute('data-source-line'), 10)
    const vAttr = best.getAttribute('data-virtual-line')
    let vLine = vAttr != null ? parseInt(vAttr, 10) : NaN
    if (isNaN(vLine)) vLine = isNaN(src) ? 0 : src
    // Legacy parent-coordinate equivalent for not-yet-migrated consumers:
    // inside an include the placeholder's parent line is the stable proxy.
    const ir = best.closest('.include-root')
    const line = ir
      ? parseInt(ir.getAttribute('data-include-line'), 10)
      : src
    return { el: best, line, vLine }
  }

  function captureAnchor() {
    if (!previewEl) return null
    const rect = previewEl.getBoundingClientRect()
    const els = Array.from(previewEl.querySelectorAll('[data-source-line]'))
    let best = null
    for (const el of els) {
      const r = el.getBoundingClientRect()
      if (r.bottom > rect.top + 1) { best = el; break }
    }
    if (!best && els.length) best = els[0]
    if (!best) return null
    const src = parseInt(best.getAttribute('data-source-line'), 10)
    const vAttr = best.getAttribute('data-virtual-line')
    let vLine = vAttr != null ? parseInt(vAttr, 10) : NaN
    if (isNaN(vLine)) {
      if (isNaN(src)) return null
      vLine = src
    }
    const frac = (best.getBoundingClientRect().top - rect.top) / Math.max(1, rect.height)
    const ir = best.closest('.include-root')
    const line = ir ? parseInt(ir.getAttribute('data-include-line'), 10) : src
    return { vLine, line, frac, rev: virtualDoc ? virtualDoc.revision : null }
  }

  function restoreAnchor(a) {
    if (!a || !previewEl) return
    let el = null
    if (a.vLine != null && !isNaN(a.vLine)) {
      let v = a.vLine
      if (virtualDoc && a.rev != null && a.rev !== virtualDoc.revision) {
        // Stale revision (edits/watch reloads shifted lines): fall back to
        // the nearest surviving segment rather than dropping the restore.
        const clamped = clampVirtualLine(virtualDoc, v)
        if (clamped == null) return
        v = clamped
      }
      const tagged = Array.from(previewEl.querySelectorAll('[data-source-line][data-virtual-line]'))
      el = tagged.find((e) => parseInt(e.getAttribute('data-virtual-line'), 10) === v) || null
      if (!el) {
        // Exact element gone (diagram reflow): nearest surviving at or above.
        let bestV = -1
        for (const e of tagged) {
          const ev = parseInt(e.getAttribute('data-virtual-line'), 10)
          if (!isNaN(ev) && ev <= v && ev > bestV) { bestV = ev; el = e }
        }
        if (!el && tagged.length) el = tagged[0]
      }
    } else {
      // Legacy pre-tag anchors: match the parent line outside includes.
      const els = Array.from(previewEl.querySelectorAll('[data-source-line]')).filter((el) => !el.closest('.include-root'))
      el = els.find((e) => parseInt(e.getAttribute('data-source-line'), 10) === a.line) || null
    }
    if (!el) return
    const previewRect = previewEl.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const target = previewEl.scrollTop + (r.top - previewRect.top) - a.frac * previewRect.height
    programmaticScroll = true
    previewEl.scrollTop = Math.max(0, target)
    restAnchor = a
    requestAnimationFrame(() => { programmaticScroll = false })
  }

  // Recomputed lazily after the user stops scrolling (reading hundreds of
  // element rects on every scroll event would be wasteful).
  function noteRestAnchor() {
    clearTimeout(restAnchorTimer)
    restAnchorTimer = setTimeout(() => {
      if (!programmaticScroll) restAnchor = captureAnchor()
    }, 150)
  }

  // sidebar helpers
  // Virtual-line anchor search: the nearest tagged element at or above the
  // target virtual line, including inside .include-root. Replaces the old
  // parent-line scan that filtered includes out and drifted near them.
  function findAnchorForVirtualLine(vLine) {
    if (!previewEl) return null
    const t = vLine == null || isNaN(vLine) ? 0 : vLine
    const tagged = Array.from(previewEl.querySelectorAll('[data-source-line][data-virtual-line]'))
    if (tagged.length) {
      let best = null
      let bestV = -1
      for (const el of tagged) {
        const ev = parseInt(el.getAttribute('data-virtual-line'), 10)
        if (isNaN(ev)) continue
        if (ev <= t && ev > bestV) { bestV = ev; best = el }
      }
      if (!best) best = tagged[0]
      return best
    }
    const els = Array.from(previewEl.querySelectorAll('[data-source-line]')).filter((el) => !el.closest('.include-root'))
    let best = null
    for (const el of els) {
      const sl = parseInt(el.getAttribute('data-source-line'), 10)
      if (isNaN(sl)) continue
      if (sl <= t) best = el
    }
    if (!best && els.length) best = els[0]
    return best
  }

  function updateSidebarActive() {
    if (!previewEl) return
    const info = getPreviewTopSourceLine()
    const topLine = info && !isNaN(info.line) ? info.line : 0
    const topVLine = info && info.vLine != null && !isNaN(info.vLine) ? info.vLine : topLine
    let activeH = null
    for (const h of outlineItems) {
      if (h.vLine == null || isNaN(h.vLine)) continue
      if (h.vLine <= topVLine + 1) activeH = h
      else break
    }
    activeHeadingLine = activeH ? activeH.vLine : (outlineItems.length ? outlineItems[0].vLine : null)
    let activeC = null
    for (const c of commentItems) {
      const cv = c.vLine != null && !isNaN(c.vLine) ? c.vLine : c.line
      if (cv <= topVLine + 1) activeC = c
      else break
    }
    if (!activeC && commentItems.length) activeC = commentItems[0]
    activeCommentId = activeC ? activeC.id : null
  }

  function refreshSidebar() {
    const root = document.querySelector('#rendered')
    outlineItems = []
    commentItems = []
    if (!root) {
      activeHeadingLine = null
      activeCommentId = null
      return
    }
    // Phase 1: one pass over every positioned element. Tag each with its
    // virtual line (parent: identity; included: owning segment lookup) and
    // build the outline from the DOM headings in document order — which is
    // the virtual order — resolving each to its vLine with per-(path,srcLine)
    // occurrence counting so duplicate includes join correctly. A single
    // shared occurrence map keeps element tags and outline joins consistent.
    const vd = virtualDoc
    const occ = new Map()
    const headItems = []
    let hi = 0
    for (const el of root.querySelectorAll('[data-source-line]')) {
      const src = parseInt(el.getAttribute('data-source-line'), 10)
      let vLine = null
      let path = null
      if (!isNaN(src)) {
        const ir = el.closest('.include-root')
        path = ir ? ir.getAttribute('data-include-path') : (vd ? vd.path : null)
        if (vd && path) {
          const key = path + '\n' + src
          const n = occ.get(key) || 0
          occ.set(key, n + 1)
          const all = resolveAllSourceLines(vd, path, src)
          if (all.length) vLine = all[Math.min(n, all.length - 1)]
        } else if (!vd) {
          vLine = src
        }
        if (vLine != null) el.setAttribute('data-virtual-line', String(vLine))
        else el.removeAttribute('data-virtual-line')
      }
      if (/^H[1-6]$/.test(el.tagName)) {
        headItems.push({
          id: 'h-' + (hi++),
          level: parseInt(el.tagName.slice(1), 10),
          text: (el.textContent || '').trim(),
          line: isNaN(src) ? 0 : src,
          vLine,
          path,
          srcLine: isNaN(src) ? 0 : src,
          el,
        })
      }
    }
    outlineItems = headItems
    let idx = 0
    const topCards = []
    const criticRoots = parseCommentTree(text)
    const criticChips = Array.from(root.querySelectorAll('.critic.comment'))
    let chipIdx = 0
    const buildCriticFromNode = (node, isTop) => {
      const stripped = ownCommentText(node)
      const _parsed = parseCommentAuthor(stripped.trim())
      const line = (text.slice(0, node.start).match(/\n/g) || []).length
      // Critic markup is lexed from the parent text, so it stays
      // parent-pathed; the virtual line joins it to scroll/highlight space.
      const parentPath = vd ? vd.path : null
      const cardVLine = vd && parentPath ? resolveSourceLine(vd, parentPath, line) : line
      let el = null
      if (isTop) {
        el = criticChips[chipIdx] || null
        chipIdx++
        if (!el) el = null
      }
      const anchor = el && el.getClientRects && el.getClientRects().length ? el : findAnchorForVirtualLine(cardVLine)
      const card = {
        id: 'c-' + (idx++),
        kind: 'critic',
        text: _parsed.text,
        author: _parsed.author,
        line,
        vLine: cardVLine != null ? cardVLine : line,
        path: parentPath,
        srcLine: line,
        el,
        anchorEl: anchor,
        replies: [],
      }
      for (const ch of (node.children || [])) {
        const replyCard = buildCriticFromNode(ch, false)
        replyCard.anchorEl = card.el || card.anchorEl
        replyCard.el = null
        card.replies.push(replyCard)
      }
      return card
    }
    if (settings.showCriticComments !== false) {
      for (const node of criticRoots) {
        topCards.push(buildCriticFromNode(node, true))
      }
    }
    const obsidianEls = Array.from(root.querySelectorAll('.obsidian-comment'))
    let obsidianOccurrence = 0
    if (settings.showObsidianComments !== false) {
    for (const el of obsidianEls) {
      // skip obsidian comments nested inside a critic comment? keep top-level
      if (el.closest('.critic.comment')) continue
      const block = el.closest('[data-source-line]')
      const src = block ? parseInt(block.getAttribute('data-source-line'), 10) : NaN
      const safeLine = isNaN(src) ? 0 : src
      // Inside .include-root the source line is the *included* file's line:
      // resolve to (path, srcLine, vLine) via the owning segment. Prefer the
      // data-virtual-line tag stamped earlier in this same pass (occurrence
      // counting already joined duplicate includes); fall back to a first-
      // occurrence segment lookup.
      const ir = el.closest('.include-root')
      const ownerPath = ir ? ir.getAttribute('data-include-path') : (vd ? vd.path : null)
      let obsVLine = null
      if (block) {
        const vAttr = block.getAttribute('data-virtual-line')
        const tagged = vAttr != null ? parseInt(vAttr, 10) : NaN
        if (!isNaN(tagged)) obsVLine = tagged
      }
      if (obsVLine == null && vd && ownerPath) {
        const hit = resolveSourceLine(vd, ownerPath, safeLine)
        if (hit != null) obsVLine = hit
      }
      if (obsVLine == null) obsVLine = safeLine
      const anchor = el.getClientRects && el.getClientRects().length ? el : (block || findAnchorForVirtualLine(obsVLine))
      const _parsed = parseCommentAuthor((el.textContent || '').trim())
      topCards.push({
        id: 'c-' + (idx++),
        kind: 'obsidian',
        text: _parsed.text,
        author: _parsed.author,
        line: safeLine,
        vLine: obsVLine,
        path: ownerPath,
        srcLine: safeLine,
        el,
        anchorEl: anchor,
        replies: [],
        occurrence: obsidianOccurrence++,
      })
    }
    }

    // HTML comments from source (outside fenced blocks and inline code spans)
    const masked = maskCodeBlocks(String(text))
    const htmlRegex = /<!--([\s\S]*?)-->/g
    let m
    while (settings.showHtmlComments === true && (m = htmlRegex.exec(masked)) !== null) {
      const line = masked.slice(0, m.index).split('\n').length - 1
      const excerpt = m[1].trim().replace(/\s+/g, ' ')
      // HTML comments are lexed from the parent text (parent-pathed); the
      // anchor search below is virtual, so it may land inside an include.
      const htmlPath = vd ? vd.path : null
      const htmlVLine = vd && htmlPath ? (resolveSourceLine(vd, htmlPath, line) ?? line) : line
      const anchor = findAnchorForVirtualLine(htmlVLine)
      const _parsed2 = parseCommentAuthor(excerpt)
      topCards.push({
        id: 'c-' + (idx++),
        kind: 'html',
        text: _parsed2.text,
        author: _parsed2.author,
        line,
        vLine: htmlVLine,
        path: htmlPath,
        srcLine: line,
        el: null,
        anchorEl: anchor,
        replies: [],
      })
    }

    topCards.sort((a, b) => {
      const av = a.vLine != null && !isNaN(a.vLine) ? a.vLine : a.line
      const bv = b.vLine != null && !isNaN(b.vLine) ? b.vLine : b.line
      return av - bv
    })
    commentItems = topCards

    // flattened pre-order array for pair-index math
    const flatten = (cards) => {
      const out = []
      for (const c of cards) {
        out.push(c)
        out.push(...flatten(c.replies || []))
      }
      return out
    }
    flatCommentItems = flatten(commentItems)
    activeHeadingLine = outlineItems.length ? outlineItems[0].vLine : null
    activeCommentId = commentItems.length ? commentItems[0].id : null
    updateSidebarActive()
  }

  function scrollToHeading(item) {
    if (!item || !item.el || !previewEl) return
    const previewRect = previewEl.getBoundingClientRect()
    const r = item.el.getBoundingClientRect()
    previewEl.scrollTop += r.top - previewRect.top - 8
    activeHeadingLine = item.vLine
  }

  function scrollToComment(item) {
    if (!item || !previewEl) return
    let target = item.el
    if (!target || (target.getClientRects && target.getClientRects().length === 0)) {
      target = item.anchorEl || findAnchorForVirtualLine(item.vLine != null ? item.vLine : item.line)
    }
    if (!target) return
    const previewRect = previewEl.getBoundingClientRect()
    const r = target.getBoundingClientRect()
    previewEl.scrollTop += r.top - previewRect.top - 8
    activeCommentId = item.id
  }

  function handlePreviewScroll() {
    if (!programmaticScroll) { userScrolledDuringFill = true; noteRestAnchor() }
    updateSidebarActive()
  }

  async function watchIncluded() {
    for (const u of includedUnwatch) { try { await u() } catch {} }
    includedUnwatch = []
    if (!isTauri()) return
    const dirs = new Set(currentIncludedPaths.map((p) => parentOf(p)))
    for (const dir of dirs) {
      try {
        const { watch } = await import('@tauri-apps/plugin-fs')
        const uw = await watch(dir, (event) => {
          const paths = (event && (event.paths || (event.path && [event.path]))) || []
          if (!paths.some((p) => currentIncludedPaths.some((ip) => String(p).endsWith(baseOf(ip))))) return
          clearTimeout(debounceTimer)
          debounceTimer = setTimeout(async () => {
            if (!currentPath || saving || dirty) return
            try {
              lastHash = ''
              await loadText(text)
            } catch (e) { console.warn(e) }
          }, 300)
        }, { recursive: false, delayMs: 500 })
        includedUnwatch.push(uw)
      } catch (e) { console.warn(e) }
    }
  }

  async function watchParent(path) {
    if (!isTauri() || !path) return
    if (unwatch) { try { await unwatch() } catch {} ; unwatch = null }
    const parent = parentOf(path)
    const name = baseOf(path)
    try {
      const { watch } = await import('@tauri-apps/plugin-fs')
      unwatch = await watch(parent, (event) => {
        const paths = (event && (event.paths || (event.path && [event.path]))) || []
        if (!paths.some((p) => String(p).endsWith(name))) return
        clearTimeout(debounceTimer)
        debounceTimer = setTimeout(async () => {
          if (!currentPath || saving) return
          try {
            const newText = await readPath(currentPath)
            const newHash = hashText(newText)
            if (lastSavedHash && newHash === lastSavedHash) { lastSavedHash = null; return }
            if (newHash === hashText(text)) return
            if (dirty) {
              if (ignoredDiskHash && newHash === ignoredDiskHash) return
              conflict = { diskText: newText, diskHash: newHash }
              return
            }
            if (!settings.autoReload) {
              externalChange = { diskText: newText, diskHash: newHash }
              return
            }
            const prevScroll = previewEl ? previewEl.scrollTop : 0
            text = newText
            await loadText(newText)
            dirty = false
            await tick()
            requestAnimationFrame(() => {
              if (previewEl) previewEl.scrollTop = prevScroll
            })
          } catch (e) { console.warn(e) }
        }, 300)
      }, { recursive: false, delayMs: 500 })
    } catch (e) {
      console.warn('watch failed', e)
    }
  }

  // Single adoption path for every document switch: set the path and text,
  // re-render, reset dirty state, re-arm the parent watcher, then update nav
  // history and undo. Callers keep their own guards (dirty/conflict, error
  // handling, anchor capture) and the scroll policy rides on `scroll`.
  //   scroll:    loadText scroll mode ('top' | 'anchor' | 'none')
  //   renderOnly: wrap the text in a mmd fence (linked .mmd documents)
  //   watch:     re-arm the parent file watcher
  //   history:   'push' appends like a user navigation (50-entry cap),
  //              'append' appends only when the stack top is a different doc
  //              (file input), 'reset' replaces the stack with just this
  //              document, 'none' leaves the stack to the caller
  //              (back/forward, reload).
  // Deliberate per-caller drift, preserved here rather than normalised:
  // fixtures never touch dirty/lastSavedHash/undo (they are demo reloads, not
  // user navigations) and replace the nav stack outright; onFile arms no
  // watcher (browser mode has no fs events), keeps lastSavedHash, and clears
  // undo unconditionally.
  async function adoptDocument(path, source, {
    scroll = 'top',
    renderOnly = false,
    watch = true,
    history = 'push',
    dirtyReset = true,
    savedHashReset = true,
    undoReset = 'changed',
  } = {}) {
    const prevPath = currentPath
    const finalText = renderOnly ? '```mermaid\n' + source + '\n```' : source
    previewBlockSnapshot = null
    previewSelection = null
    // A new document root means fresh include reads: drop the session overlay
    // and its hashes/texts so a previous document's edits never leak in.
    // (In Tauri the overlay always mirrors disk, so re-reads are identical;
    // in the browser the overlay is the store, scoped to this document.)
    includeOverrides = new Map()
    includeTexts = new Map()
    includeHashes = new Map()
    currentPath = path
    text = finalText
    lastHash = ''
    await loadText(finalText, scroll)
    if (dirtyReset) dirty = false
    if (savedHashReset) lastSavedHash = null
    if (watch) await watchParent(path)
    if (history === 'push' || history === 'append') {
      const top = navHistory[navHistory.length - 1]
      // 'push' treats the call as a navigation: compare against the previous
      // document. 'append' is the file-input flow, which only appends when the
      // top of the stack is a different document and otherwise leaves an
      // existing forward entry untouched.
      const navigates = history === 'push' ? !!path && path !== prevPath : !!path && top !== path
      if (navigates) {
        if (navIndex < navHistory.length - 1) navHistory = navHistory.slice(0, navIndex + 1)
        if (history === 'append' || navHistory.length === 0 || navHistory[navHistory.length - 1] !== path) {
          navHistory.push(path)
          if (navHistory.length > 50) navHistory.shift()
          navHistory = [...navHistory]
        }
        navIndex = navHistory.length - 1
      }
    } else if (history === 'reset') {
      navHistory = path ? [path] : []
      navIndex = path ? 0 : -1
    }
    if (undoReset === 'always' || (undoReset === 'changed' && path !== prevPath)) {
      undoStack = []
      redoStack = []
    }
  }

  async function openPath(path, preserveScroll = false, fromNav = false) {
    if (!path) return false
    // dirty guard for switching to a different document
    if (dirty && path !== currentPath && path !== '') {
      try {
        const t = await readPath(path)
        conflict = { diskText: t, diskHash: hashText(t), path, navigation: true }
      } catch (e) {
        error = String(e)
      }
      return false
    }
    conflict = null
    ignoredDiskHash = null
    loading = true
    error = ''
    const anchor = preserveScroll ? captureAnchor() : null
    try {
      let t
      try { t = await readPath(path) }
      catch (e) {
        if (!isTauri()) {
          const r = await fetch(path)
          if (!r.ok) throw e
          t = await r.text()
        } else throw e
      }
      await adoptDocument(path, t, {
        scroll: preserveScroll ? 'none' : 'top',
        history: fromNav ? 'none' : 'push',
      })
      if (preserveScroll) {
        await tick()
        requestAnimationFrame(() => {
          if (anchor) restoreAnchor(anchor)
        })
      }
      return true
    } catch (e) {
      error = String(e)
      html = ''
      lastHash = ''
      return false
    } finally {
      loading = false
    }
  }

  async function loadFixture() {
    loading = true
    error = ''
    try {
      const r = await fetch('/fixture.md')
      // Set before the ok check, as before: a failed fixture fetch leaves the
      // path pointed at the demo document while the old text stays rendered.
      currentPath = 'fixture.md'
      if (!r.ok) throw new Error('fixture not found (' + r.status + ')')
      const t = await r.text()
      await adoptDocument('fixture.md', t, {
        watch: false,
        history: 'reset',
        dirtyReset: false,
        savedHashReset: false,
        undoReset: 'none',
      })
    } catch (e) {
      error = String(e)
    } finally {
      loading = false
    }
  }

  async function loadReviewFixture() {
    loading = true
    error = ''
    try {
      const r = await fetch('/fixture-review.md')
      currentPath = 'fixture-review.md'
      if (!r.ok) throw new Error('review fixture not found (' + r.status + ')')
      const t = await r.text()
      await adoptDocument('fixture-review.md', t, {
        watch: false,
        history: 'reset',
        dirtyReset: false,
        savedHashReset: false,
        undoReset: 'none',
      })
    } catch (e) {
      error = String(e)
    } finally {
      loading = false
    }
  }

  async function onFile(e) {
    const f = e.target.files && e.target.files[0]
    if (!f) return
    loading = true
    error = ''
    try {
      const t = await f.text()
      // Browser file input: no fs watcher exists, and undo is cleared even
      // when the same basename is re-selected (kept from the original flow).
      await adoptDocument(f.name, t, {
        watch: false,
        history: 'append',
        savedHashReset: false,
        undoReset: 'always',
      })
    } catch (err) {
      error = String(err)
    } finally {
      loading = false
    }
  }

  async function applyAppearanceAndRerender() {
    const a = captureAnchor()
    applyAppearance({ preset: themePreset, dark: darkMode })
    const root = document.querySelector('#rendered')
    if (root) {
      root.querySelectorAll('.diagram-placeholder').forEach((ph) => {
        ph.dataset.rendered = ''
        ph.innerHTML = ''
      })
      await renderDiagrams(root)
    }
    requestAnimationFrame(() => restoreAnchor(a))
  }

  // OS tracking is only live while no manual choice is stored: the toggle
  // stops it (persisting the manual choice), and a fresh profile with no
  // stored preference starts it.
  function stopOsTracking() {
    if (osMediaQuery && osMediaHandler) {
      try {
        if (typeof osMediaQuery.removeEventListener === 'function') osMediaQuery.removeEventListener('change', osMediaHandler)
        else if (typeof osMediaQuery.removeListener === 'function') osMediaQuery.removeListener(osMediaHandler)
      } catch {}
    }
    osMediaQuery = null
    osMediaHandler = null
  }

  function startOsTracking() {
    stopOsTracking()
    try {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
      osMediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
      osMediaHandler = (e) => {
        if (darkSource !== 'system') return
        darkMode = !!(e && e.matches)
        applyAppearanceAndRerender()
      }
      if (typeof osMediaQuery.addEventListener === 'function') osMediaQuery.addEventListener('change', osMediaHandler)
      else if (typeof osMediaQuery.addListener === 'function') osMediaQuery.addListener(osMediaHandler)
    } catch {}
  }

  async function setThemePreset(next) {
    themePreset = normalizePreset(next)
    persist('theme', themePreset)
    await applyAppearanceAndRerender()
  }

  async function setDarkMode(next) {
    darkMode = !!next
    darkSource = 'manual'
    stopOsTracking()
    persist('dark', darkMode)
    await applyAppearanceAndRerender()
  }

  async function saveFile() {
    if (isTauri()) {
      if (!currentPath) return
      saving = true
      try {
        const { writeTextFile } = await import('@tauri-apps/plugin-fs')
        lastSavedHash = hashText(text)
        await writeTextFile(currentPath, text)
        dirty = false
      } catch (e) { error = String(e) }
      finally { saving = false }
      return
    }
    // browser mode: keep the dirty flow functional (no disk) by clearing dirty
    lastSavedHash = hashText(text)
    dirty = false
    showStatus('saved')
  }

  async function reloadFile() {
    if (isTauri() && currentPath) {
      await openPath(currentPath, false)
      return
    }
    await loadFixture()
  }

  async function exitApp() {
    if (!isTauri()) return
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().close()
    } catch (e) { error = String(e) }
  }
  function pushUndo(entry) {
    if (undoing) return
    if (!entry || entry.prevText === entry.nextText) return
    // Parent entries carry the parent path; include entries carry the
    // included file's path, so undo of an included edit restores that file
    // (disk in Tauri, overlay in browser).
    if (!entry.path) entry.path = currentPath
    undoStack.push(entry)
    if (undoStack.length > 100) undoStack.shift()
    redoStack = []
  }

  async function applyTransformedText(newText) {
    if (newText === text) return
    const prev = text
    text = newText
    lastHash = ''
    await loadText(newText)
    dirty = true
    scheduleAutosave()
    pushUndo({ path: currentPath, prevText: prev, nextText: newText })
    // The transform just re-rendered the preview, so the snapshotted node and
    // range are detached. A later Accept/reject sel or marking action with no
    // live selection must ask for a selection instead of widening the stale
    // block to the end of the file.
    previewBlockSnapshot = null
    previewSelection = null
  }

  async function setReviewText(newText) {
    if (newText === text) return
    text = newText
    lastHash = ''
    await loadText(newText)
    dirty = true
    scheduleAutosave()
  }

  async function undoReview() {
    if (undoStack.length === 0) return
    const entry = undoStack.pop()
    redoStack.push(entry)
    undoing = true
    try {
      const entryPath = entry.path || currentPath
      if (entryPath === currentPath) {
        await setReviewText(entry.prevText)
      } else {
        await persistIncludeText(entryPath, entry.prevText)
        noteIncludeSynced(entryPath, entry.prevText)
        await refreshAfterIncludeEdit()
      }
    } finally {
      undoing = false
    }
  }

  async function redoReview() {
    if (redoStack.length === 0) return
    const entry = redoStack.pop()
    undoStack.push(entry)
    undoing = true
    try {
      const entryPath = entry.path || currentPath
      if (entryPath === currentPath) {
        await setReviewText(entry.nextText)
      } else {
        await persistIncludeText(entryPath, entry.nextText)
        noteIncludeSynced(entryPath, entry.nextText)
        await refreshAfterIncludeEdit()
      }
    } finally {
      undoing = false
    }
  }

  // Review actions operate on the rendered view only. Accept/reject selection
  // resolves the current preview selection to its enclosing source block and
  // transforms that block, so it never dead-ends without an editor.
  function selectedPreviewBlock() {
    if (!previewEl) return null
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return null
    const range = sel.getRangeAt(0)
    if (!previewEl.contains(range.commonAncestorContainer)) return null
    const startNode = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer
    const endNode = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer
    const startBlock = startNode ? startNode.closest('[data-source-line]') : null
    const endBlock = endNode ? endNode.closest('[data-source-line]') : null
    if (!startBlock || startBlock !== endBlock) return null
    // Blocks inside .include-root resolve to the included file (owning
    // segment lookup); callers branch on block.closest('.include-root').
    return startBlock
  }

  async function applySelectionTransform(kind) {
    const block = selectedPreviewBlock() || previewBlockSnapshot
    if (!block) { showStatus('select text in the preview first'); return }
    const res = await applyBlockEdit(block, (chunk) => transformCriticMarkup(chunk, kind))
    // Refusals (.mmd/error regions) already showed the open-that-file message.
    if (!res.ok && !res.refused) showStatus('no CriticMarkup in selection')
  }

  function acceptAll() { applyTransformedText(transformCriticMarkup(text, 'accept')) }
  function rejectAll() { applyTransformedText(transformCriticMarkup(text, 'reject')) }
  function acceptSelection() { return applySelectionTransform('accept') }
  function rejectSelection() { return applySelectionTransform('reject') }

  function parseCommentAuthor(raw) {
    const m = String(raw || '').trim().match(/^@([A-Za-z0-9_-]+)[:\s]\s*([\s\S]*)$/)
    if (m) return { author: m[1], text: m[2].trim() }
    return { author: null, text: String(raw || '').trim() }
  }
  function startEditComment(item) {
    if (item && item.kind === 'html') { showStatus('HTML comments are read-only'); return }
    if (isIncludedComment(item) && (!item || item.kind !== 'obsidian')) {
      const el = item.el || item.anchorEl
      const ir = el && typeof el.closest === 'function' ? el.closest('.include-root') : null
      includeOpenPath = ir ? (ir.getAttribute('data-include-path') || null) : includeOpenPath
      showStatus('included from ' + (includeOpenPath || '') + ' — open that file to edit')
      return
    }
    commentDialog = {
      mode: 'edit',
      item,
      author: item.author || '',
      text: item.text || '',
    }
  }
  async function confirmCommentDialog() {
    if (!commentDialog) return
    const trimmed = commentDialog.text.trim()
    if (!trimmed) return
    const author = commentDialog.author.trim()
    try { localStorage.setItem('commentAuthor', author) } catch {}
    if (commentDialog.mode === 'edit') {
      await applyCommentEdit(commentDialog.item, author, trimmed)
      commentDialog = null
      reviewMode = null
      return
    }
    const pending = commentDialog.pending
    if (pending.includePath) {
      // Comment created on transcluded text: the markup lands in the included
      // file at the dialog's scoped offsets, never in the parent.
      const live = includeTexts.has(pending.includePath) ? includeTexts.get(pending.includePath) : null
      if (live == null || !pending.buildIncludeText) {
        showStatus('included from ' + pending.includePath + ' — open that file to edit')
        commentDialog = null
        reviewMode = null
        return
      }
      const res = await applyIncludeEdit(pending.includePath, live, pending.buildIncludeText(author, trimmed))
      if (res.ok && pending.blockVLine != null) {
        const anchor = findAnchorForVirtualLine(pending.blockVLine)
        if (anchor && previewEl) {
          const previewRect = previewEl.getBoundingClientRect()
          const r = anchor.getBoundingClientRect()
          previewEl.scrollTop += r.top - previewRect.top - 8
        }
      }
      commentDialog = null
      reviewMode = null
      return
    }
    const newText = pending.buildText(author, trimmed)
    const node = findCommentNodeAtOffset(newText, pending.markerOffsetAbs)
    const flat = flattenComments(parseCommentTree(newText))
    const nodeIndex = node ? flat.indexOf(node) : -1
    await applyTransformedText(newText)
    if (nodeIndex >= 0) {
      const criticCards = flatCommentItems.filter((c) => c.kind === 'critic')
      const target = criticCards[nodeIndex]
      if (target) {
        sidebarOpen = true
        setSidebarTab('comments')
        persist('sidebarOpen', true)
        await tick()
        scrollToComment(target)
        activeCommentId = target.id
      }
    } else if (pending.blockLine != null) {
      // insert mode has no comment card: scroll the preview to the edited block
      const blockVLine = virtualDoc
        ? (resolveSourceLine(virtualDoc, virtualDoc.path, pending.blockLine) ?? pending.blockLine)
        : pending.blockLine
      const anchor = findAnchorForVirtualLine(blockVLine)
      if (anchor && previewEl) {
        const previewRect = previewEl.getBoundingClientRect()
        const r = anchor.getBoundingClientRect()
        previewEl.scrollTop += r.top - previewRect.top - 8
      }
    }
    commentDialog = null
    reviewMode = null
  }
  function cancelCommentDialog() {
    commentDialog = null
    reviewMode = null
  }
  function isIncludedComment(item) {
    const el = item && (item.el || item.anchorEl)
    return !!(el && typeof el.closest === 'function' && el.closest('.include-root'))
  }
  function criticIndexFor(item) {
    const idx = flatCommentItems.findIndex((c) => c.id === item.id)
    let ci = 0
    for (let i = 0; i <= idx && i < flatCommentItems.length; i++) {
      if (flatCommentItems[i].kind === 'critic') ci++
    }
    return Math.max(0, ci - 1)
  }
  // Occurrence of an obsidian chip *within its own include file*: the card's
  // global occurrence counts rendered chips in DOM order, but
  // replace/removeObsidianAt count %%…%% spans in one source text, so
  // included edits re-index among the chips of the same .include-root.
  function obsidianLocalOccurrence(item) {
    const el = item && item.el
    if (!el || typeof el.closest !== 'function') return -1
    const ir = el.closest('.include-root')
    if (!ir) return item.occurrence ?? -1
    const chips = Array.from(document.querySelectorAll('#rendered .obsidian-comment'))
      .filter((c) => !c.closest('.critic.comment') && c.closest('.include-root') === ir)
    return chips.indexOf(el)
  }
  function includeRefusalFor(item) {
    const el = item && (item.el || item.anchorEl)
    const ir = el && typeof el.closest === 'function' ? el.closest('.include-root') : null
    const incPath = ir ? (ir.getAttribute('data-include-path') || '') : ''
    return { ir, incPath, refusal: ir ? includeWriteRefusal(ir, incPath) : null }
  }
  async function applyCommentEdit(item, author, commentText) {
    if (item && item.kind === 'html') { showStatus('HTML comments are read-only'); return }
    if (isIncludedComment(item)) {
      if (!item || item.kind !== 'obsidian') {
        const { incPath } = includeRefusalFor(item)
        includeOpenPath = incPath || null
        showStatus('included from ' + (incPath || '') + ' — open that file to edit')
        return
      }
      const { ir, incPath, refusal } = includeRefusalFor(item)
      if (refusal || !ir) {
        includeOpenPath = incPath || null
        showStatus(refusal || ('included from ' + (incPath || '') + ' — open that file to edit'))
        return
      }
      const current = includeTexts.has(incPath) ? includeTexts.get(incPath) : null
      if (current == null) {
        includeOpenPath = incPath || null
        showStatus('included from ' + incPath + ' — open that file to edit')
        return
      }
      const localOcc = obsidianLocalOccurrence(item)
      if (localOcc < 0) {
        showStatus('included from ' + incPath + ' — open that file to edit')
        return
      }
      const newInner = author ? ('@' + author + ': ' + commentText).trim() : commentText.trim()
      const newText = replaceObsidianAt(current, localOcc, newInner)
      if (newText !== current) await applyIncludeEdit(incPath, current, newText)
      return
    }
    const newInner = author ? ('@' + author + ': ' + commentText).trim() : commentText.trim()
    if (item.kind === 'obsidian') {
      const newText = replaceObsidianAt(text, item.occurrence ?? 0, newInner)
      if (newText !== text) await applyTransformedText(newText)
    } else {
      const ci = criticIndexFor(item)
      const newText = replaceOuterContent(text, ci, newInner)
      if (newText !== text) await applyTransformedText(newText)
    }
  }
  async function deleteComment(item) {
    if (item && item.kind === 'html') { showStatus('HTML comments are read-only'); return }
    if (isIncludedComment(item)) {
      if (!item || item.kind !== 'obsidian') {
        const { incPath } = includeRefusalFor(item)
        includeOpenPath = incPath || null
        showStatus('included from ' + (incPath || '') + ' — open that file to edit')
        return
      }
      const { ir, incPath, refusal } = includeRefusalFor(item)
      if (refusal || !ir) {
        includeOpenPath = incPath || null
        showStatus(refusal || ('included from ' + (incPath || '') + ' — open that file to edit'))
        return
      }
      const current = includeTexts.has(incPath) ? includeTexts.get(incPath) : null
      if (current == null) {
        includeOpenPath = incPath || null
        showStatus('included from ' + incPath + ' — open that file to edit')
        return
      }
      const localOcc = obsidianLocalOccurrence(item)
      if (localOcc < 0) {
        showStatus('included from ' + incPath + ' — open that file to edit')
        return
      }
      const newText = removeObsidianAt(current, localOcc)
      if (newText !== current) {
        await applyIncludeEdit(incPath, current, newText)
        showStatus('comment deleted')
      }
      return
    }
    let newText = text
    if (item.kind === 'obsidian') {
      newText = removeObsidianAt(text, item.occurrence ?? 0)
    } else {
      const ci = criticIndexFor(item)
      newText = removeOuter(text, ci)
    }
    if (newText !== text) {
      await applyTransformedText(newText)
      showStatus('comment deleted')
    }
  }
  async function replyComment(item) {
    if (item && item.kind === 'html') { showStatus('HTML comments are read-only'); return }
    if (item.kind === 'obsidian') {
      showStatus('replies not supported for obsidian comments')
      return
    }
    if (isIncludedComment(item)) {
      const el = item.el || item.anchorEl
      const ir = el && typeof el.closest === 'function' ? el.closest('.include-root') : null
      includeOpenPath = ir ? (ir.getAttribute('data-include-path') || null) : includeOpenPath
      showStatus('included from ' + (includeOpenPath || '') + ' — open that file to edit')
      return
    }
    const ci = criticIndexFor(item)
    const parentNode = findOuterAt(text, ci)
    const lastAuthor = (commentItems.flatMap((c) => [c, ...(c.replies || [])]).map((c) => c.author).filter(Boolean).pop()) || localStorage.getItem('commentAuthor') || ''
    commentDialog = {
      mode: 'reply',
      item,
      pending: {
        ci,
        parentNode,
        text,
        buildText: (author, commentText) => {
          const authorPrefix = author ? '@' + author + ': ' : ''
          return insertReplyInside(text, ci, '{>>' + authorPrefix + commentText + '<<}')
        },
        markerOffsetAbs: parentNode ? parentNode.innerEnd + 2 : 0,
      },
      author: lastAuthor,
      text: '',
    }
  }
  // Review is selection-first: invoking an action reads the preview's current
  // selection/caret and applies it immediately. Nothing is armed, so there is
  // no mode to cancel or to abort on an outside click.
  function currentPreviewSelection() {
    if (previewEl) {
      const sel = window.getSelection()
      if (sel && sel.rangeCount > 0) {
        const live = sel.getRangeAt(0)
        if (previewEl.contains(live.commonAncestorContainer)) return live.cloneRange()
      }
    }
    const snap = previewSelection
    if (!snap || !previewEl) return null
    // The snapshot is a range from the last mouseup; a re-render detaches it.
    if (!previewEl.contains(snap.range.commonAncestorContainer)) return null
    return snap.range.cloneRange()
  }
  function clearPreviewSelection() {
    previewSelection = null
    try { window.getSelection().removeAllRanges() } catch (e) {}
  }
  function blockForRange(range) {
    const startNode = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer
    const endNode = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer
    return {
      startBlock: startNode ? startNode.closest('[data-source-line]') : null,
      endBlock: endNode ? endNode.closest('[data-source-line]') : null,
    }
  }

  // Highlight/Delete: the current text selection is the target. A collapsed
  // selection or no selection at all is a hint, never a silent no-op.
  async function applySelectionMark(kind) {
    const range = currentPreviewSelection()
    const selected = range ? range.toString() : ''
    if (!range || range.collapsed || !selected.trim()) {
      showStatus('select text in the preview first')
      return
    }
    const { startBlock, endBlock } = blockForRange(range)
    if (!startBlock || !endBlock) { showStatus('cannot mark this text'); return }
    if (startBlock !== endBlock) { showStatus('select within one paragraph'); return }
    const res = await applyBlockEdit(startBlock, (chunk) => {
      const span = locateSelectionInChunk(chunk, selected)
      if (!span) { showStatus('selection not found in source'); return null }
      return chunk.slice(0, span.start) + wrapWithMarkers(chunk.slice(span.start, span.end), kind) + chunk.slice(span.end)
    })
    if (res.ok) clearPreviewSelection()
  }

  function runReviewAction(kind) {
    if (kind === 'highlight') return applySelectionMark('highlight')
    if (kind === 'strike') return applySelectionMark('deletion')
    if (kind === 'comment') {
      if (reviewMode === 'note') { reviewMode = null; return }
      reviewMode = 'note'
      sidebarOpen = true
      setSidebarTab('comments')
      persist('sidebarOpen', true)
      return
    }
    if (kind === 'insert') {
      if (reviewMode === 'insert') { reviewMode = null; return }
      reviewMode = 'insert'
      return
    }
  }
  function resolveLocalPath(href) {
    return resolvePathAgainst(dirname(currentPath), href)
  }
  function validateMarkdownSource(src) {
    const text = String(src ?? '')
    if (!text.trim()) return false
    // A frontmatter-only document has nothing to read: the rendered section is
    // metadata, not document content.
    if (!stripFrontmatter(text).trim() || isFrontmatterOnly(text)) return false
    try { md.parse(text, {}) } catch (e) { return false }
    return true
  }
  async function openExternal(url) {
    if (isTauri()) {
      try {
        const { openUrl } = await import('@tauri-apps/plugin-opener')
        await openUrl(url)
      } catch (e) { showStatus('Could not open link') }
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }
  async function readFileForInclude(p) {
    try { return await readPath(p) } catch (e) {
      if (!isTauri()) {
        // no-store: the external-change guard compares this against the hash
        // recorded at read time, so it must never serve a stale entry.
        const resp = await fetch(p, { cache: 'no-store' })
        if (!resp.ok) throw new Error('not found')
        const txt = await resp.text()
        if (txt.includes('<div id="app"') && !/# /.test(txt) && !txt.includes('```')) throw new Error('not found')
        return txt
      }
      throw e
    }
  }

  // Fresh read that bypasses the session overlay: the conflict guard's
  // ground truth for "did the file change underneath us".
  async function readIncludeFresh(p) {
    try { return await readPath(p) } catch (e) {
      if (!isTauri()) {
        const resp = await fetch(p, { cache: 'no-store' })
        if (!resp.ok) throw new Error('not found')
        const txt = await resp.text()
        if (txt.includes('<div id="app"') && !/# /.test(txt) && !txt.includes('```')) throw new Error('not found')
        return txt
      }
      throw e
    }
  }

  // Single write path for included files, observable in both shells: Tauri
  // persists to disk AND updates the overlay; the browser updates the overlay
  // only (saveFile there is already a no-op for the same reason).
  async function persistIncludeText(p, content) {
    if (isTauri()) {
      const { writeTextFile } = await import('@tauri-apps/plugin-fs')
      await writeTextFile(p, content)
    }
    includeOverrides.set(p, content)
  }

  // Post-write rebuild for included files. The parent text is byte-identical,
  // so assigning `html` would hand Svelte the same string and skip the DOM
  // update — fillIncludes would then see only already-filled placeholders
  // and never re-read through the overlay. Clear first to force full DOM
  // turnover, then rebuild exactly like the external-change path
  // (loadText re-renders parent + re-runs fillIncludes, which re-reads via
  // the overlay), restoring the vLine anchor captured before the clear.
  async function refreshAfterIncludeEdit() {
    const anchor = captureAnchor()
    html = ''
    await tick()
    previewBlockSnapshot = null
    previewSelection = null
    lastHash = ''
    await loadText(text)
    if (anchor) requestAnimationFrame(() => restoreAnchor(anchor))
  }

  // Our own write just synced the underlying source (write-through): record
  // its hash so the guard keeps comparing against post-write truth. Browser
  // only: the overlay is the store and fetch can never see it, so the base
  // stays at the last fresh read and our own writes never trip the guard.
  function noteIncludeSynced(p, contentText) {
    if (isTauri()) includeHashes.set(p, hashText(contentText))
  }

  async function fillIncludes(root, depth, visited, baseDir) {
    const collected = []
    const tree = []
    const placeholders = Array.from(root.querySelectorAll('.include-placeholder'))
    for (const ph of placeholders) {
      if (ph.dataset.filled === '1') continue
      ph.dataset.filled = '1'
      const rawPath = ph.getAttribute('data-include-path') || ''
      let lineNo = ph.getAttribute('data-include-line') || '0'
      if (!lineNo || lineNo === 'undefined' || lineNo === 'null') lineNo = '0'
      const resolved = resolvePathAgainst(baseDir, rawPath)
      const parentLine = parseInt(lineNo, 10)
      const node = {
        path: resolved,
        parentLine: isNaN(parentLine) ? 0 : parentLine,
        srcText: null,
        error: null,
        children: [],
      }
      tree.push(node)
      const container = document.createElement('div')
      container.className = 'include-root'
      container.setAttribute('data-include-path', resolved)
      container.setAttribute('data-include-line', lineNo)
      const header = document.createElement('div')
      header.className = 'include-header'
      const pathSpan = document.createElement('span')
      pathSpan.className = 'include-path'
      pathSpan.textContent = '📄 ' + resolved
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'include-open'
      btn.setAttribute('data-include-open', resolved)
      btn.textContent = 'Open ↗'
      header.appendChild(pathSpan)
      header.appendChild(btn)
      container.appendChild(header)

      const traversalError = includeTraversalError(resolved, visited, depth)
      if (traversalError) {
        node.error = traversalError
        container.setAttribute('data-include-error', traversalError)
        const msg = document.createElement('div')
        msg.textContent = traversalError
        container.appendChild(msg)
      } else {
        let content = null
        let err = null
        // Session overlay first: review writes inside includes land here (and
        // on disk in Tauri), so the re-render after a write picks them up.
        try { content = includeOverrides.has(resolved) ? includeOverrides.get(resolved) : await readFileForInclude(resolved) } catch (e) { err = e }
        const sizeError = err ? null : includeSizeError(resolved, content)
        if (err) {
          node.error = 'could not read: ' + resolved
          container.setAttribute('data-include-error', 'could not read: ' + resolved)
          const msg = document.createElement('div')
          msg.textContent = 'could not read: ' + resolved
          container.appendChild(msg)
        } else if (sizeError) {
          node.error = sizeError
          container.setAttribute('data-include-error', sizeError)
          const msg = document.createElement('div')
          msg.textContent = sizeError
          container.appendChild(msg)
        } else {
          const innerMd = includeInnerMarkdown(resolved, content)
          const nestedBaseDir = includeNestedBaseDir(resolved)
          const nestedVisited = new Set(visited)
          nestedVisited.add(resolved)
          const innerHtml = md.render(innerMd)
          const innerDiv = document.createElement('div')
          innerDiv.innerHTML = sanitizeHtml(innerHtml)
          const nestedIncluded = await fillIncludes(innerDiv, depth + 1, nestedVisited, nestedBaseDir)
          node.srcText = content
          node.children = nestedIncluded.tree
          // Last-known-good text + underlying hash: the getIncludeText
          // surface reads includeTexts (overlay first, same source the DOM
          // renders); the guard reads includeHashes, which tracks the
          // underlying source only — an overlay hit leaves it untouched.
          includeTexts.set(resolved, content)
          if (!includeOverrides.has(resolved)) includeHashes.set(resolved, hashText(content))
          collected.push(resolved, ...nestedIncluded.paths)
          while (innerDiv.firstChild) container.appendChild(innerDiv.firstChild)
        }
      }
      if (!container.getAttribute('data-include-error')) collected.push(resolved)
      ph.replaceWith(container)
    }
    // nested placeholders inside replaced containers already filled; but placeholders in root only
    return { paths: collected, tree }
  }

  async function handleLinkedDocument(resolved, src, renderOnly) {
    const finalSrc = renderOnly ? '```mermaid\n' + src + '\n```' : src
    // dirty guard
    if (dirty && resolved !== currentPath) {
      conflict = { diskText: finalSrc, diskHash: hashText(finalSrc), path: resolved, navigation: true }
      return
    }
    conflict = null
    ignoredDiskHash = null
    loading = true
    error = ''
    try {
      // Same adoption as openPath, but with text already in hand.
      await adoptDocument(resolved, src, { renderOnly })
    } catch (e) {
      error = String(e)
      html = ''
      lastHash = ''
    } finally {
      loading = false
    }
  }
  function toggleDiagramFullwidth(ph) {
    if (!ph) return
    ph.classList.toggle('diagram-fullwidth')
  }
  function openDiagramFullscreen(ph) {
    if (!ph) return
    // Sanitize at the sink: the modal renders with {@html}, and its bytes can
    // come from the diagram cache or a future writer, not only the sanitized
    // render path.
    fullscreenDiagramHtml = sanitizeHtml(ph.innerHTML)
    try { document.body.style.overflow = 'hidden' } catch {}
  }
  function closeDiagramFullscreen() {
    fullscreenDiagramHtml = null
    try { document.body.style.overflow = '' } catch {}
  }

  async function openIncludedPath(rawPath) {
    const resolved = resolveLocalPath(rawPath)
    includeOpenPath = null
    if (!isTauri()) {
      showStatus('open locally')
      return
    }
    await openPath(resolved, false)
  }

  async function handlePreviewClick(e) {
    const includeBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-include-open]') : null
    if (includeBtn) {
      e.stopPropagation()
      const raw = includeBtn.getAttribute('data-include-open') || ''
      await openIncludedPath(raw)
      return
    }
    const ctrl = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-diagram-action]') : null
    if (ctrl) {
      e.preventDefault()
      e.stopPropagation()
      const ph = ctrl.closest('.diagram-placeholder')
      const action = ctrl.getAttribute('data-diagram-action')
      if (action === 'fullwidth') toggleDiagramFullwidth(ph)
      else if (action === 'fullscreen') openDiagramFullscreen(ph)
      return
    }
    const a = e.target && typeof e.target.closest === 'function' ? e.target.closest('a') : null
    if (!a) return
    const href = (a.getAttribute('href') || a.getAttribute('data-href') || '').trim()
    if (!href) return
    e.preventDefault()
    e.stopPropagation()

    if (href.startsWith('#')) {
      const id = decodeURIComponent(href.slice(1))
      const el = document.getElementById(id)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' })
        el.classList.add('heading-flash')
        setTimeout(() => { try { el.classList.remove('heading-flash') } catch {} }, 1200)
      } else {
        showStatus('Heading not found: ' + href)
      }
      return
    }

    const schemeMatch = href.match(/^([a-z][a-z0-9+.-]*):/i)
    const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : ''
    const allowedSchemes = ['http', 'https', 'mailto', 'tel', 'file']
    if (scheme && !allowedSchemes.includes(scheme)) {
      showStatus('Unsupported link: ' + scheme + ':')
      return
    }
    if (scheme === 'http' || scheme === 'https' || scheme === 'mailto' || scheme === 'tel') {
      await openExternal(href)
      return
    }

    let localPath = href
    if (scheme === 'file') localPath = decodeURIComponent(href.replace(/^file:\/\//i, ''))
    localPath = localPath.split('#')[0].split('?')[0]
    if (!localPath) return
    const ext = (localPath.split('.').pop() || '').toLowerCase()
    const docExts = ['md', 'markdown', 'mmd']
    if (!docExts.includes(ext)) {
      if (isTauri()) {
        try {
          const { openPath: openSysPath } = await import('@tauri-apps/plugin-opener')
          await openSysPath(resolveLocalPath(localPath))
        } catch (err) { showStatus('Could not open file') }
      } else {
        showStatus('external file — open locally')
      }
      return
    }

    const resolved = resolveLocalPath(localPath)
    let src = ''
    let readOk = false
    try {
      src = await readPath(resolved)
      readOk = true
    } catch (err) {
      if (!isTauri()) {
        try {
          const r = await fetch(resolved)
          if (!r.ok) throw new Error('not found')
          src = await r.text()
          readOk = true
        } catch (e) { readOk = false }
      }
    }
    if (!readOk) {
      linkError = { path: resolved, message: 'Could not read file: ' + resolved }
      return
    }
    if (!validateMarkdownSource(src)) {
      linkError = { path: resolved, message: 'Could not parse document: ' + resolved }
      return
    }
    await handleLinkedDocument(resolved, src, ext === 'mmd')
  }

  function lineOffset(lines, lineIndex) {
    let off = 0
    for (let i = 0; i < lineIndex; i++) off += (lines[i] ? lines[i].length : 0) + 1
    return off
  }

  function blockSourceRange(blockEl) {
    const startLine = parseInt(blockEl.getAttribute('data-source-line'), 10)
    const all = Array.from(previewEl.querySelectorAll('[data-source-line]')).filter((el) => !el.closest('.include-root'))
    const idx = all.indexOf(blockEl)
    let endLine = text.split('\n').length
    if (idx >= 0 && idx < all.length - 1) {
      endLine = parseInt(all[idx + 1].getAttribute('data-source-line'), 10)
    }
    if (isNaN(endLine) || endLine <= startLine) {
      // ensure at least one source line
      endLine = startLine + 1
    }
    // instrumentation removed
    if (isNaN(startLine)) return null
    if (isNaN(endLine)) endLine = text.split('\n').length
    return { startLine, endLine }
  }

  async function applyBlockEdit(blockEl, transform) {
    const includeRoot = blockEl.closest('.include-root')
    if (includeRoot) return applyIncludeBlockEdit(blockEl, includeRoot, transform)
    const range = blockSourceRange(blockEl)
    // instrumentation removed
    if (!range) return { ok: false, line: null }
    const lines = text.split('\n')
    const startOff = lineOffset(lines, range.startLine)
    const endOff = lineOffset(lines, range.endLine)
    const chunk = text.slice(startOff, endOff)
    const newChunk = transform(chunk)
    // instrumentation removed
    if (newChunk === null || newChunk === chunk) return { ok: false, line: range.startLine }
    const newText = text.slice(0, startOff) + newChunk + text.slice(endOff)
    await applyTransformedText(newText)
    return { ok: true, line: range.startLine }
  }

  // Block range against included lines: the same next-block-end logic as
  // blockSourceRange, but scoped to the [data-source-line] sequence within
  // one .include-root and bounded by the included file's line count — never
  // the parent text.
  function includeBlockSourceRange(blockEl, includeRoot, totalLines) {
    const startLine = parseInt(blockEl.getAttribute('data-source-line'), 10)
    const all = Array.from(includeRoot.querySelectorAll('[data-source-line]'))
    const idx = all.indexOf(blockEl)
    const srcLines = all.map((el) => parseInt(el.getAttribute('data-source-line'), 10))
    if (isNaN(startLine) || idx < 0) return null
    return blockRangeInLines(srcLines, idx, totalLines)
  }

  // Review writes refused inside transcluded regions: .mmd includes render as
  // a synthetic fenced block (never corrupt it), and error placeholders
  // (unreadable / cycle / depth / too-large / ditaa-or-disabled) have no
  // source lines to map.
  function includeWriteRefusal(includeRoot, incPath) {
    if (!includeRoot) return null
    if (isMmdPath(incPath || '')) return 'included from ' + (incPath || '') + ' — open that file to edit'
    if (includeRoot.hasAttribute('data-include-error')) {
      return 'included from ' + (incPath || '') + ' — open that file to edit'
    }
    return null
  }

  // The single write path for included files. Resolves nothing from the DOM:
  // the caller passes the already-sliced new text. Guards: an overlay-
  // bypassing fresh re-read vs the underlying hash at the last sync aborts on
  // external change (names the file, never silently overwrites). Refresh
  // mirrors the external-change path (DOM turnover + loadText re-renders the
  // parent and re-runs fillIncludes, which re-reads through the overlay)
  // with anchor restore by vLine.
  async function applyIncludeEdit(incPath, prevText, newText) {
    if (newText === prevText) return { ok: false }
    let fresh = null
    try { fresh = await readIncludeFresh(incPath) } catch (e) { fresh = null }
    const recorded = includeHashes.has(incPath) ? includeHashes.get(incPath) : null
    if (fresh !== null && recorded !== null && hashText(fresh) !== recorded) {
      showStatus('included file changed on disk: ' + incPath + ' — reload before editing')
      return { ok: false }
    }
    try {
      await persistIncludeText(incPath, newText)
    } catch (e) {
      showStatus('could not save included file: ' + incPath)
      return { ok: false }
    }
    pushUndo({ path: incPath, prevText, nextText: newText })
    noteIncludeSynced(incPath, newText)
    await refreshAfterIncludeEdit()
    return { ok: true }
  }

  async function applyIncludeBlockEdit(blockEl, includeRoot, transform) {
    const incPath = includeRoot.getAttribute('data-include-path') || ''
    const refusal = includeWriteRefusal(includeRoot, incPath)
    if (refusal) {
      includeOpenPath = incPath || null
      showStatus(refusal)
      return { ok: false, line: null, refused: true }
    }
    let current = includeTexts.has(incPath) ? includeTexts.get(incPath) : null
    if (current == null) {
      try {
        current = await readIncludeFresh(incPath)
        includeTexts.set(incPath, current)
        includeHashes.set(incPath, hashText(current))
      } catch (e) {
        includeOpenPath = incPath || null
        showStatus('included from ' + incPath + ' — open that file to edit')
        return { ok: false, line: null, refused: true }
      }
    }
    const lines = current.split('\n')
    const range = includeBlockSourceRange(blockEl, includeRoot, lines.length)
    if (!range) return { ok: false, line: null }
    const startOff = lineOffset(lines, range.startLine)
    const endOff = lineOffset(lines, range.endLine)
    const chunk = current.slice(startOff, endOff)
    const newChunk = transform(chunk)
    if (newChunk === null || newChunk === chunk) return { ok: false, line: range.startLine }
    const newText = current.slice(0, startOff) + newChunk + current.slice(endOff)
    const res = await applyIncludeEdit(incPath, current, newText)
    return { ok: res.ok, line: range.startLine }
  }

  // The rendered view is not byte-identical to the source: typographer
  // replacements (curly quotes, en/em dashes, ellipsis) and shortened
  // autolink labels change the text the user selects. Normalize both sides
  // through those same transforms before falling back to a search, so a
  // marking mode still lands on the right raw span instead of dead-ending.
  const RENDERED_TEXT_EXPANSIONS = {
    '\u2018': "'",
    '\u2019': "'",
    '\u201c': '"',
    '\u201d': '"',
    '\u2013': '--',
    '\u2014': '---',
    '\u2026': '...',
    '\u00b1': '+-',
    '\u00a9': '(c)',
    '\u00ae': '(r)',
    '\u2122': '(tm)',
  }

  function normalizeRenderedText(value) {
    let norm = ''
    const rawIndex = []
    for (let i = 0; i < value.length; i++) {
      const rep = RENDERED_TEXT_EXPANSIONS[value[i]] || value[i]
      for (let k = 0; k < rep.length; k++) rawIndex.push(i)
      norm += rep
    }
    rawIndex.push(value.length)
    return { norm, rawIndex }
  }

  // A shortened autolink shows only the host/basename while the source keeps
  // the full URL. When the selection is exactly that shortened label, mark
  // the whole URL token (marking only the host would split the link).
  function expandShortenedAutolink(chunk, start, end) {
    let tokenStart = start
    let tokenEnd = end
    while (tokenStart > 0 && !/\s/.test(chunk[tokenStart - 1])) tokenStart--
    while (tokenEnd < chunk.length && !/\s/.test(chunk[tokenEnd])) tokenEnd++
    const tokenLength = tokenEnd - tokenStart
    let lead = 0
    while (lead < tokenLength && '<(["\''.includes(chunk[tokenStart + lead])) lead++
    let trail = tokenLength
    while (trail > lead && '>)]}"\'.,;:!?'.includes(chunk[tokenStart + trail - 1])) trail--
    if (tokenStart + lead > start || tokenStart + trail < end) return { start, end }
    const token = chunk.slice(tokenStart + lead, tokenStart + trail)
    const selectedText = chunk.slice(start, end)
    if (!token || token === selectedText) return { start, end }
    if (!/^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|file:\/\/)/i.test(token)) return { start, end }
    const label = shortenLinkLabel(token, token)
    if (label && label === selectedText) {
      return { start: tokenStart + lead, end: tokenStart + trail }
    }
    return { start, end }
  }

  function locateSelectionInChunk(chunk, selected) {
    if (!selected) return null
    // Exact matches keep their existing span (first occurrence).
    const exact = chunk.indexOf(selected)
    if (exact !== -1) return expandShortenedAutolink(chunk, exact, exact + selected.length)
    const haystack = normalizeRenderedText(chunk)
    const needle = normalizeRenderedText(selected)
    const found = haystack.norm.indexOf(needle.norm)
    if (found === -1) return null
    return {
      start: haystack.rawIndex[found],
      end: haystack.rawIndex[found + needle.norm.length],
    }
  }

  // Scope a preview block to its writable text: parent blocks splice the
  // parent `text`; blocks inside an `.include-root` splice the included
  // file's text (overlay first, same source fillIncludes reads). Returns null
  // after showing the refusal status for .mmd/error regions.
  function resolveScopeChunk(blockEl) {
    const includeRoot = blockEl ? blockEl.closest('.include-root') : null
    if (!includeRoot) {
      const r = blockSourceRange(blockEl)
      if (!r) return null
      const linesArr = text.split('\n')
      const startOff = lineOffset(linesArr, r.startLine)
      const endOff = lineOffset(linesArr, r.endLine)
      return {
        incPath: null,
        base: text,
        range: r,
        startOff,
        endOff,
        chunk: text.slice(startOff, endOff),
        blockLine: r.startLine,
        blockVLine: null,
      }
    }
    const incPath = includeRoot.getAttribute('data-include-path') || ''
    const refusal = includeWriteRefusal(includeRoot, incPath)
    if (refusal) {
      includeOpenPath = incPath || null
      showStatus(refusal)
      return null
    }
    const current = includeTexts.has(incPath) ? includeTexts.get(incPath) : null
    if (current == null) {
      includeOpenPath = incPath || null
      showStatus('included from ' + incPath + ' — open that file to edit')
      return null
    }
    const linesArr = current.split('\n')
    const r = includeBlockSourceRange(blockEl, includeRoot, linesArr.length)
    if (!r) return null
    const startOff = lineOffset(linesArr, r.startLine)
    const endOff = lineOffset(linesArr, r.endLine)
    const vAttr = blockEl.getAttribute('data-virtual-line')
    const parsed = vAttr != null ? parseInt(vAttr, 10) : NaN
    return {
      incPath,
      base: current,
      range: r,
      startOff,
      endOff,
      chunk: current.slice(startOff, endOff),
      blockLine: r.startLine,
      blockVLine: isNaN(parsed) ? null : parsed,
    }
  }

  // Preview pointer up: remember the block (Accept/Reject sel fallback) and the
  // range itself. Review actions are invoked from the toolbar, menu or a
  // shortcut, and that click/move drops the live document selection — the
  // snapshot is the user's last selection inside the preview. A click that
  // leaves no selection (or one outside the preview) resets it.
  async function onPreviewMouseUp() {
    previewBlockSnapshot = selectedPreviewBlock()
    if (!previewEl) return
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) { previewSelection = null; if (!reviewMode) return; return }
    const range = sel.getRangeAt(0)
    if (!previewEl.contains(range.commonAncestorContainer)) { previewSelection = null; /* leave armed mode in place */ return }
    previewSelection = { range: range.cloneRange(), text: sel.toString() }

    // Armed Insert/Comment: the mouseup (drag end or click) is the trigger.
    if (!reviewMode) return
    statusMessage = ''
    clearTimeout(statusTimer)

    const startNode = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer
    const endNode = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer
    const startBlock = startNode ? startNode.closest('[data-source-line]') : null
    const endBlock = endNode ? endNode.closest('[data-source-line]') : null

    if (!startBlock || !endBlock) {
      showStatus('cannot place comment here')
      try { sel.removeAllRanges() } catch (e) {}
      return
    }
    if (startBlock !== endBlock) {
      showStatus('select within one paragraph')
      return
    }
    const sc = resolveScopeChunk(startBlock)
    if (!sc) {
      try { sel.removeAllRanges() } catch (e) {}
      return
    }

    const selected = sel.toString()

    if (reviewMode === 'note') {
      if (selected.trim()) {
        const span = locateSelectionInChunk(sc.chunk, selected)
        if (!span) { showStatus('selection not found in source'); try { sel.removeAllRanges() } catch (e) {}; return }
        const selectedRaw = sc.chunk.slice(span.start, span.end)
        const startOff = sc.startOff
        const chunk = sc.chunk
        const lastAuthor = (commentItems.flatMap((c) => [c, ...(c.replies || [])]).map((c) => c.author).filter(Boolean).pop()) || localStorage.getItem('commentAuthor') || ''
        const buildNoteOn = (base, author, commentText) => {
          const authorPrefix = author ? '@' + author + ': ' : ''
          const wrapped = wrapWithMarkers(selectedRaw + ' {>>' + (authorPrefix ? ' ' + authorPrefix : ' ') + commentText + '<<}', 'highlight')
          return base.slice(0, startOff) + chunk.slice(0, span.start) + wrapped + chunk.slice(span.end) + base.slice(startOff + chunk.length)
        }
        commentDialog = {
          mode: 'add',
          item: null,
          pending: {
            blockLine: sc.blockLine,
            blockVLine: sc.blockVLine,
            includePath: sc.incPath,
            buildText: sc.incPath ? null : (author, commentText) => buildNoteOn(text, author, commentText),
            buildIncludeText: sc.incPath ? (author, commentText) => buildNoteOn(includeTexts.get(sc.incPath) ?? sc.base, author, commentText) : null,
            markerOffsetAbs: startOff + span.start + 4 + selectedRaw.length,
          },
          author: lastAuthor,
          text: '',
        }
      } else {
        const clickNode = range.startContainer.nodeType === 3 ? range.startContainer : range.startContainer.firstChild
        const clickOffset = range.startOffset
        const renderedPrefix = (clickNode && clickNode.textContent) ? clickNode.textContent.slice(0, clickOffset) : ''
        const startOff = sc.startOff
        const endOff = sc.endOff
        const chunk = sc.chunk
        let pos = -1
        if (renderedPrefix.trim()) {
          pos = chunk.indexOf(renderedPrefix)
          if (pos === -1) pos = chunk.lastIndexOf(renderedPrefix.trim())
        }
        if (renderedPrefix.trim() && pos === -1) {
          showStatus('cannot place comment here')
          try { sel.removeAllRanges() } catch (e) {}
          return
        }
        const insertAt = pos === -1 ? chunk.length : pos + renderedPrefix.length
        const lastAuthor = (commentItems.flatMap((c) => [c, ...(c.replies || [])]).map((c) => c.author).filter(Boolean).pop()) || localStorage.getItem('commentAuthor') || ''
        const buildClickNoteOn = (base, author, commentText) => {
          const authorPrefix = author ? '@' + author + ': ' : ''
          return base.slice(0, startOff) + chunk.slice(0, insertAt) + ' {>>' + (authorPrefix ? ' ' + authorPrefix : ' ') + commentText + '<<}' + chunk.slice(insertAt) + base.slice(endOff)
        }
        commentDialog = {
          mode: 'add',
          item: null,
          pending: {
            blockLine: sc.blockLine,
            blockVLine: sc.blockVLine,
            includePath: sc.incPath,
            buildText: sc.incPath ? null : (author, commentText) => buildClickNoteOn(text, author, commentText),
            buildIncludeText: sc.incPath ? (author, commentText) => buildClickNoteOn(includeTexts.get(sc.incPath) ?? sc.base, author, commentText) : null,
            markerOffsetAbs: startOff + insertAt + 1,
          },
          author: lastAuthor,
          text: '',
        }
      }
      reviewMode = null
    } else if (reviewMode === 'insert') {
      if (selected.trim()) {
        const span = locateSelectionInChunk(sc.chunk, selected)
        if (!span) { showStatus('selection not found in source'); try { sel.removeAllRanges() } catch (e) {}; return }
        const deletion = wrapWithMarkers(sc.chunk.slice(span.start, span.end), 'deletion')
        const res = await applyBlockEdit(startBlock, (c) => {
          const inner = locateSelectionInChunk(c, selected)
          if (!inner) return null
          return c.slice(0, inner.start) + wrapWithMarkers(c.slice(inner.start, inner.end), 'deletion') + c.slice(inner.end)
        })
        if (!res.ok) { try { sel.removeAllRanges() } catch (e) {}; return }
        reviewMode = null
        const insertAt = span.start + deletion.length
        const buildInsertOn = (base, commentText) => base.slice(0, sc.startOff + insertAt) + wrapWithMarkers(commentText, 'addition') + base.slice(sc.startOff + insertAt)
        commentDialog = {
          mode: 'insert',
          item: null,
          pending: {
            blockLine: sc.blockLine,
            blockVLine: sc.blockVLine,
            includePath: sc.incPath,
            buildText: sc.incPath ? null : (_author, commentText) => buildInsertOn(text, commentText),
            buildIncludeText: sc.incPath ? (_author, commentText) => buildInsertOn(includeTexts.get(sc.incPath) ?? sc.base, commentText) : null,
            markerOffsetAbs: sc.startOff + insertAt + 1,
          },
          author: '',
          text: '',
        }
      } else {
        const clickNode = range.startContainer.nodeType === 3 ? range.startContainer : range.startContainer.firstChild
        const clickOffset = range.startOffset
        const renderedPrefix = (clickNode && clickNode.textContent) ? clickNode.textContent.slice(0, clickOffset) : ''
        const startOff = sc.startOff
        const endOff = sc.endOff
        const chunk = sc.chunk
        let pos = -1
        if (renderedPrefix.trim()) {
          pos = chunk.indexOf(renderedPrefix)
          if (pos === -1) pos = chunk.lastIndexOf(renderedPrefix.trim())
        }
        if (renderedPrefix.trim() && pos === -1) { showStatus('cannot place comment here'); try { sel.removeAllRanges() } catch (e) {}; return }
        const insertAt = pos === -1 ? chunk.length : pos + renderedPrefix.length
        const buildInsertOn = (base, commentText) => base.slice(0, startOff) + chunk.slice(0, insertAt) + wrapWithMarkers(commentText, 'addition') + chunk.slice(insertAt) + base.slice(endOff)
        commentDialog = {
          mode: 'insert',
          item: null,
          pending: {
            blockLine: sc.blockLine,
            blockVLine: sc.blockVLine,
            includePath: sc.incPath,
            buildText: sc.incPath ? null : (_author, commentText) => buildInsertOn(text, commentText),
            buildIncludeText: sc.incPath ? (_author, commentText) => buildInsertOn(includeTexts.get(sc.incPath) ?? sc.base, commentText) : null,
            markerOffsetAbs: startOff + insertAt + 1,
          },
          author: '',
          text: '',
        }
        reviewMode = null
      }
    }
    try { sel.removeAllRanges() } catch (e) {}
  }

  function showStatus(msg) {
    statusMessage = msg
    clearTimeout(statusTimer)
    statusTimer = setTimeout(() => { statusMessage = '' }, 2500)
  }
  let statusTimer = null
  let autosaveTimer = null
  function scheduleAutosave() {
    if (autosaveTimer) return
    autosaveTimer = setTimeout(async () => {
      autosaveTimer = null
      if (!settings.autosave || !dirty || !currentPath || conflict || externalChange) return
      await saveFile()
    }, settings.autosaveInterval || 2000)
  }

  $: if (!dirty && autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null }

  function toggleSidebar() {
    sidebarOpen = !sidebarOpen
    persist('sidebarOpen', sidebarOpen)
  }
  function persistSettings() {
    try { localStorage.setItem('settings', JSON.stringify(settings)) } catch {}
    persist('settings', settings)
    applySettingsSideEffects()
  }
  // Settings are a plain object; reassigning the touched level keeps the
  // menu checked states in sync (nested mutation alone is not reactive).
  function patchSettings(patch) {
    settings = { ...settings, ...patch }
    persistSettings()
  }
  function toggleDiagramType(type) {
    const enabled = settings.diagramTypes[type] !== false
    patchSettings({ diagramTypes: { ...settings.diagramTypes, [type]: !enabled } })
    rerenderDiagrams()
  }
  function applySettingsSideEffects() {
    try { setIncludeEmbedMode(settings.embedLinkedMarkdown !== false) } catch (e) {}
    const dt = settings.diagramTypes || {}
    for (const k of ['mermaid','plantuml','dot','wavedrom','nomnoml']) {
      setDiagramTypeEnabled(k, dt[k] !== false)
    }
    try { setShowCriticComments(settings.showCriticComments !== false) } catch (e) {}
    try { setShowObsidianComments(settings.showObsidianComments !== false) } catch (e) {}
  }
  function setSidebarTab(tab) {
    sidebarTab = tab
    persist('sidebarTab', tab)
  }

  async function reloadFromDisk() {
    if (!conflict) return
    const a = captureAnchor()
    const newText = conflict.diskText
    const targetPath = conflict.path || currentPath
    const wasNav = !!conflict.navigation
    ignoredDiskHash = null
    conflict = null
    await adoptDocument(targetPath, newText, {
      scroll: 'anchor',
      watch: !!targetPath && targetPath !== currentPath,
      history: 'none',
      undoReset: wasNav ? 'always' : 'none',
    })
    requestAnimationFrame(() => restoreAnchor(a))
    // if this was a navigation, advance history index now
    if (wasNav && targetPath) {
      const idx = navHistory.indexOf(targetPath)
      if (idx >= 0) navIndex = idx
      else {
        navHistory.push(targetPath)
        if (navHistory.length > 50) navHistory.shift()
        navHistory = [...navHistory]
        navIndex = navHistory.length - 1
      }
    }
  }

  function keepEditing() {
    if (!conflict) return
    ignoredDiskHash = conflict.diskHash
    conflict = null
  }

  async function navBack() {
    if (navIndex <= 0) return
    const target = navHistory[navIndex - 1]
    const ok = await openPath(target, false, true)
    if (ok) navIndex--
    navHistory = [...navHistory]
  }

  async function navForward() {
    if (navIndex >= navHistory.length - 1) return
    const target = navHistory[navIndex + 1]
    const ok = await openPath(target, false, true)
    if (ok) navIndex++
    navHistory = [...navHistory]
  }

  function applyZoom() {
    const a = captureAnchor()
    document.documentElement.style.fontSize = (16 * zoom) + 'px'
    requestAnimationFrame(() => requestAnimationFrame(() => restoreAnchor(a)))
  }
  function zoomIn() { zoom = Math.min(3, +(zoom + 0.1).toFixed(2)); applyZoom(); persist('zoom', zoom) }
  function zoomOut() { zoom = Math.max(0.5, +(zoom - 0.1).toFixed(2)); applyZoom(); persist('zoom', zoom) }
  // Ctrl+wheel: proportional, accumulated — a small flick must be a small step.
  // ~1% zoom per 30px of deltaY (normalized across deltaMode); buttons keep 10% steps.
  let zoomWheelAccum = 0
  let zoomWheelPersistTimer = null
  function wheelDeltaPx(e) {
    const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY
    return Math.max(-240, Math.min(240, d)) // clamp per-event spike (fast trackpads)
  }
  function handleCtrlWheelZoom(e) {
    zoomWheelAccum += wheelDeltaPx(e)
    let applied = false
    while (Math.abs(zoomWheelAccum) >= 30) {
      const step = (zoomWheelAccum > 0 ? -0.01 : 0.01) // wheel down = zoom out
      zoom = Math.max(0.5, Math.min(3, +(zoom + step).toFixed(3)))
      zoomWheelAccum -= zoomWheelAccum > 0 ? 30 : -30
      applied = true
    }
    if (applied) {
      applyZoom()
      clearTimeout(zoomWheelPersistTimer)
      zoomWheelPersistTimer = setTimeout(() => persist('zoom', zoom), 400)
    }
  }
  function resetZoom() { zoom = 1; applyZoom(); persist('zoom', zoom) }

  async function rerenderDiagrams() {
    const a = captureAnchor()
    const root = document.querySelector('#rendered')
    if (!root) return
    root.querySelectorAll('.diagram-placeholder').forEach((ph) => {
      ph.dataset.rendered = ''
      ph.innerHTML = ''
    })
    await renderDiagrams(root)
    requestAnimationFrame(() => restoreAnchor(a))
  }

  onMount(async () => {
    md = createMarkdown()
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('debug') === '1') {
        debugEnabled = true
        try { localStorage.setItem('debug', 'true') } catch {}
      } else {
        const stored = localStorage.getItem('debug')
        debugEnabled = stored === 'true' || stored === '1'
      }
      if (isTauri()) {
        try {
          const { invoke } = await import('@tauri-apps/api/core')
          if (await invoke('get_debug_flag')) {
            debugEnabled = true
            try { localStorage.setItem('debug', 'true') } catch {}
          }
        } catch (e) { /* ignore */ }
      }
    } catch (e) { debugEnabled = false }
    // load settings
    try {
      const raw = localStorage.getItem('settings')
      if (raw) {
        const p = JSON.parse(raw)
        settings = {
          autosave: p.autosave !== false,
          autoReload: p.autoReload !== false,
          autosaveInterval: Number(p.autosaveInterval) || 2000,
          diagramTypes: { mermaid: true, plantuml: true, dot: true, wavedrom: true, nomnoml: true, ...(p.diagramTypes || {}) },
          embedLinkedMarkdown: p.embedLinkedMarkdown !== false,
          showHtmlComments: p.showHtmlComments === true,
          showObsidianComments: p.showObsidianComments !== false,
          showCriticComments: p.showCriticComments !== false,
        }
        applySettingsSideEffects()
      }
    } catch (e) {}

    // load keybinding overrides
    try {
      const stored = localStorage.getItem('keybindings')
      if (stored) {
        bindings = mergeBindings(getDefaults(), JSON.parse(stored))
        // Prune retired ids the merge dropped so a stale profile cannot
        // resurrect them on the next boot.
        try { localStorage.setItem('keybindings', JSON.stringify(bindings)) } catch {}
      }
    } catch (e) { console.warn('keybindings load failed', e) }

    // config surface (V1)
    window.setKeybinding = (actionId, keys) => {
      const known = getDefaults()
      if (!Object.prototype.hasOwnProperty.call(known, actionId)) return bindings
      const next = { ...bindings }
      next[actionId] = Array.isArray(keys) ? keys : (keys ? [keys] : [])
      bindings = mergeBindings(known, next)
      try { localStorage.setItem('keybindings', JSON.stringify(bindings)) } catch {}
      persist('keybindings', bindings)
      return bindings
    }
    window.getKeybindings = () => bindings
    // read-only source surface for e2e (the editor pane is gone; there is
    // no DOM holding the source text any more).
    window.getSourceText = () => text
    // read-only included-text surface for e2e: the last successfully read
    // text of an included file (overlay first, same source fillIncludes
    // renders). Null when the file was never read.
    window.getIncludeText = (path) => (includeTexts.has(path) ? includeTexts.get(path) : null)

    const isEditable = (target) => {
      if (!target) return false
      const tag = (target.tagName || '').toUpperCase()
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
      if (target.isContentEditable) return true
      return false
    }

    setRunners({
      'zoom.in': zoomIn,
      'zoom.out': zoomOut,
      'zoom.reset': resetZoom,
      'sidebar.toggle': toggleSidebar,
      'sidebar.tabOutline': () => setSidebarTab('outline'),
      'sidebar.tabComments': () => setSidebarTab('comments'),
      'review.highlight': () => runReviewAction('highlight'),
      'review.strike': () => runReviewAction('strike'),
      'review.comment': () => runReviewAction('comment'),
      'review.insert': () => runReviewAction('insert'),
      'file.save': saveFile,
      'file.open': () => { const inp = document.querySelector('.file-label input'); if (inp) inp.click() },
      'file.reload': reloadFile,
      'file.settings': () => { settingsOpen = true },
      'file.exit': exitApp,
      'nav.back': navBack,
      'nav.forward': navForward,
      'review.acceptAll': acceptAll,
      'review.acceptSel': acceptSelection,
      'review.rejectAll': rejectAll,
      'review.rejectSel': rejectSelection,
      'review.undo': undoReview,
      'review.redo': redoReview,    })
    for (const p of PRESETS) setRunner('theme-preset-' + p, () => setThemePreset(p))
    setRunner('theme-dark-mode', () => setDarkMode(!darkMode))
    const runAction = (actionId) => registryRunAction(actionId)

    const handleGlobalKeyDown = (e) => {
      const actionId = findAction(bindings, e)
      if (!actionId) return
      const hasMod = e.ctrlKey || e.altKey || e.metaKey || e.shiftKey
      if (!hasMod && isEditable(e.target)) return
      // app-level undo/redo only when focus is not in a form field
      if ((actionId === 'review.undo' || actionId === 'review.redo') && isEditable(e.target)) return
      // always prevent default for bound combos to stop browser actions (print etc.)
      e.preventDefault()
      runAction(actionId)
    }
    const handleGlobalWheel = (e) => {
      if (!e.ctrlKey) return
      const actionId = findAction(bindings, e)
      if (!actionId) return
      e.preventDefault()
      // zoom via wheel is proportional/accumulated; other wheel bindings step
      if (actionId === 'zoom.in' || actionId === 'zoom.out') { handleCtrlWheelZoom(e); return }
      runAction(actionId)
    }

    window.addEventListener('keydown', handleGlobalKeyDown)
    window.addEventListener('wheel', handleGlobalWheel, { passive: false })

    // store cleanup refs
    window.__mdv_cleanup_keybindings = () => {
      window.removeEventListener('keydown', handleGlobalKeyDown)
      window.removeEventListener('wheel', handleGlobalWheel)
    }

    if (isTauri()) {
      try {
        const store = await getStore()
        const t = await store.get('theme')
        const d = await store.get('dark')
        themePreset = normalizePreset(t)
        const storedDark = normalizeStoredDark(d)
        if (storedDark !== null) {
          darkMode = storedDark
          darkSource = 'manual'
        } else if (isLegacyDarkTheme(t)) {
          darkMode = true
          darkSource = 'manual'
        } else {
          const resolved = resolveAppearance(null, systemPrefersDark())
          darkMode = resolved.dark
          darkSource = resolved.source
          startOsTracking()
        }
        const z = await store.get('zoom')
        if (z !== null && z !== undefined) zoom = Number(z) || 1
        applyAppearance({ preset: themePreset, dark: darkMode })
        const st = await store.get('sidebarTab')
        if (st === 'outline' || st === 'comments') sidebarTab = st
        const so = await store.get('sidebarOpen')
        if (so !== null && so !== undefined) sidebarOpen = !!so
        // Split view is gone: the reader is always preview-only. Drop the
        // legacy pane preferences so an old 'split' value cannot resurface.
        try { await store.delete('viewMode'); await store.delete('paneLeft'); await store.save() } catch (e) { console.warn(e) }
        applyZoom()
      } catch (e) { console.warn(e) }

      try {
        const { invoke } = await import('@tauri-apps/api/core')
        const p = await invoke('get_initial_path')
        if (p) {
          await openPath(p)
          loading = false
          const { listen } = await import('@tauri-apps/api/event')
          await listen('file-opened', (e) => {
            if (e && e.payload) openPath(e.payload, false)
          })
          return
        }
      } catch (e) { console.warn(e) }

      const { listen } = await import('@tauri-apps/api/event')
      await listen('file-opened', (e) => {
        if (e && e.payload) openPath(e.payload, false)
      })
    }

    if (!isTauri()) {
      try {
        const t = localStorage.getItem('theme')
        let storedTheme = null
        if (t) {
          try { storedTheme = JSON.parse(t) } catch { storedTheme = t.replace(/^"|"$/g, '') }
        }
        themePreset = normalizePreset(storedTheme)
        const rawDark = localStorage.getItem('dark')
        let storedDark = null
        if (rawDark !== null) {
          let parsed = rawDark
          try { parsed = JSON.parse(rawDark) } catch { /* keep the raw string */ }
          storedDark = normalizeStoredDark(parsed)
        }
        if (storedDark !== null) {
          darkMode = storedDark
          darkSource = 'manual'
        } else if (isLegacyDarkTheme(storedTheme)) {
          darkMode = true
          darkSource = 'manual'
        } else {
          const resolved = resolveAppearance(null, systemPrefersDark())
          darkMode = resolved.dark
          darkSource = resolved.source
          startOsTracking()
        }
        const z = localStorage.getItem('zoom')
        if (z) zoom = Number(JSON.parse(z)) || zoom
        const stb = localStorage.getItem('sidebarTab')
        if (stb) {
          try {
            const v = JSON.parse(stb)
            if (v === 'outline' || v === 'comments') sidebarTab = v
          } catch {
            if (stb === 'outline' || stb === 'comments') sidebarTab = stb
          }
        }
        const sob = localStorage.getItem('sidebarOpen')
        if (sob) {
          try { sidebarOpen = !!JSON.parse(sob) } catch {}
        }
        // Split view is gone: the reader is always preview-only, so a stored
        // 'split' preference (and the pane width) is discarded.
        try { localStorage.removeItem('viewMode'); localStorage.removeItem('paneLeft') } catch {}
      } catch (e) { console.warn(e) }
      applyAppearance({ preset: themePreset, dark: darkMode })
      applyZoom()
      applySettingsSideEffects()
    }

    // ResizeObserver for logical scroll preservation on geometry changes
    try {
      resizeObserver = new ResizeObserver(() => {
        if (!resizeObserverEnabled) return
        if (!resizeAnchor) resizeAnchor = restAnchor
        clearTimeout(resizeTimer)
        resizeTimer = setTimeout(() => {
          restoreAnchor(resizeAnchor)
          resizeAnchor = null
        }, 100)
      })
      if (previewEl) resizeObserver.observe(previewEl)
    } catch (e) {}
    setTimeout(() => { resizeObserverEnabled = true }, 1000)

    await loadFixture()
    loading = false
  })

  // Menubar coordination. Hover follow only applies while a menu is open:
  // move the single open id instead of keeping per-menu booleans. Arrow
  // traversal is a menubar concern (button focus), not a Zag menu concern.
  function menuTriggerFor(target) {
    return target && typeof target.closest === 'function'
      ? target.closest('[data-testid^="menu-"]')
      : null
  }
  function menuIdFor(el) {
    const id = el ? (el.getAttribute('data-testid') || '').replace(/^menu-/, '') : ''
    return id === 'file' || id === 'view' || id === 'review' ? id : null
  }
  function reportMenu(id, isOpen) {
    if (isOpen) {
      openMenu = id
      menuOpenedByHover = false
      menuClickConfirmsHover = false
      return
    }
    if (openMenu !== id) return
    if (menuClickConfirmsHover) {
      // Zag reports TRIGGER_CLICK as a close request on the already-hover-open
      // menu. Keep it open: the click confirms what the pointer opened.
      menuClickConfirmsHover = false
      menuOpenedByHover = false
      return
    }
    openMenu = null
    menuOpenedByHover = false
  }
  function onMenubarClickCapture(e) {
    const id = menuIdFor(menuTriggerFor(e.target))
    menuClickConfirmsHover = !!(id && id === openMenu && menuOpenedByHover)
  }
  function onMenubarPointerOver(e) {
    if (!openMenu) return
    const id = menuIdFor(menuTriggerFor(e.target))
    if (id && id !== openMenu) {
      openMenu = id
      menuOpenedByHover = true
    }
  }
  function onMenubarKeyDown(e) {
    const el = menuTriggerFor(e.target)
    if (!el) return
    const triggers = Array.from(e.currentTarget.querySelectorAll('[data-testid^="menu-"]'))
    const index = triggers.indexOf(el)
    if (index < 0) return
    let next = null
    if (e.key === 'ArrowRight') next = (index + 1) % triggers.length
    else if (e.key === 'ArrowLeft') next = (index - 1 + triggers.length) % triggers.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = triggers.length - 1
    if (next == null) return
    e.preventDefault()
    triggers[next].focus()
    const id = menuIdFor(triggers[next])
    if (id && openMenu) openMenu = id
  }

  // keyboard save
  function onKeyDown(e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      saveFile()
    }
    if (e.key === 'Escape' && fullscreenDiagramHtml) {
      closeDiagramFullscreen()
    }
    if (e.key === 'Escape' && settingsOpen) {
      settingsOpen = false
    }
    if (e.key === 'Escape' && commentDialog) {
      cancelCommentDialog()
    }
    if (e.key === 'Escape' && !commentDialog && reviewMode) {
      reviewMode = null
    }
  }
  onDestroy(() => {
    stopOsTracking()
    if (resizeObserver) { try { resizeObserver.disconnect() } catch {} }
    clearTimeout(restAnchorTimer)
    if (window.__mdv_cleanup_keybindings) { try { window.__mdv_cleanup_keybindings() } catch {} }
    if (unwatch) { try { unwatch() } catch {} }
    clearTimeout(debounceTimer)
    if (previewEl) {
      try { previewEl.removeEventListener('scroll', handlePreviewScroll) } catch {}
    }
  })
</script>

<svelte:window on:keydown={onKeyDown} />

<label class="file-label" style="display:none">
  Open .md <input type="file" accept=".md,.markdown,.txt" on:change={onFile} />
</label>
<header class="app-header" data-testid="app-header">
  <div class="menubar" role="menubar" aria-label="Menu bar" data-testid="menubar" on:pointerover={onMenubarPointerOver} on:click|capture={onMenubarClickCapture} on:keydown={onMenubarKeyDown}>
  <Menu
    label="File"
    testId="menu-file"
    open={openMenu === 'file'}
    onOpenChange={(isOpen) => reportMenu('file', isOpen)}
    items={[
      { id: 'file.open', label: 'Open', icon: 'folder-open', shortcut: getAction('file.open').shortcut, run: () => registryRunAction('file.open') },
      { id: 'file.save', label: 'Save', icon: 'content-save', shortcut: getAction('file.save').shortcut, disabled: isTauri() ? (!currentPath || !dirty) : !dirty, run: () => registryRunAction('file.save') },
      { id: 'file.reload', label: 'Reload', icon: 'refresh', shortcut: getAction('file.reload').shortcut, run: () => registryRunAction('file.reload') },
      { id: 'file.settings', label: 'Settings', icon: 'cog', shortcut: getAction('file.settings').shortcut, run: () => registryRunAction('file.settings') },
      ...(isTauri() ? [{ id: 'file.exit', label: 'Exit', icon: 'exit-to-app', shortcut: getAction('file.exit').shortcut, run: () => registryRunAction('file.exit') }] : []),
      ...(debugEnabled ? [
        { separator: true },
        { heading: true, label: 'Debug' },
        { id: 'debug.loadFixture', label: 'Load fixture', icon: 'refresh', run: () => { loadFixture() } },
        { id: 'debug.loadReviewFixture', label: 'Load review fixture', icon: 'refresh', run: () => { loadReviewFixture() } },
      ] : []),
    ]}
  />
  <Menu
    label="View"
    testId="menu-view"
    open={openMenu === 'view'}
    onOpenChange={(isOpen) => reportMenu('view', isOpen)}
    items={[
      { id: 'nav.back', label: 'Back', icon: 'arrow-left', shortcut: getAction('nav.back').shortcut, disabled: navIndex <= 0, run: () => registryRunAction('nav.back') },
      { id: 'nav.forward', label: 'Forward', icon: 'arrow-right', shortcut: getAction('nav.forward').shortcut, disabled: navIndex >= navHistory.length - 1, run: () => registryRunAction('nav.forward') },
      { id: 'sidebar.toggle', label: 'Sidebar', icon: 'chevron-right', checked: sidebarOpen, shortcut: getAction('sidebar.toggle').shortcut, run: () => registryRunAction('sidebar.toggle') },
      { separator: true },
      { label: `Embed linked markdown: ${settings.embedLinkedMarkdown ? 'on' : 'off'}`, icon: 'split', checked: settings.embedLinkedMarkdown, run: () => { patchSettings({ embedLinkedMarkdown: !settings.embedLinkedMarkdown }); lastHash = ''; loadText(text) } },
      { separator: true },
      { id: 'view.diagram.mermaid', label: 'Mermaid', icon: 'chart-bar', checked: settings.diagramTypes.mermaid !== false, run: () => toggleDiagramType('mermaid') },
      { id: 'view.diagram.plantuml', label: 'PlantUML', icon: 'chart-bar', checked: settings.diagramTypes.plantuml !== false, run: () => toggleDiagramType('plantuml') },
      { id: 'view.diagram.dot', label: 'Graphviz/DOT', icon: 'chart-bar', checked: settings.diagramTypes.dot !== false, run: () => toggleDiagramType('dot') },
      { id: 'view.diagram.wavedrom', label: 'WaveDrom', icon: 'chart-bar', checked: settings.diagramTypes.wavedrom !== false, run: () => toggleDiagramType('wavedrom') },
      { id: 'view.diagram.nomnoml', label: 'Nomnoml', icon: 'chart-bar', checked: settings.diagramTypes.nomnoml !== false, run: () => toggleDiagramType('nomnoml') },
      { separator: true },
      ...PRESETS.map((p) => ({
        id: 'theme-preset-' + p,
        label: PRESET_LABELS[p],
        icon: '',
        testId: 'action-theme-preset-' + p,
        checked: themePreset === p,
        shortcut: [],
        run: () => registryRunAction('theme-preset-' + p),
      })),
      { id: 'theme-dark-mode', label: 'Dark mode', icon: '', testId: 'action-theme-dark-mode', checked: darkMode, shortcut: [], run: () => registryRunAction('theme-dark-mode') },
    ]}
  />

  <Menu
    label="Review"
    testId="menu-review"
    open={openMenu === 'review'}
    onOpenChange={(isOpen) => reportMenu('review', isOpen)}
    items={[
      { id: 'review.undo', label: 'Undo', icon: 'undo', shortcut: getAction('review.undo').shortcut, run: () => registryRunAction('review.undo') },
      { id: 'review.redo', label: 'Redo', icon: 'redo', shortcut: getAction('review.redo').shortcut, run: () => registryRunAction('review.redo') },
      { separator: true },
      { id: 'review.insert', label: 'Insert', icon: 'plus', shortcut: getAction('review.insert').shortcut, checked: reviewMode === 'insert', run: () => registryRunAction('review.insert') },
      { id: 'review.strike', label: 'Strike', icon: 'format-strike', shortcut: getAction('review.strike').shortcut, run: () => registryRunAction('review.strike') },
      { id: 'review.highlight', label: 'Highlight', icon: 'format-highlight', shortcut: getAction('review.highlight').shortcut, run: () => registryRunAction('review.highlight') },
      { id: 'review.comment', label: 'Comment', icon: 'comment', shortcut: getAction('review.comment').shortcut, checked: reviewMode === 'note', run: () => registryRunAction('review.comment') },
      { separator: true },
      { id: 'review.acceptSel', label: 'Accept sel', icon: 'plus', shortcut: getAction('review.acceptSel').shortcut, run: () => registryRunAction('review.acceptSel') },
      { id: 'review.rejectSel', label: 'Reject sel', icon: 'format-strike', shortcut: getAction('review.rejectSel').shortcut, run: () => registryRunAction('review.rejectSel') },
      { id: 'review.acceptAll', label: 'Accept all', icon: 'plus', shortcut: getAction('review.acceptAll').shortcut, run: () => registryRunAction('review.acceptAll') },
      { id: 'review.rejectAll', label: 'Reject all', icon: 'format-strike', shortcut: getAction('review.rejectAll').shortcut, run: () => registryRunAction('review.rejectAll') },
      { separator: true },
      { label: `Show CriticMarkup comments`, icon: 'comment', checked: settings.showCriticComments !== false, run: () => { patchSettings({ showCriticComments: !(settings.showCriticComments !== false) }); lastHash = ''; loadText(text) } },
      { label: `Show Obsidian %% comments`, icon: 'comment', checked: settings.showObsidianComments !== false, run: () => { patchSettings({ showObsidianComments: !(settings.showObsidianComments !== false) }); lastHash = ''; loadText(text) } },
      { label: `Show HTML comments`, icon: 'comment', checked: settings.showHtmlComments === true, run: () => { patchSettings({ showHtmlComments: !(settings.showHtmlComments === true) }); lastHash = ''; loadText(text) } },
    ]}
  />

  </div>
  <div class="toolbar" role="toolbar" aria-label="Quick access toolbar" data-testid="quickbar">

  <!-- Left group: navigation first, then file actions as one visual group. -->
  <div class="toolbar-start">
    <button
      class="icon-btn btn btn-icon preset-tonal"
      data-testid="action-nav.back"
      data-tip={`Back${getAction('nav.back').shortcut?.length ? ' (' + getAction('nav.back').shortcut.join(' / ') + ')' : ''}`}
      aria-label={`Back${getAction('nav.back').shortcut?.length ? ' (' + getAction('nav.back').shortcut.join(' / ') + ')' : ''}`}
      disabled={navIndex <= 0}
      on:click={() => registryRunAction('nav.back')}
    ><Icon name="arrow-left" size={18} /></button>
    <button
      class="icon-btn btn btn-icon preset-tonal"
      data-testid="action-nav.forward"
      data-tip={`Forward${getAction('nav.forward').shortcut?.length ? ' (' + getAction('nav.forward').shortcut.join(' / ') + ')' : ''}`}
      aria-label={`Forward${getAction('nav.forward').shortcut?.length ? ' (' + getAction('nav.forward').shortcut.join(' / ') + ')' : ''}`}
      disabled={navIndex >= navHistory.length - 1}
      on:click={() => registryRunAction('nav.forward')}
    ><Icon name="arrow-right" size={18} /></button>

    <button
      class="icon-btn btn btn-icon preset-tonal"
      data-testid="action-file.open"
      data-tip="Open"
      aria-label="Open"
      on:click={() => registryRunAction('file.open')}
    ><Icon name="folder-open" size={18} /></button>

    <button
      class="icon-btn btn btn-icon preset-tonal"
      data-testid="action-file.save"
      data-tip={`Save${getAction('file.save').shortcut?.length ? ' (' + getAction('file.save').shortcut.join(' / ') + ')' : ''}`}
      aria-label={`Save${getAction('file.save').shortcut?.length ? ' (' + getAction('file.save').shortcut.join(' / ') + ')' : ''}`}
      disabled={isTauri() ? (!currentPath || !dirty) : !dirty}
      on:click={() => registryRunAction('file.save')}
    ><Icon name="content-save" size={18} />{dirty ? ' *' : ''}</button>
  </div>

  <!-- Middle: flexible URI field plus transient status. -->
  <div class="toolbar-mid">
    {#if currentPath}
      <span class="path" data-tip={currentPath}>{currentPath}</span>
    {/if}
    {#if dirty}
      <span class="dirty">unsaved</span>
    {/if}
    {#if statusMessage}
      <span class="status">{statusMessage}</span>
    {/if}
    {#if reviewMode}
      <span class="mode-badge preset-filled-primary-500 rounded-full px-2.5 py-1 text-sm" role="status">
        {reviewMode === 'note' ? 'Note mode — click or select text' : 'Insert mode — click or select text'}
        <button on:click={() => (reviewMode = null)} data-tip="Cancel (Esc)" aria-label="Cancel (Esc)">✕</button>
      </span>
    {/if}
  </div>

  <!-- Right hotbar: review, separator, zoom stepper, sidebar toggle. -->
  <div class="toolbar-end">
    <div class="toolbar-review">
      <button
        class="icon-btn btn btn-icon preset-tonal"
        data-testid="action-review.highlight"
        data-tip={`Highlight selection (${getAction('review.highlight').shortcut?.join(' / ')})`}
        aria-label={`Highlight selection (${getAction('review.highlight').shortcut?.join(' / ')})`}
        on:click={() => registryRunAction('review.highlight')}
      ><Icon name="format-highlight" size={18} /></button>

      <button
        class="icon-btn btn btn-icon preset-tonal"
        data-testid="action-review.strike"
        data-tip={`Delete selection (${getAction('review.strike').shortcut?.join(' / ')})`}
        aria-label={`Delete selection (${getAction('review.strike').shortcut?.join(' / ')})`}
        on:click={() => registryRunAction('review.strike')}
      ><Icon name="format-strike" size={18} /></button>

      <button
        class="icon-btn btn btn-icon preset-tonal"
        class:active={reviewMode === 'insert'}
        data-testid="action-review.insert"
        data-tip={`Insert at cursor (${getAction('review.insert').shortcut?.join(' / ')})`}
        aria-label={`Insert at cursor (${getAction('review.insert').shortcut?.join(' / ')})`}
        aria-pressed={reviewMode === 'insert'}
        on:click={() => registryRunAction('review.insert')}
      ><Icon name="plus" size={18} /></button>

      <button
        class="icon-btn btn btn-icon preset-tonal"
        class:active={reviewMode === 'note'}
        data-testid="action-review.comment"
        data-tip={`Comment at cursor (${getAction('review.comment').shortcut?.join(' / ')})`}
        aria-label={`Comment at cursor (${getAction('review.comment').shortcut?.join(' / ')})`}
        aria-pressed={reviewMode === 'note'}
        on:click={() => registryRunAction('review.comment')}
      ><Icon name="comment" size={18} /></button>
    </div>

    <span class="toolbar-sep" aria-hidden="true"></span>

    <div class="zoom-stepper" role="group" aria-label="Zoom">
      <button on:click={zoomOut} disabled={zoom <= 0.5} data-testid="zoom-out" data-tip="Zoom out" aria-label="Zoom out">−</button>
      <button class="zoom-pct" on:click={resetZoom} data-testid="zoom-reset" data-tip="Reset zoom to 100%" aria-label="Reset zoom to 100%">{Math.round(zoom * 100)}%</button>
      <button on:click={zoomIn} disabled={zoom >= 3} data-testid="zoom-in" data-tip="Zoom in" aria-label="Zoom in">+</button>
    </div>

    <button
      class="sidebar-icon-btn btn btn-icon preset-tonal"
      on:click={toggleSidebar}
      data-tip={sidebarOpen ? 'Collapse Sidebar' : 'Expand Sidebar'}
      aria-label={sidebarOpen ? 'Collapse Sidebar' : 'Expand Sidebar'}
      data-testid="sidebar-toggle"
    >{sidebarOpen ? '›' : '‹'}</button>
  </div>
</div>
</header>

<div class="app-content">
{#if loading}
  <p class="status">Loading…</p>
{/if}
{#if error}
  <p class="status error">{error}</p>
{/if}

{#if conflict}
  <div class="conflict-banner preset-tonal-warning" role="alert">
    <span>File changed on disk.</span>
    <button class="btn btn-sm preset-tonal-surface" on:click={reloadFromDisk}>Reload from disk</button>
    <button class="btn btn-sm preset-tonal-surface" on:click={keepEditing}>Keep editing</button>
  </div>
{/if}
{#if linkError}
  <div class="link-error-card preset-tonal-error" role="alert">
    <span>{linkError.message}</span>
    <button class="btn btn-sm preset-tonal-surface" on:click={() => (linkError = null)}>Dismiss</button>
  </div>
{/if}
{#if includeOpenPath}
  <div class="conflict-banner preset-tonal-surface" role="status">
    <span>included from {includeOpenPath} — read-only in parent</span>
    <button class="btn btn-sm preset-tonal-surface" on:click={() => openIncludedPath(includeOpenPath)}>Open ↗</button>
    <button class="btn btn-sm preset-tonal-surface" on:click={() => (includeOpenPath = null)}>Dismiss</button>
  </div>
{/if}
{#if externalChange}
  <div class="conflict-banner preset-tonal-surface" role="status">
    <span>File changed on disk.</span>
    <button class="btn btn-sm preset-tonal-surface" on:click={() => { const t = externalChange.diskText; externalChange = null; text = t; lastHash = ''; loadText(t).then(() => { dirty = false }) }}>Reload</button>
  </div>
{/if}

<div class="viewer">
  <div class="pane preview-pane">
    <div class="preview-scroll" bind:this={previewEl} on:scroll={handlePreviewScroll} on:mouseup={onPreviewMouseUp} on:click={handlePreviewClick} class:review-mode={!!reviewMode}>
      <article id="rendered" class="rendered">
        {@html html}
      </article>
    </div>
    {#if sidebarOpen}
      <aside class="sidebar" data-testid="sidebar">
        <Tabs
          value={sidebarTab}
          onValueChange={({ value }) => { if (value === 'outline' || value === 'comments') setSidebarTab(value) }}
          activationMode="manual"
          class="flex min-h-0 flex-1 flex-col"
        >
          <div class="sidebar-header">
            <button class="sidebar-collapse btn btn-icon btn-sm preset-tonal" on:click={() => (sidebarOpen = false, persist('sidebarOpen', false))} aria-label="Collapse sidebar" data-testid="sidebar-collapse">›</button>
            <Tabs.List class="sidebar-tabs">
              <Tabs.Trigger
                value="outline"
                data-testid="tab-outline"
                class={`sidebar-tab btn btn-sm flex-1 ${sidebarTab === 'outline' ? 'preset-filled-primary-500' : 'preset-tonal'}`}
              >
                Outline ({outlineItems.length})
              </Tabs.Trigger>
              <Tabs.Trigger
                value="comments"
                data-testid="tab-comments"
                class={`sidebar-tab btn btn-sm flex-1 ${sidebarTab === 'comments' ? 'preset-filled-primary-500' : 'preset-tonal'}`}
              >
                Comments ({commentItems.length})
              </Tabs.Trigger>
            </Tabs.List>
          </div>
          <Tabs.Content value="outline" class="sidebar-body">
            {#if outlineItems.length === 0}
              <p class="empty-state" data-testid="outline-empty">No headings</p>
            {/if}
            <ul class="outline-list">
              {#each outlineItems as item (item.id)}
                <li class="outline-item" style="padding-left: {(item.level - 1) * 0.75}rem">
                  <button
                    class="outline-link"
                    class:active={item.vLine != null && item.vLine === activeHeadingLine}
                    data-testid="outline-item"
                    data-line={item.line}
                    data-vline={item.vLine}
                    on:click={() => scrollToHeading(item)}
                  >
                    {item.text}
                  </button>
                </li>
              {/each}
            </ul>
          </Tabs.Content>
          <Tabs.Content value="comments" class="sidebar-body">
            {#if commentItems.length === 0}
              <p class="empty-state" data-testid="comments-empty">No comments</p>
            {/if}
            <div class="comment-cards">
              {#each commentItems as c (c.id)}
                <CommentMenu
                  item={c}
                  onEdit={() => startEditComment(c)}
                  onReply={() => replyComment(c)}
                  onDelete={() => deleteComment(c)}
                >
                  {#snippet children(attributes)}
                    <div
                      {...attributes}
                      class={`comment-card card preset-filled-surface-100-900 p-2 ${c.id === activeCommentId ? 'preset-tonal-primary' : ''}`}
                      class:active={c.id === activeCommentId}
                      data-testid="comment-card"
                      data-kind={c.kind}
                      data-line={c.line}
                      role="button"
                      tabindex="0"
                      on:click={() => scrollToComment(c)}
                      on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') scrollToComment(c) }}
                    >
                      {#if c.author}<div class="comment-author text-primary-500">@{c.author}</div>{/if}
                      <div class="comment-excerpt">{c.text || '(empty)'}</div>
                      <div class="comment-meta">Line {c.line + 1} · {c.kind}</div>
                      {#if c.kind === 'critic'}
                        <button class="comment-edit-btn btn btn-xs preset-tonal" data-testid="comment-edit" on:click|stopPropagation={() => startEditComment(c)}>Edit</button>
                        <button class="comment-edit-btn btn btn-xs preset-tonal" data-testid="comment-reply" on:click|stopPropagation={() => replyComment(c)}>↩</button>
                        <button class="comment-edit-btn btn btn-xs preset-tonal" data-testid="comment-delete" on:click|stopPropagation={() => deleteComment(c)}>🗑</button>
                      {/if}
                    </div>
                  {/snippet}
                </CommentMenu>
              {#if c.replies && c.replies.length}
                <div class="comment-replies">
                  {#each c.replies as r (r.id)}
                    <CommentMenu
                      item={r}
                      onEdit={() => startEditComment(r)}
                      onReply={() => replyComment(r)}
                      onDelete={() => deleteComment(r)}
                    >
                      {#snippet children(attributes)}
                        <div
                          {...attributes}
                          class={`comment-card reply card preset-filled-surface-100-900 p-2 ${r.id === activeCommentId ? 'preset-tonal-primary' : ''}`}
                          class:active={r.id === activeCommentId}
                          data-testid="comment-card"
                          data-kind={r.kind}
                          data-line={r.line}
                          role="button"
                          tabindex="0"
                          on:click={() => scrollToComment(r)}
                          on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') scrollToComment(r) }}
                        >
                          {#if r.author}<div class="comment-author text-primary-500">@{r.author}</div>{/if}
                          <div class="comment-excerpt">{r.text || '(empty)'}</div>
                          <div class="comment-meta">Line {r.line + 1} · {r.kind}</div>
                          {#if r.kind === 'critic'}
                            <button class="comment-edit-btn btn btn-xs preset-tonal" data-testid="comment-edit" on:click|stopPropagation={() => startEditComment(r)}>Edit</button>
                            <button class="comment-edit-btn btn btn-xs preset-tonal" data-testid="comment-reply" on:click|stopPropagation={() => replyComment(r)}>↩</button>
                            <button class="comment-edit-btn btn btn-xs preset-tonal" data-testid="comment-delete" on:click|stopPropagation={() => deleteComment(r)}>🗑</button>
                          {/if}
                        </div>
                      {/snippet}
                    </CommentMenu>
                  {/each}
                </div>
              {/if}
              {/each}
            </div>
          </Tabs.Content>
        </Tabs>
      </aside>
    {/if}
  </div>
</div>
</div>

<!-- Dialog (the root component) stays mounted so Zag can restore focus on
     close; only the form inside Content is rendered while the dialog is open. -->
<Dialog
  open={!!commentDialog}
  onOpenChange={({ open: next }) => { if (!next) cancelCommentDialog() }}
  initialFocusEl={() => commentTextareaEl}
>
  <Portal>
    <Dialog.Backdrop class="dialog-backdrop fixed inset-0 z-[1000] bg-surface-950-50/75" />
    <Dialog.Positioner class="fixed inset-0 z-[1001] flex items-center justify-center p-4">
      <Dialog.Content
        class="dialog-content flex max-h-[95vh] w-[min(26rem,95vw)] flex-col gap-3 rounded-container p-4 preset-filled-surface-100-900 shadow-lg"
        data-testid="comment-dialog"
      >
        <Dialog.Title class="text-lg font-semibold">
          {commentDialog?.mode === 'add' ? 'Add comment' : commentDialog?.mode === 'insert' ? 'Insert text' : commentDialog?.mode === 'edit' ? 'Edit comment' : 'Reply to comment'}
        </Dialog.Title>
        {#if commentDialog && commentDialog.mode !== 'insert'}
          <input class="comment-author-input input" placeholder="author" bind:value={commentDialog.author} />
        {/if}
        {#if commentDialog}
          <textarea
            class="comment-text-input textarea"
            style="min-height:4.5rem"
            bind:this={commentTextareaEl}
            bind:value={commentDialog.text}
            on:keydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); confirmCommentDialog() } }}
          ></textarea>
          <div class="comment-edit-actions">
            <button class="btn preset-tonal" on:click={cancelCommentDialog}>Cancel</button>
            <button class="btn preset-filled-primary-500" data-testid="comment-dialog-ok" disabled={!commentDialog.text.trim()} on:click={confirmCommentDialog}>OK</button>
          </div>
        {/if}
      </Dialog.Content>
    </Dialog.Positioner>
  </Portal>
</Dialog>

<Dialog open={settingsOpen} onOpenChange={({ open: next }) => { settingsOpen = next }}>
  <Portal>
    <Dialog.Backdrop class="dialog-backdrop fixed inset-0 z-[1000] bg-surface-950-50/75" />
    <Dialog.Positioner class="fixed inset-0 z-[1001] flex items-center justify-center p-4">
      <Dialog.Content class="dialog-content settings-modal relative flex w-[min(26rem,95vw)] flex-col gap-2 rounded-container p-4 preset-filled-surface-100-900 shadow-lg">
        <Dialog.CloseTrigger class="btn btn-icon preset-tonal absolute right-2 top-2" aria-label="Close settings">✕</Dialog.CloseTrigger>
        <Dialog.Title class="text-lg font-semibold">Settings</Dialog.Title>
        <label><input type="checkbox" class="checkbox" bind:checked={settings.autosave} on:change={persistSettings} /> Autosave</label>
        <label><input type="checkbox" class="checkbox" bind:checked={settings.autoReload} on:change={persistSettings} /> Auto-reload on external changes</label>
        <label>Autosave interval:
          <select class="select" bind:value={settings.autosaveInterval} on:change={persistSettings}>
            <option value={2000}>2s</option>
            <option value={5000}>5s</option>
            <option value={10000}>10s</option>
          </select>
        </label>
      </Dialog.Content>
    </Dialog.Positioner>
  </Portal>
</Dialog>

{#if fullscreenDiagramHtml}
  <div class="diagram-modal-backdrop" on:click={closeDiagramFullscreen}>
    <div class="diagram-modal" on:click|stopPropagation>
      <button class="diagram-modal-close" on:click={closeDiagramFullscreen} aria-label="Close fullscreen">✕</button>
      <div class="diagram-modal-body">{@html fullscreenDiagramHtml}</div>
    </div>
  </div>
{/if}

<style>
  .app-header { flex: 0 0 auto; display: flex; flex-direction: column; gap: 0.25rem; padding: 0.25rem 0.5rem 0.4rem; background: var(--chrome-bg-raised); border-bottom: 1px solid var(--chrome-border); z-index: 50; }
  .menubar { display: flex; align-items: center; gap: 0.15rem; min-width: 0; }
  .menubar :global(.menu-trigger) { height: 28px; border-color: transparent; background: transparent; }
  .menubar :global(.menu-trigger:hover) { background: rgba(128,128,128,0.15); }
  .toolbar { display: flex; gap: 0.4rem; align-items: center; flex-wrap: nowrap; min-width: 0; }
  .app-content { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: 0.5rem; padding: 0.75rem 1rem 1rem; overflow: auto; }
  .toolbar button { height: 32px; padding: 0 0.35rem; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; font-size: 0.85rem; line-height: 1; box-sizing: border-box; }
  .toolbar button:hover { filter: brightness(0.97); }
  .toolbar button :global(svg) { display: block; }
  .toolbar button:disabled { opacity: 0.45; cursor: not-allowed; }
  .toolbar-start { display: inline-flex; align-items: center; gap: 0.15rem; flex-shrink: 0; }
  .toolbar-mid { display: flex; align-items: center; gap: 0.5rem; flex: 1 1 auto; min-width: 200px; min-height: 0; position: relative; }
  .toolbar-end { display: inline-flex; align-items: center; gap: 0.4rem; flex-shrink: 0; }
  .toolbar-review { display: inline-flex; align-items: center; gap: 0.15rem; flex-shrink: 0; }
  .toolbar-sep { width: 1px; height: 1.25rem; background: var(--chrome-border); flex-shrink: 0; }
  /* CSS-only tooltips: the toolbar used native title attributes, whose
     WebKitGTK tooltip windows left stale frames behind when the pointer
     crossed them. data-tip + ::after renders inside the page and vanishes on
     mouseleave by construction (pointer-events: none, no JS, no new dep).
     The pseudo-element toggles via display (no opacity transition): an
     animated layer could outlive the hover and leave a stale grey box on
     WebKitGTK until the next repaint. */
  .toolbar [data-tip] { position: relative; }
  .toolbar [data-tip]::after {
    content: none;
    display: none;
    position: absolute;
    top: calc(100% + 6px);
    left: 50%;
    transform: translateX(-50%);
    z-index: 60;
    padding: 0.15rem 0.45rem;
    border-radius: 4px;
    background: var(--chrome-text);
    color: var(--chrome-bg);
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1.35;
    white-space: nowrap;
    max-width: min(40rem, 80vw);
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  }
  .toolbar [data-tip]:hover::after,
  .toolbar [data-tip]:focus-visible::after {
    content: attr(data-tip);
    display: block;
  }
  .toolbar-start [data-tip]::after { left: 0; transform: none; }
  .toolbar-end [data-tip]::after { left: auto; right: 0; transform: none; }
  .toolbar-mid [data-tip]::after { white-space: normal; width: max-content; }
  /* The URI host clips its own overflow for the ellipsis, which would clip a
     tip anchored to it away entirely (the containing block would sit inside
     the clip). Anchor the tip to the unclipped middle column instead and
     left-align it under the start of the path. */
  .toolbar-mid .path { position: static; }
  .toolbar-mid .path[data-tip]::after { left: 0; transform: none; }
  .preview-scroll { cursor: text; }
  :global(.diagram-placeholder) { position: relative; }
  :global(.diagram-controls) { position: absolute; top: 0.4rem; right: 0.4rem; display: flex; gap: 0.25rem; opacity: 0; transition: opacity 0.15s; z-index: 5; }
  :global(.diagram-placeholder:hover .diagram-controls),
  :global(.diagram-placeholder:focus-within .diagram-controls) { opacity: 1; }
  :global(.diagram-controls button) { width: 28px; height: 28px; padding: 0; border: 1px solid var(--chrome-border); border-radius: 4px; background: var(--chrome-bg-raised); color: var(--chrome-text); cursor: pointer; font-size: 0.9rem; }
  :global(.diagram-placeholder.diagram-fullwidth) { width: 100%; max-width: none; }
  :global(.diagram-placeholder.diagram-fullwidth svg) { width: 100% !important; height: auto !important; max-width: none !important; }
  .diagram-modal-backdrop { position: fixed; inset: 0; z-index: 1000; background: rgba(0,0,0,0.85); display: flex; align-items: center; justify-content: center; padding: 1rem; }
  .diagram-modal { position: relative; max-width: 95vw; max-height: 95vh; background: var(--chrome-bg); color: var(--chrome-text); border: 1px solid var(--chrome-border); border-radius: 8px; padding: 1rem 1.25rem; box-shadow: 0 8px 32px rgba(0,0,0,0.35); min-width: min(22rem, 90vw); }
  .diagram-modal-body { padding: .5rem 0 0; }
  .diagram-modal-close { position: absolute; top: -2.2rem; right: 0; width: 32px; height: 32px; border: 1px solid var(--chrome-border); border-radius: 4px; background: var(--chrome-bg-raised); color: var(--chrome-text); cursor: pointer; }
  .diagram-modal-body { display: flex; align-items: center; justify-content: center; }
  .diagram-modal-body svg { max-width: 95vw; max-height: 90vh; width: auto; height: auto; }
  .zoom-stepper { display: inline-flex; align-items: stretch; border: 1px solid var(--chrome-border); border-radius: 4px; background: var(--chrome-bg); height: 32px; }
  .zoom-stepper button { border: none; border-radius: 0; height: 100%; padding: 0 0.45rem; background: var(--chrome-bg); color: var(--chrome-text); }
  .zoom-stepper button:first-child { border-top-left-radius: 3px; border-bottom-left-radius: 3px; }
  .zoom-stepper button:last-child { border-top-right-radius: 3px; border-bottom-right-radius: 3px; }
  .zoom-stepper button + button { border-left: 1px solid var(--chrome-border); }
  .zoom-stepper .zoom-pct { min-width: 3.2rem; font-size: 0.85rem; cursor: pointer; }

  .file-label input { display: none; }
  .status { color: var(--chrome-text); opacity: 0.7; }
  .status.error { color: #b00020; opacity: 1; }
  .dirty { color: #b00020; font-size: 0.8rem; }
  .viewer { display: flex; flex: 1 1 auto; min-height: 0; }
  .conflict-banner { display: flex; gap: 0.5rem; align-items: center; padding: 0.5rem 0.75rem; margin-bottom: 0.5rem; border-radius: 4px; }
  .link-error-card { display: flex; gap: 0.5rem; align-items: center; padding: 0.5rem 0.75rem; margin-bottom: 0.5rem; border-radius: 4px; }
  :global(.include-header) { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.25rem 0.5rem; margin-bottom: 0.25rem; background: var(--chrome-bg-raised); border-bottom: 1px solid var(--chrome-border); font-size: 0.75rem; color: var(--chrome-text); }
  :global(.include-path) { opacity: 0.8; }
  :global(.include-open) { border: 0; border-radius: var(--radius-base); background: var(--chrome-border); color: var(--chrome-text); cursor: pointer; padding: 0.1rem 0.4rem; font-size: 0.7rem; }
  :global(.heading-flash) { background: #ff9800; color: #1f1300; transition: none; }
  .pane { overflow: hidden; min-width: 0; min-height: 0; }
  .preview-pane { height: 100%; min-height: 0; display: flex; flex-direction: row; }
  .preview-scroll { height: 100%; overflow: auto; padding: 0 1rem; position: relative; flex: 1 1 auto; min-width: 0; min-height: 0; }
  .sidebar { width: 280px; min-width: 280px; max-width: 280px; height: 100%; overflow: hidden; border-left: 1px solid var(--chrome-border); background: var(--chrome-bg-raised); color: var(--chrome-text); display: flex; flex-direction: column; }
  .sidebar-header { display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem; border-bottom: 1px solid var(--chrome-border); position: sticky; top: 0; background: var(--chrome-bg-raised); z-index: 5; }
  :global(.sidebar-tabs) { display: flex; gap: 0.25rem; flex: 1; }
  :global(.sidebar-body) { padding: 0.5rem; flex: 1; overflow: auto; min-height: 0; }
  .empty-state { color: var(--chrome-text); opacity: 0.6; font-size: 0.85rem; }
  .outline-list { list-style: none; margin: 0; padding: 0; }
  .outline-item { margin: 0.15rem 0; }
  .outline-link { display: block; width: 100%; text-align: left; background: transparent; border: none; color: var(--chrome-text); cursor: pointer; font-size: 0.85rem; padding: 0.2rem 0.3rem; border-radius: 3px; }
  .outline-link:hover { background: rgba(128,128,128,0.15); }
  .outline-link.active { font-weight: 700; color: var(--color-primary-600-400); }
  .comment-cards { display: flex; flex-direction: column; gap: 0.5rem; }
  .comment-card { text-align: left; width: 100%; cursor: pointer; }
  .comment-card.reply { margin-left: 1rem; }
  .comment-excerpt { font-size: 0.85rem; margin-bottom: 0.25rem; word-break: break-word; }
  .comment-author { font-size: 0.75rem; font-weight: 700; margin-bottom: 0.15rem; }
  .comment-text-input { min-height: 3rem; resize: vertical; }
  .comment-edit-actions { display: flex; gap: 0.25rem; }
  .comment-meta { font-size: 0.7rem; opacity: 0.7; }
  .rendered { line-height: 1.6; color: var(--color-surface-950-50); background: var(--color-surface-50-950); }
  .rendered :global(h1), .rendered :global(h2), .rendered :global(h3) { margin-top: 1.2em; }
  .rendered :global(pre) { background: var(--color-surface-100-900); color: var(--color-surface-950-50); padding: 1rem; overflow: auto; border-radius: 6px; }
  .rendered :global(.frontmatter) { margin: 0.75rem 0 1rem; background: var(--color-surface-100-900); border: 1px solid var(--color-surface-200-800); border-radius: 6px; font-size: 0.75rem; color: var(--color-surface-950-50); opacity: 0.8; }
  .rendered :global(.frontmatter pre) { margin: 0; padding: 0.5rem 0.75rem; background: transparent; color: inherit; font-size: inherit; line-height: 1.4; }
  .rendered :global(code) { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .rendered :global(.diagram-placeholder) { margin: 1rem 0; min-height: 2rem; }
  .rendered :global(svg) { overflow: visible; }
  .rendered :global(svg .note) { filter: drop-shadow(1px 2px 2px rgba(0,0,0,0.25)); }
  :global([data-mode="dark"] .rendered svg .note) { filter: drop-shadow(1px 2px 2px rgba(0,0,0,0.5)); }
  .rendered :global(svg .noteText) { text-anchor: middle; }
  .rendered :global(table) { border-collapse: collapse; margin: 1rem 0; width: auto; }
  .rendered :global(th), .rendered :global(td) { border: 1px solid var(--color-surface-200-800); padding: 6px 13px; }
  .rendered :global(th) { background: var(--color-surface-100-900); font-weight: 600; }
  .rendered :global(tbody tr:nth-child(even)) { background: var(--color-surface-100-900); }
  .rendered :global(th), .rendered :global(td) { text-align: inherit; }
  .rendered :global(.diagram-error) { color: #b00020; border: 1px solid #b00020; padding: 0.5rem; border-radius: 4px; }
  .rendered :global(.ditaa-banner) { background: var(--color-surface-100-900); color: var(--color-surface-950-50); opacity: 0.75; border: 1px solid var(--color-surface-200-800); padding: 0.5rem; border-radius: 4px; margin-top: 0.5rem; font-size: 0.8rem; }
  .path { flex: 1 1 auto; min-width: 200px; font-size: 0.9rem; color: var(--chrome-text); opacity: 0.7; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rendered :global(.obsidian-comment) { color: #6b6b6b; font-style: italic; background: rgba(128,128,128,0.15); border-radius: 3px; padding: 0 0.2em; }
  .rendered :global(.obsidian-comment-block) { display: block; margin: 0.5em 0; padding: 0.5em; border-left: 3px solid #999; background: rgba(128,128,128,0.1); }
</style>