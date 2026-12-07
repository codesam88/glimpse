import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import {
  PRESETS,
  DEFAULT_PRESET,
  PRESET_LABELS,
  normalizePreset,
  normalizeStoredDark,
  resolveAppearance,
  systemPrefersDark,
  isLegacyDarkTheme,
  applyAppearance,
} from './appearance.js'

// Appearance laws (spec: three registered presets × independent dark mode).

describe('preset registry laws', () => {
  it('exactly the three registered presets, default included, labels complete', () => {
    expect(PRESETS).toEqual(['cerberus', 'rosepine', 'terminus'])
    expect(new Set(PRESETS).size).toBe(PRESETS.length)
    expect(PRESETS).toContain(DEFAULT_PRESET)
    for (const p of PRESETS) expect(PRESET_LABELS[p]?.length).toBeGreaterThan(0)
  })

  it('normalizePreset is total and idempotent', () => {
    fc.assert(fc.property(fc.string(), (id) => {
      const a = normalizePreset(id)
      const b = normalizePreset(a)
      return PRESETS.includes(a) && a === b
    }), { numRuns: 300 })
  })

  it('normalizePreset keeps a registered preset unchanged', () => {
    fc.assert(fc.property(fc.constantFrom(...PRESETS), (id) => normalizePreset(id) === id), { numRuns: 50 })
  })

  it('unknown/blank/non-string ids fall back to the default preset', () => {
    for (const id of ['', 'github-light', 'github-dark', null, undefined, 42, {}, []]) {
      expect(normalizePreset(id)).toBe(DEFAULT_PRESET)
    }
  })
})

describe('legacy settings migration laws', () => {
  it('pre-preset dark theme ids map to dark mode, light ones do not', () => {
    for (const id of ['github-dark', 'vs-dark', 'discord']) expect(isLegacyDarkTheme(id)).toBe(true)
    for (const id of ['github-light', 'vs-light', 'cerberus', '', null, 1]) expect(isLegacyDarkTheme(id)).toBe(false)
  })

  it('isLegacyDarkTheme is total (never throws)', () => {
    fc.assert(fc.property(fc.anything(), (v) => typeof isLegacyDarkTheme(v) === 'boolean'), { numRuns: 300 })
  })
})

describe('appearance source laws (system default vs manual override)', () => {
  it('normalizeStoredDark maps stored values to boolean|null and is total', () => {
    fc.assert(fc.property(fc.anything(), (v) => {
      const out = normalizeStoredDark(v)
      return out === null || typeof out === 'boolean'
    }), { numRuns: 500 })
    expect(normalizeStoredDark(true)).toBe(true)
    expect(normalizeStoredDark('true')).toBe(true)
    expect(normalizeStoredDark(false)).toBe(false)
    expect(normalizeStoredDark('false')).toBe(false)
    for (const v of [null, undefined, '', 'yes', 'dark', 0, 1, {}, []]) {
      expect(normalizeStoredDark(v)).toBe(null)
    }
  })

  it('a stored manual choice wins over the OS signal', () => {
    fc.assert(fc.property(fc.boolean(), (os) => {
      for (const stored of [true, 'true']) {
        const r = resolveAppearance(stored, os)
        if (r.dark !== true || r.source !== 'manual') return false
      }
      for (const stored of [false, 'false']) {
        const r = resolveAppearance(stored, os)
        if (r.dark !== false || r.source !== 'manual') return false
      }
      return true
    }), { numRuns: 100 })
  })

  it('with no stored choice the OS signal is the default (source system)', () => {
    fc.assert(fc.property(fc.boolean(), (os) => {
      for (const stored of [null, undefined, '', 'yes', 0, 1, {}, []]) {
        const r = resolveAppearance(stored, os)
        if (r.dark !== os || r.source !== 'system') return false
      }
      return true
    }), { numRuns: 100 })
  })

  it('resolveAppearance is total (never throws, boolean dark, known source)', () => {
    fc.assert(fc.property(fc.anything(), fc.anything(), (stored, os) => {
      const r = resolveAppearance(stored, os)
      return typeof r.dark === 'boolean' && (r.source === 'manual' || r.source === 'system')
    }), { numRuns: 500 })
  })

  it('systemPrefersDark is total (boolean, never throws)', () => {
    fc.assert(fc.property(fc.constant(null), () => typeof systemPrefersDark() === 'boolean'), { numRuns: 10 })
    expect(typeof systemPrefersDark()).toBe('boolean')
  })
})

describe('applyAppearance contract (no DOM)', () => {
  it('echoes a normalized preset and a boolean mode for any input', () => {
    fc.assert(fc.property(fc.string(), fc.anything(), (preset, dark) => {
      const out = applyAppearance({ preset, dark })
      return PRESETS.includes(out.preset) && typeof out.dark === 'boolean'
    }), { numRuns: 200 })
  })
})
