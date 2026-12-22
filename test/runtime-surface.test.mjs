import test from 'node:test'
import assert from 'node:assert/strict'
import { createSidekeyRuntime } from '../src/runtime.mjs'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function fixture() {
  const panel = { activePanelId: null }
  const listeners = new Map()
  const target = {
    addEventListener(type, listener) { listeners.set(type, listener) },
    removeEventListener(type) { listeners.delete(type) },
  }
  const layout = {
    panelInfo: {
      getSnapshot: () => ({ ...panel }),
      subscribe: () => () => {},
    },
    selectPanel(id) { panel.activePanelId = id },
  }
  const doc = {
    ...target,
    body: {},
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  const win = {
    ...target,
    document: doc,
    setTimeout,
    clearTimeout,
  }
  const ctx = {
    layout,
    get(name) { return name === 'uiWorkspace' ? { openSession() {} } : undefined },
    slots: { entries: () => [] },
  }
  return { ctx, win, doc, layout }
}

test('a registered surface commits navigation changes and restores its own coordinates', async () => {
  const { ctx, win, doc } = fixture()
  const runtime = createSidekeyRuntime(ctx, null, {
    window: win,
    document: doc,
    logger: { warn() {} },
    debounceMs: 1,
    waitMs: 40,
  })
  let coordinates = { page: 'alpha' }
  let notify
  let restored = []
  const disposeSurface = runtime.service.registerSurface({
    id: 'workbench',
    applies: (route) => route.panelId === 'conversation',
    read: () => coordinates,
    subscribe(listener) {
      notify = listener
      return () => { notify = undefined }
    },
    validate: (value) => typeof value?.page === 'string',
    restore(value) {
      restored.push(value)
      coordinates = value
    },
  })
  runtime.start()
  runtime.setSession('session-a')
  await wait(20)
  let snap = runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.deepEqual(snap.entries[0].route.surfaces, { workbench: { page: 'alpha' } })

  coordinates = { page: 'beta' }
  notify?.()
  await wait(25)
  snap = runtime.snapshot()
  assert.equal(snap.count, 2, 'a surface state change must push history, not replace the current entry')
  assert.equal(snap.index, 1)
  assert.deepEqual(snap.entries[1].route.surfaces, { workbench: { page: 'beta' } })

  const result = await runtime.service.back()
  await wait(25)
  snap = runtime.snapshot()
  assert.equal(result.moved, true)
  assert.deepEqual(restored, [{ page: 'alpha' }])
  assert.deepEqual(coordinates, { page: 'alpha' })
  assert.equal(snap.index, 0)
  assert.equal(snap.count, 2, 'restoring must not record another entry')
  assert.deepEqual(snap.lastComputed.surfaces, { workbench: { page: 'alpha' } })

  disposeSurface()
  await wait(25)
  snap = runtime.snapshot()
  assert.equal(snap.surfaces.length, 0)
  assert.equal(snap.entries[0].route.surfaces, undefined, 'unregistering replaces the current entry')
  runtime.dispose()
})

test('an invalid surface target is skipped in favor of an earlier valid location', async () => {
  const { ctx, win, doc } = fixture()
  const runtime = createSidekeyRuntime(ctx, null, {
    window: win,
    document: doc,
    logger: { warn() {} },
    debounceMs: 1,
    waitMs: 40,
  })
  let value = 'one'
  let onChange
  const remove = runtime.service.registerSurface({
    id: 'form',
    read: () => value,
    subscribe(listener) { onChange = listener; return () => {} },
    validate: (candidate) => candidate !== 'blocked',
    restore(candidate) { value = candidate },
  })
  runtime.start()
  runtime.setSession('session-a')
  await wait(20)
  value = 'blocked'
  onChange?.()
  await wait(25)
  assert.equal(runtime.snapshot().count, 2)
  const result = await runtime.service.back()
  assert.equal(result.moved, true)
  assert.equal(result.index, 0)
  assert.equal(runtime.snapshot().index, 0)
  assert.equal(value, 'one', 'the invalid target was never applied; the earlier valid target was restored')
  assert.equal(runtime.snapshot().count, 2)
  await wait(25)
  assert.equal(runtime.snapshot().index, 0)
  remove()
  runtime.dispose()
})
