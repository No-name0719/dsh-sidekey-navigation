import test from 'node:test'
import assert from 'node:assert/strict'
import { createSidekeyRuntime } from '../src/runtime.mjs'
import { el, fakePage } from './helpers/fake-dom.mjs'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A fake Conversation panel. Its content root names the rendered Session the
 * way the real `ConversationContent` does, and a Session probe is mounted with
 * the header chrome only for a delivered (non-blank) Session.
 */
function conversationHarness() {
  const content = el('div', {
    'data-conversation-content': '',
    'data-conversation-variant': 'main',
  })
  const { win, document } = fakePage([content])
  let activePanel = null
  const listeners = new Set()
  const layout = {
    panelInfo: {
      getSnapshot: () => ({ activePanelId: activePanel }),
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    selectPanel(id) {
      if (activePanel === id) return
      activePanel = id
      if (id === null) content.removeAttribute('hidden')
      else content.setAttribute('hidden', '')
      for (const listener of [...listeners]) listener()
    },
  }
  let current = { id: undefined, blank: true }
  const known = new Map()
  let probeId
  let runtime
  let tablist

  const applySession = (id, { blank = known.get(id) ?? false, emit = true } = {}) => {
    known.set(id, blank)
    if (activePanel !== null) layout.selectPanel(null)
    current = { id, blank }
    if (content.getAttribute('data-conversation-session') !== id) {
      content.setAttribute('data-conversation-session', id)
      if (emit) {
        win.emitMutation([{ type: 'attributes', attributeName: 'data-conversation-session', target: content }])
      }
    }
    // React commit order: unmount the old header probe, then mount the new one.
    if (probeId !== undefined && (blank || probeId !== id)) {
      runtime.clearSession(probeId)
      probeId = undefined
    }
    if (!blank && probeId !== id) {
      runtime.setSession(id)
      probeId = id
    }
  }

  const workspace = {
    openSession(id) { applySession(id, { blank: known.get(id) ?? false }) },
  }
  const ctx = {
    layout,
    get(name) {
      if (name === 'uiWorkspace') return workspace
      return undefined
    },
    slots: { entries: () => [] },
  }
  runtime = createSidekeyRuntime(ctx, null, {
    window: win,
    document,
    logger: { warn() {} },
    debounceMs: 1,
    waitMs: 160,
  })
  runtime.start()

  /** A user click on a session in the sidebar, followed by the panel reacting. */
  const switchSession = (id, options = {}) => {
    document.dispatchClick(content)
    applySession(id, options)
  }

  /** The first delivery in a blank Session: header chrome and its view tabs appear. */
  const send = (id, views = ['对话', '轨迹'], selected = '对话') => {
    known.set(id, false)
    current = { id, blank: false }
    if (tablist === undefined) {
      const tabs = views.map((label) => {
        const tab = el('button', {
          type: 'button', role: 'tab', class: 'tab', 'aria-selected': label === selected ? 'true' : 'false',
        }, [], label)
        tab.onClick = () => {
          for (const other of tabs) other.setAttribute('aria-selected', other === tab ? 'true' : 'false')
        }
        return tab
      })
      tablist = el('div', { role: 'tablist', 'data-conversation-tabs': '' }, tabs)
      content.append(tablist)
    }
    document.dispatchClick(content)
    if (probeId !== undefined && probeId !== id) runtime.clearSession(probeId)
    if (probeId !== id) {
      runtime.setSession(id)
      probeId = id
    }
  }

  return {
    runtime,
    content,
    document,
    win,
    layout,
    known,
    applySession,
    switchSession,
    send,
    get current() { return current },
    get probeId() { return probeId },
  }
}

test('a new unsent session is recorded and Back returns to it from another session', async () => {
  const h = conversationHarness()
  h.applySession('A')
  await wait(20)
  let snap = h.runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.deepEqual(snap.entries[0].route, { panelId: 'conversation', sessionId: 'A' })

  h.switchSession('B', { blank: true })
  await wait(25)
  snap = h.runtime.snapshot()
  assert.equal(snap.count, 2, 'the blank new session is a history location')
  assert.equal(snap.index, 1)
  assert.equal(snap.sessionId, 'B')
  assert.deepEqual(snap.entries[1].route, { panelId: 'conversation', sessionId: 'B' })
  assert.equal(h.probeId, undefined, 'the real header probe is not mounted in a blank session')

  h.switchSession('C')
  await wait(25)
  snap = h.runtime.snapshot()
  assert.equal(snap.count, 3)
  assert.deepEqual(snap.entries[2].route, { panelId: 'conversation', sessionId: 'C' })

  let result = await h.runtime.service.back()
  await wait(20)
  assert.equal(result.moved, true)
  assert.equal(result.index, 1)
  assert.equal(h.content.getAttribute('data-conversation-session'), 'B')
  assert.equal(h.runtime.snapshot().sessionId, 'B')
  assert.equal(h.runtime.snapshot().count, 3, 'restoring must not add an entry')

  result = await h.runtime.service.back()
  await wait(20)
  assert.equal(result.moved, true)
  assert.equal(result.index, 0)
  assert.equal(h.content.getAttribute('data-conversation-session'), 'A')

  result = await h.runtime.service.forward()
  await wait(20)
  assert.equal(result.moved, true)
  assert.equal(result.index, 1)
  assert.equal(h.content.getAttribute('data-conversation-session'), 'B')

  result = await h.runtime.service.forward()
  await wait(20)
  assert.equal(result.moved, true)
  assert.equal(result.index, 2)
  assert.equal(h.content.getAttribute('data-conversation-session'), 'C')
  h.runtime.dispose()
})

test('leaving the conversation for another panel can be undone back to the blank session', async () => {
  const h = conversationHarness()
  h.applySession('B', { blank: true })
  await wait(20)
  let snap = h.runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.deepEqual(snap.entries[0].route, { panelId: 'conversation', sessionId: 'B' })

  h.layout.selectPanel('other')
  await wait(25)
  snap = h.runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(snap.entries[1].route, { panelId: 'other' })

  let result = await h.runtime.service.back()
  await wait(20)
  assert.equal(result.moved, true)
  assert.equal(result.index, 0)
  assert.equal(h.content.hidden, false)
  assert.equal(h.content.getAttribute('data-conversation-session'), 'B')
  assert.equal(h.runtime.snapshot().count, 2)

  result = await h.runtime.service.forward()
  await wait(20)
  assert.equal(result.moved, true)
  assert.equal(result.index, 1)
  assert.equal(h.content.hidden, true)
  h.runtime.dispose()
})

test('switching between blank sessions is noticed from the rendered session attribute', async () => {
  const h = conversationHarness()
  h.applySession('B', { blank: true })
  await wait(20)
  assert.equal(h.runtime.snapshot().count, 1)

  h.switchSession('C', { blank: true })
  await wait(25)
  let snap = h.runtime.snapshot()
  assert.equal(snap.count, 2, 'the attribute observation must schedule a capture')
  assert.deepEqual(snap.entries[1].route, { panelId: 'conversation', sessionId: 'C' })

  let result = await h.runtime.service.back()
  await wait(20)
  assert.equal(result.moved, true)
  assert.equal(h.content.getAttribute('data-conversation-session'), 'B')

  result = await h.runtime.service.forward()
  await wait(20)
  assert.equal(result.moved, true)
  assert.equal(h.content.getAttribute('data-conversation-session'), 'C')
  h.runtime.dispose()
})

test('sending the first message upgrades the blank entry instead of adding a phantom step', async () => {
  const h = conversationHarness()
  h.applySession('B', { blank: true })
  await wait(20)
  assert.equal(h.runtime.snapshot().count, 1)

  h.send('B')
  await wait(25)
  let snap = h.runtime.snapshot()
  assert.equal(snap.count, 1, 'the same session showing its views is not a new location')
  assert.deepEqual(snap.entries[0].route, {
    panelId: 'conversation',
    sessionId: 'B',
    tabs: { 'conversation.views': '对话' },
  })

  h.switchSession('C')
  await wait(25)
  snap = h.runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.equal(snap.entries[1].route.sessionId, 'C')

  let result = await h.runtime.service.back()
  await wait(20)
  assert.equal(result.moved, true)
  assert.equal(result.index, 0)
  assert.equal(h.content.getAttribute('data-conversation-session'), 'B')

  result = await h.runtime.service.back()
  assert.equal(result.moved, false, 'no extra blank entry lies before B')
  assert.equal(h.runtime.snapshot().index, 0)
  assert.equal(h.runtime.snapshot().count, 2)
  h.runtime.dispose()
})
