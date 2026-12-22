/**
 * Pure presentation helpers for the transient "current page" hint shown after
 * a Back or Forward press. Kept free of DOM and DSH imports so they can be
 * unit tested and embedded before the runtime.
 */

export const PAGE_HINT_PREFIX = '当前页面：'
export const BACK_UNAVAILABLE = '无法退回'
export const FORWARD_UNAVAILABLE = '无法前进'
const UNKNOWN_PAGE = '未知页面'
const SEPARATOR = ' · '

/** Collapse the whitespace a DOM node may carry so one label stays on one line. */
export function pagePart(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

/** Join the readable parts of a location, dropping empty and repeated parts. */
export function joinPageParts(...parts) {
  const result = []
  for (const part of parts.flat(Infinity)) {
    const text = pagePart(part)
    if (text === '' || result.includes(text)) continue
    result.push(text)
  }
  return result.join(SEPARATOR)
}

/**
 * A short, readable path for the hint: keep only the last segments and use
 * forward slashes. `D:\file\me\code\dsh-sidekey-control` becomes
 * `code/dsh-sidekey-control`, matching how a project is usually named.
 */
export function compactPath(value, keep = 2) {
  const raw = pagePart(value)
  if (raw === '') return ''
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '')
  if (normalized === '') return '/'
  const segments = normalized.split('/').filter((segment) => segment !== '')
  if (segments.length === 0) return normalized
  return segments.slice(-Math.max(1, keep)).join('/')
}

/**
 * Compose the toast copy. A successful move names the page that was reached.
 * A failed move names the page that is still shown and why the press had no
 * effect. Cancelled or still-queued work has no stable page yet, so it says
 * nothing.
 */
export function formatPageHint(description, direction, result) {
  if (result?.reason === 'cancelled' || result?.reason === 'queued') return undefined
  const body = pagePart(description) || UNKNOWN_PAGE
  const blocked = result?.moved === false
    ? (direction === 'forward' ? FORWARD_UNAVAILABLE : BACK_UNAVAILABLE)
    : ''
  return `${PAGE_HINT_PREFIX}${body}${blocked === '' ? '' : `（${blocked}）`}`
}
