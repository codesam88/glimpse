// @ts-check
// Pure guard decisions shared by the runtime include filler (App.fillIncludes).
//
// Inclusion reads happen against the DOM and the filesystem, but the policy —
// cycle detection, depth limit, size cap, .mmd fencing — lives here so the
// guard matrix can be tested without a live document or Tauri host.

export const INCLUDE_MAX_DEPTH = 5
export const INCLUDE_MAX_BYTES = 512 * 1024

/**
 * Reject a path that is already in the ancestor chain or sits past the depth
 * limit. Returns the error text the include block shows, or null.
 *
 * @param {string} resolved
 * @param {{ has(value: string): boolean }} visited
 * @param {number} depth
 * @param {number} [maxDepth]
 * @returns {string | null}
 */
export function includeTraversalError(resolved, visited, depth, maxDepth = INCLUDE_MAX_DEPTH) {
  if (visited && typeof visited.has === 'function' && visited.has(resolved)) {
    return 'cycle: ' + resolved
  }
  if (depth >= maxDepth) return 'max depth exceeded: ' + resolved
  return null
}

/**
 * Reject content past the byte cap. The check is inclusive: exactly maxBytes
 * is still readable.
 *
 * @param {string} resolved
 * @param {string} content
 * @param {number} [maxBytes]
 * @returns {string | null}
 */
export function includeSizeError(resolved, content, maxBytes = INCLUDE_MAX_BYTES) {
  return String(content == null ? '' : content).length > maxBytes ? 'file too large: ' + resolved : null
}

/**
 * .mmd includes render as a mermaid fence; everything else is embedded as-is.
 *
 * @param {string} resolved
 * @param {string} content
 * @returns {string}
 */
export function includeInnerMarkdown(resolved, content) {
  const ext = (String(resolved).split('.').pop() || '').toLowerCase()
  return ext === 'mmd' ? '```mermaid\n' + String(content) + '\n```' : String(content)
}

/**
 * Directory the included file's own links resolve against. Keeps the trailing
 * separator because resolvePathAgainst trims it during normalization.
 *
 * @param {string} resolved
 * @returns {string}
 */
export function includeNestedBaseDir(resolved) {
  return String(resolved).replace(/[^/\\]*$/, '') || ''
}
