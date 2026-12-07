// @ts-check
// Configurable key bindings registry (V1).
//
// Persistence shape (stored under localStorage / Tauri store key "keybindings"):
//   { "zoom.in": ["Ctrl+=", "Ctrl+numadd", "Ctrl+WheelUp"], ... }
// Each action id maps to an array of key spec strings. Overrides are merged
// over DEFAULT_BINDINGS (last-write-wins per action id).
//
// Key spec grammar: modifiers joined by "+" then a key token, e.g.
//   "Ctrl+S", "Alt+Shift+D", "Ctrl+WheelUp", "Ctrl+numadd".
// Modifiers: Ctrl, Alt, Shift, Meta (aliases: Control, Cmd, Super).
// Key tokens are matched case-insensitively against the normalized event key.

/**
 * @typedef {Record<string, string[]>} KeyBindings
 */

/** @type {KeyBindings} */
export const DEFAULT_BINDINGS = {
  'zoom.in': ['Ctrl+=', 'Ctrl+Shift+=', 'Ctrl+numadd', 'Ctrl+WheelUp'],
  'zoom.out': ['Ctrl+-', 'Ctrl+numsubtract', 'Ctrl+WheelDown'],
  'zoom.reset': ['Ctrl+0'],
  'sidebar.toggle': ['Ctrl+b'],
  'sidebar.tabOutline': ['Alt+1'],
  'sidebar.tabComments': ['Alt+2'],
  'review.highlight': ['Ctrl+h'],
  'review.comment': ['Ctrl+n'],
  'review.strike': ['Ctrl+d'],
  'review.insert': ['Ctrl+i'],
  'file.save': ['Ctrl+s'],
  'file.open': ['Ctrl+o'],
  'file.reload': ['Ctrl+r', 'F5'],
  'nav.back': ['Alt+Left'],
  'nav.forward': ['Alt+Right'],
  // App-level review undo/redo. Suppressed while focus is in a form field so
  // the field's own undo/redo handles typing.
  'review.undo': ['Ctrl+z'],
  'review.redo': ['Ctrl+Shift+z', 'Ctrl+y'],
  'review.acceptSel': ['Ctrl+Alt+a'],
  'review.rejectSel': ['Ctrl+Alt+r'],
  'review.acceptAll': ['Ctrl+Shift+a'],
  'review.rejectAll': ['Ctrl+Shift+r'],
}

/**
 * @returns {KeyBindings}
 */
export function getDefaults() {
  // deep copy
  /** @type {KeyBindings} */
  const out = {}
  for (const k of Object.keys(DEFAULT_BINDINGS)) out[k] = [...DEFAULT_BINDINGS[k]]
  return out
}

/** @type {Record<string, string>} */
const MODIFIER_ALIASES = {
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt',
  shift: 'shift',
  meta: 'meta', cmd: 'meta', super: 'meta', win: 'meta',
}

/**
 * @param {string} token
 * @returns {string}
 */
function normalizeKeyToken(token) {
  const t = String(token).trim()
  const lower = t.toLowerCase()
  if (lower === 'numadd' || lower === 'numpadadd') return 'numadd'
  if (lower === 'numsubtract' || lower === 'numpadsubtract') return 'numsubtract'
  if (lower === 'wheelup') return 'WheelUp'
  if (lower === 'wheeldown') return 'WheelDown'
  if (lower === 'space') return ' '
  if (lower === 'left' || lower === 'arrowleft') return 'ArrowLeft'
  if (lower === 'right' || lower === 'arrowright') return 'ArrowRight'
  if (lower === 'up' || lower === 'arrowup') return 'ArrowUp'
  if (lower === 'down' || lower === 'arrowdown') return 'ArrowDown'
  if (lower === 'escape') return 'Escape'
  if (lower === 'enter' || lower === 'return') return 'Enter'
  if (lower === '=' || lower === 'equal' || lower === 'plus') return '='
  if (lower === '-' || lower === 'minus') return '-'
  if (lower === '0') return '0'
  if (/^[a-z]$/.test(lower)) return lower
  return t
}

/**
 * @param {string} spec
 * @returns {{ mods: Record<string, boolean>, key: string | null }}
 */
function parseSpec(spec) {
  const parts = String(spec).split('+').map((s) => s.trim()).filter(Boolean)
  /** @type {Record<string, boolean>} */
  const mods = { ctrl: false, alt: false, shift: false, meta: false }
  let key = null
  for (const p of parts) {
    const m = MODIFIER_ALIASES[p.toLowerCase()]
    if (m) mods[m] = true
    else key = normalizeKeyToken(p)
  }
  return { mods, key }
}

/**
 * @param {any} e
 * @returns {{ ctrl: boolean, alt: boolean, shift: boolean, meta: boolean }}
 */
function eventModifiers(e) {
  return { ctrl: !!e.ctrlKey, alt: !!e.altKey, shift: !!e.shiftKey, meta: !!e.metaKey }
}

/**
 * @param {any} e
 * @returns {string | null}
 */
function eventKeyToken(e) {
  if (typeof WheelEvent !== 'undefined' && e instanceof WheelEvent) {
    return e.deltaY < 0 ? 'WheelUp' : 'WheelDown'
  }
  const code = e.code || ''
  if (code === 'NumpadAdd') return 'numadd'
  if (code === 'NumpadSubtract') return 'numsubtract'
  const key = e.key
  if (key === ' ') return ' '
  // '+' is '=' with Shift held on most layouts; unify so 'Ctrl+Shift+=' specs match
  if (key === '+') return '='
  if (/^[A-Z]$/.test(key) && !e.shiftKey) return key.toLowerCase()
  return key
}

/**
 * @param {any} a
 * @param {any} b
 * @returns {boolean}
 */
function modsEqual(a, b) {
  return a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.meta === b.meta
}

/**
 * @param {string} spec
 * @param {any} e
 * @returns {boolean}
 */
export function specMatchesEvent(spec, e) {
  const { mods, key } = parseSpec(spec)
  if (!key) return false
  const evMods = eventModifiers(e)
  if (!modsEqual(mods, evMods)) return false
  // wheel specs require ctrl by default; still compare modifiers above
  const isWheel = typeof WheelEvent !== 'undefined' && e instanceof WheelEvent
  if (key.startsWith('Wheel') && !isWheel) return false
  if (!key.startsWith('Wheel') && isWheel) return false
  const evKey = eventKeyToken(e)
  if (evKey == null) return false
  return evKey === key || String(evKey).toLowerCase() === String(key).toLowerCase()
}

/**
 * @param {KeyBindings} bindings
 * @param {any} e
 * @returns {string | null}
 */
export function findAction(bindings, e) {
  for (const actionId of Object.keys(bindings || {})) {
    const specs = bindings[actionId]
    if (!Array.isArray(specs)) continue
    for (const spec of specs) {
      if (specMatchesEvent(spec, e)) return actionId
    }
  }
  return null
}

/**
 * @param {KeyBindings} base
 * @param {any} overrides
 * @returns {KeyBindings}
 */
export function mergeBindings(base, overrides) {
  /** @type {KeyBindings} */
  const out = {}
  for (const k of Object.keys(base || {})) out[k] = [...(base[k] || [])]
  if (overrides && typeof overrides === 'object') {
    for (const k of Object.keys(overrides)) {
      // Stored profiles can predate a retired action. Only ids the registry
      // still knows about may enter the live map, so getKeybindings() can
      // never resurrect a removed chord.
      if (!Object.prototype.hasOwnProperty.call(out, k)) continue
      out[k] = Array.isArray(overrides[k]) ? [...overrides[k]] : (overrides[k] ? [overrides[k]] : [])
    }
  }
  return out
}