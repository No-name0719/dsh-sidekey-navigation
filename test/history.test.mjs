import test from 'node:test'
import assert from 'node:assert/strict'
import { NavigationHistory, HistoryNavigator, canonicalKey, cloneRoute } from '../src/history.mjs'

const page = (panelId, extra = {}) => ({ panelId, ...extra })

test('canonical identity sorts keys, drops undefined, and rejects non-JSON coordinates', () => {
  assert.equal(canonicalKey({ b: 1, a: { d: undefined, c: true } }), canonicalKey({ a: { c: true }, b: 1 }))
  assert.throws(() => canonicalKey({ fn: () => {} }), /Unsupported/)
  assert.throws(() => canonicalKey({ n: Number.NaN }), /finite/)
  const cyclic = {}
  cyclic.self = cyclic
  assert.throws(() => canonicalKey(cyclic), /cycles/)
})

test('a fresh timeline records a baseline and ignores identical locations', () => {
  const history = new NavigationHistory({ limit: 5 })
  assert.equal(history.index, -1)
  assert.equal(history.canGoBack, false)
  assert.equal(history.record(page('plugins')).kind, 'recorded')
  assert.equal(history.record(page('plugins')).kind, 'same')
  assert.equal(history.entries.length, 1)
  assert.equal(history.index, 0)
})

test('a new branch after Back discards Forward without duplicating the current page', () => {
  const history = new NavigationHistory()
  history.record(page('a'))
  history.record(page('b'))
  history.record(page('c'))
  history.commit(1)
  assert.equal(history.canGoForward, true)
  history.record(page('b'))
  assert.deepEqual(history.entries.map((entry) => entry.route.panelId), ['a', 'b', 'c'])
  assert.equal(history.canGoForward, true)
  history.record(page('d'))
  assert.deepEqual(history.entries.map((entry) => entry.route.panelId), ['a', 'b', 'd'])
  assert.equal(history.index, 2)
  assert.equal(history.canGoForward, false)
})

test('capacity evicts the oldest entries and keeps the cursor aligned', () => {
  const history = new NavigationHistory({ limit: 3 })
  for (const id of ['a', 'b', 'c', 'd', 'e']) history.record(page(id))
  assert.deepEqual(history.entries.map((entry) => entry.route.panelId), ['c', 'd', 'e'])
  assert.equal(history.index, 2)
  history.commit(0)
  history.record(page('f'))
  assert.deepEqual(history.entries.map((entry) => entry.route.panelId), ['c', 'f'])
  assert.equal(history.index, 1)
})

test('replace updates the current entry and preserves the forward branch', () => {
  const history = new NavigationHistory()
  history.record(page('a'))
  history.record(page('b'))
  history.record(page('c'))
  history.commit(1)
  assert.equal(history.record(page('b2'), { replace: true }).kind, 'replaced')
  assert.deepEqual(history.entries.map((entry) => entry.route.panelId), ['a', 'b2', 'c'])
  assert.equal(history.index, 1)
})

test('recorded routes are detached from the caller', () => {
  const history = new NavigationHistory()
  const route = page('plugins', { tabs: { main: 'installed' } })
  history.record(route)
  route.tabs.main = 'discover'
  assert.equal(history.current.route.tabs.main, 'installed')
  const copy = cloneRoute(history.current.route)
  copy.tabs.main = 'changed'
  assert.equal(history.current.route.tabs.main, 'installed')
})

test('Back and Forward skip unavailable locations without moving the cursor early', async () => {
  const history = new NavigationHistory()
  for (const id of ['a', 'b', 'c', 'd']) history.record(page(id))
  const seen = []
  let valid = new Set(['a', 'c'])
  const navigator = new HistoryNavigator(history, {
    restore: async (route) => {
      seen.push(route.panelId)
      return valid.has(route.panelId)
    },
  })
  const back = await navigator.back()
  assert.equal(back.moved, true)
  assert.equal(back.index, 2)
  assert.equal(history.index, 2)
  assert.deepEqual(seen, ['c'])
  seen.length = 0
  valid = new Set(['a', 'c'])
  // c is current; backwards candidates are b (invalid), a (valid).
  const backAgain = await navigator.back()
  assert.equal(backAgain.moved, true)
  assert.equal(history.index, 0)
  assert.deepEqual(seen, ['b', 'a'])
  // Back has no earlier candidate and does not call restore.
  seen.length = 0
  assert.equal((await navigator.back()).reason, 'exhausted')
  assert.deepEqual(seen, [])
  // Forward skips b and lands on c.
  valid = new Set(['a', 'c'])
  assert.equal((await navigator.forward()).index, 2)
  assert.deepEqual(seen, ['b', 'c'])
})

test('a failed restore or thrown error leaves the cursor unchanged and tries older candidates', async () => {
  const history = new NavigationHistory()
  for (const id of ['a', 'b', 'c']) history.record(page(id))
  const calls = []
  const navigator = new HistoryNavigator(history, {
    restore: async (route) => {
      calls.push(route.panelId)
      if (route.panelId === 'b') throw new Error('panel removed')
      return route.panelId === 'a'
    },
  })
  const result = await navigator.back()
  assert.equal(result.moved, true)
  assert.equal(history.index, 0)
  assert.deepEqual(calls, ['b', 'a'])
})

test('when every candidate is unavailable the cursor stays put', async () => {
  const history = new NavigationHistory()
  history.record(page('a'))
  history.record(page('b'))
  let calls = 0
  const navigator = new HistoryNavigator(history, { restore: async () => { calls++; return false } })
  const result = await navigator.back()
  assert.equal(result.moved, false)
  assert.equal(result.reason, 'unavailable')
  assert.equal(calls, 1)
  assert.equal(history.index, 1)
})

test('cancelling an in-flight restore prevents its late success from committing', async () => {
  const history = new NavigationHistory()
  history.record(page('a'))
  history.record(page('b'))
  let release
  let receivedSignal
  const navigator = new HistoryNavigator(history, {
    restore: async (_route, { signal }) => {
      receivedSignal = signal
      await new Promise((resolve) => { release = resolve })
      return true
    },
  })
  const pending = navigator.back()
  await Promise.resolve()
  navigator.cancel()
  assert.equal(receivedSignal.aborted, true)
  release()
  const result = await pending
  assert.equal(result.moved, false)
  assert.equal(result.reason, 'cancelled')
  assert.equal(history.index, 1)
})

test('a new travel supersedes an earlier one and only the newer result commits', async () => {
  const history = new NavigationHistory()
  for (const id of ['a', 'b', 'c']) history.record(page(id))
  const pending = []
  const navigator = new HistoryNavigator(history, {
    restore: async (route, { signal }) => {
      await new Promise((resolve) => pending.push({ route, signal, resolve }))
      return !signal.aborted
    },
  })
  const first = navigator.back()
  await Promise.resolve()
  const firstAttempt = pending[0]
  assert.equal(firstAttempt.route.panelId, 'b')
  const second = navigator.back()
  await Promise.resolve()
  const secondAttempt = pending[1]
  assert.equal(secondAttempt.route.panelId, 'b')
  assert.equal(firstAttempt.signal.aborted, true)
  secondAttempt.resolve()
  assert.equal((await second).moved, true)
  firstAttempt.resolve()
  assert.equal((await first).moved, false)
  assert.equal(history.index, 1)
})

test('a candidate the owner calls redundant is passed over without being restored', async () => {
  const history = new NavigationHistory()
  for (const id of ['a', 'b', 'c']) history.record(page(id))
  const seen = []
  const redundant = []
  const navigator = new HistoryNavigator(history, {
    restore: async (route) => {
      seen.push(route.panelId)
      return true
    },
    isRedundant: async (route, { index }) => {
      redundant.push(index)
      return route.panelId === 'b'
    },
  })
  const result = await navigator.back()
  assert.equal(result.moved, true)
  assert.equal(result.index, 0)
  assert.deepEqual(result.skipped, [1])
  assert.deepEqual(redundant, [1, 0])
  assert.deepEqual(seen, ['a'], 'the redundant candidate was never restored')
  assert.equal(history.index, 0)
})

test('every candidate redundant leaves the cursor untouched', async () => {
  const history = new NavigationHistory()
  history.record(page('a'))
  history.record(page('b'))
  let restores = 0
  const navigator = new HistoryNavigator(history, {
    restore: async () => { restores++; return true },
    isRedundant: () => true,
  })
  const result = await navigator.back()
  assert.equal(result.moved, false)
  assert.equal(result.reason, 'unavailable')
  assert.deepEqual(result.skipped, [0])
  assert.equal(restores, 0)
  assert.equal(history.index, 1)
})

test('a redundant check that throws or is cancelled does not block the travel', async () => {
  const history = new NavigationHistory()
  history.record(page('a'))
  history.record(page('b'))
  const navigator = new HistoryNavigator(history, {
    restore: async () => true,
    isRedundant: async () => { throw new Error('probe failed') },
  })
  const result = await navigator.back()
  assert.equal(result.moved, true)
  assert.equal(result.index, 0)

  let signal
  const slow = new HistoryNavigator(history, {
    restore: async () => true,
    isRedundant: async (_route, options) => {
      signal = options.signal
      await new Promise((resolve) => setTimeout(resolve, 5))
      return false
    },
  })
  const pending = slow.forward()
  slow.cancel()
  assert.equal(signal.aborted, true)
  const cancelled = await pending
  assert.equal(cancelled.moved, false)
  assert.equal(cancelled.reason, 'cancelled')
  assert.equal(history.index, 0)
})
