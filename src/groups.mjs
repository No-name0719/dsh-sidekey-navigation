/**
 * Pure helpers for reading "selection groups" (tab rows) without any DOM access.
 *
 * A selection group is a row of peer controls in which one control is the current
 * choice. Three ways of knowing the current choice are supported, strongest first:
 *
 * 1. explicit state  — `aria-selected` / `aria-current` / `aria-pressed` / `aria-checked`
 *    (radio-like roles) / `data-state="active"` / `data-active="true"`;
 * 2. class outlier    — every peer carries the same class tokens except exactly one,
 *    which is how CSS-module based tabs usually mark the current choice;
 * 3. nothing          — the row is ignored.
 *
 * Case 2 is never trusted on sight; the runtime confirms it by observing that a
 * click on a peer moves the outlier to that peer without changing the labels.
 */

/** Class + inline-style signature of one control, insensitive to token order. */
export function signatureOf(classTokens, inlineStyle = '') {
  const tokens = [...new Set(classTokens.filter((token) => token.length > 0))].sort()
  return tokens.join(' ') + '|' + String(inlineStyle ?? '').trim()
}

/**
 * Index of the single control whose signature differs from a clear majority.
 * Returns -1 when every signature is equal, when the majority is tied, or when
 * more than one control differs.
 */
export function outlierIndex(signatures) {
  const counts = new Map()
  for (const signature of signatures) counts.set(signature, (counts.get(signature) ?? 0) + 1)
  if (counts.size < 2) return -1
  let modeCount = 0
  let tied = false
  for (const count of counts.values()) {
    if (count > modeCount) {
      modeCount = count
      tied = false
    } else if (count === modeCount) {
      tied = true
    }
  }
  if (tied || modeCount < 2) return -1
  const mode = [...counts.entries()].find(([, count]) => count === modeCount)[0]
  let found = -1
  for (let index = 0; index < signatures.length; index++) {
    if (signatures[index] === mode) continue
    if (found !== -1) return -1
    found = index
  }
  return found
}

/**
 * Stable part of a label: digits, whitespace, punctuation and symbols removed.
 * `"已安装 (13)"` and `"已安装 (14)"` share the skeleton `"已安装"`, so a counter
 * badge never turns the same tab into a different location.
 */
export function skeleton(label) {
  return String(label ?? '').replace(/[\d\s\p{P}\p{S}]+/gu, '')
}

/** Identity of a peer set that ignores counters and order. */
export function skeletonKey(labels) {
  return labels.map(skeleton).sort().join('\u0000')
}

/**
 * Short, stable identity of a row derived from its labels: counters and order
 * are ignored, so the same row keeps the same key while rows around it come
 * and go. Two different rows with the same labels share a signature; callers
 * disambiguate those by document order.
 */
export function rowSignature(labels) {
  const text = skeletonKey(labels)
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36).padStart(7, '0')
}

/**
 * Resolve a wanted label against a group's current labels: exact match first,
 * then a skeleton match that is unique in the group. Returns -1 otherwise.
 */
export function matchLabel(labels, wanted) {
  const exact = labels.indexOf(wanted)
  if (exact !== -1) return exact
  const value = skeleton(wanted)
  if (value === '') return -1
  let found = -1
  for (let index = 0; index < labels.length; index++) {
    if (skeleton(labels[index]) !== value) continue
    if (found !== -1) return -1
    found = index
  }
  return found
}

const CURRENT_VALUES = new Set(['page', 'true', 'step', 'location'])
const CONVERSATION_VIEWS = 'conversation.views'

/**
 * Explicit "this control is the current choice" state.
 * @param getAttribute - attribute reader of one element (the control or its single-child wrapper)
 * @returns the attribute that marks the control, or undefined when none does
 */
export function onMarker(getAttribute) {
  if (getAttribute('aria-selected') === 'true') return 'aria-selected'
  const current = getAttribute('aria-current')
  if (current !== null && CURRENT_VALUES.has(current)) return 'aria-current'
  if (getAttribute('aria-pressed') === 'true') return 'aria-pressed'
  const role = getAttribute('role')
  if (getAttribute('aria-checked') === 'true' && (role === 'radio' || role === 'option' || role === 'menuitemradio')) {
    return 'aria-checked'
  }
  if (getAttribute('data-state') === 'active') return 'data-state'
  if (getAttribute('data-active') === 'true') return 'data-active'
  return undefined
}

/**
 * Whether two routes denote the same location once counter badges are ignored.
 * @param isSkeletonUnique - tells whether a skeleton identifies one control in its group;
 *   a shared skeleton (for example two tabs both called "任务 1"/"任务 2") must match exactly.
 */
export function routesEquivalent(previous, next, isSkeletonUnique) {
  if (previous === undefined || next === undefined) return false
  if (previous.panelId !== next.panelId || previous.sessionId !== next.sessionId) return false
  if (JSON.stringify(sortDeep(previous.pluginView ?? null)) !== JSON.stringify(sortDeep(next.pluginView ?? null))) return false
  const left = previous.tabs ?? {}
  const right = next.tabs ?? {}
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  // An unsent blank Session hides its header view tabs; the first delivery
  // shows the view row for the very same Session. That is one location.
  const blankToActive = previous.panelId === 'conversation' && previous.sessionId !== undefined
    && ((leftKeys.length === 0 && rightKeys.length === 1 && rightKeys[0] === CONVERSATION_VIEWS)
      || (rightKeys.length === 0 && leftKeys.length === 1 && leftKeys[0] === CONVERSATION_VIEWS))
  if (!blankToActive) {
    const keys = new Set([...leftKeys, ...rightKeys])
    for (const key of keys) {
      if (!Object.hasOwn(left, key) || !Object.hasOwn(right, key)) return false
      if (left[key] === right[key]) continue
      const value = skeleton(left[key])
      if (value === '' || value !== skeleton(right[key])) return false
      if (isSkeletonUnique(key, value) !== true) return false
    }
  }
  return JSON.stringify(sortDeep(previous.surfaces ?? {})) === JSON.stringify(sortDeep(next.surfaces ?? {}))
}

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep)
  if (value !== null && typeof value === 'object') {
    const result = {}
    for (const key of Object.keys(value).sort()) result[key] = sortDeep(value[key])
    return result
  }
  return value
}
