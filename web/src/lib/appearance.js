// Appearance: the app has exactly two independent inputs.
//
//   preset  — one of the registered Skeleton presets (index.html + app.css)
//   dark    — a boolean mode, mapped to `data-mode` which drives every
//             `[data-mode=dark]` rule (including Skeleton's color-scheme)
//
// `data-theme` selects the preset; `data-mode` selects light/dark. Nothing
// else (no `html.dark` class, no inline color-scheme, no per-theme CSS vars).

import lightHljs from 'highlight.js/styles/github.css?raw'
import darkHljs from 'highlight.js/styles/github-dark.css?raw'

export const PRESETS = ['cerberus', 'rosepine', 'terminus']
export const DEFAULT_PRESET = 'cerberus'

/** Menu labels; every registered preset must have one. */
export const PRESET_LABELS = {
  cerberus: 'Cerberus',
  rosepine: 'Rose Pine',
  terminus: 'Terminus',
}

/**
 * Total: any unknown id maps to the default preset.
 * @param {unknown} id
 * @returns {string}
 */
export function normalizePreset(id) {
  return typeof id === 'string' && PRESETS.includes(id) ? id : DEFAULT_PRESET
}

// Settings written by the pre-preset build stored a theme id here. Their
// darkness is preserved so an upgrade does not silently flip a user's mode.
const LEGACY_DARK_THEMES = ['github-dark', 'vs-dark', 'discord']

/**
 * @param {unknown} id
 * @returns {boolean}
 */
export function isLegacyDarkTheme(id) {
  return typeof id === 'string' && LEGACY_DARK_THEMES.includes(id)
}

/**
 * Write the appearance to <html>. The only DOM writer for preset/mode:
 * CSS (Skeleton's color-scheme rule) derives `color-scheme` from `data-mode`.
 * @param {{ preset?: string, dark?: boolean }} appearance
 * @returns {{ preset: string, dark: boolean }}
 */
export function applyAppearance({ preset, dark } = {}) {
  const next = { preset: normalizePreset(preset), dark: !!dark }
  if (typeof document === 'undefined') return next
  const root = document.documentElement
  root.setAttribute('data-theme', next.preset)
  root.setAttribute('data-mode', next.dark ? 'dark' : 'light')
  applySyntaxTheme(next.dark)
  return next
}

/**
 * highlight.js has one light and one dark stylesheet; the reading view shows
 * whichever matches the current mode.
 * @param {boolean} dark
 */
export function applySyntaxTheme(dark) {
  let style = document.getElementById('hljs-theme')
  if (!style) {
    style = document.createElement('style')
    style.id = 'hljs-theme'
    document.head.appendChild(style)
  }
  style.textContent = dark ? darkHljs : lightHljs
}
