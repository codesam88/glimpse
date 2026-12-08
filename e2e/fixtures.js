import { test as base, expect } from 'playwright/test'
import { waitDiagramsReady } from './helpers.js'

export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const pageErrors = []
    let benignRoNotices = 0
    const external = []
    const pageOrigin = new URL(baseURL).origin
    const isSameOrigin = (raw) => {
      try { return new URL(raw).origin === pageOrigin } catch { return false }
    }
    const BENIGN_RO_NOTICE = 'ResizeObserver loop completed with undelivered notifications.'
    page.on('pageerror', (e) => {
      const msg = String(e)
      if (msg === BENIGN_RO_NOTICE) {
        benignRoNotices++
        // eslint-disable-next-line no-console
        console.warn('[e2e] ignoring benign WebKit RO notice')
        if (benignRoNotices <= 1) return
      }
      pageErrors.push(msg)
    })
    page.on('request', (r) => {
      if (!isSameOrigin(r.url())) external.push(r.url())
    })
    await page.goto(baseURL, { waitUntil: 'networkidle' })
    await page.waitForSelector('#rendered')
    // Start every test from a settled render: background diagram work
    // shifting layout mid-test was the entire class of flakes.
    await waitDiagramsReady(page)
    await use(page)
    expect(pageErrors, pageErrors.join(' | ')).toEqual([])
    expect(external, external.slice(0, 3).join(' | ')).toEqual([])
  },
})

export { expect }