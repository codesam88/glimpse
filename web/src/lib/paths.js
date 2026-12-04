// Pure path helpers for linking and opening local documents. Both POSIX and
// Windows separators are accepted so links resolve the same on every desktop.

export function dirname(p) {
  const s = String(p || '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  if (i < 0) return ''
  return s.slice(0, i)
}

export function normalizePath(p) {
  const leading = String(p || '').startsWith('/') ? '/' : ''
  const out = []
  for (const part of String(p || '').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') { out.pop(); continue }
    out.push(part)
  }
  return leading + out.join('/')
}

export function resolvePathAgainst(baseDir, href) {
  const clean = String(href || '').split('#')[0].split('?')[0]
  if (clean.startsWith('/')) return normalizePath(clean)
  const base = baseDir || ''
  return normalizePath((base ? base + '/' : '') + clean)
}
