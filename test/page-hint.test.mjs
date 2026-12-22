import test from 'node:test'
import assert from 'node:assert/strict'
import { createSidekeyRuntime } from '../src/runtime.mjs'
import { compactPath, formatPageHint, joinPageParts } from '../src/labels.mjs'
import { el, fakePage } from './helpers/fake-dom.mjs'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function replaceChildren(parent, children) {
  for (const child of parent.children) child.remove()
  for (const child of children) parent.append(child)
}

const hintOf = (document) => document.querySelector('[data-sidekey-page-hint]')

test('page hint helpers keep paths short and name the blocked direction', () => {
  assert.equal(compactPath('D:\\file\\me\\code\\dsh-sidekey-control'), 'code/dsh-sidekey-control')
  assert.equal(compactPath('/home/me/code/dsh-sidekey-control/'), 'code/dsh-sidekey-control')
  assert.equal(compactPath('C:\\'), 'C:')
  assert.equal(compactPath(''), '')
  assert.equal(compactPath('code/dsh-sidekey-control', 1), 'dsh-sidekey-control')
  assert.equal(joinPageParts('插件', '', '插件', '已安装'), '插件 · 已安装')
  assert.equal(joinPageParts(['路径', '会话'], '对话'), '路径 · 会话 · 对话')

  assert.equal(formatPageHint('插件 · 已安装', 'back', { moved: true }), '当前页面：插件 · 已安装')
  assert.equal(
    formatPageHint('插件 · 插件详情页 · 侧键提示', 'back', { moved: false, reason: 'exhausted' }),
    '当前页面：插件 · 插件详情页 · 侧键提示（无法退回）',
  )
  assert.equal(
    formatPageHint('插件 · 已安装', 'forward', { moved: false, reason: 'exhausted' }),
    '当前页面：插件 · 已安装（无法前进）',
  )
  assert.equal(formatPageHint('插件 · 已安装', 'back', { moved: false, reason: 'cancelled' }), undefined)
  assert.equal(formatPageHint('', 'back', { moved: true }), '当前页面：未知页面')
})

/** A fake Conversation panel whose Session metadata is available through the services. */
function conversationHintHarness({
  summary = { id: 's1', title: '修复提示', displayTitle: '修复提示', cwd: 'D:\\file\\me\\code\\dsh-sidekey-control' },
  workspace = {
    workspaceId: 'w1', title: 'dsh-sidekey-control', path: 'D:\\file\\me\\code\\dsh-sidekey-control', sessionIds: ['s1'],
  },
  withTabs = true,
} = {}) {
  const content = el('div', {
    'data-conversation-content': '',
    'data-conversation-variant': 'main',
    'data-conversation-session': summary.id,
  })
  const tabs = withTabs
    ? ['对话', '轨迹'].map((label, index) => {
      const tab = el('button', {
        type: 'button', role: 'tab', 'aria-selected': index === 0 ? 'true' : 'false',
      }, [], label)
      tab.onClick = () => {
        for (const peer of tabs) peer.setAttribute('aria-selected', peer === tab ? 'true' : 'false')
      }
      return tab
    })
    : []
  if (withTabs) content.append(el('div', { role: 'tablist', 'data-conversation-tabs': '' }, tabs))
  const { win, document } = fakePage([content])
  const layout = {
    panelInfo: { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} },
    selectPanel() {},
  }
  const ctx = {
    layout,
    get(name) {
      if (name === 'uiWorkspace') return { openSession() {} }
      if (name === 'sessions') {
        return { list: { getSnapshot: () => ({ byId: summary === undefined ? {} : { [summary.id]: summary } }) } }
      }
      if (name === 'workspaces') {
        return { list: { getSnapshot: () => ({ items: workspace === undefined ? [] : [workspace] }) } }
      }
      return undefined
    },
    slots: { entries: () => [] },
  }
  const runtime = createSidekeyRuntime(ctx, null, {
    window: win,
    document,
    logger: { warn() {} },
    debounceMs: 1,
    waitMs: 80,
  })
  runtime.setSession(summary.id)
  runtime.start()
  return { runtime, document, tabs }
}

test('Back and Forward announce the reached Session page, its workspace path and view', async () => {
  const { runtime, document, tabs } = conversationHintHarness()
  await wait(20)
  assert.equal(runtime.snapshot().count, 1)
  assert.equal(runtime.snapshot().lastHint, null)

  tabs[1].click()
  await wait(25)
  assert.equal(runtime.snapshot().index, 1)

  const back = await runtime.service.back()
  assert.equal(back.moved, true)
  const hint = hintOf(document)
  assert.ok(hint, 'a hint is shown after a successful Back')
  assert.equal(hint.textContent, '当前页面：code/dsh-sidekey-control · 修复提示 · 对话')
  assert.equal(hint.getAttribute('role'), 'status')
  assert.equal(hint.getAttribute('data-sidekey-ignore'), '')
  assert.equal(runtime.snapshot().lastHint, hint.textContent)
  assert.equal(runtime.snapshot().count, 2, 'the hint does not add a history entry')

  const blockedBack = await runtime.service.back()
  assert.equal(blockedBack.moved, false)
  assert.equal(blockedBack.reason, 'exhausted')
  assert.equal(hintOf(document), hint, 'the same hint element is refreshed')
  assert.equal(hint.textContent, '当前页面：code/dsh-sidekey-control · 修复提示 · 对话（无法退回）')

  const forward = await runtime.service.forward()
  assert.equal(forward.moved, true)
  assert.equal(hintOf(document).textContent, '当前页面：code/dsh-sidekey-control · 修复提示 · 轨迹')

  const blockedForward = await runtime.service.forward()
  assert.equal(blockedForward.moved, false)
  assert.equal(hintOf(document).textContent, '当前页面：code/dsh-sidekey-control · 修复提示 · 轨迹（无法前进）')
  assert.equal(runtime.snapshot().count, 2)

  runtime.dispose()
  assert.equal(hintOf(document), null, 'disposing removes the hint')
})

test('an unsent Session adds 新会话 to its workspace path instead of repeating the folder name', async () => {
  const { runtime, document } = conversationHintHarness({
    summary: {
      id: 's2', blank: true, displayTitle: 'dsh-sidekey-control', cwd: 'D:\\file\\me\\code\\dsh-sidekey-control',
    },
    workspace: {
      workspaceId: 'w1', title: 'dsh-sidekey-control', path: 'D:\\file\\me\\code\\dsh-sidekey-control', sessionIds: ['s2'],
    },
    withTabs: false,
  })
  await wait(20)
  assert.equal(runtime.snapshot().count, 1)
  const result = await runtime.service.back()
  assert.equal(result.moved, false)
  assert.equal(hintOf(document).textContent, '当前页面：code/dsh-sidekey-control · 新会话（无法退回）')
  runtime.dispose()
})

test('a workspace title is only added when it says more than the path already does', async () => {
  const same = conversationHintHarness({
    workspace: {
      workspaceId: 'w1', title: 'code/dsh-sidekey-control', path: 'D:\\file\\me\\code\\dsh-sidekey-control', sessionIds: ['s1'],
    },
  })
  await wait(20)
  await same.runtime.service.back()
  assert.equal(
    hintOf(same.document).textContent,
    '当前页面：code/dsh-sidekey-control · 修复提示 · 对话（无法退回）',
    'a title that is the same as the shown path is not repeated',
  )
  same.runtime.dispose()

  const named = conversationHintHarness({
    workspace: {
      workspaceId: 'w1', title: '侧键插件', path: 'D:\\file\\me\\code\\dsh-sidekey-control', sessionIds: ['s1'],
    },
  })
  await wait(20)
  await named.runtime.service.back()
  assert.equal(
    hintOf(named.document).textContent,
    '当前页面：code/dsh-sidekey-control · 侧键插件 · 修复提示 · 对话（无法退回）',
  )
  named.runtime.dispose()
})

function pluginHintHarness({ hintHoldMs, hintFadeMs } = {}) {
  const pageRoot = el('section', { 'data-plugin-panel': '' })
  const globalRoot = el('div', { 'data-global-panel': 'plugins' }, [pageRoot])
  const sidebarButton = el('button', {
    type: 'button', 'aria-current': 'page', 'aria-label': '插件',
  }, [], '插件')
  const { win, document } = fakePage([sidebarButton, globalRoot])
  const panel = { activePanelId: 'plugins' }
  const layout = {
    panelInfo: { getSnapshot: () => ({ ...panel }), subscribe: () => () => {} },
    selectPanel(id) { panel.activePanelId = id },
  }
  const titles = { alpha: '侧键提示', beta: '探索工具', gamma: '实验工具' }
  const row = { rowId: 'alpha-row', title: '行配置' }
  let view = { kind: 'list' }
  let selectedTab = 'installed'

  const detailTop = (label, onBack, text = label) => {
    const crumb = el('button', { type: 'button', 'aria-label': label }, [], text)
    crumb.onClick = () => {
      onBack()
      render()
    }
    return el('div', { class: 'detailTop', 'data-window-drag': '' }, [crumb])
  }
  const tabButton = (id, label) => {
    const button = el('button', {
      type: 'button', role: 'tab', 'aria-selected': id === selectedTab ? 'true' : 'false',
    }, [], label)
    button.onClick = () => {
      selectedTab = id
      view = { kind: 'list' }
      render()
    }
    return button
  }
  const tabHeader = () => el('div', { 'data-plugin-header-part': 'tabs' }, [
    el('div', { role: 'tablist' }, [tabButton('installed', '已安装'), tabButton('discover', '发现')]),
  ])
  const packageCard = (name) => {
    const open = el('button', { type: 'button', class: 'cardTitle' }, [], titles[name] ?? name)
    open.onClick = () => {
      view = { kind: 'bundle', name }
      render()
    }
    return el('li', { 'data-plugin-package': name }, [open])
  }
  const itemCard = () => {
    const open = el('button', { type: 'button', class: 'cardTitle' }, [], '搜索')
    open.onClick = () => {
      view = { kind: 'item', id: 'search' }
      render()
    }
    return el('li', { 'data-plugin-item': 'search' }, [open])
  }

  const renderList = () => {
    const children = [tabHeader()]
    if (selectedTab === 'installed') {
      children.push(el('section', { 'data-plugin-group': 'bundles' }, [
        el('ul', {}, ['alpha', 'beta'].map(packageCard)),
      ]))
      children.push(el('section', { 'data-plugin-group': 'basic' }, [el('ul', {}, [itemCard()])]))
      const moreButton = el('button', { type: 'button' }, [], '更多')
      moreButton.onClick = () => {
        view = { kind: 'more' }
        render()
      }
      children.push(el('section', { 'data-plugin-group': 'extensions' }, [
        el('div', { class: 'groupHead' }, [el('h3', {}, [], '扩展'), moreButton]),
      ]))
    } else {
      const openPage = el('button', { type: 'button' }, [], '打开标签页面')
      openPage.onClick = () => {
        view = { kind: 'tabPage' }
        render()
      }
      children.push(el('div', { class: 'contributed' }, [openPage]))
    }
    return children
  }

  const renderBundle = (name) => {
    const rowButton = el('button', { type: 'button', class: 'rowOpen' }, [], row.title)
    rowButton.onClick = () => {
      view = { kind: 'row', key: `${name}#${row.rowId}` }
      render()
    }
    return [el('div', { class: 'detail', 'data-plugin-detail': name }, [
      detailTop('返回插件', () => { view = { kind: 'list' } }, '插件'),
      el('h3', {}, [], titles[name] ?? name),
      el('section', { class: 'detailSection', 'data-plugin-rows': '' }, [el('ul', {}, [
        el('li', { 'data-plugin-row': row.rowId }, [rowButton]),
      ])]),
    ])]
  }

  const render = () => {
    let children
    if (view.kind === 'list') children = renderList()
    else if (view.kind === 'more') {
      children = [
        el('header', { 'data-window-drag': '' }, [el('h1', {}, [], '实验性插件')]),
        el('section', { 'data-plugin-group': 'more' }, [el('ul', {}, [packageCard('gamma')])]),
      ]
    } else if (view.kind === 'bundle') children = renderBundle(view.name)
    else if (view.kind === 'item') {
      children = [el('div', { class: 'detail', 'data-plugin-item-detail': view.id }, [
        detailTop('返回插件', () => { view = { kind: 'list' } }, '插件'),
        el('h3', {}, [], '搜索'),
      ])]
    } else if (view.kind === 'row') {
      children = [el('div', { class: 'detail', 'data-plugin-row-detail': view.key }, [
        detailTop('返回 侧键提示', () => { view = { kind: 'bundle', name: 'alpha' } }, '侧键提示'),
        el('h3', {}, [], row.title),
      ])]
    } else if (view.kind === 'tabPage') {
      children = [el('div', { class: 'tabPage' }, [
        detailTop('返回 发现', () => { view = { kind: 'list' } }, '发现'),
        el('p', {}, [], '标签页面内容'),
      ])]
    } else children = []
    replaceChildren(pageRoot, children)
  }
  render()

  const nav = {
    openList() {
      selectedTab = 'installed'
      view = { kind: 'list' }
      render()
    },
    openBundle(name) {
      selectedTab = 'installed'
      view = { kind: 'bundle', name }
      render()
    },
    openItem(id) {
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
    ...(hintHoldMs === undefined ? {} : { hintHoldMs }),
    ...(hintFadeMs === undefined ? {} : { hintFadeMs }),
  })
  runtime.start()
  return {
    runtime,
    win,
    document,
    nav,
    findButton: (text) => document.querySelectorAll('button').find((button) => button.textContent === text),
    getView: () => view,
  }
}

test('a Plugins list, a bundle detail and both history boundaries describe the page and direction', async () => {
  const { runtime, document, findButton } = pluginHintHarness()
  await wait(20)
  assert.equal(runtime.snapshot().count, 1)

  let result = await runtime.service.back()
  assert.equal(result.moved, false)
  assert.equal(hintOf(document).textContent, '当前页面：插件 · 已安装（无法退回）')

  findButton('侧键提示').click()
  await wait(30)
  assert.deepEqual(runtime.snapshot().entries.at(-1).route.pluginView, { kind: 'bundle', name: 'alpha' })

  result = await runtime.service.back()
  assert.equal(result.moved, true)
  assert.equal(hintOf(document).textContent, '当前页面：插件 · 已安装')

  result = await runtime.service.forward()
  assert.equal(result.moved, true)
  assert.equal(hintOf(document).textContent, '当前页面：插件 · 插件详情页 · 侧键提示')

  result = await runtime.service.forward()
  assert.equal(result.moved, false)
  assert.equal(hintOf(document).textContent, '当前页面：插件 · 插件详情页 · 侧键提示（无法前进）')
  assert.equal(runtime.snapshot().count, 2, 'hints and failed presses add no history entries')
  runtime.dispose()
})

test('the Plugins More list, item detail, row detail and a contributed tab page are named from their chrome', async () => {
  const more = pluginHintHarness()
  await wait(20)
  more.findButton('更多').click()
  await wait(30)
  await more.runtime.service.back()
  assert.equal(hintOf(more.document).textContent, '当前页面：插件 · 已安装')
  await more.runtime.service.forward()
  assert.equal(hintOf(more.document).textContent, '当前页面：插件 · 实验性插件')
  more.runtime.dispose()

  const item = pluginHintHarness()
  await wait(20)
  item.findButton('搜索').click()
  await wait(30)
  await item.runtime.service.back()
  await item.runtime.service.forward()
  assert.equal(hintOf(item.document).textContent, '当前页面：插件 · 插件详情页 · 搜索')
  item.runtime.dispose()

  const row = pluginHintHarness()
  await wait(20)
  row.findButton('侧键提示').click()
  await wait(30)
  row.findButton('行配置').click()
  await wait(30)
  await row.runtime.service.back()
  await row.runtime.service.forward()
  assert.equal(hintOf(row.document).textContent, '当前页面：插件 · 插件详情页 · 行配置')
  row.runtime.dispose()

  const tabPage = pluginHintHarness()
  await wait(20)
  tabPage.findButton('发现').click()
  await wait(30)
  tabPage.findButton('打开标签页面').click()
  await wait(30)
  await tabPage.runtime.service.back()
  assert.equal(hintOf(tabPage.document).textContent, '当前页面：插件 · 发现')
  await tabPage.runtime.service.forward()
  assert.equal(hintOf(tabPage.document).textContent, '当前页面：插件 · 发现（无法前进）')
  tabPage.runtime.dispose()
})

test('the page hint fades out after its hold time and leaves navigation history alone', async () => {
  const { runtime, document } = pluginHintHarness({ hintHoldMs: 15, hintFadeMs: 15 })
  await wait(20)
  await runtime.service.back()
  assert.ok(hintOf(document))
  await wait(80)
  assert.equal(hintOf(document), null, 'the hint removes itself after the fade')
  assert.equal(runtime.snapshot().count, 1)
  runtime.dispose()
})

test('a side-button press shows the hint, and a modal blocker is reported without navigating', async () => {
  const { runtime, win, document } = pluginHintHarness()
  await wait(20)
  const press = (button) => win.dispatch('auxclick', {
    type: 'auxclick', button, target: document.body,
    preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {},
  })

  press(3)
  await wait(30)
  assert.equal(hintOf(document).textContent, '当前页面：插件 · 已安装（无法退回）')
  assert.equal(runtime.snapshot().count, 1)

  const dialog = el('div', { role: 'dialog', 'aria-modal': 'true' }, [])
  document.body.append(dialog)
  const lastResult = runtime.snapshot().diagnostics.lastResult
  press(4)
  await wait(15)
  assert.equal(hintOf(document).textContent, '当前页面：插件 · 已安装（无法前进）')
  assert.equal(runtime.snapshot().count, 1)
  assert.deepEqual(runtime.snapshot().diagnostics.lastResult, lastResult, 'the modal consumed the press before navigation')
  assert.ok(runtime.snapshot().diagnostics.ignored.some((entry) => entry.reason === 'modal'))
  runtime.dispose()
})
