import { test, expect } from '../fixtures.js'
import { waitDiagramsReady, loadReviewDoc } from '../helpers.js'

const check = async (name, ok, detail = '') => {
  await test.step(name, async () => {
    expect.soft(ok, detail || undefined).toBeTruthy()
  })
}

test('review-a e2e', async ({ page }) => {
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
await test.step('toolbar order: Back, Forward, Open, Save, URI, review, zoom, sidebar', async () => { expect.soft(inOrder, orderSpec.map(([n], i) => `${n}=${orderCenters[i] === null ? 'missing' : Math.round(orderCenters[i])}`).join(' ')).toBeTruthy() })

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
await test.step('URI field flexible (grow>0, min-width>=200px, ellipsis)', async () => { expect.soft(!!uriFlex && uriFlex.flexGrow > 0 && uriFlex.minWidth >= 200 &&
    uriFlex.textOverflow === 'ellipsis' && uriFlex.whiteSpace === 'nowrap', JSON.stringify(uriFlex)).toBeTruthy() })
const uriBox = async () => ((await uriLoc.count()) > 0 ? await uriLoc.boundingBox() : null)
const uriW1 = (await uriBox())?.width ?? null
await page.setViewportSize({ width: 900, height: vp.height })
const uriW2 = (await uriBox())?.width ?? null
await page.setViewportSize(vp)
await test.step('URI field shrinks with the viewport (still >=200px)', async () => { expect.soft(uriW1 !== null && uriW2 !== null && uriW2 < uriW1 && uriW2 >= 200, `${uriW1?.toFixed(0)} -> ${uriW2?.toFixed(0)}`).toBeTruthy() })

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
await test.step('tooltip: CSS tip on hover, gone on mouse-away, no transition, zero native titles', async () => { expect.soft(!!tipText && tipHover.content.includes(tipText) && tipHover.pointerEvents === 'none' &&
    tipNoTransition && tipAway === 'none' && nativeTitles === 0 && svgTitleEls === 0, JSON.stringify({ tipText, tipHover, tipAway, nativeTitles, svgTitleEls })).toBeTruthy() })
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
await test.step('URI tooltip paints below the path (not clipped by its own ellipsis box)', async () => { expect.soft(!!uriTipPaint && uriTipPaint.painted, JSON.stringify(uriTipPaint)).toBeTruthy() })

// Logical scroll anchoring: a geometry change (zoom) must keep the same
// source block at the top of the viewport, not the same pixel offset.
await page.evaluate(() => {
  window.__scrollLog = []
  const sc = document.querySelector('.preview-scroll')
  sc.addEventListener('scroll', () => window.__scrollLog.push([Math.round(sc.scrollTop), Math.round(sc.scrollHeight)]))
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
const settledNear = (line) =>
  page.waitForFunction(
    (expected) => {
      const sc = document.querySelector('.preview-scroll')
      if (!sc) return false
      const rect = sc.getBoundingClientRect()
      const els = [...sc.querySelectorAll('[data-source-line]')].filter((e) => !e.closest('.include-root'))
      const el = els.find((e) => e.getBoundingClientRect().bottom > rect.top + 1)
      const top = el ? +el.getAttribute('data-source-line') : null
      return top !== null && Math.abs(top - expected) <= 1
    },
    anchorBefore,
  )
await page.locator('[data-testid="zoom-in"]').click()
await settledNear(anchorBefore)
await page.locator('[data-testid="zoom-in"]').click()
await settledNear(anchorBefore)
const anchorAfter = await topLine()
await test.step('scroll anchor held across zoom', async () => { expect.soft(anchorBefore !== null && anchorAfter !== null && Math.abs(anchorBefore - anchorAfter) <= 1, `${anchorBefore} -> ${anchorAfter}`).toBeTruthy() })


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
await test.step('include ordering mid-paragraph renders in source order', async () => { expect.soft(incRes.ok, incRes.reason || '').toBeTruthy() })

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
await test.step('composite: mixed parent+included headings in DOM order with increasing vlines', async () => { expect.soft(JSON.stringify(compOrder) === JSON.stringify(['Comp top', 'Child one', 'Child two', 'Comp tail']) && compVIncreasing, `order=${JSON.stringify(compOrder)} vlines=${JSON.stringify(compV)}`).toBeTruthy() })
await compScrollTo('Child two')
await page.waitForFunction(() => document.querySelector('.outline-link.active')?.textContent?.trim() === 'Child two')
const compA1 = await compActiveText()
const compA1Count = await compActiveCount()
await test.step('composite: scroll to an included heading highlights it', async () => { expect.soft(compA1 === 'Child two' && compA1Count === 1, `active=${JSON.stringify(compA1)} count=${compA1Count}`).toBeTruthy() })
await compScrollTo('Comp tail')
await page.waitForFunction(() => document.querySelector('.outline-link.active')?.textContent?.trim() === 'Comp tail')
const compA2 = await compActiveText()
await test.step('composite: scroll past the include highlights the parent tail', async () => { expect.soft(compA2 === 'Comp tail', `active=${JSON.stringify(compA2)}`).toBeTruthy() })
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
await test.step('composite: click an included heading scrolls there and highlights it', async () => { expect.soft(compB1 === 'Child one' && compBpos !== null && compBpos.top >= -4 && compBpos.top < compBpos.height, `active=${JSON.stringify(compB1)} pos=${JSON.stringify(compBpos)}`).toBeTruthy() })
await page.evaluate(() => {
  const sc = document.querySelector('.preview-scroll')
  sc.scrollTop += 1
  sc.dispatchEvent(new Event('scroll', { bubbles: true }))
})
const compB2 = await compActiveText()
await test.step('composite: included-heading highlight sticks after a subsequent scroll event', async () => { expect.soft(compB2 === 'Child one', `active=${JSON.stringify(compB2)}`).toBeTruthy() })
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
await test.step('anchor/comment: parent+included+tail obsidian cards present', async () => { expect.soft(anchorCardCount >= 3, `${anchorCardCount}`).toBeTruthy() })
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
await test.step('anchor: included heading stays on top across zoom reflow', async () => { expect.soft(anchorHeld === 'Child two' && anchorChipPos !== null && anchorChipPos >= -8 && anchorChipPos < 400, `active=${JSON.stringify(anchorHeld)} top=${anchorChipPos}`).toBeTruthy() })
await page.locator('[data-testid="zoom-out"]').click()
// (b) comment highlight tracks scroll across the include boundary.
await anchorScrollTo('top obsidian note')
await page.waitForFunction(() => (document.querySelector('.comment-card.active')?.textContent || '').includes('top obsidian note'))
const anchorTopCard = await anchorActiveCard()
await anchorScrollTo('included obsidian note')
await page.waitForFunction(() => (document.querySelector('.comment-card.active')?.textContent || '').includes('included obsidian note'))
const anchorMidCard = await anchorActiveCard()
await anchorScrollTo('tail obsidian note')
await page.waitForFunction(() => (document.querySelector('.comment-card.active')?.textContent || '').includes('tail obsidian note'))
const anchorTailCard = await anchorActiveCard()
await test.step('comment highlight tracks scroll across the include boundary', async () => { expect.soft((anchorTopCard || '').includes('top obsidian note') &&
    (anchorMidCard || '').includes('included obsidian note') &&
    (anchorTailCard || '').includes('tail obsidian note'), `top=${JSON.stringify(anchorTopCard)} mid=${JSON.stringify(anchorMidCard)} tail=${JSON.stringify(anchorTailCard)}`).toBeTruthy() })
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
await test.step('clicking an included comment scrolls to its chip and sticks', async () => { expect.soft(anchorClickPos !== null &&
    anchorClickPos.top >= -4 &&
    anchorClickPos.top < anchorClickPos.height &&
    (anchorClickCard || '').includes('included obsidian note'), `pos=${JSON.stringify(anchorClickPos)} active=${JSON.stringify(anchorClickCard)}`).toBeTruthy() })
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
await test.step('diagrams inside transcluded markdown and .mmd render', async () => { expect.soft(includeDiagrams.roots >= 2 &&
    includeDiagrams.placeholders >= 2 &&
    includeDiagrams.svgs >= 2 &&
    includeDiagrams.unrendered === 0, JSON.stringify(includeDiagrams)).toBeTruthy() })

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
await test.step('nested: critic chips present', async () => { expect.soft(chipCount >= 2, `${chipCount}`).toBeTruthy() })
const chipTipText = await page.locator('#rendered .critic.comment').first().getAttribute('data-tip')
await test.step('nested: chip tooltip has outer + inner', async () => { expect.soft((chipTipText || '').includes('outer note') && (chipTipText || '').includes('inner reply'), chipTipText || '').toBeTruthy() })
const renderedText = await page.locator('#rendered').textContent()
await test.step('nested: no comment text/leak in viewer', async () => { expect.soft(!(renderedText || '').includes('outer note') && !(renderedText || '').includes('inner reply') && !(renderedText || '').includes('<<}'), '').toBeTruthy() })
// sidebar threaded: parent excerpt has outer/out not inner
const parentCards = page.locator('.comment-card').filter({ hasText: 'outer note' })
await test.step('nested: parent card exists', async () => { expect.soft(await parentCards.count() > 0, '').toBeTruthy() })
const parentText = (await parentCards.first().textContent()) || ''
await test.step('nested: parent excerpt excludes inner reply', async () => { expect.soft(parentText.includes('out') && !parentText.includes('inner reply'), parentText).toBeTruthy() })
const replyCards = page.locator('.comment-card.reply').filter({ hasText: 'inner reply' })
await test.step('nested: reply card exists', async () => { expect.soft(await replyCards.count() > 0, '').toBeTruthy() })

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
await test.step('preview always shows the text I-beam (nothing arms the cursor)', async () => { expect.soft((await previewCursor()) === 'text', `cursor=${await previewCursor()}`).toBeTruthy() })
await test.step('no mode badge exists in the DOM', async () => { expect.soft((await modeBadgeCount()) === 0, `count=${await modeBadgeCount()}`).toBeTruthy() })

// (a) Select, then click Highlight: applied immediately, no badge at any point.
const hlPicked = await selectPreviewText('gamma')
await previewMouseUp()
const hlBeforeClick = await reviewSource()
await page.locator('[data-testid="action-review.highlight"]').click()
const hlSource = await reviewSource()
const hlMark = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered mark')].some((el) => (el.textContent || '').includes('gamma')),
)
await test.step('Highlight button applies to the current preview selection immediately', async () => { expect.soft(hlPicked && hlBeforeClick.includes('alpha beta gamma') && hlSource.includes('{==gamma==}') && hlMark, `picked=${hlPicked} source=${JSON.stringify(hlSource)}`).toBeTruthy() })
})
