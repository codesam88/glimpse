// Shared helpers ported from the former verify.js. Functions take `page` as
// the first argument so they stay usable across specs.
import { expect } from 'playwright/test'
import { readFileSync } from 'node:fs'

export const reviewSource = async (page) =>
  (await page.evaluate(() => window.getSourceText())) || ''

export const previewMouseUp = (page) =>
  page.locator('.preview-scroll').dispatchEvent('mouseup', { bubbles: true })

export const previewCursor = (page) =>
  page.locator('.preview-scroll').evaluate((el) => getComputedStyle(el).cursor)

export const modeBadgeCount = (page) => page.locator('.mode-badge').count()

export const reviewDialogVisible = async (page) =>
  page.locator('[data-testid="comment-dialog"]').isVisible().catch(() => false)

export const waitReviewDialog = (page) =>
  page.locator('[data-testid="comment-dialog"]').waitFor({ state: 'visible' }).then(() => true).catch(() => false)

export const fillAndConfirmReviewDialog = async (page, text) => {
  if (!(await reviewDialogVisible(page))) return false
  await page.locator('[data-testid="comment-dialog"] .comment-text-input').first().fill(text)
  await page.locator('[data-testid="comment-dialog-ok"]').click()
  return true
}

export const statusText = async (page) =>
  (await page.locator('.status').count()) > 0
    ? ((await page.locator('.status').first().textContent()) || '')
    : ''

export const loadReviewDoc = async (page, path) => {
  // Deterministic load completion, three gates, zero sleeps:
  // 1. source text equals the file (adoptDocument assigned THIS file),
  // 2. the toolbar URI shows its basename (Svelte flushed the new DOM),
  // 3. all diagram placeholders reached a terminal state (render finished).
  const expected = readFileSync(path, 'utf8')
  const base = path.split(/[\\/]/).pop()
  await page.locator('input[type=file]').setInputFiles(path)
  await expect.poll(() => reviewSource(page)).toBe(expected)
  await expect.poll(() => page.locator('.toolbar-mid .path').first().textContent()).toBe(base)
  await waitDiagramsReady(page)
}

export const selectPreviewText = (page, needle) =>
  page.evaluate((n) => {
    const root = document.querySelector('#rendered')
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node
    while ((node = tw.nextNode())) {
      const idx = node.textContent.indexOf(n)
      if (idx >= 0) {
        const r = document.createRange()
        r.setStart(node, idx)
        r.setEnd(node, idx + n.length)
        const s = window.getSelection()
        s.removeAllRanges()
        s.addRange(r)
        return true
      }
    }
    return false
  }, needle)

export const caretAfterPreviewText = (page, needle) =>
  page.evaluate((n) => {
    const root = document.querySelector('#rendered')
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node
    while ((node = tw.nextNode())) {
      const idx = node.textContent.indexOf(n)
      if (idx >= 0) {
        const r = document.createRange()
        r.setStart(node, idx + n.length)
        r.collapse(true)
        const s = window.getSelection()
        s.removeAllRanges()
        s.addRange(r)
        return true
      }
    }
    return false
  }, needle)

export const chooseViewItem = async (page, testId) => {
  await page.locator('[data-testid="menu-view"]').click()
  await page.waitForSelector('.menu-popover', { state: 'visible' })
  await page.locator(`[data-testid="${testId}"]`).click()
  // Menu actions that re-render (diagram toggles, presets, dark mode, embed)
  // settle async: wait for quiescence before the caller snapshots.
  await waitDiagramsReady(page)
}
// Render quiescence: renderDiagrams marks every placeholder
// data-rendered="1" exactly when it reaches a terminal state (rendered
// svg, disabled note, or error box) — including after rerenderDiagrams
// clears the marks on a diagram-type toggle. Geometry-sensitive assertions
// (scroll anchors, chip positions, svg counts) must wait for this:
// snapshotting mid-render was the entire class of CI flakes.
export const waitDiagramsReady = (page) =>
  page.waitForFunction(
    () => document.querySelectorAll('#rendered .diagram-placeholder:not([data-rendered="1"])').length === 0,
  )
