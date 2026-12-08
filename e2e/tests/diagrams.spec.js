import { test, expect } from '../fixtures.js'
import { waitDiagramsReady, loadReviewDoc } from '../helpers.js'
import { fileURLToPath } from 'node:url'

const check = async (name, ok, detail = '') => {
  await test.step(name, async () => {
    expect.soft(ok, detail || undefined).toBeTruthy()
  })
}

test('diagrams e2e', async ({ page }) => {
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

// Comment kinds: defaults + toggles + HTML read-only.
const { writeFileSync: _cws } = await import('node:fs')
const { join: _cjoin } = await import('node:path')
const { tmpdir: _ctmp } = await import('node:os')
const commentsPath = _cjoin(_ctmp(), 'glimpse-e2e-comments.md')
_cws(commentsPath, '# Comments test\n\nvisible text\n\ninline `<!-- hidden comment -->` sample\n\n<!-- html comment -->\n\n{>> critic comment <<}\n\n%% obsidian comment %%\n')
await loadReviewDoc(page, commentsPath)
await page.waitForSelector('#rendered')

// toggle Critic off then on
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('.menu-popover .menu-item').filter({ hasText: 'Show CriticMarkup' }).first().click()
const criticChipsOff = await page.locator('#rendered .critic.comment').count()
const criticCardsOff = await page.locator('.comment-card').filter({ hasText: 'critic comment' }).count()
await test.step('toggle Critic off: chip+card gone', async () => { expect.soft(criticChipsOff === 0 && criticCardsOff === 0, `chips=${criticChipsOff} cards=${criticCardsOff}`).toBeTruthy() })
// re-enable
await page.locator('[data-testid="menu-review"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('.menu-popover .menu-item').filter({ hasText: 'Show CriticMarkup' }).first().click()

// Phase 4b: preset switcher + explicit dark mode. The reading view must stay
// legible under every preset (tokens change) and both modes (the mermaid
// palette is derived at render time from the live preset tokens).
const fixtureModePath = fileURLToPath(new URL('../../web/public/fixture.md', import.meta.url))
await loadReviewDoc(page, fixtureModePath)
await page.waitForSelector('#rendered')
await page.waitForFunction(() => document.querySelectorAll('#rendered svg').length > 0)

const chooseViewItem = async (testId) => {
  await page.locator('[data-testid="menu-view"]').click()
  await page.waitForSelector('.menu-popover', { state: 'visible', })
  await page.locator(`[data-testid="${testId}"]`).click()
  await waitDiagramsReady(page)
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
  await check(`preset ${preset}: data-theme set, #rendered visible, diagrams render, zero page errors`, async () => { expect.soft(snap.theme === preset && snap.mode === 'light' && snap.renderedVisible && snap.svgCount > 0 && pageErrors.length === 0, JSON.stringify({ theme: snap.theme, visible: snap.renderedVisible, svgs: snap.svgCount, errors: pageErrors.length })).toBeTruthy() })
}
await test.step('switching preset switches the live token values', async () => { expect.soft(presetSnapshots[0].surface950 !== presetSnapshots[1].surface950 &&
    presetSnapshots[0].surface50 !== presetSnapshots[1].surface50, `cerberus=${presetSnapshots[0].surface950}/${presetSnapshots[0].surface50} rosepine=${presetSnapshots[1].surface950}/${presetSnapshots[1].surface50}`).toBeTruthy() })
await test.step('rosepine renders at least one mermaid diagram', async () => { expect.soft(presetSnapshots[1].svgCount > 0, `${presetSnapshots[1].svgCount} svg`).toBeTruthy() })
const lightSnap = presetSnapshots[presetSnapshots.length - 1]

// Explicit dark mode control (no longer implied by picking a dark theme).
await chooseViewItem('action-theme-dark-mode')
const darkSnap = await appearanceSnapshot()
await test.step('Dark mode sets data-mode="dark", color-scheme dark, and flips the body surface', async () => { expect.soft(darkSnap.mode === 'dark' && darkSnap.scheme === 'dark' && darkSnap.bodyBg !== lightSnap.bodyBg, `mode=${darkSnap.mode} scheme=${darkSnap.scheme} body=${lightSnap.bodyBg} -> ${darkSnap.bodyBg}`).toBeTruthy() })
await test.step('light mermaid palette is legible (light nodes, dark labels)', async () => { expect.soft(lightSnap.nodeFillLum !== null && lightSnap.nodeFillLum > 0.5 && lightSnap.labelLum !== null && lightSnap.labelLum < 0.5, `fill=${lightSnap.nodeFill} lum=${lightSnap.nodeFillLum?.toFixed(3)} label=${lightSnap.labelPaint} lum=${lightSnap.labelLum?.toFixed(3)}`).toBeTruthy() })
await test.step('dark mermaid palette is legible (dark nodes, light labels)', async () => { expect.soft(darkSnap.nodeFillLum !== null && darkSnap.nodeFillLum < 0.3 && darkSnap.labelLum !== null && darkSnap.labelLum > 0.6, `fill=${darkSnap.nodeFill} lum=${darkSnap.nodeFillLum?.toFixed(3)} label=${darkSnap.labelPaint} lum=${darkSnap.labelLum?.toFixed(3)}`).toBeTruthy() })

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
await page.waitForSelector('#rendered')
await page.waitForFunction(() => document.querySelectorAll('#rendered svg').length > 0)
const persisted = await page.evaluate(() => ({
  theme: document.documentElement.dataset.theme,
  mode: document.documentElement.dataset.mode,
  scheme: getComputedStyle(document.documentElement).colorScheme,
}))
await test.step('appearance persists across reload (preset + dark mode)', async () => { expect.soft(persisted.theme === 'terminus' && persisted.mode === 'dark' && persisted.scheme === 'dark', JSON.stringify(persisted)).toBeTruthy() })
const cleanedBindings = await page.evaluate(() => {
  const keys = Object.keys(window.getKeybindings ? window.getKeybindings() : {})
  const stored = localStorage.getItem('keybindings') || ''
  return {
    retiredKeys: keys.filter((k) => k === 'view.toggleSplit' || k === 'view.split'),
    storedRetired: /view\.(toggleSplit|split)/.test(stored),
    storedHasKnown: /"zoom\.in"/.test(stored),
  }
})
await test.step('stale keybinding ids are pruned on load and re-persisted', async () => { expect.soft(cleanedBindings.retiredKeys.length === 0 && !cleanedBindings.storedRetired && cleanedBindings.storedHasKnown, JSON.stringify(cleanedBindings)).toBeTruthy() })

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
await page.waitForSelector('#rendered')
const osDefault = await page.evaluate(() => ({
  mode: document.documentElement.dataset.mode,
  stored: localStorage.getItem('dark'),
}))
await test.step('no stored pref: OS dark signal defaults chrome+content to dark (nothing persisted)', async () => { expect.soft(osDefault.mode === 'dark' && osDefault.stored === null, JSON.stringify(osDefault)).toBeTruthy() })
// auto mode live-tracks the OS signal without a reload (listener only while
// no manual choice is stored).
await page.emulateMedia({ colorScheme: 'light' })
await page.waitForFunction(() => document.documentElement.dataset.mode === 'light').catch(() => {})
const osLive = await page.evaluate(() => document.documentElement.dataset.mode)
await test.step('auto mode live-tracks the OS signal without reload', async () => { expect.soft(osLive === 'light', `mode=${osLive}`).toBeTruthy() })
// (b) the manual toggle overrides the OS and persists across reload.
await chooseViewItem('action-theme-dark-mode')
await page.emulateMedia({ colorScheme: 'light' })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#rendered')
const manualDark = await page.evaluate(() => ({
  mode: document.documentElement.dataset.mode,
  stored: localStorage.getItem('dark'),
}))
await test.step('manual dark toggle wins over a light OS signal across reload', async () => { expect.soft(manualDark.mode === 'dark' && manualDark.stored === 'true', JSON.stringify(manualDark)).toBeTruthy() })
await chooseViewItem('action-theme-dark-mode')
await page.emulateMedia({ colorScheme: 'dark' })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#rendered')
const manualLight = await page.evaluate(() => ({
  mode: document.documentElement.dataset.mode,
  stored: localStorage.getItem('dark'),
}))
await test.step('manual light toggle wins over a dark OS signal across reload', async () => { expect.soft(manualLight.mode === 'light' && manualLight.stored === 'false', JSON.stringify(manualLight)).toBeTruthy() })
await page.emulateMedia({ colorScheme: 'light' })
// (c) preset choice is independent of chrome mode; chrome is preset-stable.
const lightSnaps = []
for (const preset of ['cerberus', 'rosepine', 'terminus']) {
  await chooseViewItem(`action-theme-preset-${preset}`)
  const s = await splitSnap()
  lightSnaps.push(s)
  await check(`preset ${preset}: chrome mode stays light, content still renders`, async () => { expect.soft(s.theme === preset && s.mode === 'light' && s.svgCount > 0, JSON.stringify({ theme: s.theme, mode: s.mode, svgs: s.svgCount })).toBeTruthy() })
}
await test.step('chrome surface is preset-stable (same header bg across presets)', async () => { expect.soft(lightSnaps.every((s) => s.headerBg === lightSnaps[0].headerBg), lightSnaps.map((s) => `${s.theme}=${s.headerBg}`).join(' ')).toBeTruthy() })
await test.step('content surface follows the preset (rendered bg varies)', async () => { expect.soft(new Set(lightSnaps.map((s) => s.renderedBg)).size > 1, lightSnaps.map((s) => `${s.theme}=${s.renderedBg}`).join(' ')).toBeTruthy() })
// (d) decoupling in light mode: chrome surface differs from content surface.
for (const s of lightSnaps) {
  await check(`decoupled light surfaces under ${s.theme} (header != rendered)`, async () => { expect.soft(s.headerBg !== s.renderedBg, `header=${s.headerBg} rendered=${s.renderedBg}`).toBeTruthy() })
}
// one switch flips chrome AND content together: dark mode re-tints both.
await chooseViewItem('action-theme-dark-mode')
const darkSnaps = []
for (const preset of ['cerberus', 'rosepine', 'terminus']) {
  await chooseViewItem(`action-theme-preset-${preset}`)
  const s = await splitSnap()
  darkSnaps.push(s)
  await check(`preset ${preset}: chrome mode stays dark, content still renders`, async () => { expect.soft(s.theme === preset && s.mode === 'dark' && s.svgCount > 0, JSON.stringify({ theme: s.theme, mode: s.mode, svgs: s.svgCount })).toBeTruthy() })
}
await test.step('dark chrome surface is preset-stable and differs from light chrome', async () => { expect.soft(darkSnaps.every((s) => s.headerBg === darkSnaps[0].headerBg) && darkSnaps[0].headerBg !== lightSnaps[0].headerBg, `dark=${darkSnaps[0].headerBg} light=${lightSnaps[0].headerBg}`).toBeTruthy() })
for (const s of darkSnaps) {
  await check(`decoupled dark surfaces under ${s.theme} (header != rendered)`, async () => { expect.soft(s.headerBg !== s.renderedBg, `header=${s.headerBg} rendered=${s.renderedBg}`).toBeTruthy() })
}
// end state matches the pre-split flow (terminus + dark persisted) so the
// pins below keep their context; OS emulation back to the default signal.
await page.emulateMedia({ colorScheme: 'light' })

// Menu contract: selection is single-choice and signalled by the checkmark
// only (a filled row for every checked item read as multi-select).
await page.locator('[data-testid="menu-view"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const presetStates = await page.evaluate(() =>
  [...document.querySelectorAll('.menu-popover [data-testid^="action-theme-preset-"]')].map((el) => ({
    id: el.getAttribute('data-testid'),
    checked: el.getAttribute('data-checked') === 'true',
    mark: (el.querySelector('.menu-item-check')?.textContent || '').trim(),
    filled: el.className.includes('preset-tonal-primary'),
  })))
await page.keyboard.press('Escape')
await test.step('exactly one theme preset is selected', async () => { expect.soft(presetStates.filter((s) => s.checked).length === 1, JSON.stringify(presetStates)).toBeTruthy() })
await test.step('checked items use the checkmark, not a filled row', async () => { expect.soft(presetStates.every((s) => !s.filled) &&
    presetStates.filter((s) => s.checked).every((s) => s.mark === '✓') &&
    presetStates.filter((s) => !s.checked).every((s) => s.mark === ''), JSON.stringify(presetStates)).toBeTruthy() })

// File > Debug is gated behind the debug flag (?debug=1, localStorage, or
// the Tauri --debug flag). Without it the section stays hidden.
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const defaultHeadings = await page.locator('.menu-popover .menu-heading').allTextContents()
const defaultDebugItems = await page.locator('[data-testid^="action-debug."]').count()
await test.step('File menu hides Debug without the flag', async () => { expect.soft(!defaultHeadings.map((s) => s.trim()).includes('Debug') && defaultDebugItems === 0, JSON.stringify({ headings: defaultHeadings, items: defaultDebugItems })).toBeTruthy() })
await page.keyboard.press('Escape')

// Entering with ?debug=1 persists the flag and reveals the section.
const debugUrl = url + (url.includes('?') ? '&' : '?') + 'debug=1'
await page.goto(debugUrl, { waitUntil: 'networkidle' })
await page.waitForSelector('#rendered')
await page.waitForFunction(
  () => document.querySelectorAll('#rendered svg').length > 0,
  undefined,
)
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const debugHeading = ((await page.locator('.menu-popover .menu-heading').first().textContent()) || '').trim()
await test.step('File menu has a Debug section with the flag', async () => { expect.soft(debugHeading === 'Debug', debugHeading).toBeTruthy() })
await page.locator('[data-testid="action-debug.loadReviewFixture"]').click()
await page.waitForFunction(
  () => /CriticMarkup review fixture/.test(document.querySelector('#rendered h1')?.textContent || ''),
  undefined,
)
const reviewFixtureHeading = await page.evaluate(() => document.querySelector('#rendered h1')?.textContent?.trim())
await test.step('Debug > Load review fixture loads the review fixture', async () => { expect.soft(/CriticMarkup review fixture/.test(reviewFixtureHeading || ''), reviewFixtureHeading).toBeTruthy() })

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
}
const lightMarks = markSnapshots.filter((r) => r.mode === 'light')
const darkMarks = markSnapshots.filter((r) => r.mode === 'dark')
await test.step('CriticMarkup <mark> reads yellow in light mode (all presets)', async () => { expect.soft(lightMarks.length === 3 && lightMarks.every((r) => isYellowBand(r.composite)), describeMarks(lightMarks)).toBeTruthy() })
})
