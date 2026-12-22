import test from 'node:test'
import assert from 'node:assert/strict'
import { createSidekeyRuntime } from '../src/runtime.mjs'
import { el, fakePage, markerRow } from './helpers/fake-dom.mjs'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const values = (route) => Object.values(route.tabs ?? {})
const keys = (route) => Object.keys(route.tabs ?? {})

function harness(children, { panelId = 'market', markerGroups, debounceMs = 1, settleMs } = {}) {
  const root = el('div', { 'data-global-panel': panelId }, children)
  const { win, document } = fakePage([root])
  const panel = { activePanelId: panelId }
  const layout = {
    panelInfo: { getSnapshot: () => ({ ...panel }), subscribe: () => () => {} },
    selectPanel(id) { panel.activePanelId = id },
  }
  const ctx = { layout, get: () => undefined, slots: { entries: () => [] } }
  const runtime = createSidekeyRuntime(ctx, null, {
    window: win,
    document,
    logger: { warn() {} },
    debounceMs,
    waitMs: 80,
    ...(markerGroups === undefined ? {} : { markerGroups }),
    ...(settleMs === undefined ? {} : { settleMs }),
  })
  runtime.start()
  return { runtime, root, panel, layout, document, win }
}

function pressedRow(labels, selected) {
  const buttons = labels.map((label, index) => el('button', {
    type: 'button', class: 'chip', 'aria-pressed': index === selected ? 'true' : 'false',
  }, [], label))
  buttons.forEach((button, index) => {
    button.onClick = () => buttons.forEach((peer, position) => {
      peer.setAttribute('aria-pressed', position === index ? 'true' : 'false')
    })
  })
  return { row: el('div', { class: 'row' }, buttons), buttons }
}

function ariaTabs(labels, selected) {
  const buttons = labels.map((label, index) => el('button', {
    type: 'button', role: 'tab', class: 'tab', 'aria-selected': index === selected ? 'true' : 'false',
  }, [], label))
  buttons.forEach((button, index) => {
    button.onClick = () => buttons.forEach((peer, position) => {
      peer.setAttribute('aria-selected', position === index ? 'true' : 'false')
    })
  })
  return { list: el('div', { role: 'tablist' }, buttons), buttons }
}

test('an unexposed row is recorded only after a click moves its marker', async () => {
  const tabs = markerRow(['发现', '主题', '收藏', '已安装 (13)'], 0)
  const sponsors = el('div', { class: 'sponsors' }, [
    el('a', { href: 'https://example.test', target: '_blank', class: 'sponsor' }, [], ''),
  ])
  const { runtime } = harness([tabs.row, sponsors])
  await wait(20)
  let snap = runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.equal(snap.entries[0].route.tabs, undefined, 'nothing readable before the first click')
  assert.deepEqual(snap.diagnostics.markerGroups, [])

  tabs.buttons[1].click()
  await wait(25)
  snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(values(snap.entries[0].route), ['发现'], 'the entry before the click learns what was selected')
  assert.deepEqual(values(snap.entries[1].route), ['主题'])
  assert.equal(snap.diagnostics.markerGroups.length, 1)
  assert.ok(snap.diagnostics.markerGroups[0].startsWith('market'))

  tabs.buttons[2].click()
  await wait(25)
  assert.equal(runtime.snapshot().count, 3)

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(back.index, 1)
  assert.equal(tabs.buttons[1].getAttribute('class'), 'tab on')
  assert.equal(tabs.buttons[2].getAttribute('class'), 'tab')
  assert.equal(runtime.snapshot().count, 3, 'restoring must not record another entry')

  const forward = await runtime.service.forward()
  await wait(25)
  assert.equal(forward.moved, true)
  assert.equal(tabs.buttons[2].getAttribute('class'), 'tab on')

  await runtime.service.back()
  await wait(25)
  const first = await runtime.service.back()
  await wait(25)
  assert.equal(first.moved, true)
  assert.equal(first.index, 0)
  assert.equal(tabs.buttons[0].getAttribute('class'), 'tab on', 'the first entry returns to the selection seen before the first click')
  assert.equal(runtime.snapshot().count, 3)
  runtime.dispose()
})

test('a marker that appears on the clicked control confirms the row too', async () => {
  const buttons = ['日', '周', '月'].map((label) => el('button', { type: 'button', class: 'seg' }, [], label))
  buttons.forEach((button, index) => {
    button.onClick = () => buttons.forEach((peer, position) => {
      peer.setAttribute('class', position === index ? 'seg segOn' : 'seg')
    })
  })
  const { runtime } = harness([el('div', { class: 'row' }, buttons)])
  await wait(20)
  assert.equal(runtime.snapshot().entries[0].route.tabs, undefined)
  buttons[2].click()
  await wait(25)
  const snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(values(snap.entries[1].route), ['月'])
  runtime.dispose()
})

test('an action row whose clicks do not move a marker is never recorded', async () => {
  const buttons = ['保存', '刷新', '删除'].map((label) => el('button', { type: 'button', class: 'btn' }, [], label))
  const { runtime } = harness([el('div', { class: 'toolbar' }, buttons)])
  await wait(20)
  buttons[2].click()
  await wait(25)
  const snap = runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.deepEqual(snap.diagnostics.markerGroups, [])
  runtime.dispose()
})

test('a click that relabels the control is not a selection change', async () => {
  const buttons = ['安装', '更新', '卸载'].map((label) => el('button', { type: 'button', class: 'btn' }, [], label))
  buttons[0].onClick = () => {
    buttons[0].text = '安装中…'
    buttons[0].setAttribute('class', 'btn btnBusy')
  }
  const { runtime } = harness([el('div', { class: 'row' }, buttons)])
  await wait(20)
  buttons[0].click()
  await wait(25)
  const snap = runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.deepEqual(snap.diagnostics.markerGroups, [])
  runtime.dispose()
})

test('a row with explicit pressed state is recorded without any click', async () => {
  const chips = pressedRow(['全部', '未读', '已读'], 0)
  const { runtime } = harness([chips.row])
  await wait(20)
  let snap = runtime.snapshot()
  assert.deepEqual(values(snap.entries[0].route), ['全部'])
  chips.buttons[1].click()
  await wait(25)
  snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(values(snap.entries[1].route), ['未读'])
  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(chips.buttons[0].getAttribute('aria-pressed'), 'true')
  assert.equal(chips.buttons[1].getAttribute('aria-pressed'), 'false')
  runtime.dispose()
})

test('ARIA tabs keep working beside unexposed rows', async () => {
  const tabs = ariaTabs(['Overview', 'Details', 'History'], 0)
  const { runtime } = harness([tabs.list])
  await wait(20)
  let snap = runtime.snapshot()
  assert.deepEqual(values(snap.entries[0].route), ['Overview'])
  tabs.buttons[2].click()
  await wait(25)
  snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(values(snap.entries[1].route), ['History'])
  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(tabs.buttons[0].getAttribute('aria-selected'), 'true')
  runtime.dispose()
})

test('a counter badge neither adds history nor breaks an older entry', async () => {
  const tabs = markerRow(['发现', '主题', '已安装 (13)'], 0)
  const { runtime } = harness([tabs.row])
  await wait(20)
  tabs.buttons[2].click()
  await wait(25)
  tabs.buttons[1].click()
  await wait(25)
  assert.equal(runtime.snapshot().count, 3)

  tabs.buttons[2].text = '已安装 (14)'
  tabs.buttons[1].click()
  await wait(25)
  let snap = runtime.snapshot()
  assert.equal(snap.count, 3, 'a counter change must not create an entry')
  assert.deepEqual(values(snap.entries[2].route), ['主题'])

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true, 'the entry stored with the old counter still resolves')
  assert.equal(tabs.buttons[2].getAttribute('class'), 'tab on')
  snap = runtime.snapshot()
  assert.equal(snap.count, 3)
  assert.equal(snap.index, 1)
  runtime.dispose()
})

test('a row keeps its key when another row disappears', async () => {
  const chips = markerRow(['全部', '工具', '记忆'], 0, { base: 'pill', mark: 'ac', container: 'chips' })
  const tabs = markerRow(['发现', '主题', '收藏'], 0)
  const { runtime } = harness([chips.row, tabs.row])
  await wait(20)
  tabs.buttons[1].click()
  await wait(25)
  tabs.buttons[2].click()
  await wait(25)
  let snap = runtime.snapshot()
  const keyBefore = keys(snap.entries[2].route)[0]
  assert.equal(snap.index, 2)

  chips.row.remove()
  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(back.index, 1)
  assert.equal(tabs.buttons[1].getAttribute('class'), 'tab on')
  snap = runtime.snapshot()
  assert.equal(keys(snap.entries[2].route)[0], keyBefore, 'the row is still addressed by the same key')
  assert.equal(snap.count, 3)
  assert.equal(snap.canGoForward, true)
  runtime.dispose()
})

test('a row whose own labels changed is found by its label', async () => {
  const tabs = markerRow(['发现', '主题', '收藏'], 0)
  const { runtime } = harness([tabs.row])
  await wait(20)
  tabs.buttons[1].click()
  await wait(25)
  tabs.buttons[2].click()
  await wait(25)
  const keyBefore = keys(runtime.snapshot().entries[2].route)[0]

  tabs.row.append(el('button', { type: 'button', class: 'tab' }, [], '任务'))
  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(back.index, 1)
  assert.equal(tabs.buttons[1].getAttribute('class'), 'tab on')
  assert.equal(keys(runtime.snapshot().entries[2].route)[0], keyBefore, 'the stored entry keeps its own key')
  assert.equal(runtime.snapshot().count, 3)
  runtime.dispose()
})

test('two rows with the same labels are told apart by their order', async () => {
  const first = pressedRow(['概览', '详情'], 0)
  const second = pressedRow(['概览', '详情'], 0)
  const { runtime } = harness([first.row, second.row])
  await wait(20)
  let snap = runtime.snapshot()
  assert.deepEqual(values(snap.entries[0].route), ['概览', '概览'])
  assert.ok(keys(snap.entries[0].route).some((key) => key.endsWith('#1')))

  second.buttons[1].click()
  await wait(25)
  snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(values(snap.entries[1].route), ['概览', '详情'])

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(second.buttons[0].getAttribute('aria-pressed'), 'true')
  assert.equal(first.buttons[1].getAttribute('aria-pressed'), 'false')
  runtime.dispose()
})

test('an opted-in row is read from its marker without any click', async () => {
  const tabs = markerRow(['发现', '主题', '收藏'], 1)
  tabs.row.setAttribute('data-sidekey-tablist', 'main')
  const { runtime } = harness([tabs.row])
  await wait(20)
  let snap = runtime.snapshot()
  assert.deepEqual(snap.entries[0].route.tabs, { 'panel:market:main': '主题' })
  tabs.buttons[0].click()
  await wait(25)
  snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(snap.entries[1].route.tabs, { 'panel:market:main': '发现' })
  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(tabs.buttons[1].getAttribute('class'), 'tab on')
  runtime.dispose()
})

test('rows inside a dialog, menus, and outbound links are not selection groups', async () => {
  const dialogTabs = markerRow(['一', '二', '三'], 0)
  const dialog = el('div', { role: 'dialog', 'aria-modal': 'true' }, [dialogTabs.row])
  const menuTabs = markerRow(['甲', '乙', '丙'], 0)
  menuTabs.row.setAttribute('role', 'menu')
  const link = el('a', { href: 'https://example.test', class: 'link' }, [], '外链')
  const linkRow = el('div', { class: 'links' }, [link, el('a', { href: 'https://example.test' }, [], '外链二')])
  const { runtime } = harness([dialog, menuTabs.row, linkRow])
  await wait(20)
  const snap = runtime.snapshot()
  assert.equal(snap.entries[0].route.tabs, undefined)
  dialogTabs.buttons[1].click()
  menuTabs.buttons[1].click()
  await wait(25)
  assert.equal(runtime.snapshot().count, 1)
  runtime.dispose()
})

test('marker groups can be switched off', async () => {
  const tabs = markerRow(['发现', '主题', '收藏'], 0)
  const { runtime } = harness([tabs.row], { markerGroups: false })
  await wait(20)
  tabs.buttons[1].click()
  await wait(25)
  const snap = runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.equal(snap.entries[0].route.tabs, undefined)
  runtime.dispose()
})

test('a row marked as ignored is not recorded, and side buttons over it stay consumed', async () => {
  const tabs = markerRow(['发现', '主题', '收藏'], 0)
  tabs.row.setAttribute('data-sidekey-ignore', '')
  const { runtime, win } = harness([tabs.row])
  await wait(20)
  tabs.buttons[1].click()
  await wait(25)
  let snap = runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.equal(snap.entries[0].route.tabs, undefined)
  assert.deepEqual(snap.diagnostics.markerGroups, [])

  let clicks = 0
  tabs.buttons[1].onClick = () => { clicks++ }
  const event = {
    type: 'mouseup',
    button: 3,
    target: tabs.buttons[1],
    isTrusted: true,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() {},
    stopImmediatePropagation() {},
  }
  win.dispatch('mouseup', event)
  await wait(25)
  assert.equal(event.defaultPrevented, true, 'the application keeps the side button; the browser does not navigate')
  assert.equal(clicks, 0)
  snap = runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.equal(snap.diagnostics.inputEvents.at(-1).direction, 'back')
  runtime.dispose()
})

test('a target whose row lost its confirmation is skipped, not clicked', async () => {
  const tabs = markerRow(['发现', '主题', '收藏'], 0)
  const { runtime } = harness([tabs.row])
  await wait(20)
  tabs.buttons[1].click()
  await wait(25)
  assert.equal(runtime.snapshot().count, 2)

  // The row is rebuilt in another style, so nothing proves it is still a selection row.
  let clicks = 0
  for (const button of tabs.buttons) {
    const original = button.onClick
    button.onClick = () => { clicks++; original() }
  }
  for (const button of tabs.buttons) button.setAttribute('class', 'chip')
  await wait(10)

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, false)
  assert.equal(back.reason, 'unavailable')
  assert.equal(runtime.snapshot().index, 1)
  assert.equal(runtime.snapshot().count, 2, 'a failed restore must not record an entry')
  assert.equal(clicks, 0, 'no control of an unconfirmed row is ever clicked')
  runtime.dispose()
})

test('a confirmed row survives its peers being replaced', async () => {
  const tabs = markerRow(['发现', '主题', '收藏'], 0)
  const { runtime } = harness([tabs.row])
  await wait(20)
  tabs.buttons[1].click()
  await wait(25)
  assert.equal(runtime.snapshot().count, 2)

  // One tab leaves and another joins: same row, same style.
  tabs.buttons[2].remove()
  tabs.row.append(el('button', { type: 'button', class: 'tab' }, [], '任务'))
  await wait(10)
  assert.deepEqual(runtime.snapshot().diagnostics.markerGroups.length, 1)

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(back.index, 0)
  assert.equal(tabs.buttons[0].getAttribute('class'), 'tab on')
  assert.equal(runtime.snapshot().count, 2)
  runtime.dispose()
})

test('a page that keeps changing after a click records one entry, not two', async () => {
  const chips = pressedRow(['全部', '未读', '已读'], 0)
  const { runtime, root, win } = harness([chips.row], { settleMs: 2000 })
  await wait(20)
  assert.equal(runtime.snapshot().count, 1)

  chips.buttons[1].click()
  await wait(25)
  assert.equal(runtime.snapshot().count, 2)

  // Data arrives later: the row gains a choice, which renames it. The user did nothing.
  const extra = el('button', { type: 'button', class: 'chip', 'aria-pressed': 'false' }, [], '已归档')
  chips.row.append(extra)
  win.emitMutation([{ type: 'childList', target: root, addedNodes: [extra], removedNodes: [] }])
  await wait(25)

  const snap = runtime.snapshot()
  assert.equal(snap.count, 2, 'the settled page corrects the entry instead of adding one')
  assert.deepEqual(values(snap.entries[1].route), ['未读'])
  runtime.dispose()
})

test('a change the user makes after the page settled is a new entry', async () => {
  const chips = pressedRow(['全部', '未读', '已读'], 0)
  const { runtime, root, win } = harness([chips.row], { settleMs: 2000 })
  await wait(20)
  chips.buttons[1].click()
  await wait(25)
  const extra = el('button', { type: 'button', class: 'chip', 'aria-pressed': 'false' }, [], '已归档')
  chips.row.append(extra)
  win.emitMutation([{ type: 'childList', target: root, addedNodes: [extra], removedNodes: [] }])
  await wait(25)
  assert.equal(runtime.snapshot().count, 2)

  chips.buttons[2].click()
  await wait(25)
  const snap = runtime.snapshot()
  assert.equal(snap.count, 3, 'a click after settling is a new place')
  assert.deepEqual(values(snap.entries[2].route), ['已读'])
  runtime.dispose()
})

test('a press skips a candidate the page already shows', async () => {
  const chips = pressedRow(['一', '二', '三'], 0)
  const { runtime, win } = harness([chips.row], { settleMs: 2000 })
  await wait(20)
  chips.buttons[1].click()
  await wait(25)
  chips.buttons[2].click()
  await wait(25)
  assert.equal(runtime.snapshot().count, 3)

  // The page returns to the second place on its own; the entry settles to it.
  chips.buttons.forEach((button, index) => button.setAttribute('aria-pressed', index === 1 ? 'true' : 'false'))
  win.emitMutation([{ type: 'attributes', target: chips.buttons[1], attributeName: 'aria-pressed', addedNodes: [], removedNodes: [] }])
  await wait(25)
  let snap = runtime.snapshot()
  assert.equal(snap.count, 3)
  assert.deepEqual(values(snap.entries[2].route), ['二'])

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(back.index, 0, 'the entry identical to the page was passed over')
  assert.deepEqual(back.skipped, [1])
  assert.equal(chips.buttons[0].getAttribute('aria-pressed'), 'true')
  snap = runtime.snapshot()
  assert.equal(snap.count, 3)
  runtime.dispose()
})

test('a click made just before a press is recorded before travelling', async () => {
  const chips = pressedRow(['一', '二', '三'], 0)
  const { runtime } = harness([chips.row], { debounceMs: 5000 })
  // The first capture is still pending; force it with a press that has nowhere to go.
  const first = await runtime.service.back()
  assert.equal(first.reason, 'exhausted')
  assert.equal(runtime.snapshot().count, 1)
  assert.deepEqual(values(runtime.snapshot().entries[0].route), ['一'])

  chips.buttons[1].click()
  // The capture of this click is pending; the next press must not lose it.
  const back = await runtime.service.back()
  await wait(25)
  const snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.equal(back.moved, true)
  assert.equal(back.index, 0)
  assert.deepEqual(values(snap.entries[1].route), ['二'])
  assert.equal(chips.buttons[0].getAttribute('aria-pressed'), 'true')
  runtime.dispose()
})

function sideButtonEvent(button, type = 'mouseup') {
  return {
    type,
    button,
    target: null,
    isTrusted: true,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() {},
    stopImmediatePropagation() {},
  }
}

test('one physical press arriving as three slow events navigates once', async () => {
  const chips = pressedRow(['一', '二', '三'], 0)
  const { runtime, win } = harness([chips.row])
  await wait(20)
  chips.buttons[1].click()
  await wait(25)
  chips.buttons[2].click()
  await wait(25)
  assert.equal(runtime.snapshot().index, 2)

  // pointerup, mouseup and auxclick of one press, the last one well past the short dedupe window.
  win.dispatch('pointerup', sideButtonEvent(3, 'pointerup'))
  await wait(5)
  win.dispatch('mouseup', sideButtonEvent(3, 'mouseup'))
  await wait(200)
  win.dispatch('auxclick', sideButtonEvent(3, 'auxclick'))
  await wait(120)

  const snap = runtime.snapshot()
  assert.equal(snap.index, 1, 'the press moved exactly one step')
  assert.equal(snap.diagnostics.inputEvents.length, 3)
  assert.equal(chips.buttons[1].getAttribute('aria-pressed'), 'true')
  runtime.dispose()
})

/** A pressed row that answers 300 ms late, like a page that reloads data. */
function slowPressedRow(labels, selected) {
  const buttons = labels.map((label, index) => el('button', {
    type: 'button', class: 'chip', 'aria-pressed': index === selected ? 'true' : 'false',
  }, [], label))
  buttons.forEach((button, index) => {
    button.onClick = () => setTimeout(() => buttons.forEach((peer, position) => {
      peer.setAttribute('aria-pressed', position === index ? 'true' : 'false')
    }), 300)
  })
  return { row: el('div', { class: 'row' }, buttons), buttons }
}

async function clickAndSettle(win, button) {
  button.click()
  await wait(350)
  win.emitMutation([{ type: 'attributes', target: button, attributeName: 'aria-pressed', addedNodes: [], removedNodes: [] }])
  await wait(25)
}

test('a press made while a step is still running becomes the next step', async () => {
  const { row, buttons } = slowPressedRow(['一', '二', '三'], 0)
  const { runtime, win } = harness([row])
  await wait(20)
  await clickAndSettle(win, buttons[1])
  await clickAndSettle(win, buttons[2])
  assert.equal(runtime.snapshot().index, 2)

  win.dispatch('mouseup', sideButtonEvent(3))
  await wait(120)
  win.dispatch('mouseup', sideButtonEvent(3))
  const queued = await runtime.service.back()
  assert.equal(queued.reason, 'queued', 'the second press waits for the first step')
  await wait(1200)

  const snap = runtime.snapshot()
  assert.equal(snap.index, 0, 'two presses made two steps, not one restarted step')
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true')
  assert.equal(snap.count, 3)
  runtime.dispose()
})

test('an ordinary click during a step takes over and drops queued presses', async () => {
  const { row, buttons } = slowPressedRow(['一', '二', '三'], 0)
  const { runtime, win, document } = harness([row])
  await wait(20)
  await clickAndSettle(win, buttons[1])
  await clickAndSettle(win, buttons[2])
  assert.equal(runtime.snapshot().index, 2)

  win.dispatch('mouseup', sideButtonEvent(3))
  await wait(120)
  win.dispatch('mouseup', sideButtonEvent(3))
  document.listeners.get('pointerdown')?.forEach((listener) => listener({ button: 0, target: buttons[0] }))
  await wait(1000)

  const snap = runtime.snapshot()
  assert.equal(snap.index, 2, 'the travel was cancelled and nothing queued was carried out')
  runtime.dispose()
})
