import test from 'node:test'
import assert from 'node:assert/strict'
import {
  signatureOf, outlierIndex, skeleton, skeletonKey, rowSignature, matchLabel, onMarker, routesEquivalent,
} from '../src/groups.mjs'

test('signatures ignore class order and duplicates', () => {
  assert.equal(signatureOf(['tab', 'on']), signatureOf(['on', 'tab', 'tab']))
  assert.notEqual(signatureOf(['tab']), signatureOf(['tab', 'on']))
  assert.equal(signatureOf(['tab'], ' color: red '), signatureOf(['tab'], 'color: red'))
  assert.equal(signatureOf([]), signatureOf(['', '']))
})

test('the outlier is the single control whose signature differs from the majority', () => {
  assert.equal(outlierIndex(['tab', 'tab on', 'tab', 'tab']), 1)
  assert.equal(outlierIndex(['pill ac', 'pill', 'pill']), 0)
  assert.equal(outlierIndex(['a', 'a', 'a']), -1, 'no difference at all')
  assert.equal(outlierIndex(['a', 'b']), -1, 'two peers cannot tell which one is current')
  assert.equal(outlierIndex(['a', 'a', 'b', 'b']), -1, 'tied majority')
  assert.equal(outlierIndex(['a', 'a', 'b', 'c']), -1, 'more than one outlier')
  assert.equal(outlierIndex(['a on', 'a', 'a']), 0)
  assert.equal(outlierIndex([]), -1)
})

test('skeletons drop counters, punctuation and symbols but keep the words', () => {
  assert.equal(skeleton('已安装 (13)'), '已安装')
  assert.equal(skeleton('已安装 (14)'), skeleton('已安装 (13)'))
  assert.equal(skeleton('全部 (16.6k)'), skeleton('全部 (16.7k)'))
  assert.equal(skeleton('  Trajectory '), 'Trajectory')
  assert.equal(skeleton('···'), '')
  assert.equal(skeleton('2024'), '')
  assert.equal(skeleton('GPT-4'), 'GPT')
})

test('a peer set identity ignores order and counters', () => {
  assert.equal(skeletonKey(['已安装 (13)', '发现']), skeletonKey(['发现', '已安装 (14)']))
  assert.notEqual(skeletonKey(['发现', '主题']), skeletonKey(['发现', '收藏']))
})

test('a row signature ignores counters and order and survives neighbours changing', () => {
  const tabs = ['发现', '主题', '收藏', '已安装 (13)']
  assert.equal(rowSignature(tabs), rowSignature(['已安装 (14)', '收藏', '主题', '发现']))
  assert.notEqual(rowSignature(tabs), rowSignature([...tabs, '任务']))
  assert.notEqual(rowSignature(['概览', '详情']), rowSignature(['详情', '概览', '更多']))
  assert.match(rowSignature(tabs), /^[0-9a-z]{7}$/)
  assert.equal(rowSignature([]), rowSignature(['']))
})

test('label matching prefers the exact label and then a unique skeleton', () => {
  const labels = ['发现', '主题', '已安装 (14)']
  assert.equal(matchLabel(labels, '主题'), 1)
  assert.equal(matchLabel(labels, '已安装 (13)'), 2, 'a counter change still resolves')
  assert.equal(matchLabel(labels, '收藏'), -1)
  assert.equal(matchLabel(['任务 1', '任务 2'], '任务 3'), -1, 'an ambiguous skeleton never matches')
  assert.equal(matchLabel(['任务 1', '任务 2'], '任务 2'), 1, 'exact match wins over ambiguity')
  assert.equal(matchLabel(['2024'], '2025'), -1, 'a numeric-only label has no skeleton')
  assert.equal(matchLabel([], 'x'), -1)
})

test('explicit current-choice state is read from the documented attributes only', () => {
  const attr = (map) => (name) => (Object.hasOwn(map, name) ? map[name] : null)
  assert.equal(onMarker(attr({ 'aria-selected': 'true' })), 'aria-selected')
  assert.equal(onMarker(attr({ 'aria-selected': 'false' })), undefined)
  assert.equal(onMarker(attr({ 'aria-current': 'page' })), 'aria-current')
  assert.equal(onMarker(attr({ 'aria-current': 'true' })), 'aria-current')
  assert.equal(onMarker(attr({ 'aria-current': 'false' })), undefined)
  assert.equal(onMarker(attr({ 'aria-pressed': 'true' })), 'aria-pressed')
  assert.equal(onMarker(attr({ 'aria-pressed': 'false' })), undefined)
  assert.equal(onMarker(attr({ 'aria-checked': 'true', role: 'radio' })), 'aria-checked')
  assert.equal(onMarker(attr({ 'aria-checked': 'true', role: 'switch' })), undefined)
  assert.equal(onMarker(attr({ 'data-state': 'active' })), 'data-state')
  assert.equal(onMarker(attr({ 'data-state': 'inactive' })), undefined)
  assert.equal(onMarker(attr({ 'data-active': 'true' })), 'data-active')
  assert.equal(onMarker(attr({})), undefined)
})

test('routes are equivalent when only counter badges differ and the skeleton is unique', () => {
  const previous = { panelId: 'market', tabs: { 'panel:market:sel:0': '已安装 (13)' } }
  const next = { panelId: 'market', tabs: { 'panel:market:sel:0': '已安装 (14)' } }
  assert.equal(routesEquivalent(previous, next, () => true), true)
  assert.equal(routesEquivalent(previous, next, () => false), false, 'a shared skeleton must match exactly')
  assert.equal(routesEquivalent(previous, { panelId: 'market', tabs: { 'panel:market:sel:0': '主题' } }, () => true), false)
  assert.equal(routesEquivalent(previous, { panelId: 'other', tabs: { 'panel:market:sel:0': '已安装 (14)' } }, () => true), false)
  assert.equal(routesEquivalent(previous, { panelId: 'market' }, () => true), false, 'a group appeared or disappeared')
  assert.equal(routesEquivalent(previous, { panelId: 'market', tabs: { 'panel:market:sel:0': '2024' } }, () => true), false)
  assert.equal(routesEquivalent(undefined, next, () => true), false)
  assert.equal(
    routesEquivalent({ panelId: 'a', sessionId: 's1' }, { panelId: 'a', sessionId: 's2' }, () => true),
    false,
  )
})

test('surface coordinates take part in route equivalence regardless of key order', () => {
  const previous = { panelId: 'p', surfaces: { a: { x: 1, y: 2 } } }
  const next = { panelId: 'p', surfaces: { a: { y: 2, x: 1 } } }
  assert.equal(routesEquivalent(previous, next, () => true), true)
  assert.equal(routesEquivalent(previous, { panelId: 'p', surfaces: { a: { x: 1, y: 3 } } }, () => true), false)
  assert.equal(routesEquivalent({ panelId: 'p' }, { panelId: 'p', surfaces: { a: {} } }, () => true), false)
})

test('a plugin page view takes part in route equivalence', () => {
  const list = { panelId: 'plugins', pluginView: { kind: 'list' } }
  assert.equal(routesEquivalent(list, { panelId: 'plugins', pluginView: { kind: 'list' } }, () => true), true)
  assert.equal(routesEquivalent(list, { panelId: 'plugins', pluginView: { kind: 'more' } }, () => true), false)
  assert.equal(
    routesEquivalent(
      { panelId: 'plugins', pluginView: { kind: 'bundle', name: 'alpha' } },
      { panelId: 'plugins', pluginView: { kind: 'bundle', name: 'beta' } },
      () => true,
    ),
    false,
  )
  assert.equal(routesEquivalent(list, { panelId: 'plugins' }, () => true), false)
  assert.equal(
    routesEquivalent({ panelId: 'plugins' }, { panelId: 'plugins', pluginView: { kind: 'list' } }, () => true),
    false,
  )
})

test('a blank session and its first delivered view row are the same location', () => {
  const blank = { panelId: 'conversation', sessionId: 's1' }
  const active = { panelId: 'conversation', sessionId: 's1', tabs: { 'conversation.views': '对话' } }
  assert.equal(routesEquivalent(blank, active, () => true), true)
  assert.equal(routesEquivalent(active, blank, () => true), true)
  assert.equal(
    routesEquivalent(blank, { ...active, sessionId: 's2' }, () => true),
    false,
    'another session is another location',
  )
  assert.equal(
    routesEquivalent({ panelId: 'market' }, { panelId: 'market', tabs: { 'conversation.views': '对话' } }, () => true),
    false,
    'the missing view row is only waived for a conversation',
  )
  assert.equal(
    routesEquivalent(
      blank,
      { ...active, tabs: { ...active.tabs, 'panel:conversation:row': '其他' } },
      () => true,
    ),
    false,
    'other tab rows still have to match',
  )
  assert.equal(
    routesEquivalent(blank, { ...active, surfaces: { workbench: { page: 'x' } } }, () => true),
    false,
    'surfaces still have to match',
  )
})
