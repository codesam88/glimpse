import { test, expect } from '../fixtures.js'
import { waitDiagramsReady, loadReviewDoc, chooseViewItem, statusText } from '../helpers.js'
import { join as _join, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, writeFileSync, writeFileSync as _ws } from 'node:fs'
import { tmpdir, tmpdir as _tmpdir } from 'node:os'

const check = async (name, ok, detail = '') => {
  await test.step(name, async () => {
    expect.soft(ok, detail || undefined).toBeTruthy()
  })
}

test('anchors e2e', async ({ page }) => {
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

// File > Debug is gated behind the debug flag (?debug=1, localStorage, or
// the Tauri --debug flag). Without it the section stays hidden.
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
const defaultHeadings = await page.locator('.menu-popover .menu-heading').allTextContents()
const defaultDebugItems = await page.locator('[data-testid^="action-debug."]').count()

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

await page.locator('[data-testid="action-debug.loadReviewFixture"]').click()
await page.waitForFunction(
  () => /CriticMarkup review fixture/.test(document.querySelector('#rendered h1')?.textContent || ''),
  undefined,
)
const reviewFixtureHeading = await page.evaluate(() => document.querySelector('#rendered h1')?.textContent?.trim())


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

await test.step('CriticMarkup <mark> reads yellow in dark mode (all presets)', async () => { expect.soft(darkMarks.length === 3 && darkMarks.every((r) => isYellowBand(r.composite)), describeMarks(darkMarks)).toBeTruthy() })
await test.step('CriticMarkup <mark> text stays legible on the yellow (contrast >= 4.5)', async () => { expect.soft(markSnapshots.every((r) => r.contrast >= 4.5), markSnapshots.map((r) => `${r.preset}/${r.mode}=${r.contrast.toFixed(2)}`).join(' ')).toBeTruthy() })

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
await loadReviewDoc(page, renderedTipPath)
await page.waitForSelector('#rendered')
await page.waitForFunction(
  () => document.querySelectorAll('#rendered .diagram-placeholder svg').length > 0,
  undefined,
)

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
await test.step('inline code is a neutral surface chip (not link colour) in light and dark', async () => { expect.soft(inlineCodeModes.length === 2 && inlineCodeModes.every((r) =>
    r.codeColor && r.linkColor && r.codeColor !== r.linkColor &&
    r.codeBg === r.surface && /mono/i.test(r.font || '')), inlineCodeModes.map((r) => `${r.mode}: color=${r.codeColor} link=${r.linkColor} bg=${r.codeBg} surface=${r.surface}`).join(' | ')).toBeTruthy() })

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
await test.step('fenced blocks keep their own surface, no inline-chip border/padding, syntax colours intact', async () => { expect.soft(!!fencedCode && fencedCode.preBg === fencedCode.surface &&
    fencedCode.codeBg === 'rgba(0, 0, 0, 0)' &&
    fencedCode.borderWidth === '0px' && fencedCode.paddingInline === '0px' &&
    !!fencedCode.keywordColor && fencedCode.keywordColor !== fencedCode.codeColor, JSON.stringify(fencedCode)).toBeTruthy() })

// Shared assertion body for an inline data-tip host: the tip appears on
// hover with no transition layer, pointer-events: none, vanishes when the
// pointer leaves, and the host's own box is unchanged (absolute pseudo).
const probeInlineTip = async (label, locator) => {
  if ((await locator.count()) === 0) return { label, missing: true, tip: null }
  const tip = await locator.getAttribute('data-tip')
  const before = await locator.boundingBox()
  await locator.hover()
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
await test.step('rendered link/chip/diagram tooltips: CSS tip on hover, gone on mouse-away, no transition, pointer-events none', async () => { expect.soft(renderedTips.every((t) =>
    !t.missing && !!t.tip && t.hover.content.includes(t.tip) && t.hover.display !== 'none' &&
    t.hover.pointerEvents === 'none' && t.hover.position === 'absolute' &&
    t.noTransition && t.away === 'none'), JSON.stringify(renderedTips.map((t) => ({ label: t.label, missing: !!t.missing, tip: t.tip, content: t.hover?.content, away: t.away, sameBox: t.sameBox })))).toBeTruthy() })
await test.step('rendered tooltips do not disturb layout (host box unchanged on hover)', async () => { expect.soft(renderedTips.every((t) => !t.missing && t.sameBox), JSON.stringify(renderedTips.map((t) => ({ label: t.label, missing: !!t.missing, sameBox: t.sameBox })))).toBeTruthy() })
const renderedNativeTitles = await page.locator('#rendered [title]').count()
const renderedSvgTitles = await page.locator('#rendered svg [title]').count()
await test.step('rendered view has zero native title attributes (links, chips, diagram controls)', async () => { expect.soft(renderedNativeTitles === 0 && renderedSvgTitles === 0, `titleAttrs=${renderedNativeTitles} svgTitleAttrs=${renderedSvgTitles}`).toBeTruthy() })

await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('[data-testid="action-debug.loadFixture"]').click()
await page.waitForFunction(
  () => document.querySelector('#rendered h1')?.textContent?.includes('Glimpse fixture'),
  undefined,
)
await page.waitForFunction(
  () => document.querySelectorAll('#rendered svg').length > 0,
  undefined,
)
const debugFixture = await page.evaluate(() => ({
  heading: document.querySelector('#rendered h1')?.textContent?.trim(),
  svgs: document.querySelectorAll('#rendered svg').length,
}))
await test.step('Debug > Load fixture renders the bundled fixture', async () => { expect.soft(/Glimpse fixture/.test(debugFixture.heading || '') && debugFixture.svgs > 0, JSON.stringify(debugFixture)).toBeTruthy() })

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
await test.step('Debug > Load fixture renders YAML frontmatter as a verbatim section', async () => { expect.soft(fixtureFrontmatter.firstTag === 'DIV' &&
    /\bfrontmatter\b/.test(fixtureFrontmatter.firstClass) &&
    /title:\s*Fixture/.test(fixtureFrontmatter.verbatim) &&
    !fixtureFrontmatter.headingLeak &&
    /Glimpse fixture/.test(fixtureFrontmatter.heading) &&
    fixtureFrontmatter.sourceKeepsFrontmatter, JSON.stringify(fixtureFrontmatter)).toBeTruthy() })

// Promark-style fence info (```mermaid('label', 'title')) selects the diagram
// renderer: the args are ignored and the body renders an SVG.
await page
  .waitForFunction(
    () =>
      [...document.querySelectorAll('#rendered .diagram-placeholder[data-diagram="mermaid"] svg')].some(
        (svg) => /Promark/.test(svg.textContent || ''),
      ),
    undefined,
  )
  .catch(() => {})
const promarkDiagram = await page.evaluate(() =>
  [...document.querySelectorAll('#rendered .diagram-placeholder[data-diagram="mermaid"] svg')].some(
    (svg) => /Promark/.test(svg.textContent || ''),
  ),
)
await test.step('promark-style mermaid fence args render an SVG', async () => { expect.soft(promarkDiagram).toBeTruthy() })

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
await test.step('every enabled diagram placeholder rendered with nonzero size', async () => { expect.soft(layoutSnap.svgs > 0 && layoutSnap.badSize === 0 && layoutSnap.unrendered === 0, JSON.stringify(layoutSnap)).toBeTruthy() })

// The reported flow: disable Mermaid, then enable it again.
await chooseViewItem(page, 'action-view.diagram.mermaid')
await page.waitForFunction(() => document.querySelectorAll('#rendered .diagram-placeholder[data-diagram="mermaid"] svg').length === 0)
const mermaidDisabledSnap = await diagramTypeState()
const othersWhileMermaidOff = ['plantuml', 'dot', 'wavedrom', 'nomnoml'].every(
  (type) => !mermaidDisabledSnap[type] || mermaidDisabledSnap[type].svg === mermaidDisabledSnap[type].total,
)
await test.step('disabling Mermaid does not stop the other diagrams', async () => { expect.soft(mermaidDisabledSnap.mermaid?.total > 0 &&
    mermaidDisabledSnap.mermaid.svg === 0 &&
    mermaidDisabledSnap.mermaid.disabled === mermaidDisabledSnap.mermaid.total &&
    othersWhileMermaidOff, JSON.stringify(mermaidDisabledSnap)).toBeTruthy() })

// The disabled/ditaa note is a subtle neutral surface, not an amber alert.
const bannerTone = await page.evaluate(() => {
  const banner = document.querySelector('#rendered .ditaa-banner')
  if (!banner) return null
  const style = getComputedStyle(banner)
  return { background: style.backgroundColor, color: style.color, opacity: style.opacity }
})
await test.step('disabled diagram banner is a toned-down note (no amber alert styling)', async () => { expect.soft(!!bannerTone &&
    bannerTone.background !== 'rgb(255, 243, 205)' &&
    Number(bannerTone.opacity) < 1, JSON.stringify(bannerTone)).toBeTruthy() })
await chooseViewItem(page, 'action-view.diagram.mermaid')
await page.waitForFunction(() => document.querySelectorAll('#rendered .diagram-placeholder[data-diagram="mermaid"] svg').length > 0)
const mermaidEnabledSnap = await diagramTypeState()
await test.step('re-enabling Mermaid renders it again', async () => { expect.soft(mermaidEnabledSnap.mermaid?.total > 0 &&
    mermaidEnabledSnap.mermaid.svg === mermaidEnabledSnap.mermaid.total &&
    mermaidEnabledSnap.mermaid.disabled === 0, JSON.stringify(mermaidEnabledSnap)).toBeTruthy() })

// A persisted disabled type is applied before the first render: its source
// shows, every other type still renders on startup.
await page.evaluate(() => {
  const raw = localStorage.getItem('settings')
  const settings = raw ? JSON.parse(raw) : {}
  settings.diagramTypes = { ...(settings.diagramTypes || {}), mermaid: false }
  localStorage.setItem('settings', JSON.stringify(settings))
})
await page.goto(debugUrl, { waitUntil: 'networkidle' })
await page.waitForSelector('#rendered')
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
  )
  .catch(() => {})
const persistedSnap = await diagramTypeState()
await test.step('persisted disabled Mermaid shows source while the others render', async () => { expect.soft(persistedSnap.mermaid?.svg === 0 &&
    persistedSnap.mermaid.disabled === persistedSnap.mermaid.total &&
    persistedSnap.plantuml?.svg === persistedSnap.plantuml.total &&
    persistedSnap.dot?.svg === persistedSnap.dot.total, JSON.stringify(persistedSnap)).toBeTruthy() })

await chooseViewItem(page, 'action-view.diagram.mermaid')
await chooseViewItem(page, 'action-view.diagram.plantuml')
await page.waitForFunction(() => document.querySelectorAll('#rendered .diagram-placeholder[data-diagram="plantuml"] svg').length === 0)
const disabledSnap = await diagramTypeState()
await test.step('disabling PlantUML does not stop the other diagrams', async () => { expect.soft(disabledSnap.plantuml?.total > 0 &&
    disabledSnap.plantuml.svg === 0 &&
    disabledSnap.plantuml.disabled === disabledSnap.plantuml.total &&
    ['mermaid', 'dot', 'wavedrom', 'nomnoml'].every(
      (type) => !disabledSnap[type] || disabledSnap[type].svg === disabledSnap[type].total,
    ), JSON.stringify(disabledSnap)).toBeTruthy() })
await chooseViewItem(page, 'action-view.diagram.plantuml')
await page.waitForFunction(() => document.querySelectorAll('#rendered .diagram-placeholder[data-diagram="plantuml"] svg').length > 0)
const reenabledSnap = await diagramTypeState()
await test.step('re-enabling PlantUML renders it again', async () => { expect.soft(reenabledSnap.plantuml?.total > 0 && reenabledSnap.plantuml.svg === reenabledSnap.plantuml.total, JSON.stringify(reenabledSnap)).toBeTruthy() })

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
  await loadReviewDoc(page, anchorPath)
  await page.waitForSelector('#rendered h2')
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
  const flashCleared = await page.waitForFunction(
    () => !document.getElementById('REQID-ABC')?.classList.contains('heading-flash'),
  ).then(() => true).catch(() => !document.getElementById('REQID-ABC')?.classList.contains('heading-flash'))
  const flashRgb = flashSnap ? parseColor(flashSnap.bg) : null
  const flashHue = flashRgb ? hueOf(flashRgb) : null
  const flashNoTransition = !!flashSnap &&
    (flashSnap.transitionProperty === 'none' ||
      flashSnap.transitionDuration.split(',').every((part) => parseFloat(part) === 0))
  await test.step('anchor flash is a flat orange with no transition blend', async () => { expect.soft(!!flashSnap && flashSnap.hasClass && flashHue !== null &&
      flashHue >= 15 && flashHue <= 45 &&
      flashRgb[0] > 200 && flashRgb[2] <= 0.35 * flashRgb[1] &&
      flashNoTransition, JSON.stringify({ ...flashSnap, rgb: flashRgb, hue: flashHue, noTransition: flashNoTransition })).toBeTruthy() })
  await test.step('anchor flash still clears after the timeout', async () => { expect.soft(flashCleared).toBeTruthy() })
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
  const anchorStatus = await statusText(page)
  await test.step('explicit heading id keeps case; anchor link resolves and scrolls', async () => { expect.soft(anchorResolved.present && anchorResolved.tag === 'H2' &&
      anchorClick.scrolled && anchorClick.nearTop &&
      !/Heading not found/.test(anchorStatus), JSON.stringify({ anchorResolved, anchorClick, status: anchorStatus })).toBeTruthy() })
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
  await loadReviewDoc(page, dedupePath)
  await page.waitForFunction(
    () => (document.querySelector('#rendered h1')?.textContent || '').includes('Heading dedupe'),
  )
  const dedupeIds = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#rendered h1'), (h) => ({
      text: h.textContent.trim(),
      id: h.id,
    })),
  )
  const barCount = await page.evaluate(
    () => document.querySelectorAll('#rendered [id="bar"]').length,
  )
  await test.step('heading dedupe: explicit {#bar} then # Bar mint unique ids in order', async () => { expect.soft(barCount === 1 &&
      dedupeIds.filter((h) => h.id === 'bar').length === 1 &&
      dedupeIds.filter((h) => h.id === 'bar').map((h) => h.text).join() === 'Foo' &&
      dedupeIds.filter((h) => h.id === 'bar-1').map((h) => h.text).join() === 'Bar', JSON.stringify({ barCount, dedupeIds })).toBeTruthy() })
  await page.locator('#rendered a[href="#bar-1"]').click()
  const dedupeFlash = await page.evaluate(
    () => !!document.getElementById('bar-1')?.classList.contains('heading-flash'),
  )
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
  const dedupeStatus = await statusText(page)
  await test.step('heading dedupe: link to the deduped id scrolls to the second heading', async () => { expect.soft(dedupeFlash && dedupeScroll.present && dedupeScroll.text === 'Bar' && dedupeScroll.nearTop &&
      !/Heading not found/.test(dedupeStatus), JSON.stringify({ dedupeFlash, dedupeScroll, status: dedupeStatus })).toBeTruthy() })
}

// Nav history across a fixture reload and a file open: the Reload action
// (fixture in browser mode) resets the stack, opening a document appends, and
// Back/Forward walk it. Pins the shared document-adoption path.
await page.locator('[data-testid="menu-file"]').click()
await page.waitForSelector('.menu-popover', { state: 'visible', })
await page.locator('.menu-popover [data-testid="action-file.reload"]').click()
await page.waitForFunction(() => (document.querySelector('.toolbar-mid .path')?.textContent || '').includes('fixture.md'))
const navState = () =>
  page.evaluate(() => ({
    path: (document.querySelector('.toolbar-mid .path')?.textContent || '').trim(),
    h1: (document.querySelector('#rendered h1')?.textContent || '').trim(),
    backDisabled: document.querySelector('[data-testid="action-nav.back"]')?.disabled ?? null,
    forwardDisabled: document.querySelector('[data-testid="action-nav.forward"]')?.disabled ?? null,
  }))
const navFixture = await navState()
const navDocPath = fileURLToPath(new URL('../../web/public/inc-2.md', import.meta.url))
await loadReviewDoc(page, navDocPath)
await page.waitForFunction(() => (document.querySelector('.toolbar-mid .path')?.textContent || '').includes('inc-2.md'))
const navDoc = await navState()
await page.locator('[data-testid="action-nav.back"]').click({ }).catch(() => {})
// navIndex (which drives the button states) updates only after the async
// openPath completes, later than the path text: wait for the conjunction.
await page.waitForFunction(() => (document.querySelector('.toolbar-mid .path')?.textContent || '').includes('fixture.md') && document.querySelector('[data-testid="action-nav.forward"]')?.disabled === false)
const navBack = await navState()
await page.locator('[data-testid="action-nav.forward"]').click({ }).catch(() => {})
await page.waitForFunction(() => (document.querySelector('.toolbar-mid .path')?.textContent || '').includes('inc-2.md') && document.querySelector('[data-testid="action-nav.back"]')?.disabled === false)
const navForward = await navState()
await test.step('nav history: reload resets to fixture, open appends, back/forward walk it', async () => { expect.soft(navFixture.path === 'fixture.md' && navFixture.h1 === 'Glimpse fixture' && navFixture.backDisabled === true &&
    navDoc.path === 'inc-2.md' && navDoc.h1 === 'Included 2' && navDoc.backDisabled === false &&
    navBack.path === 'fixture.md' && navBack.h1 === 'Glimpse fixture' && navBack.forwardDisabled === false &&
    navForward.path === 'inc-2.md' && navForward.h1 === 'Included 2' && navForward.backDisabled === false, JSON.stringify({ navFixture, navDoc, navBack, navForward })).toBeTruthy() })

const pageErrs = pageErrors.length
await test.step('zero page errors', async () => { expect.soft(pageErrs === 0, pageErrors.slice(0, 3).join(' | ')).toBeTruthy() })
await test.step('benign RO notice at most once (no real churn)', async () => { expect.soft(benignRoNotices <= 1, `notices=${benignRoNotices}`).toBeTruthy() })
await test.step('zero external requests', async () => { expect.soft(external.length === 0, external.slice(0, 3).join(' | ')).toBeTruthy() })
})
