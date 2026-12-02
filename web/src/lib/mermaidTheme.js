// Derive the mermaid palette from the active preset at render time.
//
// There are no per-theme mermaid maps any more: every render reads the real
// preset tokens (`--color-surface-*`, `--color-primary-*`, …) off the live
// computed style and converts them to hex, which is what mermaid/khroma
// understand. Light and dark pick different token ends, so the palette is
// recomputed on every render and follows any preset (including future ones).

// [light token, dark token] per mermaid theme variable. Only base preset
// tokens are used: they are concrete colours in every preset block (the
// `*-50-950` pairings resolve through var() and are not directly parseable).
const COLOR_TOKENS = {
  // Root canvas (mermaid paints the SVG background from `background`).
  background: ['--color-surface-50', '--color-surface-950'],
  // Flowchart nodes.
  primaryColor: ['--color-surface-100', '--color-surface-900'],
  primaryTextColor: ['--color-surface-950', '--color-surface-50'],
  primaryBorderColor: ['--color-surface-300', '--color-surface-700'],
  // Secondary + tertiary node roles.
  secondaryColor: ['--color-surface-200', '--color-surface-800'],
  secondaryTextColor: ['--color-surface-950', '--color-surface-50'],
  secondaryBorderColor: ['--color-surface-300', '--color-surface-700'],
  tertiaryColor: ['--color-surface-50', '--color-surface-950'],
  tertiaryTextColor: ['--color-surface-950', '--color-surface-50'],
  tertiaryBorderColor: ['--color-surface-300', '--color-surface-700'],
  // Edges + labels.
  lineColor: ['--color-surface-500', '--color-surface-400'],
  textColor: ['--color-surface-950', '--color-surface-50'],
  mainBkg: ['--color-surface-50', '--color-surface-950'],
  nodeBorder: ['--color-surface-300', '--color-surface-700'],
  clusterBkg: ['--color-surface-100', '--color-surface-900'],
  clusterBorder: ['--color-surface-300', '--color-surface-700'],
  titleColor: ['--color-surface-950', '--color-surface-50'],
  edgeLabelBackground: ['--color-surface-50', '--color-surface-950'],
  // Sequence diagrams.
  actorBkg: ['--color-primary-100', '--color-primary-900'],
  actorTextColor: ['--color-surface-950', '--color-surface-50'],
  actorBorder: ['--color-primary-300', '--color-primary-700'],
  actorLineColor: ['--color-primary-300', '--color-primary-700'],
  activationBkgColor: ['--color-primary-200', '--color-primary-800'],
  activationBorderColor: ['--color-primary-400', '--color-primary-600'],
  sequenceNumberColor: ['--color-surface-950', '--color-surface-50'],
  noteBkgColor: ['--color-warning-100', '--color-warning-950'],
  noteBorderColor: ['--color-warning-400', '--color-warning-600'],
  noteTextColor: ['--color-surface-950', '--color-surface-50'],
}

const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)))

function srgbFromLinear(c) {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  return clamp255(v * 255)
}

/**
 * Parse `#rgb`/`#rrggbb`, `rgb()`/`rgba()` or `oklch()` into sRGB channels.
 * @param {string} value
 * @returns {{ r: number, g: number, b: number } | null}
 */
export function parseColor(value) {
  const s = String(value || '').trim().toLowerCase()
  if (!s) return null
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/)
  if (hex) {
    const h = hex[1]
    if (h.length === 3) {
      return { r: parseInt(h[0] + h[0], 16), g: parseInt(h[1] + h[1], 16), b: parseInt(h[2] + h[2], 16) }
    }
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) }
  }
  const rgb = s.match(/^rgba?\(([^)]+)\)$/)
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean)
    if (parts.length < 3) return null
    const ch = parts.slice(0, 3).map((p) => {
      const n = parseFloat(p)
      return clamp255(p.endsWith('%') ? (n / 100) * 255 : n)
    })
    return { r: ch[0], g: ch[1], b: ch[2] }
  }
  const ok = s.match(/^oklch\(([^)]+)\)$/)
  if (ok) {
    const parts = ok[1].split(/[\s/]+/).filter(Boolean)
    if (parts.length < 3) return null
    const num = (p, scale) => (p === 'none' ? 0 : p.endsWith('%') ? (parseFloat(p) / 100) * scale : parseFloat(p))
    const l = num(parts[0], 1)
    const c = num(parts[1], 1)
    const h = num(parts[2], 360)
    if (![l, c, h].every((n) => Number.isFinite(n))) return null
    return oklchToRgb(l, c, h)
  }
  return null
}

/**
 * OKLCH → sRGB (Björn Ottosson's conversion, standard matrices).
 * @param {number} l lightness 0..1
 * @param {number} c chroma
 * @param {number} h hue degrees
 * @returns {{ r: number, g: number, b: number }}
 */
export function oklchToRgb(l, c, h) {
  const rad = (h * Math.PI) / 180
  const a = c * Math.cos(rad)
  const b = c * Math.sin(rad)
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b
  const s_ = l - 0.0894841775 * a - 1.291485548 * b
  const L = l_ * l_ * l_
  const M = m_ * m_ * m_
  const S = s_ * s_ * s_
  return {
    r: srgbFromLinear(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    g: srgbFromLinear(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    b: srgbFromLinear(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  }
}

/**
 * @param {{ r: number, g: number, b: number }} rgb
 * @returns {string}
 */
export function rgbToHex({ r, g, b }) {
  const hex = (v) => clamp255(v).toString(16).padStart(2, '0')
  return '#' + hex(r) + hex(g) + hex(b)
}

/**
 * @param {string} value
 * @returns {string | null} `#rrggbb` or null when the value is not a colour
 */
export function colorToHex(value) {
  const rgb = parseColor(value)
  return rgb ? rgbToHex(rgb) : null
}

/**
 * Read one preset token off the live document and return it as hex.
 * Uses a probe element so tokens that resolve through var()/light-dark()
 * still produce a single concrete colour.
 * @param {string} name custom property name, e.g. '--color-surface-50'
 * @returns {string | null}
 */
export function readToken(name) {
  if (typeof document === 'undefined' || !document.documentElement) return null
  const root = document.documentElement
  const raw = getComputedStyle(root).getPropertyValue(name).trim()
  if (!raw) return null
  const direct = colorToHex(raw)
  if (direct) return direct
  const probe = document.createElement('div')
  probe.style.display = 'none'
  probe.style.color = `var(${name})`
  root.appendChild(probe)
  const resolved = getComputedStyle(probe).color
  probe.remove()
  return colorToHex(resolved)
}

/**
 * Pure derivation: `read` returns `#rrggbb` or null for a token name.
 * Returns null when any required token is missing, so callers can fall back
 * to mermaid's built-in theme rather than paint an invisible diagram.
 * @param {{ dark: boolean, read: (name: string) => string | null }} options
 * @returns {Record<string, string | boolean | number> | null}
 */
export function deriveMermaidTheme({ dark, read }) {
  /** @type {Record<string, string | boolean | number>} */
  const vars = { darkMode: !!dark }
  for (const [key, [lightToken, darkToken]] of Object.entries(COLOR_TOKENS)) {
    const hex = read(dark ? darkToken : lightToken)
    if (!hex) return null
    vars[key] = hex
  }
  vars.fontSize = '16px'
  return vars
}

/**
 * Cache key for rendered diagrams: preset + mode, so a switch re-renders.
 * @returns {string}
 */
export function appearanceKey() {
  if (typeof document === 'undefined' || !document.documentElement) return 'cerberus:light'
  const data = document.documentElement.dataset || {}
  return `${data.theme || 'cerberus'}:${data.mode || 'light'}`
}

/**
 * Mermaid initialize() config for the current appearance. Re-read on every
 * render so mode flips and preset switches take effect immediately.
 * @returns {Record<string, any>}
 */
export function getMermaidConfig() {
  const dark = typeof document !== 'undefined' && document.documentElement?.dataset?.mode === 'dark'
  const base = {
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
  }
  const themeVariables = typeof document === 'undefined' ? null : deriveMermaidTheme({ dark, read: readToken })
  if (!themeVariables) {
    // Degraded but readable: mermaid's own palette for the mode.
    return { ...base, theme: dark ? 'dark' : 'default' }
  }
  return { ...base, theme: 'base', themeVariables }
}
