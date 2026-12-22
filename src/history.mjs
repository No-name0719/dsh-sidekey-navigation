/**
 * In-memory navigation history and asynchronous travel.
 *
 * This module has no DOM or DSH dependency. A route is a plain JSON value that
 * names a restorable UI location; its canonical serialization is its identity.
 */

function canonicalize(value, seen) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Navigation coordinates must be finite numbers')
    return value
  }
  if (typeof value !== 'object') {
    throw new TypeError(`Unsupported navigation coordinate: ${typeof value}`)
  }
  if (seen.has(value)) throw new TypeError('Navigation coordinates must not contain cycles')
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => item === undefined ? null : canonicalize(item, seen))
    }
    const result = {}
    for (const key of Object.keys(value).sort()) {
      const item = value[key]
      if (item === undefined) continue
      result[key] = canonicalize(item, seen)
    }
    return result
  } finally {
    seen.delete(value)
  }
}

/** Stable identity for a plain route regardless of object key insertion order. */
export function canonicalKey(route) {
  return JSON.stringify(canonicalize(route, new Set()))
}

/** Detach a route from mutable caller-owned objects while enforcing JSON coordinates. */
export function cloneRoute(route) {
  return JSON.parse(JSON.stringify(canonicalize(route, new Set())))
}

/**
 * A bounded browser-like timeline. `record()` appends after detaching from the
 * caller, drops any forward branch, and coalesces repeated locations.
 */
export class NavigationHistory {
  constructor({ limit = 50 } = {}) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('Navigation history limit must be a positive integer')
    }
    this.limit = limit
    this.entries = []
    this.index = -1
  }

  get current() {
    return this.index < 0 ? undefined : this.entries[this.index]
  }

  get canGoBack() {
    return this.index > 0
  }

  get canGoForward() {
    return this.index >= 0 && this.index < this.entries.length - 1
  }

  /**
   * Record a location.
   * - `replace` updates the current entry without touching the forward branch.
   * - otherwise an equal current location is a no-op and a new location drops
   *   the forward branch before appending.
   */
  record(route, { replace = false } = {}) {
    const key = canonicalKey(route)
    const entry = { key, route: cloneRoute(route) }
    if (this.index < 0) {
      this.entries = [entry]
      this.index = 0
      return { kind: 'recorded', entry }
    }
    if (key === this.current.key) {
      if (!replace) return { kind: 'same', entry: this.current }
      this.entries[this.index] = entry
      return { kind: 'replaced', entry }
    }
    if (replace) {
      this.entries[this.index] = entry
      return { kind: 'replaced', entry }
    }
    if (this.index < this.entries.length - 1) {
      this.entries = this.entries.slice(0, this.index + 1)
    }
    this.entries.push(entry)
    if (this.entries.length > this.limit) {
      this.entries.splice(0, this.entries.length - this.limit)
    }
    this.index = this.entries.length - 1
    return { kind: 'recorded', entry }
  }

  /** Candidate indexes for one travel, nearest first. */
  candidates(direction) {
    if (direction !== -1 && direction !== 1) throw new RangeError('direction must be -1 or 1')
    const result = []
    if (direction === -1) {
      for (let i = this.index - 1; i >= 0; i--) result.push(i)
    } else {
      for (let i = this.index + 1; i < this.entries.length; i++) result.push(i)
    }
    return result
  }

  /** Commit an index only after its location has been restored successfully. */
  commit(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.entries.length) {
      throw new RangeError('Cannot commit an index outside the history timeline')
    }
    this.index = index
  }

  snapshot() {
    return {
      index: this.index,
      limit: this.limit,
      entries: this.entries.map((entry) => ({ key: entry.key, route: cloneRoute(entry.route) })),
    }
  }
}

/**
 * Drives asynchronous back/forward travel. A candidate restores without
 * changing the timeline cursor first; invalid candidates are skipped. Only a
 * successful restore commits the cursor. A new travel or `cancel()` aborts
 * the active restore and makes its late completion ineligible to commit.
 * An optional `isRedundant` predicate lets the owner skip candidates that
 * would leave the page looking exactly as it already does.
 */
export class HistoryNavigator {
  constructor(history, { restore, onChange = () => {}, isRedundant = null } = {}) {
    if (!(history instanceof NavigationHistory)) throw new TypeError('history must be a NavigationHistory')
    if (typeof restore !== 'function') throw new TypeError('restore must be a function')
    if (isRedundant !== null && typeof isRedundant !== 'function') {
      throw new TypeError('isRedundant must be a function or null')
    }
    this.history = history
    this.restore = restore
    this.onChange = onChange
    this.isRedundant = isRedundant
    this.active = null
  }

  get busy() {
    return this.active !== null
  }

  cancel() {
    const active = this.active
    if (active === null) return
    this.active = null
    active.abort()
  }

  /** @param {-1 | 1} direction */
  async travel(direction) {
    const indices = this.history.candidates(direction)
    this.cancel()
    if (indices.length === 0) {
      return { moved: false, reason: 'exhausted' }
    }
    const controller = new AbortController()
    this.active = controller
    let lastError
    const skipped = []
    try {
      for (const index of indices) {
        if (controller.signal.aborted) return { moved: false, reason: 'cancelled', index: this.history.index }
        const route = cloneRoute(this.history.entries[index].route)
        if (this.isRedundant !== null) {
          let redundant = false
          try {
            redundant = (await this.isRedundant(route, {
              signal: controller.signal,
              index,
              direction,
            })) === true
          } catch {
            redundant = false
          }
          if (controller.signal.aborted) return { moved: false, reason: 'cancelled', index: this.history.index }
          if (redundant) {
            skipped.push(index)
            continue
          }
        }
        let restored = false
        try {
          restored = (await this.restore(route, {
            signal: controller.signal,
            index,
            direction,
          })) === true
        } catch (error) {
          lastError = error
          restored = false
        }
        if (controller.signal.aborted) return { moved: false, reason: 'cancelled', index: this.history.index }
        if (restored) {
          this.history.commit(index)
          return {
            moved: true,
            reason: 'moved',
            index,
            skipped,
            ...(lastError === undefined ? {} : { skippedErrors: lastError }),
          }
        }
      }
      return {
        moved: false,
        reason: 'unavailable',
        index: this.history.index,
        skipped,
        ...(lastError === undefined ? {} : { error: lastError }),
      }
    } finally {
      if (this.active === controller) {
        this.active = null
        this.onChange(this.history.snapshot())
      }
    }
  }

  back() {
    return this.travel(-1)
  }

  forward() {
    return this.travel(1)
  }
}
