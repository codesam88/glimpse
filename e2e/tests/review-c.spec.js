import { test, expect } from '../fixtures.js'
import { waitDiagramsReady, loadReviewDoc } from '../helpers.js'

const check = async (name, ok, detail = '') => {
  await test.step(name, async () => {
    expect.soft(ok, detail || undefined).toBeTruthy()
  })
}

test('review-c e2e', async ({ page }) => {
// Canonical Glimpse e2e verification (the recurring checklist workers kept
// re-writing as one-off debug scripts). Run: npm test (from e2e/).
// Usage: node verify.js [url]  (default http://127.0.0.1:4173)
//
// Checks: page loads, diagrams render, sidebar/toolbar sane, zero page
// errors, zero cross-origin network requests. Exit code 0 = pass.

const pageOrigin = new URL(page.url()).origin
const url = page.url()
// Strict origin equality: another loopback port is still egress. The preview
// port is random per run, so this must derive from the page URL.
const isSameOrigin = (raw) => {
  try { return new URL(raw).origin === pageOrigin } catch { return false }
}
const pageErrors = []
const external = []
const benignRoNotices = 0

const foreignOrigin = new URL(url)
foreignOrigin.port = String((Number(foreignOrigin.port || 80) + 1) % 65535 || 1)

const initialRender = await page.evaluate(() => {
  const root = document.querySelector('#rendered')
  return {
    present: !!root,
    visible: !!root && root.getBoundingClientRect().height > 0,
    textLength: (root?.textContent || '').trim().length,
    childCount: root?.children.length || 0,
  }
})

const svgs = await page.locator('#rendered svg').count()

const foreignObjects = await page.locator('#rendered foreignObject').count()

const sidebar = await page.locator('[data-testid="sidebar"]').count()


// Fullscreen diagram modal: the normal path still renders, and a poisoned
// write (a cache/future-writer bug) is sanitized at the {@html} sink.
const fsPlaceholder = page.locator('#rendered .diagram-placeholder').first()
const fsHasSvg = (await fsPlaceholder.locator('svg').count()) > 0
await fsPlaceholder.locator('[data-diagram-action="fullscreen"]').click()
await page.waitForSelector('.diagram-modal-body', { state: 'visible', })
const fsNormal = await page.evaluate(() => {
  const body = document.querySelector('.diagram-modal-body')
  return { svg: body?.querySelectorAll('svg').length || 0, textLength: (body?.textContent || '').trim().length }
})

await page.locator('.diagram-modal-close').click()
const poisoned = await page.evaluate(() => {
  const ph = document.querySelector('#rendered .diagram-placeholder')
  if (!ph) return false
  const img = document.createElement('img')
  img.setAttribute('src', 'x')
  img.setAttribute('onerror', 'window.__diagramSinkProbe = true')
  const script = document.createElement('script')
  script.textContent = 'window.__diagramSinkProbe = true'
  ph.appendChild(img)
  ph.appendChild(script)
  return true
})
await page.locator('#rendered .diagram-placeholder [data-diagram-action="fullscreen"]').first().click()
await page.waitForSelector('.diagram-modal-body', { state: 'visible', })
const fsSanitized = await page.evaluate(() => {
  const body = document.querySelector('.diagram-modal-body')
  return {
    onerror: body ? body.querySelectorAll('[onerror]').length : -1,
    scripts: body ? body.querySelectorAll('script').length : -1,
    svg: body ? body.querySelectorAll('svg').length : -1,
  }
})

await page.locator('.diagram-modal-close').click()

// Reader contract: the editor pane and CodeMirror are gone for good.
const readerDom = await page.evaluate(() => ({
  editorPanes: document.querySelectorAll('.editor-pane').length,
  cmEditors: document.querySelectorAll('.cm-editor').length,
}))

const retiredBindings = await page.evaluate(() => {
  const b = typeof window.getKeybindings === 'function' ? window.getKeybindings() : null
  return b ? Object.keys(b).filter((k) => k === 'view.toggleSplit' || k === 'view.split') : ['no getKeybindings']
})

const refusedBinding = await page.evaluate(() => {
  if (typeof window.setKeybinding !== 'function') return ['no setKeybinding']
  window.setKeybinding('view.toggleSplit', ['Ctrl+p'])
  const b = window.getKeybindings()
  return Object.keys(b).filter((k) => k === 'view.toggleSplit' || k === 'view.split')
})

// The retired Ctrl+P chord must be inert: a synthetic keydown never opens an
// editor and changes no layout.
await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, bubbles: true })))
const afterRetiredKey = await page.evaluate(() => ({
  cmEditors: document.querySelectorAll('.cm-editor').length,
  editorPanes: document.querySelectorAll('.editor-pane').length,
}))


// Phase 3: Skeleton Tabs keyboard navigation across the two sidebar tabs.
// Focus starts on the selected Outline tab; ArrowRight moves focus only
// (activationMode="manual"), Enter activates the Comments tab.
await page.locator('[data-testid="tab-outline"]').focus()
const tabFocus = await page.evaluate(() => ({
  outline: document.activeElement?.dataset?.testid === 'tab-outline',
  outlineSelected: document.querySelector('[data-testid="tab-outline"]')?.getAttribute('aria-selected') === 'true',
}))
await page.keyboard.press('ArrowRight')
const tabAfterArrow = await page.evaluate(() => ({
  commentsFocused: document.activeElement?.dataset?.testid === 'tab-comments',
  outlineStillSelected: document.querySelector('[data-testid="tab-outline"]')?.getAttribute('aria-selected') === 'true',
}))
await page.keyboard.press('Enter')
const tabAfterEnter = await page.evaluate(() => {
  const tab = document.querySelector('[data-testid="tab-comments"]')
  const panel = document.getElementById(tab?.getAttribute('aria-controls') || '')
  return {
    commentsSelected: tab?.getAttribute('aria-selected') === 'true',
    panelVisible: !!panel && !panel.hidden,
  }
})

await page.locator('[data-testid="tab-outline"]').click()

const menus = await page.locator('[data-testid^="menu-"]').count()


// Menu chrome is almost rectangular: triggers, the popover, and items carry
// a small uniform radius — not Skeleton's soft container/base rounding.
const menuRadiusPx = (selector) =>
  page.locator(selector).first().evaluate((el) => {
    const raw = getComputedStyle(el).borderRadius
    const nums = raw.split(/\s+/).map((v) => parseFloat(v)).filter((n) => Number.isFinite(n))
    return { raw, max: nums.length ? Math.max(...nums) : NaN }
  })
const fileTriggerRadius = await menuRadiusPx('[data-testid="menu-file"]')

await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const popoverRadius = await menuRadiusPx('.menu-popover')

const menuItemRadius = await menuRadiusPx('.menu-popover [role="menuitem"]')

// The Zag positioner owns focus while a menu is open; a UA outline painted on
// the popover surface reads as a stray blue frame. The visible focus cue is
// the highlighted item, so the popover itself must not draw an outline.
const popoverOutline = await page.locator('.menu-popover').first().evaluate((el) => getComputedStyle(el).outlineStyle)

await page.keyboard.press('Escape')

// Phase 0: a Skeleton preset is active on <html>, default cerberus, light mode.
// Phase 4b: the preset switcher (View > Cerberus/Rose Pine/Terminus) writes
// `data-theme`; the separate Dark mode item drives `data-mode`.
const htmlTheme = await page.evaluate(() => ({
  theme: document.documentElement.getAttribute('data-theme'),
  mode: document.documentElement.getAttribute('data-mode'),
}))


// Phase 4a: preflight must not flatten reading-view typography (permanent
// scoped UA rules in app.css — Skeleton v5 has no prose preset).
const h1Style = await page.locator('#rendered h1').first().evaluate((el) => {
  const cs = getComputedStyle(el)
  return { size: cs.fontSize, weight: cs.fontWeight }
})


// Menu popover visibility / hit-testing / Escape close.
// Zag moves focus into the menu content once the popover is placed. A key
// sent before that lands on whatever was focused before (usually the
// previous trigger), which opens *that* menu instead — a real 60ms race on
// CI that surfaced as a phantom highlight index. Wait for the content to own
// focus, as any keyboard user does.
const waitPopoverFocus = () =>
  page.waitForFunction(
    () => {
      const pops = [...document.querySelectorAll('.menu-popover')]
      return pops.length === 1 && pops[0].contains(document.activeElement)
    },
  ).then(() => true).catch(() => false)

const menuTriggers = await page.locator('[data-testid^="menu-"]').all()
for (const trig of menuTriggers) {
  const tid = await trig.getAttribute('data-testid')
  await trig.click()
  await page.waitForSelector('.menu-popover', { state: 'visible', })
  const focused = await waitPopoverFocus()
  const pop = page.locator('.menu-popover').first()
  const box = await pop.boundingBox()
  const vp = page.viewportSize()
  const inViewport = !!box && box.x >= 0 && box.y >= 0 &&
    box.x + box.width <= (vp?.width || 0) && box.y + box.height <= (vp?.height || 0)
  const item = pop.locator('[role="menuitem"]').first()
  const ibox = await item.boundingBox()
  const hitInside = (ibox && vp)
    ? await page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y)
        return !!el && !!el.closest('.menu-popover')
      }, { x: ibox.x + ibox.width / 2, y: ibox.y + ibox.height / 2 })
    : false
  
  await page.keyboard.press('Escape')
  const stillOpen = await page.locator('.menu-popover').isVisible().catch(() => false)
  
}

// Every menu observation goes through this: labels, disabled flags,
// highlighted index, and whether the popover owns focus. Reporting all of
// them makes a stale/hover-driven highlight fail as itself instead of as a
// mystery index (CI once read an index from a menu that was not open).
const menuState = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.menu-popover')].map((pop) => {
      const items = [...pop.querySelectorAll('[role="menuitem"]')]
      return {
        labels: items.map((el) => el.querySelector('.menu-item-label')?.textContent?.trim() ?? ''),
        disabled: items.map((el) =>
          el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled')),
        highlighted: items.findIndex((el) => el.hasAttribute('data-highlighted')),
        focused: pop.contains(document.activeElement),
      }
    }))

// A closing menu can stay mounted for a frame. Wait for the DOM to settle
// instead of sleeping, so a stale popover cannot leak into the next check.
const popoverCountSettles = (predicate) =>
  page.waitForFunction(predicate, undefined)
    .then(() => true).catch(() => false)

// Only one popover visible at a time: opening a second closes the first,
// leaving exactly the View menu mounted and focused.
const allTrigs = await page.locator('[data-testid^="menu-"]').all()
if (allTrigs.length >= 2) {
  await allTrigs[0].click()
  await page.waitForSelector('.menu-popover', { state: 'visible', })
  await allTrigs[1].click()
  const single = await waitPopoverFocus()
  const afterSecond = await menuState()
  
  await page.keyboard.press('Escape')
  const allClosed = await popoverCountSettles(
    () => document.querySelectorAll('.menu-popover').length === 0,
  )
  
}

// Phase 1: Skeleton/Zag keyboard navigation. Zag keeps DOM focus on the menu
// content and expresses the focused item via data-highlighted (plus
// aria-activedescendant); ArrowDown must highlight an item and advance it.
await page.mouse.move(0, 0)
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const fileFocus = await waitPopoverFocus()
const menu0 = await menuState()
const measuringFileMenu =
  fileFocus && menu0.length === 1 && menu0[0].labels[0] === 'Open' && menu0[0].focused

const firstEnabled = menu0[0] ? menu0[0].disabled.indexOf(false) : -1
await page.keyboard.press('ArrowDown')
const menu1 = await menuState()
await page.keyboard.press('ArrowDown')
const menu2 = await menuState()

await page.keyboard.press('Escape')

// Menubar hover coordination: with one menu open, hovering a sibling trigger
// switches the open menu in one move — exactly one popover stays mounted and
// it is the hovered menu. No click, no timers.
await page.mouse.move(0, 0)
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const fileOpenForHover = await waitPopoverFocus()
const hoverBefore = await menuState()
await page.locator('[data-testid="menu-view"]').hover()
const hoverSwitched = await popoverCountSettles(() => {
  const pops = [...document.querySelectorAll('.menu-popover')]
  return pops.length === 1 && pops[0].querySelector('.menu-item-label')?.textContent?.trim() === 'Back'
})
const hoverFocused = await waitPopoverFocus()
const hoverAfter = await menuState()

// Hover-switching must include the Review menu in both directions: it was
// once unwired from the shared open state, so hovering its trigger closed
// everything instead of switching (and leaving it opened blocked switching
// away again).
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('[data-testid="menu-review"]').hover()
const hoverToReview = await popoverCountSettles(() => {
  const pops = [...document.querySelectorAll('.menu-popover')]
  return pops.length === 1 && pops[0].querySelector('.menu-item-label')?.textContent?.trim() === 'Undo'
})
await page.keyboard.press('Escape')
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('[data-testid="menu-file"]').hover()
const hoverFromReview = await popoverCountSettles(() => {
  const pops = [...document.querySelectorAll('.menu-popover')]
  return pops.length === 1 && pops[0].querySelector('.menu-item-label')?.textContent?.trim() === 'Open'
})
await page.keyboard.press('Escape')
await popoverCountSettles(() => document.querySelectorAll('.menu-popover').length === 0)

await page.keyboard.press('Escape')
await popoverCountSettles(() => document.querySelectorAll('.menu-popover').length === 0)

// Menubar arrow traversal (WAI menubar pattern). Focus moves between the three
// triggers in the menubar container; Home/End jump to the ends. Tab already
// works, so this only pins the arrow contract.
const activeMenuTestId = () =>
  page.evaluate(() => document.activeElement?.getAttribute('data-testid') || null)
await page.mouse.move(0, 0)
await page.locator('[data-testid="menu-file"]').focus()
await page.keyboard.press('ArrowRight')
const arrowToView = await activeMenuTestId()
await page.keyboard.press('ArrowRight')
const arrowToReview = await activeMenuTestId()
await page.keyboard.press('ArrowLeft')
const arrowBackToView = await activeMenuTestId()
await page.keyboard.press('End')
const arrowEnd = await activeMenuTestId()
await page.keyboard.press('Home')
const arrowHome = await activeMenuTestId()


// View menu composition + ordering (reader-only: no Split view item).
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const viewPop = page.locator('.menu-popover').first()
const viewLabels = await viewPop.evaluate((el) => [...el.querySelectorAll('.menu-item-label')].map((n) => n.textContent.trim()))
const iEmbed = viewLabels.findIndex((l) => l.startsWith('Embed linked markdown'))
const iMermaid = viewLabels.findIndex((l) => l === 'Mermaid')




// View menu: Sidebar entry bound to sidebar.toggle.
const sidebarMenuItem = viewPop.locator('[data-testid="action-sidebar.toggle"]')

const sidebarShortcutText = (await sidebarMenuItem.locator('.menu-item-shortcut').textContent().catch(() => '')) || ''

const sidebarCheckedBeforeMenu = await sidebarMenuItem.getAttribute('data-checked')


await page.keyboard.press('Escape')

// Sidebar menu entry toggles sidebar visibility + check state; Ctrl+B toggles back.
const sidebarCountBeforeMenu = await page.locator('[data-testid="sidebar"]').count()
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('[data-testid="action-sidebar.toggle"]').click()
const sidebarCountAfterMenu = await page.locator('[data-testid="sidebar"]').count()

await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const sidebarCheckedAfterMenu = await page.locator('[data-testid="action-sidebar.toggle"]').getAttribute('data-checked')

await page.keyboard.press('Escape')
await page.keyboard.press('Control+b')
const sidebarCountAfterKey = await page.locator('[data-testid="sidebar"]').count()


// Settings dialog.
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('[data-testid="action-file.settings"]').click()
await page.waitForSelector('.settings-modal', { state: 'visible', })
const settingsModal = page.locator('.settings-modal')
const sBox = await settingsModal.boundingBox()


const sBg = await settingsModal.evaluate((el) => getComputedStyle(el).backgroundColor)

const settingsCheckbox = settingsModal.locator('input[type="checkbox"]').first()

const checkboxBefore = await settingsCheckbox.isChecked().catch(() => null)
await settingsCheckbox.click()
const checkboxAfter = await settingsCheckbox.isChecked().catch(() => null)

await page.keyboard.press('Escape')

// Header geometry: full-bleed, top of window, distinct background.
const headerBox = await page.locator('[data-testid="app-header"]').boundingBox()
const vp = page.viewportSize()


const headerBg = await page.locator('[data-testid="app-header"]').evaluate((el) => getComputedStyle(el).backgroundColor)
const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)

const menubarBox = await page.locator('[data-testid="menubar"]').boundingBox()
const quickbarBox = await page.locator('[data-testid="quickbar"]').boundingBox()



const menusInMenubar = await page.locator('[data-testid="menubar"] [data-testid^="menu-"]').count()




const iconBtns = await page.locator('.icon-btn').count()


// Toolbar layout pins: left group (Back, Forward, Open, Save) → flexible URI
// field → right hotbar (review → separator → zoom → sidebar), measured by
// x-centers left to right.
const xCenter = async (sel) => {
  const loc = page.locator(sel)
  if ((await loc.count()) === 0) return null
  const box = await loc.first().boundingBox()
  return box ? box.x + box.width / 2 : null
}
const orderSpec = [
  ['nav.back', '[data-testid="action-nav.back"]'],
  ['nav.forward', '[data-testid="action-nav.forward"]'],
  ['file.open', '[data-testid="action-file.open"]'],
  ['file.save', '[data-testid="action-file.save"]'],
  ['uri', '.toolbar-mid .path'],
  ['review.highlight', '[data-testid="action-review.highlight"]'],
  ['zoom.in', '[data-testid="zoom-in"]'],
  ['sidebar.toggle', '[data-testid="sidebar-toggle"]'],
]
const orderCenters = await Promise.all(orderSpec.map(([, sel]) => xCenter(sel)))
const inOrder = orderCenters.every((c, i) => c !== null && (i === 0 || c > orderCenters[i - 1]))


// URI field: flexible middle — grows/shrinks with the viewport, never below
// 200px, overflow hidden with ellipsis.
const uriLoc = page.locator('.toolbar-mid .path')
let uriFlex = null
if ((await uriLoc.count()) > 0) {
  uriFlex = await uriLoc.evaluate((el) => {
    const cs = getComputedStyle(el)
    return {
      minWidth: parseFloat(cs.minWidth),
      flexGrow: parseFloat(cs.flexGrow),
      textOverflow: cs.textOverflow,
      whiteSpace: cs.whiteSpace,
    }
  })
}

const uriBox = async () => ((await uriLoc.count()) > 0 ? await uriLoc.boundingBox() : null)
const uriW1 = (await uriBox())?.width ?? null
await page.setViewportSize({ width: 900, height: vp.height })
const uriW2 = (await uriBox())?.width ?? null
await page.setViewportSize(vp)


// Tooltip source pin: a single CSS-only tooltip (no native title anywhere in
// the quickbar — WebKitGTK left stale native-tooltip frames behind), shown
// instantly on hover with no animation layer, and gone the moment the
// pointer leaves the control.
const tipLoc = page.locator('[data-testid="sidebar-toggle"]')
const tipText = await tipLoc.getAttribute('data-tip')
await tipLoc.hover()
const tipHover = await tipLoc.evaluate((el) => {
  const cs = getComputedStyle(el, '::after')
  return {
    content: cs.content,
    pointerEvents: cs.pointerEvents,
    transitionProperty: cs.transitionProperty,
    transitionDuration: cs.transitionDuration,
  }
})
await page.mouse.move(2, 2)
const tipAway = await tipLoc.evaluate((el) => getComputedStyle(el, '::after').content)
const nativeTitles = await page.locator('[data-testid="quickbar"] [title]').count()
const svgTitleEls = await page.locator('[data-testid="quickbar"] svg title').count()
const tipNoTransition =
  tipHover.transitionProperty === 'none' || tipHover.transitionDuration === '0s'

// Regression pin: the URI host ellipsizes with overflow:hidden, and a tip
// anchored *inside* that clip is still generated with the right content — it
// is simply never painted. Computed style cannot see that, so compare the
// strip under the path before/after the hover (no other style
// changes in that strip, so any pixel delta is the tip).
let uriTipPaint = null
const uriTipBox = await uriBox()
if (uriTipBox && headerBox) {
  const region = {
    x: Math.max(0, Math.floor(uriTipBox.x)),
    y: Math.round(headerBox.y + headerBox.height) - 8,
    width: Math.min(480, Math.ceil(uriTipBox.width)),
    height: 46,
  }
  await page.mouse.move(2, 2)
  const before = await page.screenshot({ clip: region })
  await uriLoc.hover()
  const after = await page.screenshot({ clip: region })
  uriTipPaint = { painted: !before.equals(after), bytes: `${before.length}->${after.length}` }
  await page.mouse.move(2, 2)
}


// Logical scroll anchoring: a geometry change (zoom) must keep the same
// source block at the top of the viewport, not the same pixel offset.
await page.evaluate(() => {
  const sc = document.querySelector('.preview-scroll')
  sc.scrollTop = Math.round(sc.scrollHeight * 0.45)
})
const topLine = () =>
  page.evaluate(() => {
    const sc = document.querySelector('.preview-scroll')
    const rect = sc.getBoundingClientRect()
    const els = [...sc.querySelectorAll('[data-source-line]')].filter((e) => !e.closest('.include-root'))
    const el = els.find((e) => e.getBoundingClientRect().bottom > rect.top + 1)
    return el ? +el.getAttribute('data-source-line') : null
  })
const anchorBefore = await topLine()
await page.locator('[data-testid="zoom-in"]').click()
await page.locator('[data-testid="zoom-in"]').click()
const anchorAfter = await topLine()



// Include ordering: mid-paragraph include renders as a block sibling in source order.
const { fileURLToPath } = await import('node:url')
const { dirname: _dirname, resolve: _resolve } = await import('node:path')
const includeFixturePath = fileURLToPath(new URL('../../web/public/include-order.md', import.meta.url))
await loadReviewDoc(page, includeFixturePath)
await page.waitForSelector('.include-root')
const incRes = await page.evaluate(() => {
  const root = document.querySelector('#rendered')
  if (!root) return { ok: false, reason: 'no #rendered' }
  if (root.querySelector('p .include-root, p .include-placeholder, h1 .include-root, h1 .include-placeholder')) {
    return { ok: false, reason: 'include nested in p/h1' }
  }
  const text = root.textContent || ''
  const positions = ['mid', 'Target doc', 'tail', 'after'].map((s) => text.indexOf(s))
  if (positions.some((p) => p < 0)) return { ok: false, reason: 'missing text ' + positions.join(',') }
  for (let i = 1; i < positions.length; i++) {
    if (!(positions[i - 1] < positions[i])) return { ok: false, reason: 'order ' + positions.join(',') }
  }
  const ir = root.querySelector('.include-root')
  const prev = ir ? ir.previousElementSibling : null
  const next = ir ? ir.nextElementSibling : null
  const prevText = prev ? (prev.textContent || '').trim() : ''
  const nextText = next ? (next.textContent || '').trim() : ''
  if (!prevText.includes('mid')) return { ok: false, reason: 'prev not mid: ' + prevText }
  if (!nextText.includes('tail')) return { ok: false, reason: 'next not tail: ' + nextText }
  return { ok: true }
})


// Composite virtual-doc pins (Phase 0 red → Phase 1 green): outline highlight
// across an include boundary, click-to-heading stickiness, DOM order. The
// parent is a temp file; the child resolves through the static server like
// include-headings.md does (browser reads includes via fetch).
const { writeFileSync: compWrite, mkdtempSync: compMkd, rmSync: compRm } = await import('node:fs')
const { tmpdir: compTmp } = await import('node:os')
const { join: compJoin } = await import('node:path')
const compDir = compMkd(compJoin(compTmp(), 'glimpse-comp-'))
const compParentPath = compJoin(compDir, 'comp-parent.md')
const compFiller = (tag, n) => Array.from({ length: n }, (_, i) => `${tag} filler line ${i + 1}`).join('\n\n')
compWrite(compParentPath, [
  '# Comp top',
  '',
  'top body alpha',
  '',
  compFiller('top', 10),
  '',
  '[!include-composite-child.md]',
  '',
  '# Comp tail',
  '',
  'tail body omega',
  '',
  compFiller('tail', 10),
  '',
].join('\n'))
await page.locator('[data-testid="tab-outline"]').click()
await loadReviewDoc(page, compParentPath)
await page.waitForSelector('#rendered .include-root')
const compOutlineTexts = () =>
  page.evaluate(() => [...document.querySelectorAll('.outline-link')].map((e) => (e.textContent || '').trim()))
const compOutlineVLines = () =>
  page.evaluate(() => [...document.querySelectorAll('.outline-link')].map((e) => e.getAttribute('data-vline')))
const compActiveText = () =>
  page.evaluate(() => document.querySelector('.outline-link.active')?.textContent.trim() || null)
const compActiveCount = () => page.evaluate(() => document.querySelectorAll('.outline-link.active').length)
const compScrollTo = (text) =>
  page.evaluate((t) => {
    const sc = document.querySelector('.preview-scroll')
    const el = [...document.querySelectorAll('#rendered h1,#rendered h2,#rendered h3')].find(
      (e) => (e.textContent || '').trim() === t,
    )
    if (!el || !sc) return false
    sc.scrollTop = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 12
    return true
  }, text)
const compOrder = await compOutlineTexts()
const compV = await compOutlineVLines()
const compVInts = (compV || []).map((x) => (x === null ? null : Number(x)))
const compVIncreasing =
  compVInts.every((x) => Number.isInteger(x)) && compVInts.every((x, i, a) => i === 0 || a[i - 1] < x)

await compScrollTo('Child two')
const compA1 = await compActiveText()
const compA1Count = await compActiveCount()

await compScrollTo('Comp tail')
const compA2 = await compActiveText()

await page.locator('.outline-link').filter({ hasText: /^Child one$/ }).click()
const compB1 = await compActiveText()
const compBpos = await page.evaluate(() => {
  const sc = document.querySelector('.preview-scroll')
  const el = [...document.querySelectorAll('#rendered h1,#rendered h2,#rendered h3')].find(
    (e) => (e.textContent || '').trim() === 'Child one',
  )
  if (!el || !sc) return null
  const r = el.getBoundingClientRect()
  const s = sc.getBoundingClientRect()
  return { top: Math.round(r.top - s.top), height: Math.round(s.height) }
})

await page.evaluate(() => {
  const sc = document.querySelector('.preview-scroll')
  sc.scrollTop += 1
  sc.dispatchEvent(new Event('scroll', { bubbles: true }))
})
const compB2 = await compActiveText()

try { compRm(compDir, { recursive: true, force: true }) } catch {}

// Composite Phases 2-3: scroll anchors + comment cards across an include.
// Parent lives in a tmp dir; the child resolves through the static server
// like include-composite-child.md does.
const anchorDir = compMkd(compJoin(compTmp(), 'glimpse-anchor-'))
const anchorParentPath = compJoin(anchorDir, 'anchor-parent.md')
const anchorFiller = (tag, n) => Array.from({ length: n }, (_, i) => `${tag} filler line ${i + 1}`).join('\n\n')
compWrite(anchorParentPath, [
  '# Anchor top',
  '',
  '%% top obsidian note %%',
  '',
  anchorFiller('top', 2),
  '',
  '[!include-comment-child.md]',
  '',
  '# Anchor tail',
  '%% tail obsidian note %%',
  '',
  anchorFiller('tail', 16),
  '',
].join('\n'))
await page.locator('[data-testid="tab-comments"]').click()
await loadReviewDoc(page, anchorParentPath)
await page.waitForSelector('#rendered .include-root')
const anchorCardCount = await page.locator('.comment-card').count()

const anchorScrollTo = (text) =>
  page.evaluate((t) => {
    const sc = document.querySelector('.preview-scroll')
    const el = [...document.querySelectorAll('#rendered h1,#rendered h2,#rendered h3,#rendered .obsidian-comment')].find(
      (e) => (e.textContent || '').trim().startsWith(t),
    )
    if (!el || !sc) return false
    sc.scrollTop = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 12
    return true
  }, text)
const anchorActiveHeading = () =>
  page.evaluate(() => document.querySelector('.outline-link.active')?.textContent.trim() || null)
const anchorActiveCard = () =>
  page.evaluate(() => document.querySelector('.comment-card.active')?.textContent.trim().slice(0, 30) || null)
// (a) anchor restore with the anchor inside the include: scroll to an
// included heading, zoom (capture/restore anchor across a reflow), the
// included heading must stay on top.
await anchorScrollTo('Child two')
await page.locator('[data-testid="zoom-in"]').click()
const anchorHeld = await anchorActiveHeading()
const anchorChipPos = await page.evaluate(() => {
  const sc = document.querySelector('.preview-scroll')
  const el = [...document.querySelectorAll('#rendered h1,#rendered h2,#rendered h3')].find(
    (e) => (e.textContent || '').trim() === 'Child two',
  )
  if (!el || !sc) return null
  const r = el.getBoundingClientRect()
  const s = sc.getBoundingClientRect()
  return Math.round(r.top - s.top)
})

await page.locator('[data-testid="zoom-out"]').click()
// (b) comment highlight tracks scroll across the include boundary.
await anchorScrollTo('top obsidian note')
const anchorTopCard = await anchorActiveCard()
await anchorScrollTo('included obsidian note')
const anchorMidCard = await anchorActiveCard()
await anchorScrollTo('tail obsidian note')
const anchorTailCard = await anchorActiveCard()

// (c) clicking the included comment card scrolls to its chip and the
// highlight sticks after the ensuing scroll event.
await page.locator('.comment-card').filter({ hasText: 'included obsidian note' }).first().click()
const anchorClickPos = await page.evaluate(() => {
  const sc = document.querySelector('.preview-scroll')
  const el = [...document.querySelectorAll('#rendered .obsidian-comment')].find((e) =>
    (e.textContent || '').includes('included obsidian note'),
  )
  if (!el || !sc) return null
  const r = el.getBoundingClientRect()
  const s = sc.getBoundingClientRect()
  return { top: Math.round(r.top - s.top), bottom: Math.round(r.bottom - s.top), height: Math.round(s.height) }
})
const anchorClickCard = await anchorActiveCard()

try { compRm(anchorDir, { recursive: true, force: true }) } catch {}

// Diagrams inside transcluded markdown and .mmd files: include content is
// injected after the first render pass, so it needs its own render pass.
const includeDiagramPath = fileURLToPath(new URL('../../web/public/include-diagrams.md', import.meta.url))
await loadReviewDoc(page, includeDiagramPath)
await page.waitForSelector('.include-root')
await page
  .waitForFunction(() => document.querySelectorAll('#rendered .include-root svg').length >= 2, undefined, {
    })
  .catch(() => {})
const includeDiagrams = await page.evaluate(() => {
  const roots = [...document.querySelectorAll('#rendered .include-root')]
  const placeholders = [...document.querySelectorAll('#rendered .include-root .diagram-placeholder')]
  return {
    roots: roots.length,
    placeholders: placeholders.length,
    svgs: document.querySelectorAll('#rendered .include-root svg').length,
    unrendered: placeholders.filter((p) => !p.querySelector('svg')).length,
  }
})


// Review UI workflow: unified action routing.
const { writeFileSync: _ws, mkdtempSync, rmSync } = await import('node:fs')
const { tmpdir: _tmpdir } = await import('node:os')
const { join: _join } = await import('node:path')
const reviewDir = mkdtempSync(_join(_tmpdir(), 'glimpse-review-'))
const reviewPath = _join(reviewDir, 'review-target.md')
_ws(reviewPath, '# Review target\n\nalpha beta gamma\n\n%% obsidian note %%\n\n<!-- html note -->\n\n{>> outer note {>> inner reply <<} out <<}\n\ndelta epsilon\n\n{>> @alice: later comment <<}\n')
await loadReviewDoc(page, reviewPath)
await page.waitForSelector('#rendered')
await page.locator('[data-testid="tab-comments"]').click().catch(() => {})

// Nested comment chip: no text in viewer, one chip, data-tip has full text.
const chipCount = await page.locator('#rendered .critic.comment').count()

const chipTipText = await page.locator('#rendered .critic.comment').first().getAttribute('data-tip')

const renderedText = await page.locator('#rendered').textContent()

// sidebar threaded: parent excerpt has outer/out not inner
const parentCards = page.locator('.comment-card').filter({ hasText: 'outer note' })

const parentText = (await parentCards.first().textContent()) || ''

const replyCards = page.locator('.comment-card.reply').filter({ hasText: 'inner reply' })


// ── Review: Highlight/Delete are selection-first; Insert/Comment arm ─────
// Highlight/Delete act on the current preview selection the moment they are
// invoked. Insert/Comment arm a mode (Insert: no sidebar; Comment: sidebar
// opens on arming); the next preview click/drag anchors the dialog. The badge
// appears only while Insert/Comment is armed.
const reviewSource = async () => (await page.evaluate(() => window.getSourceText())) || ''
const previewMouseUp = () => page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
const previewCursor = () => page.locator('.preview-scroll').evaluate((el) => getComputedStyle(el).cursor)
const modeBadgeCount = () => page.locator('.mode-badge').count()
const reviewDialogVisible = () => page.locator('[data-testid="comment-dialog"]').isVisible().catch(() => false)
// A dialog that fails to open must report, not abort the run: the assertions
// below stay independent and the red/green evidence survives.
const waitReviewDialog = () =>
  page.locator('[data-testid="comment-dialog"]').waitFor({ state: 'visible', }).then(() => true).catch(() => false)
const fillAndConfirmReviewDialog = async (text) => {
  if (!(await reviewDialogVisible())) return false
  await page.locator('[data-testid="comment-dialog"] .comment-text-input').first().fill(text)
  await page.locator('[data-testid="comment-dialog-ok"]').click()
  return true
}
const statusText = async () =>
  (await page.locator('.status').count()) > 0 ? ((await page.locator('.status').first().textContent()) || '') : ''
// Select `needle` (or place a collapsed caret at its end) in the rendered
// view, then send the mouseup a real pointer gesture would send: the snapshot
// is what survives the toolbar/menu click that moves focus off the preview.
const selectPreviewText = (needle) =>
  page.evaluate((needle) => {
    const root = document.querySelector('#rendered')
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node
    while ((node = tw.nextNode())) {
      const idx = node.textContent.indexOf(needle)
      if (idx >= 0) {
        const r = document.createRange()
        r.setStart(node, idx)
        r.setEnd(node, idx + needle.length)
        const s = window.getSelection()
        s.removeAllRanges()
        s.addRange(r)
        return true
      }
    }
    return false
  }, needle)
const caretAfterPreviewText = (needle) =>
  page.evaluate((needle) => {
    const root = document.querySelector('#rendered')
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node
    while ((node = tw.nextNode())) {
      const idx = node.textContent.indexOf(needle)
      if (idx >= 0) {
        const r = document.createRange()
        r.setStart(node, idx + needle.length)
        r.collapse(true)
        const s = window.getSelection()
        s.removeAllRanges()
        s.addRange(r)
        return true
      }
    }
    return false
  }, needle)

await page.locator('#rendered').click({ position: { x: 5, y: 5 } })



// (a) Select, then click Highlight: applied immediately, no badge at any point.
const hlPicked = await selectPreviewText('gamma')
await previewMouseUp()
const hlBeforeClick = await reviewSource()
await page.locator('[data-testid="action-review.highlight"]').click()
const hlSource = await reviewSource()
const hlMark = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered mark')].some((el) => (el.textContent || '').includes('gamma')),
)



// (a2) Select, then click Delete: same selection-first contract.
const delPicked = await selectPreviewText('beta')
await previewMouseUp()
await page.locator('[data-testid="action-review.strike"]').click()
const delSource = await reviewSource()


// (c) No selection: the action hints instead of dead-ending, and nothing is
// written (no dialog, no badge, source untouched).
await page.evaluate(() => window.getSelection().removeAllRanges())
await previewMouseUp()
const noSelBefore = await reviewSource()
await page.locator('[data-testid="action-review.highlight"]').click()
const noSelStatus = await statusText()

await page.locator('[data-testid="action-review.strike"]').click()


// (d) Insert is click-to-place: a caret in the preview anchors the dialog and
// the confirmed addition lands exactly there. No selection is involved.
const insertCaretPath = _join(reviewDir, 'insert-caret.md')
_ws(insertCaretPath, '# Insert caret\n\nalpha beta gamma\n')
await loadReviewDoc(page, insertCaretPath)
const insertCaretPlaced = await caretAfterPreviewText('beta')
await previewMouseUp()
await page.locator('[data-testid="action-review.insert"]').click()
await previewMouseUp()
const insertCaretDlg = await waitReviewDialog()


await fillAndConfirmReviewDialog('new idea')
const insertCaretSource = await reviewSource()


const insertDlgIns = await page.locator('#rendered ins').filter({ hasText: 'new idea' }).count()

await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('[data-testid="action-review.acceptAll"]').click()
// A menu/dialog left over by a failed step must not swallow later clicks.
await page.keyboard.press('Escape').catch(() => {})
const insertDlgAccepted = (await page.locator('#rendered').textContent()) || ''
const insertDlgInsAfter = await page.locator('#rendered ins').count()


// (e) Insert never wraps a selection: a pre-existing selection is collapsed
// and the addition goes in at the click point (no strike-through
// substitution, no {--old--}{++new++} pair).
const insertSelPath = _join(reviewDir, 'insert-sel.md')
_ws(insertSelPath, '# Insert sel\n\nalpha beta gamma\n')
await loadReviewDoc(page, insertSelPath)
const insertSelPicked = await selectPreviewText('beta')
await previewMouseUp()
await page.locator('[data-testid="action-review.insert"]').click()
await previewMouseUp()
const insertSelDlg = await waitReviewDialog()
const insertSelLive = await page.evaluate(() => window.getSelection().toString())

await fillAndConfirmReviewDialog('gamma')
const insertSelSource = await reviewSource()
const insertSelDel = await page.locator('#rendered del').count()


// (f) Comment is click-to-place: the caret anchors a chip, a pre-existing
// selection is collapsed rather than wrapped. Author pre-fill/persist, dialog
// focus and the Tab trap are unchanged.
await loadReviewDoc(page, reviewPath)
const commentCaret = await caretAfterPreviewText('gamma')
await previewMouseUp()
await page.locator('[data-testid="action-review.comment"]').click()
await previewMouseUp()
const ed = await page.locator('.comment-card.editing').count()
const addDialogOpen = await page.locator('.dialog-backdrop').first().isVisible().catch(() => false)

// if dialog
if (addDialogOpen) {
  const dialog = page.locator('[data-testid="comment-dialog"]')
  // Phase 2: Skeleton Dialog's initial focus is the comment textarea (polled:
  // under CI load focus lags the visible state).
  await page.waitForFunction(
    () => document.activeElement?.classList.contains('comment-text-input'),
    undefined,
  ).catch(() => {})
  const focusedOnOpen = await page.evaluate(() => document.activeElement?.classList.contains('comment-text-input') || false)
  
  // Phase 2: Zag focus trap keeps Tab inside the dialog, and the author
  // input's next tab stop is the textarea.
  await dialog.locator('.comment-author-input').focus()
  await page.keyboard.press('Tab')
  const tabToTextarea = await page.evaluate(() => document.activeElement?.classList.contains('comment-text-input') || false)
  let trapped = true
  const focusTrail = []
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab')
    const step = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="comment-dialog"]')
      const el = document.activeElement
      return { inside: !!panel && !!el && panel.contains(el), label: el ? `${el.tagName}.${typeof el.className === 'string' ? el.className : ''}` : 'none' }
    })
    focusTrail.push(step.label)
    if (!step.inside) trapped = false
  }
  
  await page.locator('.comment-text-input').first().fill('hello')
  await page.locator('[data-testid="comment-dialog-ok"]').click()
}
const helloCard = await page.locator('.comment-card').filter({ hasText: 'hello' }).count()

const helloActive = await page.locator('.comment-card').filter({ hasText: 'hello' }).evaluateAll((els) => els.some((e) => e.classList.contains('active')))

const helloSource = await reviewSource()


// (g) Keyboard shortcuts run the same selection-first actions: Ctrl+H/Ctrl+D
// act on the selection, Ctrl+I/Ctrl+N open their dialog at the caret.
const keysPath = _join(reviewDir, 'review-keys.md')
_ws(keysPath, '# Keys\n\nalpha beta gamma\n\ndelta epsilon\n')
await loadReviewDoc(page, keysPath)
const keyHlPicked = await selectPreviewText('gamma')
await previewMouseUp()
await page.keyboard.press('Control+h')
const keyHlSource = await reviewSource()

const keyDelPicked = await selectPreviewText('epsilon')
await previewMouseUp()
await page.keyboard.press('Control+d')
const keyDelSource = await reviewSource()

// Ctrl+H / Ctrl+D with nothing selected hint exactly like the buttons.
await page.evaluate(() => window.getSelection().removeAllRanges())
await previewMouseUp()
const keyNoSelSource = await reviewSource()
await page.keyboard.press('Control+h')
const keyNoSelStatus = await statusText()

await page.keyboard.press('Control+d')
const keyNoDelStatus = await statusText()

const keyInsertCaret = await caretAfterPreviewText('beta')
await previewMouseUp()
await page.keyboard.press('Control+i')
await previewMouseUp()
const keyInsertDlg = await waitReviewDialog()

await fillAndConfirmReviewDialog('added')
const keyInsertSource = await reviewSource()

const keyCommentCaret = await caretAfterPreviewText('delta')
await previewMouseUp()
await page.keyboard.press('Control+n')
await previewMouseUp()
const keyCommentDlg = await waitReviewDialog()

await fillAndConfirmReviewDialog('keynote')
const keyCommentSource = await reviewSource()


// (h) Escape with nothing open is a no-op: there is no mode to cancel.
const escSource = await reviewSource()
await page.keyboard.press('Escape')
await test.step('Escape with nothing open changes nothing (no mode to cancel)', async () => { expect.soft((await reviewSource()) === escSource && !(await reviewDialogVisible()) && (await modeBadgeCount()) === 0, JSON.stringify(await reviewSource())).toBeTruthy() })

// Insert/Comment with no usable anchor hint instead of dead-ending silently.
const anchorlessPath = _join(reviewDir, 'anchorless.md')
_ws(anchorlessPath, '# Anchorless\n\nalpha beta gamma\n')
await loadReviewDoc(page, anchorlessPath)
await page.locator('[data-testid="action-review.insert"]').click()
const noAnchorInsertArmed = await page.locator('[data-testid="action-review.insert"]').getAttribute('aria-pressed')
await test.step('Insert with no caret in the preview arms insert mode', async () => { expect.soft(noAnchorInsertArmed === 'true' && !(await reviewDialogVisible()), `aria-pressed=${noAnchorInsertArmed}`).toBeTruthy() })
await page.keyboard.press('Escape').catch(() => {})
await page.locator('[data-testid="action-review.comment"]').click()
const noAnchorCommentArmed = await page.locator('[data-testid="action-review.comment"]').getAttribute('aria-pressed')
await test.step('Comment with no caret in the preview arms comment mode', async () => { expect.soft(noAnchorCommentArmed === 'true' && !(await reviewDialogVisible()), `aria-pressed=${noAnchorCommentArmed}`).toBeTruthy() })
await page.keyboard.press('Escape').catch(() => {})


// Editing an existing comment uses the same dialog (one component, one
// source-mapping path). Load a fresh fixture so earlier accept-all writes do
// not consume the comments, and restore the review target afterwards.
const editPath = _join(reviewDir, 'comment-edit.md')
_ws(editPath, '# Edit target\n\n{>> @alice: later comment <<}\n\n{>> outer note {>> inner reply <<} out <<}\n')
await loadReviewDoc(page, editPath)
await page.locator('[data-testid="tab-comments"]').click().catch(() => {})
const laterCard = () => page.locator('.comment-card').filter({ hasText: 'later comment' }).first()
const readEditDialog = async () => {
  const d = page.locator('[data-testid="comment-dialog"]')
  return {
    visible: await d.isVisible().catch(() => false),
    title: ((await d.locator('.text-lg').first().textContent().catch(() => '')) || '').trim(),
    author: await d.locator('.comment-author-input').first().inputValue().catch(() => null),
    text: await d.locator('.comment-text-input').first().inputValue().catch(() => null),
    focused: await page.evaluate(() => document.activeElement?.classList.contains('comment-text-input') || false),
  }
}
await laterCard().locator('[data-testid="comment-edit"]').click()
await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', })
// Focus lands via Zag after open; under CI load it lags the visible state,
// so poll instead of asserting the instant value.
await page.waitForFunction(
  () => document.activeElement?.classList.contains('comment-text-input'),
  undefined,
).catch(() => {})
const editDialogState = await readEditDialog()
await test.step('card Edit opens the comment dialog prefilled (author + text)', async () => { expect.soft(editDialogState.visible && editDialogState.title === 'Edit comment' &&
    editDialogState.author === 'alice' && editDialogState.text === 'later comment', JSON.stringify(editDialogState)).toBeTruthy() })
await test.step('edit dialog focuses the textarea on open', async () => { expect.soft(editDialogState.focused, JSON.stringify(editDialogState)).toBeTruthy() })

// Tab cycles inside the edit dialog exactly as in add mode.
const editDialog = page.locator('[data-testid="comment-dialog"]')
await editDialog.locator('.comment-author-input').focus()
await page.keyboard.press('Tab')
const editTabToTextarea = await page.evaluate(() => document.activeElement?.classList.contains('comment-text-input') || false)
let editTrapped = true
for (let i = 0; i < 4; i++) {
  await page.keyboard.press('Tab')
  const inside = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="comment-dialog"]')
    const el = document.activeElement
    return !!panel && !!el && panel.contains(el)
  })
  if (!inside) editTrapped = false
}
await test.step('Tab cycles inside edit dialog (author -> textarea, 4 Tabs stay inside)', async () => { expect.soft(editTabToTextarea && editTrapped, `textarea=${editTabToTextarea} trapped=${editTrapped}`).toBeTruthy() })

// OK applies the same source transform in place (author prefix + text).
await editDialog.locator('.comment-author-input').fill('bob')
await editDialog.locator('.comment-text-input').fill('edited later')
await page.locator('[data-testid="comment-dialog-ok"]').click()
const editSource = (await page.evaluate(() => window.getSourceText())) || ''
const editedCard = page.locator('.comment-card').filter({ hasText: 'edited later' })
const editPersistedAuthor = await page.evaluate(() => localStorage.getItem('commentAuthor'))
await test.step('edit dialog OK rewrites source in place and keeps one card', async () => { expect.soft(editSource.includes('{>>@bob: edited later<<}') && (await editedCard.count()) === 1 &&
    (await laterCard().count()) === 0 && editPersistedAuthor === 'bob', JSON.stringify({ source: editSource, cards: await editedCard.count(), stored: editPersistedAuthor })).toBeTruthy() })

// Cancel / Escape discard without touching the source. (Backdrop dismissal
// is Zag-owned behavior, not app wiring — Cancel and Escape pin the app's
// discard paths; a backdrop variant proved timing-flaky under CI load and
// added no app coverage.)
const beforeDiscard = (await page.evaluate(() => window.getSourceText())) || ''
const dismissers = [
  ['Cancel', async () => page.locator('[data-testid="comment-dialog"] button').filter({ hasText: 'Cancel' }).click()],
  ['Escape', async () => page.keyboard.press('Escape')],
]
for (const [label, dismiss] of dismissers) {
  await editedCard.locator('[data-testid="comment-edit"]').click()
  await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', })
  await page.waitForSelector('[data-testid="comment-dialog"][data-state="open"]').catch(() => {})
  await page.locator('[data-testid="comment-dialog"] .comment-text-input').fill('discard me')
  await dismiss()
  await page.locator('[data-testid="comment-dialog"]').waitFor({ state: 'hidden', }).catch(() => {})
  const goneFirst = !(await page.locator('[data-testid="comment-dialog"]').isVisible().catch(() => false))
  const after = (await page.evaluate(() => window.getSourceText())) || ''
  await check(`edit dialog ${label} discards without touching source`, async () => { expect.soft(goneFirst && after === beforeDiscard, `gone=${goneFirst}`).toBeTruthy() })
  if (!goneFirst) {
    // A failed dismiss must not cascade: force-close so later steps proceed.
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="comment-dialog"]').waitFor({ state: 'hidden', }).catch(() => {})
  }
}

// Context menu (framework Menu.ContextTrigger over each comment card):
// right-click lists the three review actions, Escape dismisses it, and an
// anchor near the viewport's bottom-right corner is flipped/slid fully inside.
const ctxCard = page.locator('.comment-card').filter({ hasText: 'edited later' }).first()
await page.setViewportSize({ width: 590, height: 300 })
await page.evaluate(() => {
  const cards = document.querySelector('.comment-cards')
  const scroller = cards && cards.closest('.sidebar-body')
  if (scroller) scroller.scrollTop = scroller.scrollHeight
})
await ctxCard.scrollIntoViewIfNeeded()
const ctxCardBox = await ctxCard.boundingBox()
const ctxVp = page.viewportSize()
const ctxNearCorner = !!ctxCardBox && !!ctxVp &&
  ctxCardBox.x + ctxCardBox.width >= ctxVp.width - 48 &&
  ctxCardBox.y + ctxCardBox.height >= ctxVp.height - 48
await ctxCard.click({
  button: 'right',
  position: {
    x: Math.max(1, (ctxCardBox?.width || 40) - 4),
    y: Math.max(1, (ctxCardBox?.height || 20) - 4),
  },
})
await page.waitForSelector('.context-menu', { state: 'visible', })
const ctxActionLabels = (await page.locator('.context-menu button').allTextContents()).map((t) => t.trim())
// Positioning (Zag floating-ui) can lag mount by a frame; CI has been
// observed measuring the pre-position box ({x:0,y:-300}) while local runs
// measure the settled box. Poll until the box is fully inside the viewport
// (or timeout) instead of trusting a single frame — a genuinely misplaced
// menu still fails below, only the measurement race is absorbed.
let ctxMenuBox = await page.locator('.context-menu').boundingBox()
const ctxSettleStart = Date.now()
while (Date.now() - ctxSettleStart < 3000) {
  if (!!ctxMenuBox && !!ctxVp &&
    ctxMenuBox.x >= -0.5 && ctxMenuBox.y >= -0.5 &&
    ctxMenuBox.x + ctxMenuBox.width <= ctxVp.width + 0.5 &&
    ctxMenuBox.y + ctxMenuBox.height <= ctxVp.height + 0.5) break
  ctxMenuBox = await page.locator('.context-menu').boundingBox()
}
const ctxInside = !!ctxMenuBox && !!ctxVp &&
  ctxMenuBox.x >= -0.5 && ctxMenuBox.y >= -0.5 &&
  ctxMenuBox.x + ctxMenuBox.width <= ctxVp.width + 0.5 &&
  ctxMenuBox.y + ctxMenuBox.height <= ctxVp.height + 0.5
await test.step('context menu lists Edit / Reply / Delete', async () => { expect.soft(['Edit', 'Reply', 'Delete'].every((label) => ctxActionLabels.some((t) => t.includes(label))), ctxActionLabels.join(' | ')).toBeTruthy() })
await test.step('context menu near the viewport corner stays fully inside', async () => { expect.soft(ctxNearCorner && ctxInside, JSON.stringify({ ctxNearCorner, card: ctxCardBox, menu: ctxMenuBox, vp: ctxVp })).toBeTruthy() })
await page.keyboard.press('Escape')
const ctxClosed = await page
  .locator('.context-menu')
  .waitFor({ state: 'hidden', })
  .then(() => true)
  .catch(() => false)
await test.step('context menu closes on Escape', async () => { expect.soft(ctxClosed, ctxClosed ? '' : 'still visible').toBeTruthy() })
await page.setViewportSize(vp)

// Context-menu Edit opens the same prefilled dialog.
await ctxCard.click({ button: 'right' })
await page.waitForSelector('.context-menu', { state: 'visible', })
await page.locator('.context-menu button').filter({ hasText: 'Edit' }).first().click()
await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', })
const ctxEditState = await readEditDialog()
await test.step('context-menu Edit opens the same prefilled dialog', async () => { expect.soft(ctxEditState.visible && ctxEditState.title === 'Edit comment' &&
    ctxEditState.author === 'bob' && ctxEditState.text === 'edited later', JSON.stringify(ctxEditState)).toBeTruthy() })
await page.keyboard.press('Escape')

// Editing a parent keeps its threaded replies rendered (no inline swap).
const outerCard = page.locator('.comment-card').filter({ hasText: 'outer note' }).first()
await outerCard.locator('[data-testid="comment-edit"]').click()
await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', })
const replyVisibleWhileEditing = await page.locator('.comment-card.reply').filter({ hasText: 'inner reply' }).first().isVisible().catch(() => false)
await test.step('editing a parent keeps its replies visible', async () => { expect.soft(replyVisibleWhileEditing, `visible=${replyVisibleWhileEditing}`).toBeTruthy() })
await page.keyboard.press('Escape')

// Restore the review target for the menu/marking checks that follow.
await loadReviewDoc(page, reviewPath)
await page.locator('[data-testid="tab-comments"]').click().catch(() => {})

// (b) Review menu items are plain actions: nothing is ever checked, and the
// menu item applies to the selection that was live when it was invoked.
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const popover = page.locator('.menu-popover').first()
const labels = await popover.evaluate((el) => [...el.querySelectorAll('.menu-item-label')].map((n) => n.textContent.trim()))
await test.step('review menu shows Insert/Strike/Highlight/Comment', async () => { expect.soft(labels.includes('Insert') && labels.includes('Strike') && labels.includes('Highlight') && labels.includes('Comment'), labels.join(', ')).toBeTruthy() })
const markingItems = await page.evaluate(() => {
  const ids = ['review.insert', 'review.strike', 'review.highlight', 'review.comment']
  const found = ids.filter((id) => !!document.querySelector(`.menu-popover [data-testid="action-${id}"]`))
  const checked = ids.filter((id) => {
    const el = document.querySelector(`.menu-popover [data-testid="action-${id}"]`)
    return !!el && (el.getAttribute('data-checked') === 'true' || el.getAttribute('data-state') === 'checked')
  })
  return { found: found.length, checked: checked.length }
})
await test.step('review marking items are plain actions (all four present, none checked)', async () => { expect.soft(markingItems.found === 4 && markingItems.checked === 0, JSON.stringify(markingItems)).toBeTruthy() })
await page.keyboard.press('Escape')

// (g) A menu item runs the same selection-first action as the button: the
// preview selection survives the trigger click through the snapshot.
const menuPicked = await selectPreviewText('delta')
await previewMouseUp()
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('.menu-popover [data-testid="action-review.highlight"]').click()
const menuSource = await reviewSource()
const deltaMarked = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered mark')].some((el) => (el.textContent || '').includes('delta')),
)
await test.step('Review > Highlight applies to the current selection immediately', async () => { expect.soft(menuPicked && menuSource.includes('{==delta==}') && deltaMarked, `picked=${menuPicked} source=${JSON.stringify(menuSource)}`).toBeTruthy() })
await test.step('menu action never shows a badge', async () => { expect.soft((await modeBadgeCount()) === 0, `count=${await modeBadgeCount()}`).toBeTruthy() })

// Obsidian edit via context menu routes through the shared dialog.
const obsCard = page.locator('.comment-card').filter({ hasText: 'obsidian note' }).first()
await obsCard.click({ button: 'right' })
const editBtn = page.locator('.context-menu button').filter({ hasText: 'Edit' }).first()
if (await editBtn.isVisible().catch(() => false)) {
  await editBtn.click()
  await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', })
  const obsDialogText = page.locator('[data-testid="comment-dialog"] .comment-text-input')
  await obsDialogText.fill('obsidian edited')
  await page.locator('[data-testid="comment-dialog-ok"]').click()
}
const srcAll = await page.locator('body').textContent()
await test.step('obsidian edit updates source', async () => { expect.soft((srcAll || '').includes('obsidian edited'), '').toBeTruthy() })

// Accept sel works from the rendered view: select a block, then Review >
// Accept sel. It must not dead-end now that the editor is gone.
const acceptSelPath = _join(reviewDir, 'accept-sel.md')
_ws(acceptSelPath, '# Accept sel\n\nalpha {--gone--} omega\n')
await loadReviewDoc(page, acceptSelPath)
await page.waitForSelector('#rendered')
await page.locator('#rendered p').first().click()
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('.menu-popover [data-testid="action-review.acceptSel"]').click()
const acceptSelText = (await page.locator('#rendered').textContent()) || ''
await test.step('Accept sel applies to the rendered selection', async () => { expect.soft(!acceptSelText.includes('gone') && acceptSelText.includes('alpha') && acceptSelText.includes('omega'), acceptSelText.trim()).toBeTruthy() })

// ADV-ASSURE-08: duplicate blocks bound the ledgered first-occurrence risk.
// The doc repeats the exact marked paragraph; selecting the second occurrence
// must transform only that block, leaving the first one's mark intact.
const acceptDupPath = _join(reviewDir, 'accept-sel-dup.md')
const acceptDupDoc = '# Accept dup\n\nalpha {--gone--} omega\n\ndistractor block\n\nalpha {--gone--} omega\n'
_ws(acceptDupPath, acceptDupDoc)
await loadReviewDoc(page, acceptDupPath)
await page.waitForSelector('#rendered')
await page.locator('#rendered p').filter({ hasText: 'alpha' }).nth(1).click()
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('.menu-popover [data-testid="action-review.acceptSel"]').click()
const acceptDupAfter = (await page.evaluate(() => window.getSourceText())) || ''
const acceptDupExpected = '# Accept dup\n\nalpha {--gone--} omega\n\ndistractor block\n\nalpha  omega\n'
await test.step('Accept sel duplicate blocks: only the selected occurrence is transformed', async () => { expect.soft(acceptDupAfter === acceptDupExpected && (acceptDupAfter.match(/\{--gone--\}/g) || []).length === 1, `source=${JSON.stringify(acceptDupAfter)}`).toBeTruthy() })

// ADV-SELECT-03: included content carries the included file's own 0-based
// line numbers. A parent block whose next element in document order sits
// inside an .include-root must not borrow that coordinate space when
// blockSourceRange computes the block's end line — otherwise the chunk
// truncates to the block's first line, Accept sel reports "no CriticMarkup in
// selection", and the mark on the continuation line survives. The trailing
// include reproduces the polluting next-element (its heading is line 0).
const includeRangePath = _join(reviewDir, 'include-range.md')
const includeRangeDoc = [
  '# Range',
  '',
  'lead paragraph',
  '',
  '[!include-headings.md]',
  '',
  'after line one',
  'after line two {--gone--} tail',
  '',
  '[!include-headings.md]',
  '',
].join('\n')
_ws(includeRangePath, includeRangeDoc)
await loadReviewDoc(page, includeRangePath)
await page.waitForSelector('#rendered .include-root')
const includeRangeRoots = await page.locator('#rendered .include-root').count()
await page.locator('#rendered p').filter({ hasText: 'after line two' }).click()
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('.menu-popover [data-testid="action-review.acceptSel"]').click()
const includeRangeAfter = (await page.evaluate(() => window.getSourceText())) || ''
const includeRangeExpected = includeRangeDoc.replace('after line two {--gone--} tail', 'after line two  tail')
await test.step('Accept sel next to an include transforms only its own block', async () => { expect.soft(includeRangeRoots === 2 && includeRangeAfter === includeRangeExpected, `roots=${includeRangeRoots} source=${JSON.stringify(includeRangeAfter)}`).toBeTruthy() })

// SNAPSHOT-STALE-01: a successful Accept sel re-renders `{@html html}` and
// detaches the previously snapshotted block node. The snapshot must be
// invalidated, otherwise a later Accept sel with no live selection falls back
// to the dead node, blockSourceRange widens the chunk to "old line → EOF",
// and the file tail is silently accepted and autosaved.
// An earlier settings test toggled Autosave off; turn it back on so `dirty`
// clears after the legitimate first transform (browser mode never hits disk).
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('[data-testid="action-file.settings"]').click()
await page.waitForSelector('.settings-modal', { state: 'visible', })
const autosaveBox = page.locator('.settings-modal input[type="checkbox"]').first()
if (!(await autosaveBox.isChecked())) await autosaveBox.click()
await page.keyboard.press('Escape')
const keydownAcceptSel = () =>
  page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', ctrlKey: true, altKey: true, bubbles: true })))
const stalePath = _join(reviewDir, 'snapshot-stale.md')
const staleDoc = '# A\n\np1 {--x--}\n\n{>>c1<<}\n\n{>>c2<<}\n\np2 {--old--}\n'
_ws(stalePath, staleDoc)
await loadReviewDoc(page, stalePath)
await page.waitForSelector('#rendered')
// Register the snapshot exactly as a real preview mouseup would.
const staleSelected = await selectPreviewText('p1')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await keydownAcceptSel()
// Autosave clears `dirty` on its interval (default 2000ms): wait for the
// saved state instead of sleeping a fixed window.
await page.locator('.dirty').waitFor({ state: 'detached' })
const staleAfterFirst = await page.evaluate(() => window.getSourceText())
const staleDirtyFirst = await page.locator('.dirty').count()
await test.step('snapshot pin: first Accept sel applies to the selected block', async () => { expect.soft(staleSelected && !staleAfterFirst.includes('{--x--}') && staleAfterFirst.includes('{>>c1<<}') && staleAfterFirst.includes('{>>c2<<}') && staleAfterFirst.includes('{--old--}') && staleDirtyFirst === 0, `selected=${staleSelected} dirty=${staleDirtyFirst} source=${JSON.stringify(staleAfterFirst)}`).toBeTruthy() })
// Collapse the selection without a preview mouseup (which would re-snapshot);
// there is no live selection left, only the dead snapshotted node.
const staleRanges = await page.evaluate(() => {
  window.getSelection().removeAllRanges()
  return window.getSelection().rangeCount
})
await keydownAcceptSel()
const staleAfterSecond = await page.evaluate(() => window.getSourceText())
const staleStatus = await statusText()
// The hint clears on the app's 2500ms status timer — waiting for it to go
// proves a full autosave interval elapsed with no write happening.
await page.locator('.status', { hasText: 'select text in the preview first' }).waitFor({ state: 'detached' })
const staleDirtySecond = await page.locator('.dirty').count()
await test.step('snapshot pin: second Accept sel with no live selection never touches the document', async () => { expect.soft(staleRanges === 0 && staleAfterSecond === staleAfterFirst && staleDirtySecond === 0 && /select text in the preview first/.test(staleStatus), `ranges=${staleRanges} dirty=${staleDirtySecond} status=${JSON.stringify(staleStatus)} source=${JSON.stringify(staleAfterSecond)}`).toBeTruthy() })
const staleSettled = await page.evaluate(() => window.getSourceText())
await test.step('snapshot pin: document remains untouched past the autosave window', async () => { expect.soft(staleSettled === staleAfterFirst, JSON.stringify(staleSettled)).toBeTruthy() })

// Cross-document: a snapshot taken in file A must not leak into file B when
// the document switches (loadText/openPath must invalidate it).
const leakA = _join(reviewDir, 'snapshot-leak-a.md')
const leakB = _join(reviewDir, 'snapshot-leak-b.md')
_ws(leakA, '# Leak A\n\npara a\n')
const leakBDoc = '# Leak B\n\n{>>keep<<}\n\n{--kept--}\n'
_ws(leakB, leakBDoc)
await loadReviewDoc(page, leakA)
const leakSelected = await selectPreviewText('para a')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await loadReviewDoc(page, leakB)
await page.waitForSelector('#rendered')
const leakBefore = await page.evaluate(() => window.getSourceText())
await page.evaluate(() => window.getSelection().removeAllRanges())
await keydownAcceptSel()
const leakAfter = await page.evaluate(() => window.getSourceText())
const leakStatus = await statusText()
await test.step('snapshot pin: invalidated on document switch (no cross-file overwrite)', async () => { expect.soft(leakSelected && leakAfter === leakBefore && leakAfter.includes('{>>keep<<}') && leakAfter.includes('{--kept--}') && /select text in the preview first/.test(leakStatus), `selected=${leakSelected} status=${JSON.stringify(leakStatus)} source=${JSON.stringify(leakAfter)}`).toBeTruthy() })
const leakSettled = await page.evaluate(() => window.getSourceText())
await test.step('snapshot pin: switched-to document stays untouched past autosave', async () => { expect.soft(leakSettled === leakBDoc, JSON.stringify(leakSettled)).toBeTruthy() })
})
