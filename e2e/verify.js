// Canonical Glimpse e2e verification (the recurring checklist workers kept
// re-writing as one-off debug scripts). Run: npm test (from e2e/).
// Usage: node verify.js [url]  (default http://127.0.0.1:4173)
//
// Checks: page loads, diagrams render, sidebar/toolbar sane, zero page
// errors, zero cross-origin network requests. Exit code 0 = pass.
import { chromium } from 'playwright'

const url = process.argv[2] || 'http://127.0.0.1:4173/'
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage()
const pageErrors = []
const external = []
page.on('pageerror', (e) => pageErrors.push(String(e)))
page.on('request', (r) => {
  if (!r.url().startsWith(url) && !r.url().startsWith('http://127.0.0.1')) external.push(r.url())
})
await page.goto(url, { waitUntil: 'networkidle' })
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(2500)

check('page loads with #rendered', true)
const svgs = await page.locator('#rendered svg').count()
check('diagrams rendered (svg count > 0)', svgs > 0, `${svgs} svg`)
const foreignObjects = await page.locator('#rendered foreignObject').count()
check('no foreignObject in diagrams', foreignObjects === 0, `${foreignObjects}`)
const sidebar = await page.locator('[data-testid="sidebar"]').count()
check('sidebar present', sidebar === 1)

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

// Phase 0: a Skeleton preset is active on <html>, default cerberus. The legacy
// 5-theme picker still works, but it now writes its id to `data-app-theme`.
const htmlTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
check(
  'html carries a registered preset theme (default cerberus)',
  htmlTheme === 'cerberus' || htmlTheme === 'rosepine' || htmlTheme === 'terminus',
  `data-theme=${htmlTheme} (default must be cerberus)`,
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
const menuTriggers = await page.locator('[data-testid^="menu-"]').all()
for (const trig of menuTriggers) {
  const tid = await trig.getAttribute('data-testid')
  await trig.click()
  await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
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
  check(`menu popover visible & in viewport (${tid})`, inViewport && hitInside, `inViewport=${inViewport} hit=${hitInside}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  const stillOpen = await page.locator('.menu-popover').isVisible().catch(() => false)
  check(`menu closes on Escape (${tid})`, !stillOpen, stillOpen ? 'still open' : '')
}

// Only one popover visible at a time: opening a second closes the first.
const allTrigs = await page.locator('[data-testid^="menu-"]').all()
if (allTrigs.length >= 2) {
  await allTrigs[0].click()
  await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
  await allTrigs[1].click()
  await page.waitForTimeout(200)
  const visibleCount = await page.locator('.menu-popover').count()
  check('only one menu popover visible at a time', visibleCount <= 1, `${visibleCount} visible`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
}

// Phase 1: Skeleton/Zag keyboard navigation. Zag keeps DOM focus on the menu
// content and expresses the focused item via data-highlighted (plus
// aria-activedescendant); ArrowDown must advance that item.
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const highlightedIndex = () =>
  page.evaluate(() => {
    const items = [...document.querySelectorAll('.menu-popover [role="menuitem"]')]
    return items.findIndex((el) => el.hasAttribute('data-highlighted'))
  })
await page.keyboard.press('ArrowDown')
const highlightedFirst = await highlightedIndex()
await page.keyboard.press('ArrowDown')
const highlightedNext = await highlightedIndex()
check('ArrowDown moves focus to the next menuitem', highlightedFirst === 0 && highlightedNext > highlightedFirst, `first=${highlightedFirst} next=${highlightedNext}`)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// View menu composition + ordering.
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const viewPop = page.locator('.menu-popover').first()
const viewLabels = await viewPop.evaluate((el) => [...el.querySelectorAll('.menu-item-label')].map((n) => n.textContent.trim()))
const iSplit = viewLabels.findIndex((l) => l.startsWith('Split view'))
const iEmbed = viewLabels.findIndex((l) => l.startsWith('Embed linked markdown'))
const iMermaid = viewLabels.findIndex((l) => l === 'Mermaid')
check('View menu order: Split view < Embed linked markdown < Mermaid', iSplit >= 0 && iEmbed >= 0 && iMermaid >= 0 && iSplit < iEmbed && iEmbed < iMermaid, viewLabels.join(', '))
check('View menu has no global "Diagrams: on/off" item', !viewLabels.some((l) => /^Diagrams: (on|off)$/.test(l)), viewLabels.join(', '))
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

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
await settingsCheckbox.click()
check('settings modal checkbox clickable', true, '')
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
check('zoom-in button in quickbar', await page.locator('[data-testid="quickbar"] button[title="Zoom in"]').count() === 1, '')
check('sidebar toggle in quickbar', await page.locator('[data-testid="quickbar"] [data-testid="sidebar-toggle"]').count() === 1, '')

const iconBtns = await page.locator('.icon-btn').count()
check('icon buttons present', iconBtns >= 4, `${iconBtns}`)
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
await page.locator('button[title="Zoom in"]').click()
await page.waitForTimeout(250)
await page.locator('button[title="Zoom in"]').click()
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

// Review UI workflow: unified action routing.
const { writeFileSync: _ws, mkdtempSync, rmSync } = await import('node:fs')
const { tmpdir: _tmpdir } = await import('node:os')
const { join: _join } = await import('node:path')
const reviewDir = mkdtempSync(_join(_tmpdir(), 'glimpse-review-'))
const reviewPath = _join(reviewDir, 'review-target.md')
_ws(reviewPath, '# Review target\n\nalpha beta gamma\n\n%% obsidian note %%\n\n<!-- html note -->\n\n{>> outer note {>> inner reply <<} out <<}\n\ndelta epsilon\n\n{>> later comment <<}\n')
await page.locator('input[type=file]').setInputFiles(reviewPath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(1000)
await page.locator('[data-testid="tab-comments"]').click().catch(() => {})
await page.waitForTimeout(300)

// Nested comment chip: no text in viewer, one chip, title has full text.
const chipCount = await page.locator('#rendered .critic.comment').count()
check('nested: critic chips present', chipCount >= 2, `${chipCount}`)
const chipTitle = await page.locator('#rendered .critic.comment').first().getAttribute('title')
check('nested: chip title has outer + inner', (chipTitle || '').includes('outer note') && (chipTitle || '').includes('inner reply'), chipTitle || '')
const renderedText = await page.locator('#rendered').textContent()
check('nested: no comment text/leak in viewer', !(renderedText || '').includes('outer note') && !(renderedText || '').includes('inner reply') && !(renderedText || '').includes('<<}'), '')
// sidebar threaded: parent excerpt has outer/out not inner
const parentCards = page.locator('.comment-card').filter({ hasText: 'outer note' })
check('nested: parent card exists', await parentCards.count() > 0, '')
const parentText = (await parentCards.first().textContent()) || ''
check('nested: parent excerpt excludes inner reply', parentText.includes('out') && !parentText.includes('inner reply'), parentText)
const replyCards = page.locator('.comment-card.reply').filter({ hasText: 'inner reply' })
check('nested: reply card exists', await replyCards.count() > 0, '')

// Context routing, preview case: no editor focus -> mode engages.
await page.locator('#rendered').click({ position: { x: 5, y: 5 } })
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForSelector('.mode-badge', { timeout: 5000 })
check('preview highlight mode badge shown', true, '')
// select "gamma" in preview
await page.evaluate(() => {
  const root = document.querySelector('#rendered')
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node
  while ((node = tw.nextNode())) {
    const idx = node.textContent.indexOf('gamma')
    if (idx >= 0) {
      const r = document.createRange()
      r.setStart(node, idx)
      r.setEnd(node, idx + 5)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(r)
      break
    }
  }
})
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.waitForTimeout(2000)
const markCount = await page.locator('#rendered mark').count()
const badgeGone = !(await page.locator('.mode-badge').isVisible().catch(() => false))
check('preview highlight apply creates mark and clears mode', markCount > 0 && badgeGone, `marks=${markCount} badgeGone=${badgeGone}`)

// Abort: engage highlight mode via icon, then click outside preview -> badge disappears.
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForSelector('.mode-badge', { timeout: 5000 })
await page.locator('[data-testid="sidebar"]').click({ position: { x: 5, y: 5 } }).catch(() => {})
await page.waitForTimeout(300)
const aborted = !(await page.locator('.mode-badge').isVisible().catch(() => false))
check('highlight mode aborts on outside click', aborted, `aborted=${aborted}`)

// Insert via dialog.
await page.locator('[data-testid="action-review.insert"]').click()
await page.waitForTimeout(200)
await page.locator('#rendered p').first().click()
await page.waitForTimeout(300)
const insertDialogVisible = await page.locator('.dialog-backdrop').first().isVisible().catch(() => false)
check('insert mode opens dialog', insertDialogVisible, '')
const ta = page.locator('.comment-text-input').first()
await ta.fill('new idea')
await page.locator('[data-testid="comment-dialog-ok"]').click()
await page.waitForTimeout(1000)
const srcText = await page.locator('#rendered').textContent()
check('insert dialog inserts ++new idea++', (srcText || '').includes('++new idea++'), '')

// Comment dialog flow (author pre-fill/persist, cancel, reply) — reuse note mode.
await page.locator('[data-testid="action-review.comment"]').click()
await page.waitForTimeout(200)
await page.locator('#rendered p').first().click()
await page.waitForTimeout(400)
const ed = await page.locator('.comment-card.editing').count()
check('comment mode opens dialog/editing', ed > 0 || (await page.locator('.dialog-backdrop').first().isVisible().catch(() => false)), '')
// if dialog
if (await page.locator('.dialog-backdrop').first().isVisible().catch(() => false)) {
  const dialog = page.locator('[data-testid="comment-dialog"]')
  // Phase 2: Skeleton Dialog's initial focus is the comment textarea.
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

// toggle check
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(200)
const badgeOn = await page.locator('.mode-badge').isVisible().catch(() => false)
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(200)
const badgeOff = !(await page.locator('.mode-badge').isVisible().catch(() => false))
check('highlight icon toggles badge on/off', badgeOn && badgeOff, `on=${badgeOn} off=${badgeOff}`)

// menu check
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const popover = page.locator('.menu-popover').first()
const labels = await popover.evaluate((el) => [...el.querySelectorAll('.menu-item-label')].map((n) => n.textContent.trim()))
check('review menu shows Insert/Strike/Highlight/Comment', labels.includes('Insert') && labels.includes('Strike') && labels.includes('Highlight') && labels.includes('Comment'), labels.join(', '))
// checked state while a mode engaged
await page.keyboard.press('Escape')
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(200)
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
const checkedCount = await page.evaluate(() => [...document.querySelectorAll('.menu-popover .menu-item')].filter((el) => el.classList.contains('active')).length)
check('review menu checked state while mode engaged', checkedCount >= 1, `${checkedCount}`)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
await page.locator('[data-testid="action-review.highlight"]').click() // turn off
await page.waitForTimeout(200)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// Context routing, editor case: switch to split view.
// (best-effort: open View menu and toggle split)
// switch to split view via View menu item
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('[data-testid="action-view.toggleSplit"]').click().catch(() => {})
await page.waitForTimeout(1000)
// click into editor
const cm = page.locator('.cm-editor')
await cm.click().catch(() => {})
await page.waitForTimeout(300)
await page.locator('[data-testid="action-review.highlight"]').click()
await page.waitForTimeout(500)
const badgeAfterEditor = await page.locator('.mode-badge').isVisible().catch(() => false)
const cmText = await page.locator('.cm-content').textContent().catch(() => '')
check('editor case does not engage preview mode', !badgeAfterEditor, `badge=${badgeAfterEditor}`)
check('editor case wraps selection in editor', (cmText || '').includes('{=='), `hasMark=${(cmText||'').includes('{==')}`)

// Obsidian edit via context menu
const obsCard = page.locator('.comment-card').filter({ hasText: 'obsidian note' }).first()
await obsCard.click({ button: 'right' })
await page.waitForTimeout(200)
const editBtn = page.locator('.context-menu button').filter({ hasText: 'Edit' }).first()
if (await editBtn.isVisible().catch(() => false)) {
  await editBtn.click()
  await page.waitForTimeout(200)
  const ta = page.locator('.comment-text-input').first()
  await ta.fill('obsidian edited')
  await page.locator('[data-testid="comment-save"]').click()
  await page.waitForTimeout(500)
}
const srcAll = await page.locator('body').textContent()
check('obsidian edit updates source', (srcAll || '').includes('obsidian edited'), '')

// Insert by selection: fresh doc, preview-focused (not editor), select a word,
// no dialog, ++word++ appears in the source/preview.
const insertSelPath = _join(reviewDir, 'insert-sel.md')
_ws(insertSelPath, '# Insert sel\n\nalpha beta gamma\n')
await page.locator('input[type=file]').setInputFiles(insertSelPath)
await page.waitForTimeout(800)
await page.locator('#rendered p').first().click() // defocus editor: preview case
await page.waitForTimeout(200)
await page.locator('[data-testid="action-review.insert"]').click()
await page.waitForTimeout(200)
await page.evaluate(() => {
  const root = document.querySelector('#rendered')
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node
  while ((node = tw.nextNode())) {
    const idx = node.textContent.indexOf('beta')
    if (idx >= 0) {
      const r = document.createRange()
      r.setStart(node, idx)
      r.setEnd(node, idx + 4)
      const s = window.getSelection()
      s.removeAllRanges()
      s.addRange(r)
      break
    }
  }
})
await page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })
await page.waitForTimeout(1200)
const insertSelNoDialog = !(await page.locator('.dialog-backdrop').first().isVisible().catch(() => false))
const insertSelText = (await page.locator('#rendered').textContent()) || ''
check('insert mode by selection wraps ++beta++ without dialog', insertSelNoDialog && insertSelText.includes('++beta++'), `noDialog=${insertSelNoDialog} text=${insertSelText.includes('++beta++')}`)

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
_cws(commentsPath, '# Comments test\\n\\nvisible text\\n\\n<!-- html comment -->\\n\\n{>> critic comment <<}\\n\\n%% obsidian comment %%\\n')
await page.locator('input[type=file]').setInputFiles(commentsPath)
await page.waitForSelector('#rendered', { timeout: 15000 })
await page.waitForTimeout(1200)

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

// Phase 0: the legacy dark-mode control (View > GitHub Dark) flips the
// Skeleton `data-mode` hook and the computed body surface color.
const modeLight = await page.evaluate(() => document.documentElement.getAttribute('data-mode'))
const bodyBgLight = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', timeout: 5000 })
await page.locator('[data-testid="action-theme.github-dark"]').click()
await page.waitForTimeout(600)
const modeDark = await page.evaluate(() => document.documentElement.getAttribute('data-mode'))
const bodyBgDark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
check('dark toggle sets data-mode="dark"', modeLight === 'light' && modeDark === 'dark', `${modeLight} -> ${modeDark}`)
check('dark toggle changes computed body background', bodyBgDark !== bodyBgLight, `${bodyBgLight} -> ${bodyBgDark}`)

const pageErrs = pageErrors.length
check('zero page errors', pageErrs === 0, pageErrors.slice(0, 3).join(' | '))
check('zero external requests', external.length === 0, external.slice(0, 3).join(' | '))

await browser.close()
const failed = results.filter((r) => !r.ok).length
console.log(failed === 0 ? '\nALL GREEN' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
