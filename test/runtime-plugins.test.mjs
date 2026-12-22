import test from 'node:test'
import assert from 'node:assert/strict'
import { createSidekeyRuntime } from '../src/runtime.mjs'
import { el, fakePage } from './helpers/fake-dom.mjs'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function replaceChildren(parent, children) {
  for (const child of parent.children) child.remove()
  for (const child of children) parent.append(child)
}

/**
 * A fake Plugins page that renders the same view markers as the real manager:
 * package cards, the More list, bundle/item/row detail pages, and a
 * contributed tab. Its `pluginNavigation` methods drive that rendering.
 */
function pluginHarness({
  contributed = [],
  packages = ['alpha', 'beta'],
  official = ['search'],
  more = [],
  rows = { alpha: [{ rowId: 'alpha-row', title: 'Alpha 行', configure: true }] },
} = {}) {
  const pageRoot = el('section', { 'data-plugin-panel': '' })
  const globalRoot = el('div', { 'data-global-panel': 'plugins' }, [pageRoot])
  const { win, document } = fakePage([globalRoot])
  const panel = { activePanelId: 'plugins' }
  const layout = {
    panelInfo: { getSnapshot: () => ({ ...panel }), subscribe: () => () => {} },
    selectPanel(id) { panel.activePanelId = id },
  }
  let view = { kind: 'list' }
  let selectedTab = 'installed'
  const tabs = ['installed', ...contributed.map((tab) => tab.id)]
  const tabLabel = (id) => id === 'installed' ? '已安装' : contributed.find((tab) => tab.id === id).label

  const header = () => {
    const buttons = tabs.map((id) => {
      const button = el('button', {
        type: 'button', role: 'tab', class: 'tab', 'aria-selected': id === selectedTab ? 'true' : 'false',
      }, [], tabLabel(id))
      button.onClick = () => {
        selectedTab = id
        view = { kind: 'list' }
        render()
      }
      return button
    })
    return el('div', { 'data-plugin-header-part': 'tabs' }, [el('div', { role: 'tablist' }, buttons)])
  }

  const card = (name) => {
    const open = el('button', { type: 'button', class: 'cardTitle' }, [], name)
    open.onClick = () => {
      view = { kind: 'bundle', name }
      render()
    }
    const toggle = el('button', { type: 'button', role: 'switch', 'aria-checked': 'true' }, [])
    return el('li', { 'data-plugin-package': name }, [open, toggle])
  }

  const itemCard = (id) => {
    const open = el('button', { type: 'button', class: 'cardTitle' }, [], id)
    open.onClick = () => {
      view = { kind: 'item', id }
      render()
    }
    return el('li', { 'data-plugin-item': id }, [open])
  }

  const renderList = () => {
    const children = []
    if (contributed.length > 0) children.push(header())
    if (selectedTab === 'installed') {
      if (packages.length > 0) {
        children.push(el('section', { 'data-plugin-group': 'bundles' }, [el('ul', {}, packages.map(card))]))
      }
      if (official.length > 0) {
        children.push(el('section', { 'data-plugin-group': 'basic' }, [el('ul', {}, official.map(itemCard))]))
      }
      if (more.length > 0) {
        const moreButton = el('button', { type: 'button', class: 'more' }, [], '更多')
        moreButton.onClick = () => {
          view = { kind: 'more' }
          render()
        }
        children.push(el('section', { 'data-plugin-group': 'extensions' }, [
          el('div', { class: 'groupHead' }, [el('h3', {}, [], '实验性插件'), moreButton]),
        ]))
      }
    } else {
      const openPackage = el('button', { type: 'button' }, [], '发现里的 beta')
      openPackage.onClick = () => {
        // The manager's openPackage switches to the Installed tab before opening the bundle.
        selectedTab = 'installed'
        view = { kind: 'bundle', name: 'beta' }
        render()
      }
      const openPage = el('button', { type: 'button' }, [], '由标签自己绘制的页面')
      openPage.onClick = () => {
        view = { kind: 'tabPage', tab: selectedTab }
        render()
      }
      children.push(el('div', { class: 'contributed' }, [openPackage, openPage]))
    }
    return children
  }

  const detailTop = (label, onBack) => {
    const crumb = el('button', { type: 'button', class: 'crumb', 'aria-label': label }, [el('span', {}, [], label)])
    crumb.onClick = onBack
    return el('div', { class: 'detailTop', 'data-window-drag': '' }, [crumb])
  }

  const renderMore = () => {
    const cards = more.map((name) => {
      const open = el('button', { type: 'button' }, [], name)
      open.onClick = () => {
        view = { kind: 'bundle', name }
        render()
      }
      return el('li', { 'data-plugin-package': name }, [open])
    })
    return [
      el('header', { 'data-window-drag': '' }, [el('h1', {}, [], '实验性插件')]),
      el('section', { 'data-plugin-group': 'more' }, [el('ul', {}, cards)]),
    ]
  }

  const renderBundle = (name) => {
    const items = (rows[name] ?? []).map((row) => {
      const key = `${name}#${row.rowId}`
      const main = el('div', { class: 'rowMain' })
      if (row.configure !== false) {
        const open = el('button', { type: 'button', class: 'rowOpen' }, [el('span', { class: 'rowId' }, [], row.title)])
        open.onClick = () => {
          view = { kind: 'row', key }
          render()
        }
        main.append(open)
      } else {
        main.append(el('span', { class: 'rowId' }, [], row.title))
      }
      main.append(el('code', {}, [], row.rowId), el('code', {}, [], row.moduleName ?? row.rowId))
      const toggle = el('button', { type: 'button', role: 'switch', 'aria-checked': 'true' }, [])
      const line = el('div', { class: 'rowLine' }, [main, toggle])
      return el('li', {
        class: 'row', 'data-plugin-row': row.entryId ?? row.rowId,
      }, [line])
    })
    return [el('div', { class: 'detail', 'data-plugin-detail': name }, [
      detailTop('返回插件', () => {
        view = { kind: 'list' }
        render()
      }),
      el('h3', {}, [], name),
      el('section', { class: 'detailSection', 'data-plugin-rows': '' }, [el('ul', {}, items)]),
    ])]
  }

  const renderItem = (id) => [el('div', { class: 'detail', 'data-plugin-item-detail': id }, [
    detailTop('返回插件', () => {
      view = { kind: 'list' }
      render()
    }),
    el('h3', {}, [], id),
  ])]

  const renderRow = (key) => {
    const pkg = key.slice(0, key.indexOf('#'))
    return [el('div', { class: 'detail', 'data-plugin-row-detail': key }, [
      detailTop(`返回 ${pkg}`, () => {
        view = { kind: 'bundle', name: pkg }
        render()
      }),
      el('h3', {}, [], key),
    ])]
  }

  const renderTabPage = (id) => [el('div', { class: 'tabPage' }, [
    detailTop(`返回 ${tabLabel(id)}`, () => {
      view = { kind: 'list' }
      render()
    }),
    el('p', {}, [], '由标签自己绘制'),
  ])]

  function render() {
    let children
    if (view.kind === 'list') children = renderList()
    else if (view.kind === 'more') children = renderMore()
    else if (view.kind === 'bundle') children = renderBundle(view.name)
    else if (view.kind === 'item') children = renderItem(view.id)
    else if (view.kind === 'row') children = renderRow(view.key)
    else if (view.kind === 'tabPage') children = renderTabPage(view.tab)
    else children = []
    replaceChildren(pageRoot, children)
  }
  render()

  const known = new Set([...packages, ...more])
  const nav = {
    openList() {
      selectedTab = 'installed'
      view = { kind: 'list' }
      render()
    },
    openBundle(name) {
      if (!known.has(name)) {
        view = { kind: 'list' }
        render()
        return
      }
      selectedTab = 'installed'
      view = { kind: 'bundle', name }
      render()
    },
    openItem(id) {
      if (!official.includes(id)) {
        view = { kind: 'list' }
        render()
        return
      }
      selectedTab = 'installed'
      view = { kind: 'item', id }
      render()
    },
  }

  const ctx = {
    layout,
    get(name) {
      if (name === 'pluginNavigation') return nav
      if (name === 'uiWorkspace') return { openSession() {} }
      return undefined
    },
    slots: { entries: () => [] },
  }
  const runtime = createSidekeyRuntime(ctx, null, {
    window: win,
    document,
    logger: { warn() {} },
    debounceMs: 1,
    waitMs: 160,
  })
  runtime.start()

  const findButton = (text) => document.querySelectorAll('button').find((button) => button.textContent === text)
  return {
    runtime,
    document,
    nav,
    findButton,
    getView: () => view,
    getTab: () => selectedTab,
  }
}

test('a bundle detail is its own history position and Back returns to the plugins list', async () => {
  const { runtime, findButton, getView } = pluginHarness({ packages: ['alpha', 'beta'] })
  await wait(20)
  let snap = runtime.snapshot()
  assert.equal(snap.count, 1)
  assert.deepEqual(snap.entries[0].route, { panelId: 'plugins', pluginView: { kind: 'list' } })

  findButton('alpha').click()
  await wait(30)
  assert.deepEqual(getView(), { kind: 'bundle', name: 'alpha' })
  snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.equal(snap.index, 1)
  assert.deepEqual(snap.entries[1].route, { panelId: 'plugins', pluginView: { kind: 'bundle', name: 'alpha' } })

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(back.index, 0)
  assert.deepEqual(getView(), { kind: 'list' })
  snap = runtime.snapshot()
  assert.equal(snap.index, 0)
  assert.equal(snap.count, 2, 'restoring the list must not add a history entry')

  const forward = await runtime.service.forward()
  await wait(25)
  assert.equal(forward.moved, true)
  assert.equal(forward.index, 1)
  assert.deepEqual(getView(), { kind: 'bundle', name: 'alpha' })
  assert.equal(runtime.snapshot().count, 2)
  runtime.dispose()
})

test('a bundle opened from a contributed tab returns to that tab list, not a stale detail', async () => {
  const { runtime, findButton, getView, getTab } = pluginHarness({
    contributed: [{ id: 'discover', label: '发现' }],
  })
  await wait(20)
  let snap = runtime.snapshot()
  assert.deepEqual(snap.entries[0].route, {
    panelId: 'plugins',
    pluginView: { kind: 'list' },
    tabs: { 'panel:plugins:header-tabs': '已安装' },
  })

  findButton('发现').click()
  await wait(30)
  snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(snap.entries[1].route, {
    panelId: 'plugins',
    pluginView: { kind: 'list' },
    tabs: { 'panel:plugins:header-tabs': '发现' },
  })

  findButton('发现里的 beta').click()
  await wait(30)
  assert.deepEqual(getView(), { kind: 'bundle', name: 'beta' })
  snap = runtime.snapshot()
  assert.equal(snap.count, 3)
  assert.deepEqual(snap.entries[2].route, { panelId: 'plugins', pluginView: { kind: 'bundle', name: 'beta' } })

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(back.index, 1)
  assert.deepEqual(getView(), { kind: 'list' })
  assert.equal(getTab(), 'discover', 'the contributed tab is selected again after the detail closes')
  snap = runtime.snapshot()
  assert.equal(snap.count, 3)
  assert.deepEqual(snap.entries[1].route.tabs, { 'panel:plugins:header-tabs': '发现' })

  const forward = await runtime.service.forward()
  await wait(25)
  assert.equal(forward.moved, true)
  assert.deepEqual(getView(), { kind: 'bundle', name: 'beta' })
  runtime.dispose()
})

test('a bundle opened from the Installed list while tabs exist returns to that list', async () => {
  const { runtime, findButton, getView, getTab } = pluginHarness({
    contributed: [{ id: 'discover', label: '发现' }],
  })
  await wait(20)
  findButton('alpha').click()
  await wait(30)
  assert.deepEqual(getView(), { kind: 'bundle', name: 'alpha' })
  let snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.equal(snap.entries[1].route.tabs, undefined, 'header tabs are hidden on a detail page')

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(back.index, 0)
  assert.deepEqual(getView(), { kind: 'list' })
  assert.equal(getTab(), 'installed')
  snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(snap.entries[0].route.tabs, { 'panel:plugins:header-tabs': '已安装' })
  runtime.dispose()
})

test('the More list and a bundle opened from it restore in both directions', async () => {
  const { runtime, findButton, getView } = pluginHarness({ more: ['gamma'] })
  await wait(20)

  findButton('更多').click()
  await wait(30)
  assert.deepEqual(getView(), { kind: 'more' })
  let snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(snap.entries[1].route, { panelId: 'plugins', pluginView: { kind: 'more' } })

  findButton('gamma').click()
  await wait(30)
  snap = runtime.snapshot()
  assert.equal(snap.count, 3)
  assert.deepEqual(snap.entries[2].route, { panelId: 'plugins', pluginView: { kind: 'bundle', name: 'gamma' } })

  let result = await runtime.service.back()
  await wait(25)
  assert.equal(result.moved, true)
  assert.equal(result.index, 1)
  assert.deepEqual(getView(), { kind: 'more' })

  result = await runtime.service.back()
  await wait(25)
  assert.equal(result.moved, true)
  assert.equal(result.index, 0)
  assert.deepEqual(getView(), { kind: 'list' })

  result = await runtime.service.forward()
  await wait(25)
  assert.equal(result.moved, true)
  assert.deepEqual(getView(), { kind: 'more' })

  result = await runtime.service.forward()
  await wait(25)
  assert.equal(result.moved, true)
  assert.deepEqual(getView(), { kind: 'bundle', name: 'gamma' })
  assert.equal(runtime.snapshot().count, 3)
  runtime.dispose()
})

test('an official plugin page is recorded and restores to the list', async () => {
  const { runtime, findButton, getView } = pluginHarness({ official: ['search'] })
  await wait(20)
  findButton('search').click()
  await wait(30)
  assert.deepEqual(getView(), { kind: 'item', id: 'search' })
  let snap = runtime.snapshot()
  assert.equal(snap.count, 2)
  assert.deepEqual(snap.entries[1].route, { panelId: 'plugins', pluginView: { kind: 'item', id: 'search' } })

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.deepEqual(getView(), { kind: 'list' })

  const forward = await runtime.service.forward()
  await wait(25)
  assert.equal(forward.moved, true)
  assert.deepEqual(getView(), { kind: 'item', id: 'search' })
  runtime.dispose()
})

test('a row configuration page restores through its bundle page and back again', async () => {
  const { runtime, findButton, getView } = pluginHarness({
    rows: { alpha: [{ rowId: 'alpha-row', title: 'Alpha 行', entryId: 'loader-entry', configure: true }] },
  })
  await wait(20)
  findButton('alpha').click()
  await wait(30)
  findButton('Alpha 行').click()
  await wait(30)
  assert.deepEqual(getView(), { kind: 'row', key: 'alpha#alpha-row' })
  let snap = runtime.snapshot()
  assert.equal(snap.count, 3)
  assert.deepEqual(snap.entries[2].route, {
    panelId: 'plugins', pluginView: { kind: 'row', key: 'alpha#alpha-row' },
  })

  let result = await runtime.service.back()
  await wait(25)
  assert.equal(result.moved, true)
  assert.equal(result.index, 1)
  assert.deepEqual(getView(), { kind: 'bundle', name: 'alpha' })

  result = await runtime.service.back()
  await wait(25)
  assert.equal(result.moved, true)
  assert.deepEqual(getView(), { kind: 'list' })

  result = await runtime.service.forward()
  await wait(25)
  assert.equal(result.moved, true)
  result = await runtime.service.forward()
  await wait(25)
  assert.equal(result.moved, true)
  assert.equal(result.index, 2)
  assert.deepEqual(getView(), { kind: 'row', key: 'alpha#alpha-row' })
  assert.equal(runtime.snapshot().count, 3)
  runtime.dispose()
})

test('a contributed tab page drawn by the tab is not restorable but Back still leaves it', async () => {
  const { runtime, findButton, getView, getTab } = pluginHarness({
    contributed: [{ id: 'discover', label: '发现' }],
  })
  await wait(20)
  findButton('发现').click()
  await wait(30)
  findButton('由标签自己绘制的页面').click()
  await wait(30)
  assert.deepEqual(getView(), { kind: 'tabPage', tab: 'discover' })
  let snap = runtime.snapshot()
  assert.equal(snap.count, 3)
  assert.deepEqual(snap.entries[2].route, { panelId: 'plugins', pluginView: { kind: 'tabPage' } })

  const back = await runtime.service.back()
  await wait(25)
  assert.equal(back.moved, true)
  assert.equal(back.index, 1)
  assert.deepEqual(getView(), { kind: 'list' })
  assert.equal(getTab(), 'discover')

  const forward = await runtime.service.forward()
  assert.equal(forward.moved, false)
  assert.equal(runtime.snapshot().index, 1, 'the unreachable tab page is skipped, not faked')
  assert.equal(runtime.snapshot().count, 3)
  runtime.dispose()
})
