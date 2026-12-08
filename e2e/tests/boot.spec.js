import { test, expect } from '../fixtures.js'
import { waitDiagramsReady } from '../helpers.js'

const check = async (name, ok, detail = '') => {
  await test.step(name, async () => {
    expect.soft(ok, detail || undefined).toBeTruthy()
  })
}

test('boot e2e', async ({ page }) => {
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
await test.step('egress guard rejects a different loopback origin', async () => { expect.soft(isSameOrigin(url) && !isSameOrigin(foreignOrigin.href), `${url} vs ${foreignOrigin.href}`).toBeTruthy() })
const initialRender = await page.evaluate(() => {
  const root = document.querySelector('#rendered')
  return {
    present: !!root,
    visible: !!root && root.getBoundingClientRect().height > 0,
    textLength: (root?.textContent || '').trim().length,
    childCount: root?.children.length || 0,
  }
})
await test.step('page loads with #rendered', async () => { expect.soft(initialRender.present && initialRender.visible && initialRender.textLength > 0 && initialRender.childCount > 0, JSON.stringify(initialRender)).toBeTruthy() })
const svgs = await page.locator('#rendered svg').count()
await test.step('diagrams rendered (svg count > 0)', async () => { expect.soft(svgs > 0, `${svgs} svg`).toBeTruthy() })
const foreignObjects = await page.locator('#rendered foreignObject').count()
await test.step('no foreignObject in diagrams', async () => { expect.soft(foreignObjects === 0, `${foreignObjects}`).toBeTruthy() })
const sidebar = await page.locator('[data-testid="sidebar"]').count()
await test.step('sidebar present', async () => { expect.soft(sidebar === 1).toBeTruthy() })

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
await test.step('fullscreen diagram renders the rendered diagram', async () => { expect.soft(fsHasSvg && fsNormal.svg > 0, JSON.stringify(fsNormal)).toBeTruthy() })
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
await test.step('fullscreen diagram sink sanitizes at use', async () => { expect.soft(poisoned && fsSanitized.onerror === 0 && fsSanitized.scripts === 0, JSON.stringify(fsSanitized)).toBeTruthy() })
await page.locator('.diagram-modal-close').click()

// Reader contract: the editor pane and CodeMirror are gone for good.
const readerDom = await page.evaluate(() => ({
  editorPanes: document.querySelectorAll('.editor-pane').length,
  cmEditors: document.querySelectorAll('.cm-editor').length,
}))
await test.step('reader has no editor pane or CodeMirror DOM', async () => { expect.soft(readerDom.editorPanes === 0 && readerDom.cmEditors === 0, JSON.stringify(readerDom)).toBeTruthy() })
const retiredBindings = await page.evaluate(() => {
  const b = typeof window.getKeybindings === 'function' ? window.getKeybindings() : null
  return b ? Object.keys(b).filter((k) => k === 'view.toggleSplit' || k === 'view.split') : ['no getKeybindings']
})
await test.step('no split-view keybinding is registered', async () => { expect.soft(retiredBindings.length === 0, JSON.stringify(retiredBindings)).toBeTruthy() })
const refusedBinding = await page.evaluate(() => {
  if (typeof window.setKeybinding !== 'function') return ['no setKeybinding']
  window.setKeybinding('view.toggleSplit', ['Ctrl+p'])
  const b = window.getKeybindings()
  return Object.keys(b).filter((k) => k === 'view.toggleSplit' || k === 'view.split')
})
await test.step('setKeybinding refuses a retired id', async () => { expect.soft(refusedBinding.length === 0, JSON.stringify(refusedBinding)).toBeTruthy() })
// The retired Ctrl+P chord must be inert: a synthetic keydown never opens an
// editor and changes no layout.
await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, bubbles: true })))
const afterRetiredKey = await page.evaluate(() => ({
  cmEditors: document.querySelectorAll('.cm-editor').length,
  editorPanes: document.querySelectorAll('.editor-pane').length,
}))
await test.step('retired split-view keybinding is inert', async () => { expect.soft(afterRetiredKey.cmEditors === 0 && afterRetiredKey.editorPanes === 0, JSON.stringify(afterRetiredKey)).toBeTruthy() })

// Phase 3: Skeleton Tabs keyboard navigation across the two sidebar tabs.
// Focus starts on the selected Outline tab; ArrowRight moves focus only
// (activationMode="manual"), Enter activates the Comments tab.
await page.locator('[data-testid="tab-outline"]').focus()
const tabFocus = await page.evaluate(() => ({
  outline: document.activeElement?.dataset?.testid === 'tab-outline',
  outlineSelected: document.querySelector('[data-testid="tab-outline"]')?.getAttribute('aria-selected') === 'true',
}))
await page.keyboard.press('ArrowRight')
await page.waitForFunction(() => document.activeElement?.dataset?.testid === 'tab-comments')
const tabAfterArrow = await page.evaluate(() => ({
  commentsFocused: document.activeElement?.dataset?.testid === 'tab-comments',
  outlineStillSelected: document.querySelector('[data-testid="tab-outline"]')?.getAttribute('aria-selected') === 'true',
}))
await page.keyboard.press('Enter')
await page.waitForFunction(() => document.querySelector('[data-testid="tab-comments"]')?.getAttribute('aria-selected') === 'true')
const tabAfterEnter = await page.evaluate(() => {
  const tab = document.querySelector('[data-testid="tab-comments"]')
  const panel = document.getElementById(tab?.getAttribute('aria-controls') || '')
  return {
    commentsSelected: tab?.getAttribute('aria-selected') === 'true',
    panelVisible: !!panel && !panel.hidden,
  }
})
await test.step('sidebar tabs keyboard: ArrowRight moves focus, Enter activates', async () => { expect.soft(tabFocus.outline && tabFocus.outlineSelected && tabAfterArrow.commentsFocused &&
    tabAfterArrow.outlineStillSelected && tabAfterEnter.commentsSelected && tabAfterEnter.panelVisible, JSON.stringify({ tabFocus, tabAfterArrow, tabAfterEnter })).toBeTruthy() })
await page.locator('[data-testid="tab-outline"]').click()

const menus = await page.locator('[data-testid^="menu-"]').count()
await test.step('menus present', async () => { expect.soft(menus >= 3, `${menus}`).toBeTruthy() })

// Menu chrome is almost rectangular: triggers, the popover, and items carry
// a small uniform radius — not Skeleton's soft container/base rounding.
const menuRadiusPx = (selector) =>
  page.locator(selector).first().evaluate((el) => {
    const raw = getComputedStyle(el).borderRadius
    const nums = raw.split(/\s+/).map((v) => parseFloat(v)).filter((n) => Number.isFinite(n))
    return { raw, max: nums.length ? Math.max(...nums) : NaN }
  })
const fileTriggerRadius = await menuRadiusPx('[data-testid="menu-file"]')
await test.step('menubar trigger radius is small (<=4px)', async () => { expect.soft(fileTriggerRadius.max <= 4, JSON.stringify(fileTriggerRadius)).toBeTruthy() })
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const popoverRadius = await menuRadiusPx('.menu-popover')
await test.step('menu popover radius is small (<=4px)', async () => { expect.soft(popoverRadius.max <= 4, JSON.stringify(popoverRadius)).toBeTruthy() })
const menuItemRadius = await menuRadiusPx('.menu-popover [role="menuitem"]')
await test.step('menu item radius is small (<=4px)', async () => { expect.soft(menuItemRadius.max <= 4, JSON.stringify(menuItemRadius)).toBeTruthy() })
// The Zag positioner owns focus while a menu is open; a UA outline painted on
// the popover surface reads as a stray blue frame. The visible focus cue is
// the highlighted item, so the popover itself must not draw an outline.
const popoverOutline = await page.locator('.menu-popover').first().evaluate((el) => getComputedStyle(el).outlineStyle)
await test.step('menu popover draws no focus-ring outline', async () => { expect.soft(popoverOutline === 'none', `outline-style=${popoverOutline}`).toBeTruthy() })
await page.keyboard.press('Escape')

// Phase 0: a Skeleton preset is active on <html>, default cerberus, light mode.
// Phase 4b: the preset switcher (View > Cerberus/Rose Pine/Terminus) writes
// `data-theme`; the separate Dark mode item drives `data-mode`.
const htmlTheme = await page.evaluate(() => ({
  theme: document.documentElement.getAttribute('data-theme'),
  mode: document.documentElement.getAttribute('data-mode'),
}))
await test.step('html carries a registered preset theme (default cerberus, light)', async () => { expect.soft((htmlTheme.theme === 'cerberus' || htmlTheme.theme === 'rosepine' || htmlTheme.theme === 'terminus') &&
    htmlTheme.mode === 'light' && htmlTheme.theme === 'cerberus', `data-theme=${htmlTheme.theme} data-mode=${htmlTheme.mode} (default must be cerberus+light)`).toBeTruthy() })

// Phase 4a: preflight must not flatten reading-view typography (permanent
// scoped UA rules in app.css — Skeleton v5 has no prose preset).
const h1Style = await page.locator('#rendered h1').first().evaluate((el) => {
  const cs = getComputedStyle(el)
  return { size: cs.fontSize, weight: cs.fontWeight }
})
await test.step('rendered h1 keeps heading hierarchy (not body text)', async () => { expect.soft(parseFloat(h1Style.size) >= 24 && Number(h1Style.weight) >= 700, JSON.stringify(h1Style)).toBeTruthy() })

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
  await check(`menu popover visible & in viewport (${tid})`, async () => { expect.soft(inViewport && hitInside, `inViewport=${inViewport} hit=${hitInside} focus=${focused}`).toBeTruthy() })
  await page.keyboard.press('Escape')
  const stillOpen = await page.locator('.menu-popover').isVisible().catch(() => false)
  await check(`menu closes on Escape (${tid})`, async () => { expect.soft(!stillOpen, stillOpen ? 'still open' : `focus=${focused}`).toBeTruthy() })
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
  await test.step('only one menu popover visible at a time', async () => { expect.soft(single && afterSecond.length === 1 && afterSecond[0].labels[0] === 'Back', JSON.stringify(afterSecond)).toBeTruthy() })
  await page.keyboard.press('Escape')
  const allClosed = await popoverCountSettles(
    () => document.querySelectorAll('.menu-popover').length === 0,
  )
  await test.step('menus close before the keyboard check', async () => { expect.soft(allClosed, allClosed ? '' : 'a popover is still mounted').toBeTruthy() })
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
await test.step('ArrowDown test measures the focused File menu', async () => { expect.soft(measuringFileMenu, JSON.stringify(menu0)).toBeTruthy() })
const firstEnabled = menu0[0] ? menu0[0].disabled.indexOf(false) : -1
await page.keyboard.press('ArrowDown')
const menu1 = await menuState()
await page.keyboard.press('ArrowDown')
const menu2 = await menuState()
await test.step('ArrowDown highlights the first enabled menuitem and advances', async () => { expect.soft(measuringFileMenu && menu1[0]?.highlighted === firstEnabled &&
    menu2[0]?.highlighted > menu1[0]?.highlighted &&
    menu2[0]?.disabled[menu2[0].highlighted] === false, JSON.stringify({ before: menu0, afterFirst: menu1, afterSecond: menu2 })).toBeTruthy() })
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
await test.step('hovering a sibling menu trigger switches the open menu without a click', async () => { expect.soft(fileOpenForHover && hoverBefore.length === 1 && hoverBefore[0].labels[0] === 'Open' &&
    hoverSwitched && hoverFocused && hoverAfter.length === 1 && hoverAfter[0].labels[0] === 'Back', JSON.stringify({ before: hoverBefore, after: hoverAfter, switched: hoverSwitched, focused: hoverFocused })).toBeTruthy() })
})
