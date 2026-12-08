// Canonical Glimpse e2e verification (the recurring checklist workers kept
// re-writing as one-off debug scripts). Run: npm test (from e2e/).
// Usage: node verify.js [url]  (default http://127.0.0.1:4173)
//
// Checks: page loads, diagrams render, sidebar/toolbar sane, zero page
// errors, zero cross-origin network requests. Exit code 0 = pass.
import { chromium, firefox, webkit } from 'playwright'

const url = process.argv[2] || 'http://127.0.0.1:4173/'
const browserName = process.env.E2E_BROWSER || 'chromium'
const browsers = { chromium, firefox, webkit }
if (!browsers[browserName]) {
  console.error(`unknown E2E_BROWSER=${browserName} (expected chromium, firefox, or webkit)`)
  process.exit(1)
}
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

console.log(`[e2e] engine=${browserName} url=${url}`)
const browser = await browsers[browserName].launch({ headless: true })
const page = await browser.newPage()
const pageErrors = []
const external = []
const pageOrigin = new URL(url).origin
// Strict origin equality: another loopback port is still egress. The preview
// port is random per run, so this must derive from the page URL.
const isSameOrigin = (raw) => {
  try { return new URL(raw).origin === pageOrigin } catch { return false }
}
page.on('pageerror', (e) => {
  const msg = String(e)
  if (!benignRoFilter(msg)) pageErrors.push(msg)
})
// WebKit surfaces a benign one-shot ResizeObserver delivery notice as a
// pageerror when a transient layout settle (e.g. the zoom-reflow anchor pin)
// races a resize delivery within one frame. Evidence it is not an app loop:
// the app's only ResizeObserver callback defers all work via setTimeout (no
// synchronous size write), the Phase 2+3 diff adds no observers or CSS, the
// count stays at 1 for the whole run, and Chromium/Firefox flows show zero
// size-changing RO callbacks. Match the exact message so any other page
// error still fails, and cap occurrences so future real churn reddens.
const BENIGN_RO_NOTICE = 'ResizeObserver loop completed with undelivered notifications.'
let benignRoNotices = 0
const benignRoFilter = (msg) => {
  if (msg === BENIGN_RO_NOTICE) { benignRoNotices++; console.warn('[e2e] ignoring benign WebKit RO notice'); return true }
  return false
}
page.on('request', (r) => {
  if (!isSameOrigin(r.url())) external.push(r.url())
})
await page.goto(url, { waitUntil: 'networkidle' })
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(2500)

const foreignOrigin = new URL(url)
foreignOrigin.port = String((Number(foreignOrigin.port || 80) + 1) % 65535 || 1)
check(
  'egress guard rejects a different loopback origin',
  isSameOrigin(url) && !isSameOrigin(foreignOrigin.href),
  `${url} vs ${foreignOrigin.href}`,
)
const initialRender = await page.evaluate(() => {
  const root = document.querySelector('#rendered')
  return {
    present: !!root,
    visible: !!root && root.getBoundingClientRect().height > 0,
    textLength: (root?.textContent || '').trim().length,
    childCount: root?.children.length || 0,
  }
})
check(
  'page loads with #rendered',
  initialRender.present && initialRender.visible && initialRender.textLength > 0 && initialRender.childCount > 0,
  JSON.stringify(initialRender),
)
const svgs = await page.locator('#rendered svg').count()
check('diagrams rendered (svg count > 0)', svgs > 0, `${svgs} svg`)
const foreignObjects = await page.locator('#rendered foreignObject').count()
check('no foreignObject in diagrams', foreignObjects === 0, `${foreignObjects}`)
const sidebar = await page.locator('[data-testid="sidebar"]').count()
check('sidebar present', sidebar === 1)

// Fullscreen diagram modal: the normal path still renders, and a poisoned
// write (a cache/future-writer bug) is sanitized at the {@html} sink.
const fsPlaceholder = page.locator('#rendered .diagram-placeholder').first()
const fsHasSvg = (await fsPlaceholder.locator('svg').count()) > 0
await fsPlaceholder.locator('[data-diagram-action="fullscreen"]').click()
await page.waitForSelector('.diagram-modal-body', { state: 'visible', timeout: 5000 })
const fsNormal = await page.evaluate(() => {
  const body = document.querySelector('.diagram-modal-body')
  return { svg: body?.querySelectorAll('svg').length || 0, textLength: (body?.textContent || '').trim().length }
})
check('fullscreen diagram renders the rendered diagram', fsHasSvg && fsNormal.svg > 0, JSON.stringify(fsNormal))
await page.locator('.diagram-modal-close').click()
await page.waitForTimeout(200)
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
await page.waitForSelector('.diagram-modal-body', { state: 'visible', timeout: 5000 })
const fsSanitized = await page.evaluate(() => {
  const body = document.querySelector('.diagram-modal-body')
  return {
    onerror: body ? body.querySelectorAll('[onerror]').length : -1,
    scripts: body ? body.querySelectorAll('script').length : -1,
    svg: body ? body.querySelectorAll('svg').length : -1,
  }
})
check(
  'fullscreen diagram sink sanitizes at use',
  poisoned && fsSanitized.onerror === 0 && fsSanitized.scripts === 0,
  JSON.stringify(fsSanitized),
)
await page.locator('.diagram-modal-close').click()
await page.waitForTimeout(200)

// Reader contract: the editor pane and CodeMirror are gone for good.
const readerDom = await page.evaluate(() => ({
  editorPanes: document.querySelectorAll('.editor-pane').length,
  cmEditors: document.querySelectorAll('.cm-editor').length,
}))
check('reader has no editor pane or CodeMirror DOM', readerDom.editorPanes === 0 && readerDom.cmEditors === 0, JSON.stringify(readerDom))
const retiredBindings = await page.evaluate(() => {
  const b = typeof window.getKeybindings === 'function' ? window.getKeybindings() : null
  return b ? Object.keys(b).filter((k) => k === 'view.toggleSplit' || k === 'view.split') : ['no getKeybindings']
})
check('no split-view keybinding is registered', retiredBindings.length === 0, JSON.stringify(retiredBindings))
const refusedBinding = await page.evaluate(() => {
  if (typeof window.setKeybinding !== 'function') return ['no setKeybinding']
  window.setKeybinding('view.toggleSplit', ['Ctrl+p'])
  const b = window.getKeybindings()
  return Object.keys(b).filter((k) => k === 'view.toggleSplit' || k === 'view.split')
})
check('setKeybinding refuses a retired id', refusedBinding.length === 0, JSON.stringify(refusedBinding))
// The retired Ctrl+P chord must be inert: a synthetic keydown never opens an
// editor and changes no layout.
await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, bubbles: true })))
await page.waitForTimeout(300)
const afterRetiredKey = await page.evaluate(() => ({
  cmEditors: document.querySelectorAll('.cm-editor').length,
  editorPanes: document.querySelectorAll('.editor-pane').length,
}))
check('retired split-view keybinding is inert', afterRetiredKey.cmEditors === 0 && afterRetiredKey.editorPanes === 0, JSON.stringify(afterRetiredKey))

// Phase 3: Skeleton Tabs keyboard navigation across the two sidebar tabs.
// Focus starts on the selected Outline tab; ArrowRight moves focus only
// (activationMode="manual"), Enter activates the Comments tab.
await page.locator('[data-testid="tab-outline"]').focus()
const tabFocus = await page.evaluate(() => ({
  outline: document.activeElement?.dataset?.testid === 'tab-outline',
  outlineSelected: document.querySelector('[data-testid="tab-outline"]')?.getAttribute('aria-selected') === 'true',
}))
await page.keyboard.press('ArrowRight')
await page.waitForTimeout(100)
const tabAfterArrow = await page.evaluate(() => ({
  commentsFocused: document.activeElement?.dataset?.testid === 'tab-comments',
  outlineStillSelected: document.querySelector('[data-testid="tab-outline"]')?.getAttribute('aria-selected') === 'true',
}))
await page.keyboard.press('Enter')
await page.waitForTimeout(150)
const tabAfterEnter = await page.evaluate(() => {
  const tab = document.querySelector('[data-testid="tab-comments"]')
  const panel = document.getElementById(tab?.getAttribute('aria-controls') || '')
  return {
    commentsSelected: tab?.getAttribute('aria-selected') === 'true',
    panelVisible: !!panel && !panel.hidden,
  }
})
check(
  'sidebar tabs keyboard: ArrowRight moves focus, Enter activates',
  tabFocus.outline && tabFocus.outlineSelected && tabAfterArrow.commentsFocused &&
    tabAfterArrow.outlineStillSelected && tabAfterEnter.commentsSelected && tabAfterEnter.panelVisible,
  JSON.stringify({ tabFocus, tabAfterArrow, tabAfterEnter }),
)
await page.locator('[data-testid="tab-outline"]').click()
await page.waitForTimeout(100)

const menus = await page.locator('[data-testid^="menu-"]').count()
check('menus present', menus >= 3, `${menus}`)

// Menu chrome is almost rectangular: triggers, the popover, and items carry
// a small uniform radius — not Skeleton's soft container/base rounding.
const menuRadiusPx = (selector) =>
  page.locator(selector).first().evaluate((el) => {
    const raw = getComputedStyle(el).borderRadius
    const nums = raw.split(/\s+/).map((v) => parseFloat(v)).filter((n) => Number.isFinite(n))
    return { raw, max: nums.length ? Math.max(...nums) : NaN }
  })
const fileTriggerRadius = await menuRadiusPx('[data-testid="menu-file"]')
check('menubar trigger radius is small (<=4px)', fileTriggerRadius.max <= 4, JSON.stringify(fileTriggerRadius))
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const popoverRadius = await menuRadiusPx('.menu-popover')
check('menu popover radius is small (<=4px)', popoverRadius.max <= 4, JSON.stringify(popoverRadius))
const menuItemRadius = await menuRadiusPx('.menu-popover [role="menuitem"]')
check('menu item radius is small (<=4px)', menuItemRadius.max <= 4, JSON.stringify(menuItemRadius))
// The Zag positioner owns focus while a menu is open; a UA outline painted on
// the popover surface reads as a stray blue frame. The visible focus cue is
// the highlighted item, so the popover itself must not draw an outline.
const popoverOutline = await page.locator('.menu-popover').first().evaluate((el) => getComputedStyle(el).outlineStyle)
check('menu popover draws no focus-ring outline', popoverOutline === 'none', `outline-style=${popoverOutline}`)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// Phase 0: a Skeleton preset is active on <html>, default cerberus, light mode.
// Phase 4b: the preset switcher (View > Cerberus/Rose Pine/Terminus) writes
// `data-theme`; the separate Dark mode item drives `data-mode`.
const htmlTheme = await page.evaluate(() => ({
  theme: document.documentElement.getAttribute('data-theme'),
  mode: document.documentElement.getAttribute('data-mode'),
}))
check(
  'html carries a registered preset theme (default cerberus, light)',
  (htmlTheme.theme === 'cerberus' || htmlTheme.theme === 'rosepine' || htmlTheme.theme === 'terminus') &&
    htmlTheme.mode === 'light' && htmlTheme.theme === 'cerberus',
  `data-theme=${htmlTheme.theme} data-mode=${htmlTheme.mode} (default must be cerberus+light)`,
)

// Phase 4a: preflight must not flatten reading-view typography (permanent
// scoped UA rules in app.css — Skeleton v5 has no prose preset).
const h1Style = await page.locator('#rendered h1').first().evaluate((el) => {
  const cs = getComputedStyle(el)
  return { size: cs.fontSize, weight: cs.fontWeight }
})
check(
  'rendered h1 keeps heading hierarchy (not body text)',
  parseFloat(h1Style.size) >= 24 && Number(h1Style.weight) >= 700,
  JSON.stringify(h1Style),
)

// Menu popover visibility / hit-testing / Escape close.
// Zag moves focus into the menu content once the popover is placed. A key
// sent before that lands on whatever was focused before (usually the
// previous trigger), which opens *that* menu instead — a real 60ms race on
// CI that surfaced as a phantom highlight index. Wait for the content to own
// focus, as any keyboard user does.
const waitPopoverFocus = (timeout = 5000) =>
  page.waitForFunction(
    () => {
      const pops = [...document.querySelectorAll('.menu-popover')]
      return pops.length === 1 && pops[0].contains(document.activeElement)
    },
    undefined,
    { timeout },
  ).then(() => true).catch(() => false)

const menuTriggers = await page.locator('[data-testid^="menu-"]').all()
for (const trig of menuTriggers) {
  const tid = await trig.getAttribute('data-testid')
  await trig.click()
  await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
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
  check(`menu popover visible & in viewport (${tid})`, inViewport && hitInside, `inViewport=${inViewport} hit=${hitInside} focus=${focused}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  const stillOpen = await page.locator('.menu-popover').isVisible().catch(() => false)
  check(`menu closes on Escape (${tid})`, !stillOpen, stillOpen ? 'still open' : `focus=${focused}`)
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
  page.waitForFunction(predicate, undefined, { timeout: 2000 })
    .then(() => true).catch(() => false)

// Only one popover visible at a time: opening a second closes the first,
// leaving exactly the View menu mounted and focused.
const allTrigs = await page.locator('[data-testid^="menu-"]').all()
if (allTrigs.length >= 2) {
  await allTrigs[0].click()
  await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
  await allTrigs[1].click()
  const single = await waitPopoverFocus()
  const afterSecond = await menuState()
  check(
    'only one menu popover visible at a time',
    single && afterSecond.length === 1 && afterSecond[0].labels[0] === 'Back',
    JSON.stringify(afterSecond),
  )
  await page.keyboard.press('Escape')
  const allClosed = await popoverCountSettles(
    () => document.querySelectorAll('.menu-popover').length === 0,
  )
  check('menus close before the keyboard check', allClosed, allClosed ? '' : 'a popover is still mounted')
}

// Phase 1: Skeleton/Zag keyboard navigation. Zag keeps DOM focus on the menu
// content and expresses the focused item via data-highlighted (plus
// aria-activedescendant); ArrowDown must highlight an item and advance it.
await page.mouse.move(0, 0)
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const fileFocus = await waitPopoverFocus()
const menu0 = await menuState()
const measuringFileMenu =
  fileFocus && menu0.length === 1 && menu0[0].labels[0] === 'Open' && menu0[0].focused
check('ArrowDown test measures the focused File menu', measuringFileMenu, JSON.stringify(menu0))
const firstEnabled = menu0[0] ? menu0[0].disabled.indexOf(false) : -1
await page.keyboard.press('ArrowDown')
const menu1 = await menuState()
await page.keyboard.press('ArrowDown')
const menu2 = await menuState()
check(
  'ArrowDown highlights the first enabled menuitem and advances',
  measuringFileMenu && menu1[0]?.highlighted === firstEnabled &&
    menu2[0]?.highlighted > menu1[0]?.highlighted &&
    menu2[0]?.disabled[menu2[0].highlighted] === false,
  JSON.stringify({ before: menu0, afterFirst: menu1, afterSecond: menu2 }),
)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// Menubar hover coordination: with one menu open, hovering a sibling trigger
// switches the open menu in one move — exactly one popover stays mounted and
// it is the hovered menu. No click, no timers.
await page.mouse.move(0, 0)
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const fileOpenForHover = await waitPopoverFocus()
const hoverBefore = await menuState()
await page.locator('[data-testid="menu-view"]').hover()
const hoverSwitched = await popoverCountSettles(() => {
  const pops = [...document.querySelectorAll('.menu-popover')]
  return pops.length === 1 && pops[0].querySelector('.menu-item-label')?.textContent?.trim() === 'Back'
})
const hoverFocused = await waitPopoverFocus()
const hoverAfter = await menuState()
check(
  'hovering a sibling menu trigger switches the open menu without a click',
  fileOpenForHover && hoverBefore.length === 1 && hoverBefore[0].labels[0] === 'Open' &&
    hoverSwitched && hoverFocused && hoverAfter.length === 1 && hoverAfter[0].labels[0] === 'Back',
  JSON.stringify({ before: hoverBefore, after: hoverAfter, switched: hoverSwitched, focused: hoverFocused }),
)
// Hover-switching must include the Review menu in both directions: it was
// once unwired from the shared open state, so hovering its trigger closed
// everything instead of switching (and leaving it opened blocked switching
// away again).
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('[data-testid="menu-review"]').hover()
const hoverToReview = await popoverCountSettles(() => {
  const pops = [...document.querySelectorAll('.menu-popover')]
  return pops.length === 1 && pops[0].querySelector('.menu-item-label')?.textContent?.trim() === 'Undo'
})
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('[data-testid="menu-file"]').hover()
const hoverFromReview = await popoverCountSettles(() => {
  const pops = [...document.querySelectorAll('.menu-popover')]
  return pops.length === 1 && pops[0].querySelector('.menu-item-label')?.textContent?.trim() === 'Open'
})
await page.keyboard.press('Escape')
await popoverCountSettles(() => document.querySelectorAll('.menu-popover').length === 0)
check(
  'hover-switching covers the Review menu in both directions',
  hoverToReview && hoverFromReview,
  JSON.stringify({ toReview: hoverToReview, fromReview: hoverFromReview }),
)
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
check(
  'menubar arrows traverse triggers (Right File→View→Review, Left back, Home/End)',
  arrowToView === 'menu-view' && arrowToReview === 'menu-review' &&
    arrowBackToView === 'menu-view' && arrowEnd === 'menu-review' && arrowHome === 'menu-file',
  JSON.stringify({ arrowToView, arrowToReview, arrowBackToView, arrowEnd, arrowHome }),
)

// View menu composition + ordering (reader-only: no Split view item).
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const viewPop = page.locator('.menu-popover').first()
const viewLabels = await viewPop.evaluate((el) => [...el.querySelectorAll('.menu-item-label')].map((n) => n.textContent.trim()))
const iEmbed = viewLabels.findIndex((l) => l.startsWith('Embed linked markdown'))
const iMermaid = viewLabels.findIndex((l) => l === 'Mermaid')
check('View menu has no Split view item', !viewLabels.some((l) => l.startsWith('Split view')), viewLabels.join(', '))
check('View menu order: Embed linked markdown < Mermaid', iEmbed >= 0 && iMermaid >= 0 && iEmbed < iMermaid, viewLabels.join(', '))
check('View menu has no global "Diagrams: on/off" item', !viewLabels.some((l) => /^Diagrams: (on|off)$/.test(l)), viewLabels.join(', '))

// View menu: Sidebar entry bound to sidebar.toggle.
const sidebarMenuItem = viewPop.locator('[data-testid="action-sidebar.toggle"]')
check('View menu lists Sidebar entry', await sidebarMenuItem.count() === 1, viewLabels.join(', '))
const sidebarShortcutText = (await sidebarMenuItem.locator('.menu-item-shortcut').textContent().catch(() => '')) || ''
check('Sidebar entry shows Ctrl+B shortcut', /Ctrl\+b/i.test(sidebarShortcutText), JSON.stringify(sidebarShortcutText))
const sidebarCheckedBeforeMenu = await sidebarMenuItem.getAttribute('data-checked')
check('Sidebar entry checked reflects sidebar open', sidebarCheckedBeforeMenu === 'true', String(sidebarCheckedBeforeMenu))

await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// Sidebar menu entry toggles sidebar visibility + check state; Ctrl+B toggles back.
const sidebarCountBeforeMenu = await page.locator('[data-testid="sidebar"]').count()
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('[data-testid="action-sidebar.toggle"]').click()
await page.waitForTimeout(200)
const sidebarCountAfterMenu = await page.locator('[data-testid="sidebar"]').count()
check('Sidebar menu entry toggles sidebar visibility', sidebarCountAfterMenu !== sidebarCountBeforeMenu, `${sidebarCountBeforeMenu}->${sidebarCountAfterMenu}`)
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const sidebarCheckedAfterMenu = await page.locator('[data-testid="action-sidebar.toggle"]').getAttribute('data-checked')
check('Sidebar menu entry check state flips', sidebarCheckedAfterMenu === 'false', String(sidebarCheckedAfterMenu))
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
await page.keyboard.press('Control+b')
await page.waitForTimeout(200)
const sidebarCountAfterKey = await page.locator('[data-testid="sidebar"]').count()
check('Ctrl+B toggles sidebar back', sidebarCountAfterKey === sidebarCountBeforeMenu, `${sidebarCountAfterKey} vs ${sidebarCountBeforeMenu}`)

// Settings dialog.
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('[data-testid="action-file.settings"]').click()
await page.waitForSelector('.settings-modal', { state: 'visible', timeout: 5000 })
const settingsModal = page.locator('.settings-modal')
const sBox = await settingsModal.boundingBox()
check('settings modal visible', await settingsModal.isVisible().catch(() => false), '')
check('settings modal bounding box non-zero', !!sBox && sBox.width > 0 && sBox.height > 0, JSON.stringify(sBox))
const sBg = await settingsModal.evaluate((el) => getComputedStyle(el).backgroundColor)
check('settings modal background not transparent', sBg !== 'rgba(0, 0, 0, 0)' && sBg !== 'transparent', sBg)
const settingsCheckbox = settingsModal.locator('input[type="checkbox"]').first()
check('settings modal checkbox present', await settingsCheckbox.isVisible().catch(() => false), '')
const checkboxBefore = await settingsCheckbox.isChecked().catch(() => null)
await settingsCheckbox.click()
const checkboxAfter = await settingsCheckbox.isChecked().catch(() => null)
check(
  'settings modal checkbox clickable',
  checkboxBefore !== null && checkboxAfter !== null && checkboxAfter === !checkboxBefore,
  `before=${checkboxBefore} after=${checkboxAfter}`,
)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// Header geometry: full-bleed, top of window, distinct background.
const headerBox = await page.locator('[data-testid="app-header"]').boundingBox()
const vp = page.viewportSize()
check('app-header at top-left (x≈0,y≈0)', !!headerBox && headerBox.x <= 0.5 && headerBox.y <= 0.5, JSON.stringify(headerBox))
check('app-header full width', !!headerBox && vp && Math.abs(headerBox.width - vp.width) <= 1, `${headerBox?.width} vs ${vp?.width}`)
const headerBg = await page.locator('[data-testid="app-header"]').evaluate((el) => getComputedStyle(el).backgroundColor)
const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
check('header bg differs from body bg', headerBg !== bodyBg, `${headerBg} vs ${bodyBg}`)
const menubarBox = await page.locator('[data-testid="menubar"]').boundingBox()
const quickbarBox = await page.locator('[data-testid="quickbar"]').boundingBox()
check('menubar above quickbar', !!menubarBox && !!quickbarBox && menubarBox.y + menubarBox.height <= quickbarBox.y + 1, `${menubarBox?.y}/${quickbarBox?.y}`)
check('menubar inside header', !!headerBox && !!menubarBox && menubarBox.x >= headerBox.x - 0.5 && menubarBox.y >= headerBox.y - 0.5 && menubarBox.x + menubarBox.width <= headerBox.x + headerBox.width + 0.5 && menubarBox.y + menubarBox.height <= headerBox.y + headerBox.height + 0.5, '')
check('quickbar inside header', !!headerBox && !!quickbarBox && quickbarBox.x >= headerBox.x - 0.5 && quickbarBox.y >= headerBox.y - 0.5 && quickbarBox.x + quickbarBox.width <= headerBox.x + headerBox.width + 0.5 && quickbarBox.y + quickbarBox.height <= headerBox.y + headerBox.height + 0.5, '')
const menusInMenubar = await page.locator('[data-testid="menubar"] [data-testid^="menu-"]').count()
check('3 menu triggers in menubar', menusInMenubar === 3, `${menusInMenubar}`)
check('zoom-in button in quickbar', await page.locator('[data-testid="quickbar"] [data-testid="zoom-in"]').count() === 1, '')
check('sidebar toggle in quickbar', await page.locator('[data-testid="quickbar"] [data-testid="sidebar-toggle"]').count() === 1, '')

const iconBtns = await page.locator('.icon-btn').count()
check('icon buttons present', iconBtns >= 4, `${iconBtns}`)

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
check(
  'toolbar order: Back, Forward, Open, Save, URI, review, zoom, sidebar',
  inOrder,
  orderSpec.map(([n], i) => `${n}=${orderCenters[i] === null ? 'missing' : Math.round(orderCenters[i])}`).join(' '),
)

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
check(
  'URI field flexible (grow>0, min-width>=200px, ellipsis)',
  !!uriFlex && uriFlex.flexGrow > 0 && uriFlex.minWidth >= 200 &&
    uriFlex.textOverflow === 'ellipsis' && uriFlex.whiteSpace === 'nowrap',
  JSON.stringify(uriFlex),
)
const uriBox = async () => ((await uriLoc.count()) > 0 ? await uriLoc.boundingBox() : null)
const uriW1 = (await uriBox())?.width ?? null
await page.setViewportSize({ width: 900, height: vp.height })
await page.waitForTimeout(250)
const uriW2 = (await uriBox())?.width ?? null
await page.setViewportSize(vp)
await page.waitForTimeout(250)
check(
  'URI field shrinks with the viewport (still >=200px)',
  uriW1 !== null && uriW2 !== null && uriW2 < uriW1 && uriW2 >= 200,
  `${uriW1?.toFixed(0)} -> ${uriW2?.toFixed(0)}`,
)

// Tooltip source pin: a single CSS-only tooltip (no native title anywhere in
// the quickbar — WebKitGTK left stale native-tooltip frames behind), shown
// instantly on hover with no animation layer, and gone the moment the
// pointer leaves the control.
const tipLoc = page.locator('[data-testid="sidebar-toggle"]')
const tipText = await tipLoc.getAttribute('data-tip')
await tipLoc.hover()
await page.waitForTimeout(100)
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
await page.waitForTimeout(100)
const tipAway = await tipLoc.evaluate((el) => getComputedStyle(el, '::after').content)
const nativeTitles = await page.locator('[data-testid="quickbar"] [title]').count()
const svgTitleEls = await page.locator('[data-testid="quickbar"] svg title').count()
const tipNoTransition =
  tipHover.transitionProperty === 'none' || tipHover.transitionDuration === '0s'
check(
  'tooltip: CSS tip on hover, gone on mouse-away, no transition, zero native titles',
  !!tipText && tipHover.content.includes(tipText) && tipHover.pointerEvents === 'none' &&
    tipNoTransition && tipAway === 'none' && nativeTitles === 0 && svgTitleEls === 0,
  JSON.stringify({ tipText, tipHover, tipAway, nativeTitles, svgTitleEls }),
)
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
  await page.waitForTimeout(300)
  const before = await page.screenshot({ clip: region })
  await uriLoc.hover()
  await page.waitForTimeout(150) // no reveal delay; give the paint a beat
  const after = await page.screenshot({ clip: region })
  uriTipPaint = { painted: !before.equals(after), bytes: `${before.length}->${after.length}` }
  await page.mouse.move(2, 2)
  await page.waitForTimeout(200)
}
check(
  'URI tooltip paints below the path (not clipped by its own ellipsis box)',
  !!uriTipPaint && uriTipPaint.painted,
  JSON.stringify(uriTipPaint),
)

// Logical scroll anchoring: a geometry change (zoom) must keep the same
// source block at the top of the viewport, not the same pixel offset.
await page.evaluate(() => {
  const sc = document.querySelector('.preview-scroll')
  sc.scrollTop = Math.round(sc.scrollHeight * 0.45)
})
await page.waitForTimeout(400)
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
await page.waitForTimeout(250)
await page.locator('[data-testid="zoom-in"]').click()
await page.waitForTimeout(900)
const anchorAfter = await topLine()
check(
  'scroll anchor held across zoom',
  anchorBefore !== null && anchorAfter !== null && Math.abs(anchorBefore - anchorAfter) <= 1,
  `${anchorBefore} -> ${anchorAfter}`,
)


// Include ordering: mid-paragraph include renders as a block sibling in source order.
const { fileURLToPath } = await import('node:url')
const { dirname: _dirname, resolve: _resolve } = await import('node:path')
const includeFixturePath = fileURLToPath(new URL('../web/public/include-order.md', import.meta.url))
await page.locator('input[type=file]').setInputFiles(includeFixturePath)
await page.waitForSelector('.include-root', { timeout: 15000 })
await page.waitForTimeout(1500)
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
check('include ordering mid-paragraph renders in source order', incRes.ok, incRes.reason || '')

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
await page.locator('input[type=file]').setInputFiles(compParentPath)
await page.waitForSelector('#rendered .include-root', { timeout: 15000 })
await page.waitForTimeout(1500)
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
check(
  'composite: mixed parent+included headings in DOM order with increasing vlines',
  JSON.stringify(compOrder) === JSON.stringify(['Comp top', 'Child one', 'Child two', 'Comp tail']) && compVIncreasing,
  `order=${JSON.stringify(compOrder)} vlines=${JSON.stringify(compV)}`,
)
await compScrollTo('Child two')
await page.waitForTimeout(600)
const compA1 = await compActiveText()
const compA1Count = await compActiveCount()
check(
  'composite: scroll to an included heading highlights it',
  compA1 === 'Child two' && compA1Count === 1,
  `active=${JSON.stringify(compA1)} count=${compA1Count}`,
)
await compScrollTo('Comp tail')
await page.waitForTimeout(600)
const compA2 = await compActiveText()
check(
  'composite: scroll past the include highlights the parent tail',
  compA2 === 'Comp tail',
  `active=${JSON.stringify(compA2)}`,
)
await page.locator('.outline-link').filter({ hasText: /^Child one$/ }).click()
await page.waitForTimeout(800)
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
check(
  'composite: click an included heading scrolls there and highlights it',
  compB1 === 'Child one' && compBpos !== null && compBpos.top >= -4 && compBpos.top < compBpos.height,
  `active=${JSON.stringify(compB1)} pos=${JSON.stringify(compBpos)}`,
)
await page.evaluate(() => {
  const sc = document.querySelector('.preview-scroll')
  sc.scrollTop += 1
  sc.dispatchEvent(new Event('scroll', { bubbles: true }))
})
await page.waitForTimeout(400)
const compB2 = await compActiveText()
check(
  'composite: included-heading highlight sticks after a subsequent scroll event',
  compB2 === 'Child one',
  `active=${JSON.stringify(compB2)}`,
)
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
await page.locator('input[type=file]').setInputFiles(anchorParentPath)
await page.waitForSelector('#rendered .include-root', { timeout: 15000 })
await page.waitForTimeout(1500)
const anchorCardCount = await page.locator('.comment-card').count()
check('anchor/comment: parent+included+tail obsidian cards present', anchorCardCount >= 3, `${anchorCardCount}`)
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
await page.waitForTimeout(600)
await page.locator('[data-testid="zoom-in"]').click()
await page.waitForTimeout(900)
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
check(
  'anchor: included heading stays on top across zoom reflow',
  anchorHeld === 'Child two' && anchorChipPos !== null && anchorChipPos >= -8 && anchorChipPos < 400,
  `active=${JSON.stringify(anchorHeld)} top=${anchorChipPos}`,
)
await page.locator('[data-testid="zoom-out"]').click()
await page.waitForTimeout(600)
// (b) comment highlight tracks scroll across the include boundary.
await anchorScrollTo('top obsidian note')
await page.waitForTimeout(600)
const anchorTopCard = await anchorActiveCard()
await anchorScrollTo('included obsidian note')
await page.waitForTimeout(600)
const anchorMidCard = await anchorActiveCard()
await anchorScrollTo('tail obsidian note')
await page.waitForTimeout(600)
const anchorTailCard = await anchorActiveCard()
check(
  'comment highlight tracks scroll across the include boundary',
  (anchorTopCard || '').includes('top obsidian note') &&
    (anchorMidCard || '').includes('included obsidian note') &&
    (anchorTailCard || '').includes('tail obsidian note'),
  `top=${JSON.stringify(anchorTopCard)} mid=${JSON.stringify(anchorMidCard)} tail=${JSON.stringify(anchorTailCard)}`,
)
// (c) clicking the included comment card scrolls to its chip and the
// highlight sticks after the ensuing scroll event.
await page.locator('.comment-card').filter({ hasText: 'included obsidian note' }).first().click()
await page.waitForTimeout(800)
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
check(
  'clicking an included comment scrolls to its chip and sticks',
  anchorClickPos !== null &&
    anchorClickPos.top >= -4 &&
    anchorClickPos.top < anchorClickPos.height &&
    (anchorClickCard || '').includes('included obsidian note'),
  `pos=${JSON.stringify(anchorClickPos)} active=${JSON.stringify(anchorClickCard)}`,
)
try { compRm(anchorDir, { recursive: true, force: true }) } catch {}

// Diagrams inside transcluded markdown and .mmd files: include content is
// injected after the first render pass, so it needs its own render pass.
const includeDiagramPath = fileURLToPath(new URL('../web/public/include-diagrams.md', import.meta.url))
await page.locator('input[type=file]').setInputFiles(includeDiagramPath)
await page.waitForSelector('.include-root', { timeout: 15000 })
await page
  .waitForFunction(() => document.querySelectorAll('#rendered .include-root svg').length >= 2, undefined, {
    timeout: 15000,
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
check(
  'diagrams inside transcluded markdown and .mmd render',
  includeDiagrams.roots >= 2 &&
    includeDiagrams.placeholders >= 2 &&
    includeDiagrams.svgs >= 2 &&
    includeDiagrams.unrendered === 0,
  JSON.stringify(includeDiagrams),
)

// Review UI workflow: unified action routing.
const { writeFileSync: _ws, mkdtempSync, rmSync } = await import('node:fs')
const { tmpdir: _tmpdir } = await import('node:os')
const { join: _join } = await import('node:path')
const reviewDir = mkdtempSync(_join(_tmpdir(), 'glimpse-review-'))
const reviewPath = _join(reviewDir, 'review-target.md')
_ws(reviewPath, '# Review target\n\nalpha beta gamma\n\n%% obsidian note %%\n\n<!-- html note -->\n\n{>> outer note {>> inner reply <<} out <<}\n\ndelta epsilon\n\n{>> @alice: later comment <<}\n')
await page.locator('input[type=file]').setInputFiles(reviewPath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(1000)
await page.locator('[data-testid="tab-comments"]').click().catch(() => {})
await page.waitForTimeout(300)

// Nested comment chip: no text in viewer, one chip, data-tip has full text.
const chipCount = await page.locator('#rendered .critic.comment').count()
check('nested: critic chips present', chipCount >= 2, `${chipCount}`)
const chipTipText = await page.locator('#rendered .critic.comment').first().getAttribute('data-tip')
check('nested: chip tooltip has outer + inner', (chipTipText || '').includes('outer note') && (chipTipText || '').includes('inner reply'), chipTipText || '')
const renderedText = await page.locator('#rendered').textContent()
check('nested: no comment text/leak in viewer', !(renderedText || '').includes('outer note') && !(renderedText || '').includes('inner reply') && !(renderedText || '').includes('<<}'), '')
// sidebar threaded: parent excerpt has outer/out not inner
const parentCards = page.locator('.comment-card').filter({ hasText: 'outer note' })
check('nested: parent card exists', await parentCards.count() > 0, '')
const parentText = (await parentCards.first().textContent()) || ''
check('nested: parent excerpt excludes inner reply', parentText.includes('out') && !parentText.includes('inner reply'), parentText)
const replyCards = page.locator('.comment-card.reply').filter({ hasText: 'inner reply' })
check('nested: reply card exists', await replyCards.count() > 0, '')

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
  page.locator('[data-testid="comment-dialog"]').waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false)
const fillAndConfirmReviewDialog = async (text) => {
  if (!(await reviewDialogVisible())) return false
  await page.locator('[data-testid="comment-dialog"] .comment-text-input').first().fill(text)
  await page.locator('[data-testid="comment-dialog-ok"]').click()
  return true
}
const statusText = async () =>
  (await page.locator('.status').count()) > 0 ? ((await page.locator('.status').first().textContent()) || '') : ''
const loadReviewDoc = async (path) => {
  await page.locator('input[type=file]').setInputFiles(path)
  await page.waitForSelector('#rendered', { timeout: 15000 })
  await page.waitForTimeout(800)
}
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
check('preview always shows the text I-beam (nothing arms the cursor)', (await previewCursor()) === 'text', `cursor=${await previewCursor()}`)
check('no mode badge exists in the DOM', (await modeBadgeCount()) === 0, `count=${await modeBadgeCount()}`)

// (a) Select, then click Highlight: applied immediately, no badge at any point.
const hlPicked = await selectPreviewText('gamma')
await previewMouseUp()
const hlBeforeClick = await reviewSource()
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(1500)
const hlSource = await reviewSource()
const hlMark = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered mark')].some((el) => (el.textContent || '').includes('gamma')),
)
check(
  'Highlight button applies to the current preview selection immediately',
  hlPicked && hlBeforeClick.includes('alpha beta gamma') && hlSource.includes('{==gamma==}') && hlMark,
  `picked=${hlPicked} source=${JSON.stringify(hlSource)}`,
)
check('applying Highlight never shows a badge', (await modeBadgeCount()) === 0, `count=${await modeBadgeCount()}`)

// (a2) Select, then click Delete: same selection-first contract.
const delPicked = await selectPreviewText('beta')
await previewMouseUp()
await page.locator('[data-testid="action-review.strike"]').click()
await page.waitForTimeout(1500)
const delSource = await reviewSource()
check(
  'Delete button applies to the current preview selection immediately',
  delPicked && delSource.includes('{--beta--}') && !delSource.includes('{--alpha--}'),
  `picked=${delPicked} source=${JSON.stringify(delSource)}`,
)

// (c) No selection: the action hints instead of dead-ending, and nothing is
// written (no dialog, no badge, source untouched).
await page.evaluate(() => window.getSelection().removeAllRanges())
await previewMouseUp()
const noSelBefore = await reviewSource()
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(300)
const noSelStatus = await statusText()
check(
  'Highlight with no preview selection shows the status hint and writes nothing',
  /select text in the preview first/.test(noSelStatus) &&
    (await reviewSource()) === noSelBefore &&
    !(await reviewDialogVisible()) &&
    (await modeBadgeCount()) === 0,
  `status=${JSON.stringify(noSelStatus)}`,
)
await page.locator('[data-testid="action-review.strike"]').click()
await page.waitForTimeout(300)
check(
  'Delete with no preview selection shows the status hint and writes nothing',
  /select text in the preview first/.test(await statusText()) && (await reviewSource()) === noSelBefore,
  `status=${JSON.stringify(await statusText())}`,
)

// (d) Insert is click-to-place: a caret in the preview anchors the dialog and
// the confirmed addition lands exactly there. No selection is involved.
const insertCaretPath = _join(reviewDir, 'insert-caret.md')
_ws(insertCaretPath, '# Insert caret\n\nalpha beta gamma\n')
await loadReviewDoc(insertCaretPath)
const insertCaretPlaced = await caretAfterPreviewText('beta')
await previewMouseUp()
await page.locator('[data-testid="action-review.insert"]').click()
await page.waitForTimeout(200)
await previewMouseUp()
const insertCaretDlg = await waitReviewDialog()
check(
  'Insert with a caret opens the dialog at the click point',
  insertCaretPlaced && insertCaretDlg,
  `caret=${insertCaretPlaced} dialog=${insertCaretDlg}`,
)
check(
  'Insert consumes no text: the source is untouched while the dialog is open',
  (await reviewSource()) === '# Insert caret\n\nalpha beta gamma\n',
  JSON.stringify(await reviewSource()),
)
await fillAndConfirmReviewDialog('new idea')
await page.waitForTimeout(1200)
const insertCaretSource = await reviewSource()
check(
  'Insert dialog writes {++…++} at the click point',
  insertCaretSource === '# Insert caret\n\nalpha beta{++new idea++} gamma\n',
  JSON.stringify(insertCaretSource),
)
check('insert never shows a badge', (await modeBadgeCount()) === 0, `count=${await modeBadgeCount()}`)
const insertDlgIns = await page.locator('#rendered ins').filter({ hasText: 'new idea' }).count()
check('insert dialog renders <ins>new idea</ins>', insertDlgIns > 0, `ins=${insertDlgIns}`)
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('[data-testid="action-review.acceptAll"]').click()
await page.waitForTimeout(800)
// A menu/dialog left over by a failed step must not swallow later clicks.
await page.keyboard.press('Escape').catch(() => {})
await page.waitForTimeout(150)
const insertDlgAccepted = (await page.locator('#rendered').textContent()) || ''
const insertDlgInsAfter = await page.locator('#rendered ins').count()
check(
  'insert dialog accept-all collapses insert to plain text',
  insertDlgAccepted.includes('new idea') && !insertDlgAccepted.includes('++') && insertDlgInsAfter === 0,
  `ins=${insertDlgInsAfter} text=${JSON.stringify(insertDlgAccepted.slice(0, 90))}`,
)

// (e) Insert never wraps a selection: a pre-existing selection is collapsed
// and the addition goes in at the click point (no strike-through
// substitution, no {--old--}{++new++} pair).
const insertSelPath = _join(reviewDir, 'insert-sel.md')
_ws(insertSelPath, '# Insert sel\n\nalpha beta gamma\n')
await loadReviewDoc(insertSelPath)
const insertSelPicked = await selectPreviewText('beta')
await previewMouseUp()
await page.locator('[data-testid="action-review.insert"]').click()
await page.waitForTimeout(200)
await previewMouseUp()
const insertSelDlg = await waitReviewDialog()
const insertSelLive = await page.evaluate(() => window.getSelection().toString())
check(
  'Insert arms and opens the dialog after substituting the selection',
  insertSelPicked && insertSelDlg && !insertSelLive.includes('beta'),
  `picked=${insertSelPicked} dialog=${insertSelDlg} live=${JSON.stringify(insertSelLive)}`,
)
await fillAndConfirmReviewDialog('gamma')
await page.waitForTimeout(1200)
const insertSelSource = await reviewSource()
const insertSelDel = await page.locator('#rendered del').count()
check(
  'Insert with a selection substitutes {--old--}{++new++}',
  insertSelSource === '# Insert sel\n\nalpha {--beta--}{++gamma++} gamma\n',
  JSON.stringify(insertSelSource),
)

// (f) Comment is click-to-place: the caret anchors a chip, a pre-existing
// selection is collapsed rather than wrapped. Author pre-fill/persist, dialog
// focus and the Tab trap are unchanged.
await loadReviewDoc(reviewPath)
const commentCaret = await caretAfterPreviewText('gamma')
await previewMouseUp()
await page.locator('[data-testid="action-review.comment"]').click()
await page.waitForTimeout(200)
await previewMouseUp()
await page.waitForTimeout(400)
const ed = await page.locator('.comment-card.editing').count()
const addDialogOpen = await page.locator('.dialog-backdrop').first().isVisible().catch(() => false)
check('Comment opens the shared dialog at the click point', commentCaret && addDialogOpen, `caret=${commentCaret} inlineEditing=${ed} dialog=${addDialogOpen}`)
// if dialog
if (addDialogOpen) {
  const dialog = page.locator('[data-testid="comment-dialog"]')
  // Phase 2: Skeleton Dialog's initial focus is the comment textarea (polled:
  // under CI load focus lags the visible state).
  await page.waitForFunction(
    () => document.activeElement?.classList.contains('comment-text-input'),
    undefined,
    { timeout: 3000 },
  ).catch(() => {})
  const focusedOnOpen = await page.evaluate(() => document.activeElement?.classList.contains('comment-text-input') || false)
  check('comment dialog focuses textarea on open', focusedOnOpen, '')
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
  check('Tab cycles inside open comment dialog (author -> textarea, 4 Tabs stay inside)', tabToTextarea && trapped, focusTrail.join(' > '))
  await page.locator('.comment-text-input').first().fill('hello')
  await page.locator('[data-testid="comment-dialog-ok"]').click()
  await page.waitForTimeout(500)
}
const helloCard = await page.locator('.comment-card').filter({ hasText: 'hello' }).count()
check('comment dialog saves "hello"', helloCard > 0, `${helloCard}`)
const helloActive = await page.locator('.comment-card').filter({ hasText: 'hello' }).evaluateAll((els) => els.some((e) => e.classList.contains('active')))
check('comment dialog focuses new card', helloActive, '')
const helloSource = await reviewSource()
check(
  'comment chip lands at the click anchor (after the caret, nothing wrapped)',
  /alpha beta gamma \{>>[^<]*hello<<\}/.test(helloSource) && !helloSource.includes('{==gamma'),
  JSON.stringify(helloSource),
)

// (g) Keyboard shortcuts run the same selection-first actions: Ctrl+H/Ctrl+D
// act on the selection, Ctrl+I/Ctrl+N open their dialog at the caret.
const keysPath = _join(reviewDir, 'review-keys.md')
_ws(keysPath, '# Keys\n\nalpha beta gamma\n\ndelta epsilon\n')
await loadReviewDoc(keysPath)
const keyHlPicked = await selectPreviewText('gamma')
await previewMouseUp()
await page.keyboard.press('Control+h')
await page.waitForTimeout(1500)
const keyHlSource = await reviewSource()
check(
  'Ctrl+H highlights the current preview selection',
  keyHlPicked && keyHlSource.includes('{==gamma==}') && (await modeBadgeCount()) === 0,
  JSON.stringify(keyHlSource),
)
const keyDelPicked = await selectPreviewText('epsilon')
await previewMouseUp()
await page.keyboard.press('Control+d')
await page.waitForTimeout(1500)
const keyDelSource = await reviewSource()
check(
  'Ctrl+D deletes the current preview selection',
  keyDelPicked && keyDelSource.includes('{--epsilon--}'),
  JSON.stringify(keyDelSource),
)
// Ctrl+H / Ctrl+D with nothing selected hint exactly like the buttons.
await page.evaluate(() => window.getSelection().removeAllRanges())
await previewMouseUp()
const keyNoSelSource = await reviewSource()
await page.keyboard.press('Control+h')
await page.waitForTimeout(300)
const keyNoSelStatus = await statusText()
check(
  'Ctrl+H with no selection shows the status hint',
  /select text in the preview first/.test(keyNoSelStatus) && (await reviewSource()) === keyNoSelSource,
  `status=${JSON.stringify(keyNoSelStatus)}`,
)
await page.keyboard.press('Control+d')
await page.waitForTimeout(300)
const keyNoDelStatus = await statusText()
check(
  'Ctrl+D with no selection shows the status hint',
  /select text in the preview first/.test(keyNoDelStatus) && (await reviewSource()) === keyNoSelSource,
  `status=${JSON.stringify(keyNoDelStatus)}`,
)
const keyInsertCaret = await caretAfterPreviewText('beta')
await previewMouseUp()
await page.keyboard.press('Control+i')
await page.waitForTimeout(200)
await previewMouseUp()
const keyInsertDlg = await waitReviewDialog()
check('Ctrl+I opens the insert dialog at the caret', keyInsertCaret && keyInsertDlg, `caret=${keyInsertCaret} dialog=${keyInsertDlg}`)
await fillAndConfirmReviewDialog('added')
await page.waitForTimeout(1200)
const keyInsertSource = await reviewSource()
check(
  'Ctrl+I writes {++added++} at the caret',
  keyInsertSource.includes('alpha beta{++added++} {==gamma==}'),
  JSON.stringify(keyInsertSource),
)
const keyCommentCaret = await caretAfterPreviewText('delta')
await previewMouseUp()
await page.keyboard.press('Control+n')
await page.waitForTimeout(200)
await previewMouseUp()
const keyCommentDlg = await waitReviewDialog()
check('Ctrl+N opens the comment dialog at the caret', keyCommentCaret && keyCommentDlg, `caret=${keyCommentCaret} dialog=${keyCommentDlg}`)
await fillAndConfirmReviewDialog('keynote')
await page.waitForTimeout(1200)
const keyCommentSource = await reviewSource()
check(
  'Ctrl+N writes the comment chip at the caret',
  /delta \{>>[^<]*keynote<<\} \{--epsilon--\}/.test(keyCommentSource),
  JSON.stringify(keyCommentSource),
)

// (h) Escape with nothing open is a no-op: there is no mode to cancel.
const escSource = await reviewSource()
await page.keyboard.press('Escape')
await page.waitForTimeout(300)
check(
  'Escape with nothing open changes nothing (no mode to cancel)',
  (await reviewSource()) === escSource && !(await reviewDialogVisible()) && (await modeBadgeCount()) === 0,
  JSON.stringify(await reviewSource()),
)

// Insert/Comment with no usable anchor hint instead of dead-ending silently.
const anchorlessPath = _join(reviewDir, 'anchorless.md')
_ws(anchorlessPath, '# Anchorless\n\nalpha beta gamma\n')
await loadReviewDoc(anchorlessPath)
await page.locator('[data-testid="action-review.insert"]').click()
await page.waitForTimeout(300)
const noAnchorInsertArmed = await page.locator('[data-testid="action-review.insert"]').getAttribute('aria-pressed')
check(
  'Insert with no caret in the preview arms insert mode',
  noAnchorInsertArmed === 'true' && !(await reviewDialogVisible()),
  `aria-pressed=${noAnchorInsertArmed}`,
)
await page.keyboard.press('Escape').catch(() => {})
await page.waitForTimeout(100)
await page.locator('[data-testid="action-review.comment"]').click()
await page.waitForTimeout(300)
const noAnchorCommentArmed = await page.locator('[data-testid="action-review.comment"]').getAttribute('aria-pressed')
check(
  'Comment with no caret in the preview arms comment mode',
  noAnchorCommentArmed === 'true' && !(await reviewDialogVisible()),
  `aria-pressed=${noAnchorCommentArmed}`,
)
await page.keyboard.press('Escape').catch(() => {})
await page.waitForTimeout(100)


// Editing an existing comment uses the same dialog (one component, one
// source-mapping path). Load a fresh fixture so earlier accept-all writes do
// not consume the comments, and restore the review target afterwards.
const editPath = _join(reviewDir, 'comment-edit.md')
_ws(editPath, '# Edit target\n\n{>> @alice: later comment <<}\n\n{>> outer note {>> inner reply <<} out <<}\n')
await page.locator('input[type=file]').setInputFiles(editPath)
await page.waitForTimeout(800)
await page.locator('[data-testid="tab-comments"]').click().catch(() => {})
await page.waitForTimeout(300)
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
await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', timeout: 5000 })
// Focus lands via Zag after open; under CI load it lags the visible state,
// so poll instead of asserting the instant value.
await page.waitForFunction(
  () => document.activeElement?.classList.contains('comment-text-input'),
  undefined,
  { timeout: 3000 },
).catch(() => {})
const editDialogState = await readEditDialog()
check(
  'card Edit opens the comment dialog prefilled (author + text)',
  editDialogState.visible && editDialogState.title === 'Edit comment' &&
    editDialogState.author === 'alice' && editDialogState.text === 'later comment',
  JSON.stringify(editDialogState),
)
check('edit dialog focuses the textarea on open', editDialogState.focused, JSON.stringify(editDialogState))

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
check('Tab cycles inside edit dialog (author -> textarea, 4 Tabs stay inside)', editTabToTextarea && editTrapped, `textarea=${editTabToTextarea} trapped=${editTrapped}`)

// OK applies the same source transform in place (author prefix + text).
await editDialog.locator('.comment-author-input').fill('bob')
await editDialog.locator('.comment-text-input').fill('edited later')
await page.locator('[data-testid="comment-dialog-ok"]').click()
await page.waitForTimeout(600)
const editSource = (await page.evaluate(() => window.getSourceText())) || ''
const editedCard = page.locator('.comment-card').filter({ hasText: 'edited later' })
const editPersistedAuthor = await page.evaluate(() => localStorage.getItem('commentAuthor'))
check(
  'edit dialog OK rewrites source in place and keeps one card',
  editSource.includes('{>>@bob: edited later<<}') && (await editedCard.count()) === 1 &&
    (await laterCard().count()) === 0 && editPersistedAuthor === 'bob',
  JSON.stringify({ source: editSource, cards: await editedCard.count(), stored: editPersistedAuthor }),
)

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
  await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', timeout: 5000 })
  await page.waitForSelector('[data-testid="comment-dialog"][data-state="open"]', { timeout: 5000 }).catch(() => {})
  await page.locator('[data-testid="comment-dialog"] .comment-text-input').fill('discard me')
  await dismiss()
  await page.locator('[data-testid="comment-dialog"]').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  const goneFirst = !(await page.locator('[data-testid="comment-dialog"]').isVisible().catch(() => false))
  const after = (await page.evaluate(() => window.getSourceText())) || ''
  check(`edit dialog ${label} discards without touching source`, goneFirst && after === beforeDiscard, `gone=${goneFirst}`)
  if (!goneFirst) {
    // A failed dismiss must not cascade: force-close so later steps proceed.
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="comment-dialog"]').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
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
await page.waitForTimeout(150)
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
await page.waitForSelector('.context-menu', { state: 'visible', timeout: 5000 })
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
  await page.waitForTimeout(100)
  ctxMenuBox = await page.locator('.context-menu').boundingBox()
}
const ctxInside = !!ctxMenuBox && !!ctxVp &&
  ctxMenuBox.x >= -0.5 && ctxMenuBox.y >= -0.5 &&
  ctxMenuBox.x + ctxMenuBox.width <= ctxVp.width + 0.5 &&
  ctxMenuBox.y + ctxMenuBox.height <= ctxVp.height + 0.5
check(
  'context menu lists Edit / Reply / Delete',
  ['Edit', 'Reply', 'Delete'].every((label) => ctxActionLabels.some((t) => t.includes(label))),
  ctxActionLabels.join(' | '),
)
check(
  'context menu near the viewport corner stays fully inside',
  ctxNearCorner && ctxInside,
  JSON.stringify({ ctxNearCorner, card: ctxCardBox, menu: ctxMenuBox, vp: ctxVp }),
)
await page.keyboard.press('Escape')
const ctxClosed = await page
  .locator('.context-menu')
  .waitFor({ state: 'hidden', timeout: 3000 })
  .then(() => true)
  .catch(() => false)
check('context menu closes on Escape', ctxClosed, ctxClosed ? '' : 'still visible')
await page.setViewportSize(vp)
await page.waitForTimeout(100)

// Context-menu Edit opens the same prefilled dialog.
await ctxCard.click({ button: 'right' })
await page.waitForSelector('.context-menu', { state: 'visible', timeout: 5000 })
await page.locator('.context-menu button').filter({ hasText: 'Edit' }).first().click()
await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', timeout: 5000 })
const ctxEditState = await readEditDialog()
check(
  'context-menu Edit opens the same prefilled dialog',
  ctxEditState.visible && ctxEditState.title === 'Edit comment' &&
    ctxEditState.author === 'bob' && ctxEditState.text === 'edited later',
  JSON.stringify(ctxEditState),
)
await page.keyboard.press('Escape')
await page.waitForTimeout(300)

// Editing a parent keeps its threaded replies rendered (no inline swap).
const outerCard = page.locator('.comment-card').filter({ hasText: 'outer note' }).first()
await outerCard.locator('[data-testid="comment-edit"]').click()
await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', timeout: 5000 })
const replyVisibleWhileEditing = await page.locator('.comment-card.reply').filter({ hasText: 'inner reply' }).first().isVisible().catch(() => false)
check('editing a parent keeps its replies visible', replyVisibleWhileEditing, `visible=${replyVisibleWhileEditing}`)
await page.keyboard.press('Escape')
await page.waitForTimeout(300)

// Restore the review target for the menu/marking checks that follow.
await page.locator('input[type=file]').setInputFiles(reviewPath)
await page.waitForTimeout(800)
await page.locator('[data-testid="tab-comments"]').click().catch(() => {})
await page.waitForTimeout(200)

// (b) Review menu items are plain actions: nothing is ever checked, and the
// menu item applies to the selection that was live when it was invoked.
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const popover = page.locator('.menu-popover').first()
const labels = await popover.evaluate((el) => [...el.querySelectorAll('.menu-item-label')].map((n) => n.textContent.trim()))
check('review menu shows Insert/Strike/Highlight/Comment', labels.includes('Insert') && labels.includes('Strike') && labels.includes('Highlight') && labels.includes('Comment'), labels.join(', '))
const markingItems = await page.evaluate(() => {
  const ids = ['review.insert', 'review.strike', 'review.highlight', 'review.comment']
  const found = ids.filter((id) => !!document.querySelector(`.menu-popover [data-testid="action-${id}"]`))
  const checked = ids.filter((id) => {
    const el = document.querySelector(`.menu-popover [data-testid="action-${id}"]`)
    return !!el && (el.getAttribute('data-checked') === 'true' || el.getAttribute('data-state') === 'checked')
  })
  return { found: found.length, checked: checked.length }
})
check(
  'review marking items are plain actions (all four present, none checked)',
  markingItems.found === 4 && markingItems.checked === 0,
  JSON.stringify(markingItems),
)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// (g) A menu item runs the same selection-first action as the button: the
// preview selection survives the trigger click through the snapshot.
const menuPicked = await selectPreviewText('delta')
await previewMouseUp()
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover [data-testid="action-review.highlight"]').click()
await page.waitForTimeout(1500)
const menuSource = await reviewSource()
const deltaMarked = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered mark')].some((el) => (el.textContent || '').includes('delta')),
)
check(
  'Review > Highlight applies to the current selection immediately',
  menuPicked && menuSource.includes('{==delta==}') && deltaMarked,
  `picked=${menuPicked} source=${JSON.stringify(menuSource)}`,
)
check('menu action never shows a badge', (await modeBadgeCount()) === 0, `count=${await modeBadgeCount()}`)

// Obsidian edit via context menu routes through the shared dialog.
const obsCard = page.locator('.comment-card').filter({ hasText: 'obsidian note' }).first()
await obsCard.click({ button: 'right' })
await page.waitForTimeout(200)
const editBtn = page.locator('.context-menu button').filter({ hasText: 'Edit' }).first()
if (await editBtn.isVisible().catch(() => false)) {
  await editBtn.click()
  await page.waitForSelector('[data-testid="comment-dialog"]', { state: 'visible', timeout: 5000 })
  const obsDialogText = page.locator('[data-testid="comment-dialog"] .comment-text-input')
  await obsDialogText.fill('obsidian edited')
  await page.locator('[data-testid="comment-dialog-ok"]').click()
  await page.waitForTimeout(500)
}
const srcAll = await page.locator('body').textContent()
check('obsidian edit updates source', (srcAll || '').includes('obsidian edited'), '')

// Accept sel works from the rendered view: select a block, then Review >
// Accept sel. It must not dead-end now that the editor is gone.
const acceptSelPath = _join(reviewDir, 'accept-sel.md')
_ws(acceptSelPath, '# Accept sel\n\nalpha {--gone--} omega\n')
await page.locator('input[type=file]').setInputFiles(acceptSelPath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(800)
await page.locator('#rendered p').first().click()
await page.waitForTimeout(200)
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover [data-testid="action-review.acceptSel"]').click()
await page.waitForTimeout(1200)
const acceptSelText = (await page.locator('#rendered').textContent()) || ''
check('Accept sel applies to the rendered selection', !acceptSelText.includes('gone') && acceptSelText.includes('alpha') && acceptSelText.includes('omega'), acceptSelText.trim())

// ADV-ASSURE-08: duplicate blocks bound the ledgered first-occurrence risk.
// The doc repeats the exact marked paragraph; selecting the second occurrence
// must transform only that block, leaving the first one's mark intact.
const acceptDupPath = _join(reviewDir, 'accept-sel-dup.md')
const acceptDupDoc = '# Accept dup\n\nalpha {--gone--} omega\n\ndistractor block\n\nalpha {--gone--} omega\n'
_ws(acceptDupPath, acceptDupDoc)
await page.locator('input[type=file]').setInputFiles(acceptDupPath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(800)
await page.locator('#rendered p').filter({ hasText: 'alpha' }).nth(1).click()
await page.waitForTimeout(200)
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover [data-testid="action-review.acceptSel"]').click()
await page.waitForTimeout(1200)
const acceptDupAfter = (await page.evaluate(() => window.getSourceText())) || ''
const acceptDupExpected = '# Accept dup\n\nalpha {--gone--} omega\n\ndistractor block\n\nalpha  omega\n'
check(
  'Accept sel duplicate blocks: only the selected occurrence is transformed',
  acceptDupAfter === acceptDupExpected && (acceptDupAfter.match(/\{--gone--\}/g) || []).length === 1,
  `source=${JSON.stringify(acceptDupAfter)}`,
)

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
await page.locator('input[type=file]').setInputFiles(includeRangePath)
await page.waitForSelector('#rendered .include-root', { timeout: 15000 })
await page.waitForTimeout(1200)
const includeRangeRoots = await page.locator('#rendered .include-root').count()
await page.locator('#rendered p').filter({ hasText: 'after line two' }).click()
await page.waitForTimeout(200)
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover [data-testid="action-review.acceptSel"]').click()
await page.waitForTimeout(1200)
const includeRangeAfter = (await page.evaluate(() => window.getSourceText())) || ''
const includeRangeExpected = includeRangeDoc.replace('after line two {--gone--} tail', 'after line two  tail')
check(
  'Accept sel next to an include transforms only its own block',
  includeRangeRoots === 2 && includeRangeAfter === includeRangeExpected,
  `roots=${includeRangeRoots} source=${JSON.stringify(includeRangeAfter)}`,
)

// SNAPSHOT-STALE-01: a successful Accept sel re-renders `{@html html}` and
// detaches the previously snapshotted block node. The snapshot must be
// invalidated, otherwise a later Accept sel with no live selection falls back
// to the dead node, blockSourceRange widens the chunk to "old line → EOF",
// and the file tail is silently accepted and autosaved.
// An earlier settings test toggled Autosave off; turn it back on so `dirty`
// clears after the legitimate first transform (browser mode never hits disk).
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('[data-testid="action-file.settings"]').click()
await page.waitForSelector('.settings-modal', { state: 'visible', timeout: 5000 })
const autosaveBox = page.locator('.settings-modal input[type="checkbox"]').first()
if (!(await autosaveBox.isChecked())) await autosaveBox.click()
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
const keydownAcceptSel = () =>
  page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', ctrlKey: true, altKey: true, bubbles: true })))
const stalePath = _join(reviewDir, 'snapshot-stale.md')
const staleDoc = '# A\n\np1 {--x--}\n\n{>>c1<<}\n\n{>>c2<<}\n\np2 {--old--}\n'
_ws(stalePath, staleDoc)
await page.locator('input[type=file]').setInputFiles(stalePath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(800)
// Register the snapshot exactly as a real preview mouseup would.
const staleSelected = await selectPreviewText('p1')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.waitForTimeout(200)
await keydownAcceptSel()
await page.waitForTimeout(3000) // let the first (legitimate) autosave settle
const staleAfterFirst = await page.evaluate(() => window.getSourceText())
const staleDirtyFirst = await page.locator('.dirty').count()
check(
  'snapshot pin: first Accept sel applies to the selected block',
  staleSelected && !staleAfterFirst.includes('{--x--}') && staleAfterFirst.includes('{>>c1<<}') && staleAfterFirst.includes('{>>c2<<}') && staleAfterFirst.includes('{--old--}') && staleDirtyFirst === 0,
  `selected=${staleSelected} dirty=${staleDirtyFirst} source=${JSON.stringify(staleAfterFirst)}`,
)
// Collapse the selection without a preview mouseup (which would re-snapshot);
// there is no live selection left, only the dead snapshotted node.
const staleRanges = await page.evaluate(() => {
  window.getSelection().removeAllRanges()
  return window.getSelection().rangeCount
})
await keydownAcceptSel()
await page.waitForTimeout(700)
const staleAfterSecond = await page.evaluate(() => window.getSourceText())
const staleStatus = await statusText()
const staleDirtySecond = await page.locator('.dirty').count()
check(
  'snapshot pin: second Accept sel with no live selection never touches the document',
  staleRanges === 0 && staleAfterSecond === staleAfterFirst && staleDirtySecond === 0 && /select text in the preview first/.test(staleStatus),
  `ranges=${staleRanges} dirty=${staleDirtySecond} status=${JSON.stringify(staleStatus)} source=${JSON.stringify(staleAfterSecond)}`,
)
await page.waitForTimeout(3000) // a fixed run stays clean past the autosave window
const staleSettled = await page.evaluate(() => window.getSourceText())
check(
  'snapshot pin: document remains untouched past the autosave window',
  staleSettled === staleAfterFirst,
  JSON.stringify(staleSettled),
)

// Cross-document: a snapshot taken in file A must not leak into file B when
// the document switches (loadText/openPath must invalidate it).
const leakA = _join(reviewDir, 'snapshot-leak-a.md')
const leakB = _join(reviewDir, 'snapshot-leak-b.md')
_ws(leakA, '# Leak A\n\npara a\n')
const leakBDoc = '# Leak B\n\n{>>keep<<}\n\n{--kept--}\n'
_ws(leakB, leakBDoc)
await page.locator('input[type=file]').setInputFiles(leakA)
await page.waitForTimeout(800)
const leakSelected = await selectPreviewText('para a')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.waitForTimeout(200)
await page.locator('input[type=file]').setInputFiles(leakB)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(900)
const leakBefore = await page.evaluate(() => window.getSourceText())
await page.evaluate(() => window.getSelection().removeAllRanges())
await keydownAcceptSel()
await page.waitForTimeout(700)
const leakAfter = await page.evaluate(() => window.getSourceText())
const leakStatus = await statusText()
check(
  'snapshot pin: invalidated on document switch (no cross-file overwrite)',
  leakSelected && leakAfter === leakBefore && leakAfter.includes('{>>keep<<}') && leakAfter.includes('{--kept--}') && /select text in the preview first/.test(leakStatus),
  `selected=${leakSelected} status=${JSON.stringify(leakStatus)} source=${JSON.stringify(leakAfter)}`,
)
await page.waitForTimeout(3000) // a fixed run stays clean past the autosave window
const leakSettled = await page.evaluate(() => window.getSourceText())
check('snapshot pin: switched-to document stays untouched past autosave', leakSettled === leakBDoc, JSON.stringify(leakSettled))

// ADV-SELECT-04: rendered text differs from raw source through known render
// transforms. A preview selection must still resolve to the right raw span
// instead of dead-ending (typographer) or wrapping a broken sub-span
// (shortened autolink label).
const typographyPath = _join(reviewDir, 'typography-selection.md')
_ws(typographyPath, '# Typography\n\nsay "quoted" now\n')
await page.locator('input[type=file]').setInputFiles(typographyPath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(800)
const curlySelected = await selectPreviewText('\u201cquoted\u201d')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(1200)
const typographySource = (await page.evaluate(() => window.getSourceText())) || ''
const typographyStatus = await statusText()
const typographyMarked = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered mark')].some((el) => (el.textContent || '').includes('quoted')),
)
check(
  'typographer curly-quoted preview selection maps back to straight source',
  curlySelected &&
    typographySource.includes('{=="quoted"==}') &&
    typographyMarked &&
    !/selection not found/.test(typographyStatus),
  `selected=${curlySelected} status=${JSON.stringify(typographyStatus)} source=${JSON.stringify(typographySource)}`,
)

const autolinkPath = _join(reviewDir, 'autolink-selection.md')
_ws(autolinkPath, '# Autolink\n\nvisit https://example.com/very/long/path now\n')
await page.locator('input[type=file]').setInputFiles(autolinkPath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(800)
const autolinkSelected = await selectPreviewText('example.com')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(1200)
const autolinkSource = (await page.evaluate(() => window.getSourceText())) || ''
const autolinkStatus = await statusText()
check(
  'shortened autolink preview selection marks the whole raw URL',
  autolinkSelected &&
    autolinkSource.includes('{==https://example.com/very/long/path==}') &&
    !autolinkSource.includes('https://{==example.com==}') &&
    !/selection not found/.test(autolinkStatus),
  `selected=${autolinkSelected} status=${JSON.stringify(autolinkStatus)} source=${JSON.stringify(autolinkSource)}`,
)

// Review inside transcluded regions: marking, comment creation, accept/reject
// and undo write the INCLUDED file (session overlay in browser), never the
// parent. The parent is a temp file; the child resolves through the static
// server by bare name (browser file inputs expose no directory, so
// dirname(currentPath) is '' and the fetch hits dist root).
const incRevParentPath = _join(reviewDir, 'include-review-parent.md')
const incRevParentDoc = '# Review includes\n\n[!include-review-target.md]\n\ntail paragraph\n'
_ws(incRevParentPath, incRevParentDoc)
const incChildPath = () =>
  page.evaluate(() => document.querySelector('#rendered .include-root')?.getAttribute('data-include-path'))
const incTextOf = async (childPath) =>
  page.evaluate((p) => (typeof window.getIncludeText === 'function' ? window.getIncludeText(p) : null), childPath)
const caretAfterTextInInclude = (needle) =>
  page.evaluate((needle) => {
    const root = document.querySelector('#rendered .include-root')
    if (!root) return false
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
const selectPreviewTextInInclude = (needle) =>
  page.evaluate((needle) => {
    const root = document.querySelector('#rendered .include-root')
    if (!root) return false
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
await page.locator('input[type=file]').setInputFiles(incRevParentPath)
await page.waitForSelector('#rendered .include-root', { timeout: 15000 })
await page.waitForTimeout(1200)
const incChild = await incChildPath()
const incOrig = await incTextOf(incChild)

// (a) highlight a word inside the included paragraph: select, then act.
await page.evaluate(() => window.getSelection().removeAllRanges())
await page.waitForTimeout(200)
const incSelA = await selectPreviewTextInInclude('beta')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(1500)
const incAfterA = await incTextOf(incChild)
const parentAfterA = await page.evaluate(() => window.getSourceText())
const incMarkA = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered .include-root mark')].some((el) => (el.textContent || '').includes('beta')),
)
check(
  'include review: highlight writes {==beta==} into the included file',
  incSelA && typeof incAfterA === 'string' && incAfterA.includes('{==beta==}'),
  `selected=${incSelA} included=${JSON.stringify(incAfterA)}`,
)
check(
  'include review: parent file is byte-identical after included highlight',
  parentAfterA === incRevParentDoc,
  JSON.stringify(parentAfterA),
)
check('include review: rendered mark appears inside the include', incMarkA === true, `marked=${incMarkA}`)

// (b) comment at a caret inside included text: the chip is written into the
// included file at the anchor (no selection wrapping).
await page.evaluate(() => window.getSelection().removeAllRanges())
await page.waitForTimeout(200)
const incSelB = await caretAfterTextInInclude('delta')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.locator('[data-testid="action-review.comment"]').click()
await page.waitForTimeout(200)
await previewMouseUp()
const incDlgB = await waitReviewDialog()
await fillAndConfirmReviewDialog('included remark')
await page.waitForTimeout(1500)
const incAfterB = await incTextOf(incChild)
const parentAfterB = (await page.evaluate(() => window.getSourceText())) || ''
const incCommentLines = (incAfterB || '').split('\n')
const incCommentLine = incCommentLines.findIndex((l) => l.includes('{>>') && l.includes('included remark'))
const incDeltaLine = incCommentLines.findIndex((l) => l.includes('delta'))
check(
  'include review: dialog comment lands in the included file at the right lines',
  incSelB && incDlgB && incCommentLine >= 0 && incDeltaLine >= 0 && incCommentLine === incDeltaLine,
  `selected=${incSelB} dialog=${incDlgB} included=${JSON.stringify(incAfterB)}`,
)
check(
  'include review: parent file is byte-identical after included comment',
  parentAfterB === incRevParentDoc,
  JSON.stringify(parentAfterB),
)

// (c) Accept sel inside the include removes only that block's mark.
await page.locator('#rendered .include-root p').filter({ hasText: 'alpha' }).first().click()
await page.waitForTimeout(200)
await page.keyboard.press('Escape').catch(() => {})
await page.waitForTimeout(150)
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover [data-testid="action-review.acceptSel"]').click()
await page.waitForTimeout(1500)
const incAfterC = await incTextOf(incChild)
const parentAfterC = (await page.evaluate(() => window.getSourceText())) || ''
check(
  'include review: Accept sel removes only the included mark',
  typeof incAfterC === 'string' &&
    !incAfterC.includes('{==beta==}') &&
    incAfterC.includes('alpha beta gamma') &&
    incAfterC.includes('included remark'),
  `included=${JSON.stringify(incAfterC)}`,
)
check(
  'include review: parent file is byte-identical after included Accept sel',
  parentAfterC === incRevParentDoc,
  JSON.stringify(parentAfterC),
)

// (d) external-change guard: mutating the included source under test aborts
// the next write with a status naming the file; nothing is overwritten.
const { readFileSync: incRfs } = await import('node:fs')
const incDistChild = fileURLToPath(new URL('../web/dist/include-review-target.md', import.meta.url))
const incDistOrig = incRfs(incDistChild, 'utf8')
const { writeFileSync: incDistWs } = await import('node:fs')
incDistWs(incDistChild, incDistOrig.replace('second paragraph delta epsilon', 'second paragraph delta epsilon mutated externally'))
await page.evaluate(() => window.getSelection().removeAllRanges())
await page.waitForTimeout(200)
const incSelD = await selectPreviewTextInInclude('gamma')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(1500)
const incAfterD = await incTextOf(incChild)
const incStatusD = await statusText()
incDistWs(incDistChild, incDistOrig)
check(
  'include review: external change aborts the write with a status naming the file',
  incSelD &&
    incAfterD === incAfterC &&
    (incStatusD || '').includes('include-review-target.md'),
  `selected=${incSelD} status=${JSON.stringify(incStatusD)} included=${JSON.stringify(incAfterD)}`,
)

// (e) undo restores the included file (the Accept sel from (c) is undone).
await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true })))
await page.waitForTimeout(1500)
const incAfterE = await incTextOf(incChild)
const parentAfterE = (await page.evaluate(() => window.getSourceText())) || ''
check(
  'include review: undo restores the included file',
  incAfterE === incAfterB,
  `included=${JSON.stringify(incAfterE)} expected=${JSON.stringify(incAfterB)}`,
)
check(
  'include review: parent file is byte-identical after included undo',
  parentAfterE === incRevParentDoc,
  JSON.stringify(parentAfterE),
)
check(
  'include review: included original is untouched throughout',
  typeof incOrig === 'string' && incOrig.includes('alpha beta gamma') && !incOrig.includes('{'),
  JSON.stringify(incOrig),
)

// (f) insert at a caret inside the include is click-to-place: the addition is
// written back to the included file at the anchor, never wrapped around text.
await page.evaluate(() => window.getSelection().removeAllRanges())
await page.waitForTimeout(200)
const incSelF = await caretAfterTextInInclude('gamma')
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.locator('[data-testid="action-review.insert"]').click()
await page.waitForTimeout(200)
await previewMouseUp()
const incDlgF = await waitReviewDialog()
const incStrikeF = await incTextOf(incChild)
check(
  'include review: insert opens the dialog at the included caret',
  incSelF && incDlgF && typeof incStrikeF === 'string' && incStrikeF === incAfterB,
  `selected=${incSelF} dialog=${incDlgF} included=${JSON.stringify(incStrikeF)}`,
)
await fillAndConfirmReviewDialog('GAMMA')
await page.waitForTimeout(1200)
const incAfterF = await incTextOf(incChild)
const parentAfterF = (await page.evaluate(() => window.getSourceText())) || ''
const incAdjF = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered .include-root ins')].some((ins) => (ins.textContent || '') === 'GAMMA'),
)
check(
  'include review: insert lands in the included file at the caret',
  typeof incAfterF === 'string' &&
    incAfterF.includes('alpha {==beta==} gamma{++GAMMA++}') &&
    !incAfterF.includes('{--gamma--}') &&
    incAdjF &&
    parentAfterF === incRevParentDoc,
  `included=${JSON.stringify(incAfterF)} adjacent=${incAdjF} parent=${JSON.stringify(parentAfterF)}`,
)

try { rmSync(reviewDir, { recursive: true, force: true }) } catch {}


// CriticMarkup around an image: the marker must be visible (background behind
// an opaque image is not), deletions dim the image.
const { writeFileSync } = await import('node:fs')
const { join } = await import('node:path')
const { tmpdir } = await import('node:os')
const criticPath = join(tmpdir(), 'glimpse-e2e-critic-image.md')
writeFileSync(criticPath, '# critic image\n\n{==![a](/favicon.svg)==}\n\n{--![b](/favicon.svg)--}\n')
await page.locator('input[type=file]').setInputFiles(criticPath)
await page.waitForTimeout(800)
const critic = await page.evaluate(() => {
  const m = document.querySelector('#rendered mark > img')
  const d = document.querySelector('#rendered del > img')
  if (!m || !d) return null
  return {
    markBg: getComputedStyle(m.parentElement).backgroundColor,
    markPad: getComputedStyle(m.parentElement).padding,
    delOpacity: getComputedStyle(d).opacity,
  }
})
check(
  'critic markup visible around images',
  !!critic && critic.markBg !== 'rgba(0, 0, 0, 0)' && critic.markPad === '4px' && critic.delOpacity === '0.55',
  JSON.stringify(critic),
)

// Comment kinds: defaults + toggles + HTML read-only.
const { writeFileSync: _cws } = await import('node:fs')
const { join: _cjoin } = await import('node:path')
const { tmpdir: _ctmp } = await import('node:os')
const commentsPath = _cjoin(_ctmp(), 'glimpse-e2e-comments.md')
_cws(commentsPath, '# Comments test\n\nvisible text\n\ninline `<!-- hidden comment -->` sample\n\n<!-- html comment -->\n\n{>> critic comment <<}\n\n%% obsidian comment %%\n')
await page.locator('input[type=file]').setInputFiles(commentsPath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(1200)

// The fixture writer must store physical newlines: the doc has to render as
// separate blocks, not one heading holding a literal `\n` sequence.
const commentDocShape = await page.evaluate(() => {
  const root = document.querySelector('#rendered')
  return {
    h1: (root?.querySelector('h1')?.textContent || '').trim(),
    paragraphs: root?.querySelectorAll('p').length || 0,
    literalBackslashN: (root?.textContent || '').includes('\\n'),
  }
})
check(
  'comment kinds fixture is a multi-block document',
  commentDocShape.h1 === 'Comments test' && commentDocShape.paragraphs >= 2 && !commentDocShape.literalBackslashN,
  JSON.stringify(commentDocShape),
)

// defaults: no HTML card, critic chip+card, obsidian span+card
const htmlCards0 = await page.locator('.comment-card').filter({ hasText: 'html comment' }).count()
check('comments default: no HTML card', htmlCards0 === 0, `${htmlCards0}`)
const criticChips0 = await page.locator('#rendered .critic.comment').count()
check('comments default: critic chip present', criticChips0 >= 1, `${criticChips0}`)
const criticCards0 = await page.locator('.comment-card').filter({ hasText: 'critic comment' }).count()
check('comments default: critic card present', criticCards0 >= 1, `${criticCards0}`)
const obsidianSpans0 = await page.locator('#rendered .obsidian-comment').count()
check('comments default: obsidian span present', obsidianSpans0 >= 1, `${obsidianSpans0}`)
const obsidianCards0 = await page.locator('.comment-card').filter({ hasText: 'obsidian comment' }).count()
check('comments default: obsidian card present', obsidianCards0 >= 1, `${obsidianCards0}`)

// toggle HTML comments on via Review menu
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover .menu-item').filter({ hasText: 'Show HTML comments' }).first().click()
await page.waitForTimeout(1200)
const htmlCardsOn = await page.locator('.comment-card').filter({ hasText: 'html comment' }).count()
check('toggle HTML on: HTML card appears', htmlCardsOn >= 1, `${htmlCardsOn}`)
// Masking invariant: an HTML-comment *example* inside an inline code span is
// not a comment, while the real comment on its own line still is.
const inlineHtmlCards = await page.locator('.comment-card').filter({ hasText: 'hidden comment' }).count()
check('HTML comments: inline code sample does not become a card', inlineHtmlCards === 0, `${inlineHtmlCards}`)

// HTML card has no Edit affordance
const htmlCard = page.locator('.comment-card').filter({ hasText: 'html comment' }).first()
await htmlCard.click({ button: 'right' })
await page.waitForTimeout(200)
const editBtnHtml = await page.locator('.context-menu button').filter({ hasText: 'Edit' }).count()
const replyBtnHtml = await page.locator('.context-menu button').filter({ hasText: 'Reply' }).count()
check('HTML card context menu has no Edit/Reply', editBtnHtml === 0 && replyBtnHtml === 0, `edit=${editBtnHtml} reply=${replyBtnHtml}`)
await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {})
await page.waitForTimeout(100)

// toggle HTML back off
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover .menu-item').filter({ hasText: 'Show HTML comments' }).first().click()
await page.waitForTimeout(800)

// toggle Obsidian off then on
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover .menu-item').filter({ hasText: 'Show Obsidian' }).first().click()
await page.waitForTimeout(1200)
const obsidianSpansOff = await page.locator('#rendered .obsidian-comment').count()
const obsidianCardsOff = await page.locator('.comment-card').filter({ hasText: 'obsidian comment' }).count()
check('toggle Obsidian off: span+card gone', obsidianSpansOff === 0 && obsidianCardsOff === 0, `spans=${obsidianSpansOff} cards=${obsidianCardsOff}`)
// re-enable
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover .menu-item').filter({ hasText: 'Show Obsidian' }).first().click()
await page.waitForTimeout(800)

// toggle Critic off then on
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover .menu-item').filter({ hasText: 'Show CriticMarkup' }).first().click()
await page.waitForTimeout(1200)
const criticChipsOff = await page.locator('#rendered .critic.comment').count()
const criticCardsOff = await page.locator('.comment-card').filter({ hasText: 'critic comment' }).count()
check('toggle Critic off: chip+card gone', criticChipsOff === 0 && criticCardsOff === 0, `chips=${criticChipsOff} cards=${criticCardsOff}`)
// re-enable
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover .menu-item').filter({ hasText: 'Show CriticMarkup' }).first().click()
await page.waitForTimeout(800)

// Phase 4b: preset switcher + explicit dark mode. The reading view must stay
// legible under every preset (tokens change) and both modes (the mermaid
// palette is derived at render time from the live preset tokens).
const fixtureModePath = fileURLToPath(new URL('../web/public/fixture.md', import.meta.url))
await page.locator('input[type=file]').setInputFiles(fixtureModePath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForFunction(() => document.querySelectorAll('#rendered svg').length > 0, { timeout: 20000 })
await page.waitForTimeout(1200)

const chooseViewItem = async (testId) => {
  await page.locator('[data-testid="menu-view"]').click()
  await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
  await page.locator(`[data-testid="${testId}"]`).click()
  await page.waitForTimeout(900)
}

const appearanceSnapshot = () => page.evaluate(() => {
  const lum = (css) => {
    const m = String(css).match(/rgba?\(([^)]+)\)/)
    if (!m) return null
    const [r, g, b] = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(Number)
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  }
  const root = document.documentElement
  const cs = getComputedStyle(root)
  const rect = document.querySelector('#rendered svg .node rect')
  const label = document.querySelector('#rendered svg .nodeLabel, #rendered svg .node text')
  const rendered = document.querySelector('#rendered')
  const labelPaint = label ? (getComputedStyle(label).fill || getComputedStyle(label).color) : null
  return {
    theme: root.dataset.theme,
    mode: root.dataset.mode,
    scheme: cs.colorScheme,
    svgCount: document.querySelectorAll('#rendered svg').length,
    nodeFill: rect ? getComputedStyle(rect).fill : null,
    nodeFillLum: rect ? lum(getComputedStyle(rect).fill) : null,
    labelPaint,
    labelLum: labelPaint ? lum(labelPaint) : null,
    surface50: cs.getPropertyValue('--color-surface-50').trim(),
    surface950: cs.getPropertyValue('--color-surface-950').trim(),
    bodyBg: getComputedStyle(document.body).backgroundColor,
    renderedVisible: !!rendered && rendered.getBoundingClientRect().height > 0,
  }
})

const presetSnapshots = []
for (const preset of ['cerberus', 'rosepine', 'terminus']) {
  await chooseViewItem(`action-theme-preset-${preset}`)
  const snap = await appearanceSnapshot()
  presetSnapshots.push(snap)
  console.log(`[theme] preset=${preset} mode=${snap.mode} scheme=${snap.scheme} surface50=${snap.surface50} surface950=${snap.surface950} nodeFill=${snap.nodeFill} label=${snap.labelPaint} svgs=${snap.svgCount}`)
  check(
    `preset ${preset}: data-theme set, #rendered visible, diagrams render, zero page errors`,
    snap.theme === preset && snap.mode === 'light' && snap.renderedVisible && snap.svgCount > 0 && pageErrors.length === 0,
    JSON.stringify({ theme: snap.theme, visible: snap.renderedVisible, svgs: snap.svgCount, errors: pageErrors.length }),
  )
}
check(
  'switching preset switches the live token values',
  presetSnapshots[0].surface950 !== presetSnapshots[1].surface950 &&
    presetSnapshots[0].surface50 !== presetSnapshots[1].surface50,
  `cerberus=${presetSnapshots[0].surface950}/${presetSnapshots[0].surface50} rosepine=${presetSnapshots[1].surface950}/${presetSnapshots[1].surface50}`,
)
check(
  'rosepine renders at least one mermaid diagram',
  presetSnapshots[1].svgCount > 0,
  `${presetSnapshots[1].svgCount} svg`,
)
const lightSnap = presetSnapshots[presetSnapshots.length - 1]

// Explicit dark mode control (no longer implied by picking a dark theme).
await chooseViewItem('action-theme-dark-mode')
const darkSnap = await appearanceSnapshot()
console.log(`[theme] dark mode: mode=${darkSnap.mode} scheme=${darkSnap.scheme} bodyBg=${darkSnap.bodyBg} surface950=${darkSnap.surface950} nodeFill=${darkSnap.nodeFill} label=${darkSnap.labelPaint}`)
check(
  'Dark mode sets data-mode="dark", color-scheme dark, and flips the body surface',
  darkSnap.mode === 'dark' && darkSnap.scheme === 'dark' && darkSnap.bodyBg !== lightSnap.bodyBg,
  `mode=${darkSnap.mode} scheme=${darkSnap.scheme} body=${lightSnap.bodyBg} -> ${darkSnap.bodyBg}`,
)
check(
  'light mermaid palette is legible (light nodes, dark labels)',
  lightSnap.nodeFillLum !== null && lightSnap.nodeFillLum > 0.5 && lightSnap.labelLum !== null && lightSnap.labelLum < 0.5,
  `fill=${lightSnap.nodeFill} lum=${lightSnap.nodeFillLum?.toFixed(3)} label=${lightSnap.labelPaint} lum=${lightSnap.labelLum?.toFixed(3)}`,
)
check(
  'dark mermaid palette is legible (dark nodes, light labels)',
  darkSnap.nodeFillLum !== null && darkSnap.nodeFillLum < 0.3 && darkSnap.labelLum !== null && darkSnap.labelLum > 0.6,
  `fill=${darkSnap.nodeFill} lum=${darkSnap.nodeFillLum?.toFixed(3)} label=${darkSnap.labelPaint} lum=${darkSnap.labelLum?.toFixed(3)}`,
)

// Persistence across a restart: preset + mode come back from localStorage.
// Seed a pre-removal profile: retired ids must be pruned on load and the
// cleaned map written back so the stale keys cannot return on the next boot.
await page.evaluate(() => {
  const current = typeof window.getKeybindings === 'function' ? window.getKeybindings() : {}
  localStorage.setItem('keybindings', JSON.stringify({
    ...current,
    'view.toggleSplit': ['Ctrl+p'],
    'view.split': ['Ctrl+Shift+p'],
  }))
})
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForFunction(() => document.querySelectorAll('#rendered svg').length > 0, { timeout: 20000 })
await page.waitForTimeout(800)
const persisted = await page.evaluate(() => ({
  theme: document.documentElement.dataset.theme,
  mode: document.documentElement.dataset.mode,
  scheme: getComputedStyle(document.documentElement).colorScheme,
}))
check(
  'appearance persists across reload (preset + dark mode)',
  persisted.theme === 'terminus' && persisted.mode === 'dark' && persisted.scheme === 'dark',
  JSON.stringify(persisted),
)
const cleanedBindings = await page.evaluate(() => {
  const keys = Object.keys(window.getKeybindings ? window.getKeybindings() : {})
  const stored = localStorage.getItem('keybindings') || ''
  return {
    retiredKeys: keys.filter((k) => k === 'view.toggleSplit' || k === 'view.split'),
    storedRetired: /view\.(toggleSplit|split)/.test(stored),
    storedHasKnown: /"zoom\.in"/.test(stored),
  }
})
check(
  'stale keybinding ids are pruned on load and re-persisted',
  cleanedBindings.retiredKeys.length === 0 && !cleanedBindings.storedRetired && cleanedBindings.storedHasKnown,
  JSON.stringify(cleanedBindings),
)

// Chrome/content split: the OS signal is the default, the toggle overrides
// it globally, presets stay a content choice, chrome stays preset-stable and
// decoupled from the content surface.
const splitSnap = () => page.evaluate(() => ({
  theme: document.documentElement.dataset.theme,
  mode: document.documentElement.dataset.mode,
  headerBg: getComputedStyle(document.querySelector('[data-testid="app-header"]')).backgroundColor,
  renderedBg: getComputedStyle(document.querySelector('#rendered')).backgroundColor,
  svgCount: document.querySelectorAll('#rendered svg').length,
}))
// (a) with no stored preference the OS dark signal is the default — and auto
// mode does not write a sticky stored choice.
await page.evaluate(() => localStorage.clear())
await page.emulateMedia({ colorScheme: 'dark' })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(800)
const osDefault = await page.evaluate(() => ({
  mode: document.documentElement.dataset.mode,
  stored: localStorage.getItem('dark'),
}))
check(
  'no stored pref: OS dark signal defaults chrome+content to dark (nothing persisted)',
  osDefault.mode === 'dark' && osDefault.stored === null,
  JSON.stringify(osDefault),
)
// auto mode live-tracks the OS signal without a reload (listener only while
// no manual choice is stored).
await page.emulateMedia({ colorScheme: 'light' })
await page.waitForFunction(() => document.documentElement.dataset.mode === 'light', { timeout: 5000 }).catch(() => {})
const osLive = await page.evaluate(() => document.documentElement.dataset.mode)
check('auto mode live-tracks the OS signal without reload', osLive === 'light', `mode=${osLive}`)
// (b) the manual toggle overrides the OS and persists across reload.
await chooseViewItem('action-theme-dark-mode')
await page.emulateMedia({ colorScheme: 'light' })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(800)
const manualDark = await page.evaluate(() => ({
  mode: document.documentElement.dataset.mode,
  stored: localStorage.getItem('dark'),
}))
check(
  'manual dark toggle wins over a light OS signal across reload',
  manualDark.mode === 'dark' && manualDark.stored === 'true',
  JSON.stringify(manualDark),
)
await chooseViewItem('action-theme-dark-mode')
await page.emulateMedia({ colorScheme: 'dark' })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(800)
const manualLight = await page.evaluate(() => ({
  mode: document.documentElement.dataset.mode,
  stored: localStorage.getItem('dark'),
}))
check(
  'manual light toggle wins over a dark OS signal across reload',
  manualLight.mode === 'light' && manualLight.stored === 'false',
  JSON.stringify(manualLight),
)
await page.emulateMedia({ colorScheme: 'light' })
// (c) preset choice is independent of chrome mode; chrome is preset-stable.
const lightSnaps = []
for (const preset of ['cerberus', 'rosepine', 'terminus']) {
  await chooseViewItem(`action-theme-preset-${preset}`)
  const s = await splitSnap()
  lightSnaps.push(s)
  check(
    `preset ${preset}: chrome mode stays light, content still renders`,
    s.theme === preset && s.mode === 'light' && s.svgCount > 0,
    JSON.stringify({ theme: s.theme, mode: s.mode, svgs: s.svgCount }),
  )
}
check(
  'chrome surface is preset-stable (same header bg across presets)',
  lightSnaps.every((s) => s.headerBg === lightSnaps[0].headerBg),
  lightSnaps.map((s) => `${s.theme}=${s.headerBg}`).join(' '),
)
check(
  'content surface follows the preset (rendered bg varies)',
  new Set(lightSnaps.map((s) => s.renderedBg)).size > 1,
  lightSnaps.map((s) => `${s.theme}=${s.renderedBg}`).join(' '),
)
// (d) decoupling in light mode: chrome surface differs from content surface.
for (const s of lightSnaps) {
  check(
    `decoupled light surfaces under ${s.theme} (header != rendered)`,
    s.headerBg !== s.renderedBg,
    `header=${s.headerBg} rendered=${s.renderedBg}`,
  )
}
// one switch flips chrome AND content together: dark mode re-tints both.
await chooseViewItem('action-theme-dark-mode')
const darkSnaps = []
for (const preset of ['cerberus', 'rosepine', 'terminus']) {
  await chooseViewItem(`action-theme-preset-${preset}`)
  const s = await splitSnap()
  darkSnaps.push(s)
  check(
    `preset ${preset}: chrome mode stays dark, content still renders`,
    s.theme === preset && s.mode === 'dark' && s.svgCount > 0,
    JSON.stringify({ theme: s.theme, mode: s.mode, svgs: s.svgCount }),
  )
}
check(
  'dark chrome surface is preset-stable and differs from light chrome',
  darkSnaps.every((s) => s.headerBg === darkSnaps[0].headerBg) && darkSnaps[0].headerBg !== lightSnaps[0].headerBg,
  `dark=${darkSnaps[0].headerBg} light=${lightSnaps[0].headerBg}`,
)
for (const s of darkSnaps) {
  check(
    `decoupled dark surfaces under ${s.theme} (header != rendered)`,
    s.headerBg !== s.renderedBg,
    `header=${s.headerBg} rendered=${s.renderedBg}`,
  )
}
// end state matches the pre-split flow (terminus + dark persisted) so the
// pins below keep their context; OS emulation back to the default signal.
await page.emulateMedia({ colorScheme: 'light' })

// Menu contract: selection is single-choice and signalled by the checkmark
// only (a filled row for every checked item read as multi-select).
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const presetStates = await page.evaluate(() =>
  [...document.querySelectorAll('.menu-popover [data-testid^="action-theme-preset-"]')].map((el) => ({
    id: el.getAttribute('data-testid'),
    checked: el.getAttribute('data-checked') === 'true',
    mark: (el.querySelector('.menu-item-check')?.textContent || '').trim(),
    filled: el.className.includes('preset-tonal-primary'),
  })))
await page.keyboard.press('Escape')
await page.waitForTimeout(150)
check(
  'exactly one theme preset is selected',
  presetStates.filter((s) => s.checked).length === 1,
  JSON.stringify(presetStates),
)
check(
  'checked items use the checkmark, not a filled row',
  presetStates.every((s) => !s.filled) &&
    presetStates.filter((s) => s.checked).every((s) => s.mark === '✓') &&
    presetStates.filter((s) => !s.checked).every((s) => s.mark === ''),
  JSON.stringify(presetStates),
)

// File > Debug is gated behind the debug flag (?debug=1, localStorage, or
// the Tauri --debug flag). Without it the section stays hidden.
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const defaultHeadings = await page.locator('.menu-popover .menu-heading').allTextContents()
const defaultDebugItems = await page.locator('[data-testid^="action-debug."]').count()
check(
  'File menu hides Debug without the flag',
  !defaultHeadings.map((s) => s.trim()).includes('Debug') && defaultDebugItems === 0,
  JSON.stringify({ headings: defaultHeadings, items: defaultDebugItems }),
)
await page.keyboard.press('Escape')
await page.waitForTimeout(150)

// Entering with ?debug=1 persists the flag and reveals the section.
const debugUrl = url + (url.includes('?') ? '&' : '?') + 'debug=1'
await page.goto(debugUrl, { waitUntil: 'networkidle' })
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForFunction(
  () => document.querySelectorAll('#rendered svg').length > 0,
  undefined,
  { timeout: 30000 },
)
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const debugHeading = ((await page.locator('.menu-popover .menu-heading').first().textContent()) || '').trim()
check('File menu has a Debug section with the flag', debugHeading === 'Debug', debugHeading)
await page.locator('[data-testid="action-debug.loadReviewFixture"]').click()
await page.waitForFunction(
  () => /CriticMarkup review fixture/.test(document.querySelector('#rendered h1')?.textContent || ''),
  undefined,
  { timeout: 15000 },
)
const reviewFixtureHeading = await page.evaluate(() => document.querySelector('#rendered h1')?.textContent?.trim())
check(
  'Debug > Load review fixture loads the review fixture',
  /CriticMarkup review fixture/.test(reviewFixtureHeading || ''),
  reviewFixtureHeading,
)

// CriticMarkup highlight tone: <mark> must read yellow across every preset
// and both modes. The orange warning token is orange in Cerberus/Rose Pine
// and pink in Terminus, so the highlight is a fixed translucent yellow (with
// a dark-mode companion) while text keeps the paired contrast token.
const oklchToRgb = (L, C, hDeg) => {
  const h = (hDeg * Math.PI) / 180
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ ** 3
  const m = m_ ** 3
  const s = s_ ** 3
  const rl = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const gl = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  const toSrgb = (v) => {
    const x = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
    return Math.max(0, Math.min(255, Math.round(x * 255)))
  }
  return [toSrgb(rl), toSrgb(gl), toSrgb(bl)]
}
const parseColor = (css) => {
  const str = String(css).trim()
  const rgb = str.match(/^rgba?\(([^)]+)\)$/i)
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean)
    return [Number(parts[0]), Number(parts[1]), Number(parts[2]), parts[3] === undefined ? 1 : Number(parts[3])]
  }
  const oklch = str.match(/^oklch\(\s*([^\s]+)\s+([^\s]+)\s+([^\s/]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/i)
  if (oklch) {
    const L = oklch[1].endsWith('%') ? parseFloat(oklch[1]) / 100 : parseFloat(oklch[1])
    const C = oklch[2] === 'none' ? 0 : parseFloat(oklch[2])
    const H = oklch[3] === 'none' ? 0 : parseFloat(oklch[3])
    const A = oklch[4] === undefined
      ? 1
      : (oklch[4].endsWith('%') ? parseFloat(oklch[4]) / 100 : parseFloat(oklch[4]))
    return [...oklchToRgb(L, C, H), A]
  }
  throw new Error(`unsupported computed color: ${css}`)
}
const srgbLum = ([r, g, b]) => {
  const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const compositeOver = (fg, bg) => [0, 1, 2].map((i) => Math.round(fg[i] * fg[3] + bg[i] * (1 - fg[3])))
const hueOf = ([r, g, b]) => {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (d < 24) return null
  let h
  if (max === r) h = 60 * (((g - b) / d) % 6)
  else if (max === g) h = 60 * ((b - r) / d + 2)
  else h = 60 * ((r - g) / d + 4)
  if (h < 0) h += 360
  return h
}
const isYellowBand = (rgb) => {
  const h = hueOf(rgb)
  return h !== null && h >= 45 && h <= 75 && rgb[1] >= 0.72 * rgb[0] && rgb[2] <= 0.75 * rgb[1]
}
const describeMarks = (rows) => rows
  .map((r) => `${r.preset}/${r.mode}: ${r.bg} -> rgb(${r.composite.join(',')}) h=${hueOf(r.composite)?.toFixed(1)}`)
  .join(' | ')
const markRaw = await page.evaluate(() => {
  const root = document.documentElement
  const previous = { preset: root.getAttribute('data-theme'), mode: root.getAttribute('data-mode') }
  const rows = []
  for (const preset of ['cerberus', 'rosepine', 'terminus']) {
    for (const mode of ['light', 'dark']) {
      root.setAttribute('data-theme', preset)
      root.setAttribute('data-mode', mode)
      const mark = document.querySelector('#rendered mark')
      const style = getComputedStyle(mark)
      rows.push({
        preset,
        mode,
        bg: style.backgroundColor,
        color: style.color,
        backdrop: getComputedStyle(document.querySelector('#rendered')).backgroundColor,
      })
    }
  }
  if (previous.preset) root.setAttribute('data-theme', previous.preset)
  else root.removeAttribute('data-theme')
  if (previous.mode) root.setAttribute('data-mode', previous.mode)
  else root.removeAttribute('data-mode')
  return rows
})
const markSnapshots = markRaw.map((row) => {
  const bg = parseColor(row.bg)
  const composite = compositeOver(bg, parseColor(row.backdrop))
  const text = parseColor(row.color).slice(0, 3)
  const l1 = srgbLum(composite)
  const l2 = srgbLum(text)
  return {
    ...row,
    alpha: bg[3],
    composite,
    text,
    contrast: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
  }
})
for (const row of markSnapshots) {
  console.log(`[highlight] preset=${row.preset} mode=${row.mode} mark=${row.bg} alpha=${row.alpha} composite=rgb(${row.composite.join(',')}) contrast=${row.contrast.toFixed(2)}`)
}
const lightMarks = markSnapshots.filter((r) => r.mode === 'light')
const darkMarks = markSnapshots.filter((r) => r.mode === 'dark')
check(
  'CriticMarkup <mark> reads yellow in light mode (all presets)',
  lightMarks.length === 3 && lightMarks.every((r) => isYellowBand(r.composite)),
  describeMarks(lightMarks),
)
check(
  'CriticMarkup <mark> reads yellow in dark mode (all presets)',
  darkMarks.length === 3 && darkMarks.every((r) => isYellowBand(r.composite)),
  describeMarks(darkMarks),
)
check(
  'CriticMarkup <mark> text stays legible on the yellow (contrast >= 4.5)',
  markSnapshots.every((r) => r.contrast >= 4.5),
  markSnapshots.map((r) => `${r.preset}/${r.mode}=${r.contrast.toFixed(2)}`).join(' '),
)

// Rendered-view interactive tooltips + inline code treatment. Native title
// tooltips left stale frames on WebKitGTK (same mechanism as the quickbar),
// so rendered links, critic chips and diagram controls carry data-tip and a
// CSS-only ::after instead. Inline code is a neutral surface chip, not the
// brand/link-tinted treatment Skeleton applies to every <code>.
const renderedTipPath = join(tmpdir(), 'glimpse-e2e-rendered-tooltips.md')
writeFileSync(renderedTipPath, [
  '# Rendered tooltips',
  '',
  'Prose with `inline code` and a [link](https://example.invalid/deep/path) plus {>> chip note <<}.',
  '',
  '```python',
  'def f(x):',
  '    return x + 1',
  '```',
  '',
  '```mermaid',
  'flowchart LR',
  '  A --> B',
  '```',
  '',
  'Tail paragraph.',
].join('\n'))
await page.locator('input[type=file]').setInputFiles(renderedTipPath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForFunction(
  () => document.querySelectorAll('#rendered .diagram-placeholder svg').length > 0,
  undefined,
  { timeout: 20000 },
)
await page.waitForTimeout(600)

const renderedTipPrev = await page.evaluate(() => ({
  preset: document.documentElement.getAttribute('data-theme'),
  mode: document.documentElement.getAttribute('data-mode'),
}))
const inlineCodeModes = []
for (const mode of ['light', 'dark']) {
  inlineCodeModes.push(await page.evaluate((m) => {
    const root = document.documentElement
    root.setAttribute('data-mode', m)
    const code = document.querySelector('#rendered p code')
    const link = document.querySelector('#rendered p a')
    const probe = document.createElement('span')
    probe.style.background = 'var(--color-surface-100-900)'
    document.body.appendChild(probe)
    const surface = getComputedStyle(probe).backgroundColor
    probe.remove()
    const cs = code ? getComputedStyle(code) : null
    return {
      mode: m,
      codeColor: cs?.color || null,
      codeBg: cs?.backgroundColor || null,
      surface,
      font: cs?.fontFamily || null,
      linkColor: link ? getComputedStyle(link).color : null,
    }
  }, mode))
}
await page.evaluate((prev) => {
  const root = document.documentElement
  if (prev.preset) root.setAttribute('data-theme', prev.preset)
  else root.removeAttribute('data-theme')
  if (prev.mode) root.setAttribute('data-mode', prev.mode)
  else root.removeAttribute('data-mode')
}, renderedTipPrev)
for (const row of inlineCodeModes) console.log(`[inline-code] ${JSON.stringify(row)}`)
check(
  'inline code is a neutral surface chip (not link colour) in light and dark',
  inlineCodeModes.length === 2 && inlineCodeModes.every((r) =>
    r.codeColor && r.linkColor && r.codeColor !== r.linkColor &&
    r.codeBg === r.surface && /mono/i.test(r.font || '')),
  inlineCodeModes.map((r) => `${r.mode}: color=${r.codeColor} link=${r.linkColor} bg=${r.codeBg} surface=${r.surface}`).join(' | '),
)

// Fenced blocks are a different surface: the inline-code chip rule must not
// leak into pre > code (background, border, padding), and highlight.js must
// still colour the tokens.
const fencedCode = await page.evaluate(() => {
  const pre = document.querySelector('#rendered pre')
  const code = pre?.querySelector('code')
  if (!pre || !code) return null
  const probe = document.createElement('span')
  probe.style.background = 'var(--color-surface-100-900)'
  document.body.appendChild(probe)
  const surface = getComputedStyle(probe).backgroundColor
  probe.remove()
  const cs = getComputedStyle(code)
  const keyword = code.querySelector('.hljs-keyword')
  return {
    preBg: getComputedStyle(pre).backgroundColor,
    surface,
    codeBg: cs.backgroundColor,
    borderWidth: cs.borderTopWidth,
    paddingInline: cs.paddingInlineStart,
    keywordColor: keyword ? getComputedStyle(keyword).color : null,
    codeColor: cs.color,
  }
})
check(
  'fenced blocks keep their own surface, no inline-chip border/padding, syntax colours intact',
  !!fencedCode && fencedCode.preBg === fencedCode.surface &&
    fencedCode.codeBg === 'rgba(0, 0, 0, 0)' &&
    fencedCode.borderWidth === '0px' && fencedCode.paddingInline === '0px' &&
    !!fencedCode.keywordColor && fencedCode.keywordColor !== fencedCode.codeColor,
  JSON.stringify(fencedCode),
)

// Shared assertion body for an inline data-tip host: the tip appears on
// hover with no transition layer, pointer-events: none, vanishes when the
// pointer leaves, and the host's own box is unchanged (absolute pseudo).
const probeInlineTip = async (label, locator) => {
  if ((await locator.count()) === 0) return { label, missing: true, tip: null }
  const tip = await locator.getAttribute('data-tip')
  const before = await locator.boundingBox()
  await locator.hover()
  await page.waitForTimeout(120)
  const hover = await locator.evaluate((el) => {
    const cs = getComputedStyle(el, '::after')
    return {
      content: cs.content,
      display: cs.display,
      pointerEvents: cs.pointerEvents,
      position: cs.position,
      transitionProperty: cs.transitionProperty,
      transitionDuration: cs.transitionDuration,
    }
  })
  const after = await locator.boundingBox()
  await page.mouse.move(2, 2)
  await page.waitForTimeout(120)
  const away = await locator.evaluate((el) => getComputedStyle(el, '::after').content)
  const noTransition = hover.transitionProperty === 'none' || hover.transitionDuration === '0s'
  const sameBox = !!before && !!after &&
    Math.abs(before.x - after.x) < 0.5 && Math.abs(before.y - after.y) < 0.5 &&
    Math.abs(before.width - after.width) < 0.5 && Math.abs(before.height - after.height) < 0.5
  return { label, tip, hover, away, noTransition, sameBox }
}

const linkTip = await probeInlineTip('link', page.locator('#rendered p a[data-tip]').first())
const chipTip = await probeInlineTip('chip', page.locator('#rendered .critic.comment[data-tip]').first())

// Diagram controls live inside the rendered view too: same data-tip source,
// and the hover of the placeholder reveals the controls first.
await page.locator('#rendered .diagram-placeholder').first().hover()
const diagramBtn = page.locator('#rendered .diagram-controls [data-diagram-action="fullscreen"]').first()
const diagramTip = await probeInlineTip('diagram', diagramBtn)

const renderedTips = [linkTip, chipTip, diagramTip]
for (const t of renderedTips) console.log(`[rendered-tip] ${JSON.stringify(t)}`)
check(
  'rendered link/chip/diagram tooltips: CSS tip on hover, gone on mouse-away, no transition, pointer-events none',
  renderedTips.every((t) =>
    !t.missing && !!t.tip && t.hover.content.includes(t.tip) && t.hover.display !== 'none' &&
    t.hover.pointerEvents === 'none' && t.hover.position === 'absolute' &&
    t.noTransition && t.away === 'none'),
  JSON.stringify(renderedTips.map((t) => ({ label: t.label, missing: !!t.missing, tip: t.tip, content: t.hover?.content, away: t.away, sameBox: t.sameBox }))),
)
check(
  'rendered tooltips do not disturb layout (host box unchanged on hover)',
  renderedTips.every((t) => !t.missing && t.sameBox),
  JSON.stringify(renderedTips.map((t) => ({ label: t.label, missing: !!t.missing, sameBox: t.sameBox }))),
)
const renderedNativeTitles = await page.locator('#rendered [title]').count()
const renderedSvgTitles = await page.locator('#rendered svg [title]').count()
check(
  'rendered view has zero native title attributes (links, chips, diagram controls)',
  renderedNativeTitles === 0 && renderedSvgTitles === 0,
  `titleAttrs=${renderedNativeTitles} svgTitleAttrs=${renderedSvgTitles}`,
)

await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('[data-testid="action-debug.loadFixture"]').click()
await page.waitForFunction(
  () => document.querySelector('#rendered h1')?.textContent?.includes('Glimpse fixture'),
  undefined,
  { timeout: 15000 },
)
await page.waitForFunction(
  () => document.querySelectorAll('#rendered svg').length > 0,
  undefined,
  { timeout: 20000 },
)
const debugFixture = await page.evaluate(() => ({
  heading: document.querySelector('#rendered h1')?.textContent?.trim(),
  svgs: document.querySelectorAll('#rendered svg').length,
}))
check(
  'Debug > Load fixture renders the bundled fixture',
  /Glimpse fixture/.test(debugFixture.heading || '') && debugFixture.svgs > 0,
  JSON.stringify(debugFixture),
)

// The bundled fixture opens with YAML frontmatter (`--- title: Fixture ---`).
// Rendering shows it as a small verbatim section at the top — never as a
// markdown heading or thematic break — while the source keeps the metadata so
// saves never destroy it.
const fixtureFrontmatter = await page.evaluate(() => {
  const root = document.querySelector('#rendered')
  const first = root?.firstElementChild
  const pre = first?.querySelector?.('pre')
  const headingLeak = [...(root?.querySelectorAll('h1,h2,h3,h4,h5,h6') || [])].some((h) =>
    /title:\s*Fixture/.test(h.textContent || ''),
  )
  return {
    firstTag: first?.tagName || null,
    firstClass: first?.className || '',
    verbatim: (pre?.textContent || '').trim(),
    headingLeak,
    heading: (root?.querySelector('h1')?.textContent || '').trim(),
    sourceKeepsFrontmatter: /^---\r?\n/.test((window.getSourceText && window.getSourceText()) || ''),
  }
})
check(
  'Debug > Load fixture renders YAML frontmatter as a verbatim section',
  fixtureFrontmatter.firstTag === 'DIV' &&
    /\bfrontmatter\b/.test(fixtureFrontmatter.firstClass) &&
    /title:\s*Fixture/.test(fixtureFrontmatter.verbatim) &&
    !fixtureFrontmatter.headingLeak &&
    /Glimpse fixture/.test(fixtureFrontmatter.heading) &&
    fixtureFrontmatter.sourceKeepsFrontmatter,
  JSON.stringify(fixtureFrontmatter),
)

// Promark-style fence info (```mermaid('label', 'title')) selects the diagram
// renderer: the args are ignored and the body renders an SVG.
await page
  .waitForFunction(
    () =>
      [...document.querySelectorAll('#rendered .diagram-placeholder[data-diagram="mermaid"] svg')].some(
        (svg) => /Promark/.test(svg.textContent || ''),
      ),
    undefined,
    { timeout: 20000 },
  )
  .catch(() => {})
const promarkDiagram = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered .diagram-placeholder[data-diagram="mermaid"] svg')].some(
    (svg) => /Promark/.test(svg.textContent || ''),
  ),
)
check('promark-style mermaid fence args render an SVG', promarkDiagram)

// One disabled diagram type must not abort the whole render pass: its
// placeholder shows the verbatim source while every other type still renders.
const diagramTypeState = () =>
  page.evaluate(() => {
    const state = {}
    for (const ph of document.querySelectorAll('#rendered .diagram-placeholder')) {
      const type = ph.dataset.diagram || '?'
      state[type] ||= { total: 0, svg: 0, disabled: 0 }
      state[type].total++
      if (ph.querySelector('svg')) state[type].svg++
      if (/disabled in settings/.test(ph.textContent || '')) state[type].disabled++
    }
    return state
  })

// Every enabled placeholder must have produced an SVG with real layout size.
const layoutSnap = await page.evaluate(() => {
  const phs = [...document.querySelectorAll('#rendered .diagram-placeholder')]
  const svgs = phs.flatMap((p) => [...p.querySelectorAll('svg')])
  const bad = svgs.filter((svg) => {
    const rect = svg.getBoundingClientRect()
    return rect.width < 1 || rect.height < 1
  })
  const unrendered = phs.filter(
    (p) =>
      p.dataset.diagram !== 'ditaa' &&
      !p.querySelector('svg') &&
      !p.querySelector('.diagram-error') &&
      !/disabled in settings/.test(p.textContent || ''),
  )
  return { placeholders: phs.length, svgs: svgs.length, badSize: bad.length, unrendered: unrendered.length }
})
check(
  'every enabled diagram placeholder rendered with nonzero size',
  layoutSnap.svgs > 0 && layoutSnap.badSize === 0 && layoutSnap.unrendered === 0,
  JSON.stringify(layoutSnap),
)

// The reported flow: disable Mermaid, then enable it again.
await chooseViewItem('action-view.diagram.mermaid')
await page.waitForTimeout(1500)
const mermaidDisabledSnap = await diagramTypeState()
const othersWhileMermaidOff = ['plantuml', 'dot', 'wavedrom', 'nomnoml'].every(
  (type) => !mermaidDisabledSnap[type] || mermaidDisabledSnap[type].svg === mermaidDisabledSnap[type].total,
)
check(
  'disabling Mermaid does not stop the other diagrams',
  mermaidDisabledSnap.mermaid?.total > 0 &&
    mermaidDisabledSnap.mermaid.svg === 0 &&
    mermaidDisabledSnap.mermaid.disabled === mermaidDisabledSnap.mermaid.total &&
    othersWhileMermaidOff,
  JSON.stringify(mermaidDisabledSnap),
)

// The disabled/ditaa note is a subtle neutral surface, not an amber alert.
const bannerTone = await page.evaluate(() => {
  const banner = document.querySelector('#rendered .ditaa-banner')
  if (!banner) return null
  const style = getComputedStyle(banner)
  return { background: style.backgroundColor, color: style.color, opacity: style.opacity }
})
check(
  'disabled diagram banner is a toned-down note (no amber alert styling)',
  !!bannerTone &&
    bannerTone.background !== 'rgb(255, 243, 205)' &&
    Number(bannerTone.opacity) < 1,
  JSON.stringify(bannerTone),
)
await chooseViewItem('action-view.diagram.mermaid')
await page.waitForTimeout(1800)
const mermaidEnabledSnap = await diagramTypeState()
check(
  're-enabling Mermaid renders it again',
  mermaidEnabledSnap.mermaid?.total > 0 &&
    mermaidEnabledSnap.mermaid.svg === mermaidEnabledSnap.mermaid.total &&
    mermaidEnabledSnap.mermaid.disabled === 0,
  JSON.stringify(mermaidEnabledSnap),
)

// A persisted disabled type is applied before the first render: its source
// shows, every other type still renders on startup.
await page.evaluate(() => {
  const raw = localStorage.getItem('settings')
  const settings = raw ? JSON.parse(raw) : {}
  settings.diagramTypes = { ...(settings.diagramTypes || {}), mermaid: false }
  localStorage.setItem('settings', JSON.stringify(settings))
})
await page.goto(debugUrl, { waitUntil: 'networkidle' })
await page.waitForSelector('#rendered', { timeout: 15000 })
await page
  .waitForFunction(
    () => {
      const phs = [...document.querySelectorAll('#rendered .diagram-placeholder')]
      const mermaid = phs.filter((p) => p.dataset.diagram === 'mermaid')
      const plantuml = phs.filter((p) => p.dataset.diagram === 'plantuml')
      return (
        mermaid.length > 0 &&
        mermaid.every((p) => /disabled in settings/.test(p.textContent || '')) &&
        plantuml.length > 0 &&
        plantuml.every((p) => p.querySelector('svg'))
      )
    },
    undefined,
    { timeout: 30000 },
  )
  .catch(() => {})
const persistedSnap = await diagramTypeState()
check(
  'persisted disabled Mermaid shows source while the others render',
  persistedSnap.mermaid?.svg === 0 &&
    persistedSnap.mermaid.disabled === persistedSnap.mermaid.total &&
    persistedSnap.plantuml?.svg === persistedSnap.plantuml.total &&
    persistedSnap.dot?.svg === persistedSnap.dot.total,
  JSON.stringify(persistedSnap),
)

await chooseViewItem('action-view.diagram.mermaid')
await page.waitForTimeout(1800)
await chooseViewItem('action-view.diagram.plantuml')
await page.waitForTimeout(1500)
const disabledSnap = await diagramTypeState()
check(
  'disabling PlantUML does not stop the other diagrams',
  disabledSnap.plantuml?.total > 0 &&
    disabledSnap.plantuml.svg === 0 &&
    disabledSnap.plantuml.disabled === disabledSnap.plantuml.total &&
    ['mermaid', 'dot', 'wavedrom', 'nomnoml'].every(
      (type) => !disabledSnap[type] || disabledSnap[type].svg === disabledSnap[type].total,
    ),
  JSON.stringify(disabledSnap),
)
await chooseViewItem('action-view.diagram.plantuml')
await page.waitForTimeout(1500)
const reenabledSnap = await diagramTypeState()
check(
  're-enabling PlantUML renders it again',
  reenabledSnap.plantuml?.total > 0 && reenabledSnap.plantuml.svg === reenabledSnap.plantuml.total,
  JSON.stringify(reenabledSnap),
)

// Explicit pandoc-style heading ids are verbatim (case-sensitive). A link to
// `#REQID-ABC` must resolve and scroll to `## Target {#REQID-ABC}`. Routing
// the explicit id through the GitHub slugger lowercased it, so the link
// dead-ended with "Heading not found". Self-contained doc load at the end so
// the earlier fixture-dependent checks keep their fixture.
{
  const anchorDir = mkdtempSync(_join(_tmpdir(), 'glimpse-anchor-'))
  const anchorPath = _join(anchorDir, 'anchor-case.md')
  const anchorPre = 'top filler line\n\n'.repeat(45)
  const anchorPost = 'bottom filler line\n\n'.repeat(45)
  _ws(anchorPath, '# Anchor case\n\n' + anchorPre + '## Target {#REQID-ABC}\n\n[jump](#REQID-ABC)\n\n' + anchorPost)
  await page.locator('input[type=file]').setInputFiles(anchorPath)
  await page.waitForSelector('#rendered h2', { timeout: 15000 })
  await page.waitForTimeout(500)
  const anchorResolved = await page.evaluate(() => {
    const el = document.getElementById('REQID-ABC')
    return { present: !!el, tag: el ? el.tagName : null }
  })
  await page.locator('#rendered a[href="#REQID-ABC"]').click()
  const flashSnap = await page.evaluate(() => {
    const el = document.getElementById('REQID-ABC')
    if (!el) return null
    const style = getComputedStyle(el)
    return {
      hasClass: el.classList.contains('heading-flash'),
      bg: style.backgroundColor,
      transitionProperty: style.transitionProperty,
      transitionDuration: style.transitionDuration,
    }
  })
  await page.waitForTimeout(1300) // smooth scroll settles; flash timeout (1200ms) fires
  const flashCleared = await page.evaluate(() => !document.getElementById('REQID-ABC')?.classList.contains('heading-flash'))
  const flashRgb = flashSnap ? parseColor(flashSnap.bg) : null
  const flashHue = flashRgb ? hueOf(flashRgb) : null
  const flashNoTransition = !!flashSnap &&
    (flashSnap.transitionProperty === 'none' ||
      flashSnap.transitionDuration.split(',').every((part) => parseFloat(part) === 0))
  check(
    'anchor flash is a flat orange with no transition blend',
    !!flashSnap && flashSnap.hasClass && flashHue !== null &&
      flashHue >= 15 && flashHue <= 45 &&
      flashRgb[0] > 200 && flashRgb[2] <= 0.35 * flashRgb[1] &&
      flashNoTransition,
    JSON.stringify({ ...flashSnap, rgb: flashRgb, hue: flashHue, noTransition: flashNoTransition }),
  )
  check('anchor flash still clears after the timeout', flashCleared)
  const anchorClick = await page.evaluate(() => {
    const sc = document.querySelector('.preview-scroll')
    const target = document.getElementById('REQID-ABC')
    if (!sc || !target) return { scrolled: false, nearTop: false, reason: 'missing sc/target' }
    const scRect = sc.getBoundingClientRect()
    const tRect = target.getBoundingClientRect()
    return {
      scrolled: sc.scrollTop > 0,
      nearTop: tRect.top >= scRect.top - 8 && tRect.top <= scRect.top + scRect.height * 0.5,
    }
  })
  const anchorStatus = await statusText()
  check(
    'explicit heading id keeps case; anchor link resolves and scrolls',
    anchorResolved.present && anchorResolved.tag === 'H2' &&
      anchorClick.scrolled && anchorClick.nearTop &&
      !/Heading not found/.test(anchorStatus),
    JSON.stringify({ anchorResolved, anchorClick, status: anchorStatus }),
  )
}

// Explicit `{#id}` ids and auto-slugified ids share one dedupe namespace.
// `# Foo {#bar}` followed by `# Bar` must not mint two `id="bar"` elements:
// the later heading gains `-1` so a `#bar-1` link resolves to it instead of
// `getElementById` resolving to the first. Self-contained doc load so the
// earlier fixture-dependent checks keep their fixture.
{
  const dedupeDir = mkdtempSync(_join(_tmpdir(), 'glimpse-heading-dedupe-'))
  const dedupePath = _join(dedupeDir, 'heading-dedupe.md')
  const dedupePre = 'top filler line\n\n'.repeat(45)
  const dedupeMid = 'middle filler line\n\n'.repeat(45)
  const dedupePost = 'bottom filler line\n\n'.repeat(45)
  _ws(
    dedupePath,
    '# Heading dedupe\n\n' + dedupePre +
      '# Foo {#bar}\n\n' + dedupeMid +
      '# Bar\n\n[jump](#bar-1)\n\n' + dedupePost,
  )
  await page.locator('input[type=file]').setInputFiles(dedupePath)
  await page.waitForFunction(
    () => (document.querySelector('#rendered h1')?.textContent || '').includes('Heading dedupe'),
    { timeout: 15000 },
  )
  await page.waitForTimeout(500)
  const dedupeIds = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#rendered h1'), (h) => ({
      text: h.textContent.trim(),
      id: h.id,
    })),
  )
  const barCount = await page.evaluate(
    () => document.querySelectorAll('#rendered [id="bar"]').length,
  )
  check(
    'heading dedupe: explicit {#bar} then # Bar mint unique ids in order',
    barCount === 1 &&
      dedupeIds.filter((h) => h.id === 'bar').length === 1 &&
      dedupeIds.filter((h) => h.id === 'bar').map((h) => h.text).join() === 'Foo' &&
      dedupeIds.filter((h) => h.id === 'bar-1').map((h) => h.text).join() === 'Bar',
    JSON.stringify({ barCount, dedupeIds }),
  )
  await page.locator('#rendered a[href="#bar-1"]').click()
  const dedupeFlash = await page.evaluate(
    () => !!document.getElementById('bar-1')?.classList.contains('heading-flash'),
  )
  await page.waitForTimeout(1300)
  const dedupeScroll = await page.evaluate(() => {
    const sc = document.querySelector('.preview-scroll')
    const target = document.getElementById('bar-1')
    if (!sc || !target) return { present: !!target, nearTop: false }
    const scRect = sc.getBoundingClientRect()
    const tRect = target.getBoundingClientRect()
    return {
      present: true,
      text: target.textContent.trim(),
      nearTop: tRect.top >= scRect.top - 8 && tRect.top <= scRect.top + scRect.height * 0.5,
    }
  })
  const dedupeStatus = await statusText()
  check(
    'heading dedupe: link to the deduped id scrolls to the second heading',
    dedupeFlash && dedupeScroll.present && dedupeScroll.text === 'Bar' && dedupeScroll.nearTop &&
      !/Heading not found/.test(dedupeStatus),
    JSON.stringify({ dedupeFlash, dedupeScroll, status: dedupeStatus }),
  )
}

// Nav history across a fixture reload and a file open: the Reload action
// (fixture in browser mode) resets the stack, opening a document appends, and
// Back/Forward walk it. Pins the shared document-adoption path.
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('.menu-popover [data-testid="action-file.reload"]').click()
await page.waitForTimeout(900)
const navState = () =>
  page.evaluate(() => ({
    path: (document.querySelector('.toolbar-mid .path')?.textContent || '').trim(),
    h1: (document.querySelector('#rendered h1')?.textContent || '').trim(),
    backDisabled: document.querySelector('[data-testid="action-nav.back"]')?.disabled ?? null,
    forwardDisabled: document.querySelector('[data-testid="action-nav.forward"]')?.disabled ?? null,
  }))
const navFixture = await navState()
const navDocPath = fileURLToPath(new URL('../web/public/inc-2.md', import.meta.url))
await page.locator('input[type=file]').setInputFiles(navDocPath)
await page.waitForTimeout(900)
const navDoc = await navState()
await page.locator('[data-testid="action-nav.back"]').click({ timeout: 3000 }).catch(() => {})
await page.waitForTimeout(900)
const navBack = await navState()
await page.locator('[data-testid="action-nav.forward"]').click({ timeout: 3000 }).catch(() => {})
await page.waitForTimeout(900)
const navForward = await navState()
check(
  'nav history: reload resets to fixture, open appends, back/forward walk it',
  navFixture.path === 'fixture.md' && navFixture.h1 === 'Glimpse fixture' && navFixture.backDisabled === true &&
    navDoc.path === 'inc-2.md' && navDoc.h1 === 'Included 2' && navDoc.backDisabled === false &&
    navBack.path === 'fixture.md' && navBack.h1 === 'Glimpse fixture' && navBack.forwardDisabled === false &&
    navForward.path === 'inc-2.md' && navForward.h1 === 'Included 2' && navForward.backDisabled === false,
  JSON.stringify({ navFixture, navDoc, navBack, navForward }),
)

const pageErrs = pageErrors.length
check('zero page errors', pageErrs === 0, pageErrors.slice(0, 3).join(' | '))
check('benign RO notice at most once (no real churn)', benignRoNotices <= 1, `notices=${benignRoNotices}`)
check('zero external requests', external.length === 0, external.slice(0, 3).join(' | '))

await browser.close()
const failed = results.filter((r) => !r.ok).length
console.log(failed === 0 ? '\nALL GREEN' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
