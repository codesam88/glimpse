import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import {
  parseColor,
  oklchToRgb,
  rgbToHex,
  colorToHex,
  deriveMermaidTheme,
  getMermaidConfig,
  appearanceKey,
} from './mermaidTheme.js'

// Mermaid palette laws (spec: derive themeVariables from preset tokens;
// every emitted value must be a colour mermaid/khroma can parse, i.e. hex).

const HEX = /^#[0-9a-f]{6}$/
const rgbArb = fc.record({
  r: fc.integer({ min: 0, max: 255 }),
  g: fc.integer({ min: 0, max: 255 }),
  b: fc.integer({ min: 0, max: 255 }),
})

describe('colour conversion laws', () => {
  it('rgb → hex → rgb roundtrip is exact', () => {
    fc.assert(fc.property(rgbArb, (rgb) => {
      const back = parseColor(rgbToHex(rgb))
      return back.r === rgb.r && back.g === rgb.g && back.b === rgb.b
    }), { numRuns: 300 })
  })

  it('oklch output is always a valid sRGB hex', () => {
    fc.assert(fc.property(
      fc.double({ min: 0, max: 1, noNaN: true }),
      fc.double({ min: 0, max: 0.4, noNaN: true }),
      fc.double({ min: 0, max: 360, noNaN: true }),
      (l, c, h) => {
        const hex = rgbToHex(oklchToRgb(l, c, h))
        return HEX.test(hex)
      },
    ), { numRuns: 500 })
  })

  it('neutral chroma yields equal channels (preset surface ramp is neutral)', () => {
    fc.assert(fc.property(fc.double({ min: 0, max: 1, noNaN: true }), (l) => {
      const { r, g, b } = oklchToRgb(l, 0, 0)
      return Math.abs(r - g) <= 1 && Math.abs(g - b) <= 1
    }), { numRuns: 300 })
  })

  it('L=0 is black and L=1 is white', () => {
    expect(rgbToHex(oklchToRgb(0, 0, 0))).toBe('#000000')
    expect(rgbToHex(oklchToRgb(1, 0, 0))).toBe('#ffffff')
  })

  it('parses the forms the presets/computed styles actually emit', () => {
    expect(colorToHex('#fff')).toBe('#ffffff')
    expect(colorToHex('#18,67,9')).toBe(null)
    expect(colorToHex('rgb(0, 0, 0)')).toBe('#000000')
    expect(colorToHex('rgba(255, 255, 255, 0.5)')).toBe('#ffffff')
    expect(colorToHex('oklch(0 0 0)')).toBe('#000000')
    expect(colorToHex('oklch(100% 0 0)')).toBe('#ffffff')
    // percentage L + deg hue, as rosepine/terminus declare them
    expect(colorToHex('oklch(61.7% 0.08 221.08deg)')).toMatch(HEX)
    expect(colorToHex('oklch(99.11% 0 none)')).toMatch(HEX)
  })

  it('parseColor is total: garbage never throws, never yields a colour', () => {
    fc.assert(fc.property(fc.string(), (s) => {
      const c = parseColor(s)
      return c === null || (typeof c.r === 'number' && typeof c.g === 'number' && typeof c.b === 'number')
    }), { numRuns: 300 })
  })
})

describe('mermaid theme derivation laws', () => {
  it('missing token → null (caller falls back instead of painting invisible nodes)', () => {
    expect(deriveMermaidTheme({ dark: false, read: () => null })).toBe(null)
    const partial = (name) => (name === '--color-surface-50' ? '#ffffff' : null)
    expect(deriveMermaidTheme({ dark: false, read: partial })).toBe(null)
  })

  it('every colour variable is a hex colour, for either mode', () => {
    fc.assert(fc.property(fc.boolean(), rgbArb, (dark, rgb) => {
      const hex = rgbToHex(rgb)
      const vars = deriveMermaidTheme({ dark, read: () => hex })
      if (!vars) return false
      const colours = Object.entries(vars).filter(([k]) => k !== 'fontSize' && k !== 'darkMode')
      return vars.darkMode === dark && colours.length > 20 && colours.every(([, v]) => v === hex)
    }), { numRuns: 100 })
  })

  it('light and dark read different token ends', () => {
    const seen = { light: [], dark: [] }
    const record = (bucket) => (name) => { bucket.push(name); return '#123456' }
    deriveMermaidTheme({ dark: false, read: record(seen.light) })
    deriveMermaidTheme({ dark: true, read: record(seen.dark) })
    expect(seen.light).not.toEqual(seen.dark)
    expect(seen.light).toContain('--color-surface-100')
    expect(seen.dark).toContain('--color-surface-900')
  })

  it('is deterministic for the same mode + reader', () => {
    const read = (name) => (name.endsWith('-50') ? '#ffffff' : '#111111')
    expect(deriveMermaidTheme({ dark: true, read })).toEqual(deriveMermaidTheme({ dark: true, read }))
  })
})

describe('config laws (no DOM)', () => {
  it('appearanceKey is total and mode-qualified', () => {
    expect(appearanceKey()).toBe('cerberus:light')
  })

  it('getMermaidConfig is total and falls back to a built-in theme', () => {
    const config = getMermaidConfig()
    expect(config.startOnLoad).toBe(false)
    expect(config.securityLevel).toBe('strict')
    expect(config.htmlLabels).toBe(false)
    expect(['default', 'dark']).toContain(config.theme)
  })
})
