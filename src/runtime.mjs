import { NavigationHistory, HistoryNavigator, cloneRoute } from './history.mjs'
import {
  signatureOf, outlierIndex, skeleton, matchLabel, onMarker, routesEquivalent, rowSignature,
} from './groups.mjs'

export const SIDEKEY_DEBUG_KEY = '__dshSidekeyHistory'
const TABLIST_MARKER = 'data-sidekey-tablist'
const IGNORE_SELECTOR = 'iframe, webview, .xterm'
const MODAL_SELECTOR = 'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'
const PEER_SELECTOR = 'button, a[href], [role="button"], [role="tab"], [role="option"], [role="radio"], [role="menuitemradio"]'
const GROUP_ATTRIBUTES = new Set(['aria-selected', 'aria-current', 'aria-pressed', 'aria-checked', 'data-state', 'data-active', 'hidden', 'data-global-panel', 'data-conversation-session'])
const MAX_PEER_LABEL = 24
const GROUP_WALK_DEPTH = 4
const MIN_EXPOSED_PEERS = 2
const SELECTION_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' ', 'Spacebar', 'PageUp', 'PageDown'])
const PLUGIN_PANEL_ID = 'plugins'

/** Map a DOM `MouseEvent.button` value to a logical navigation direction. */
export function directionForButton(button, swap = false) {
  if (button === 3) return swap ? 'forward' : 'back'
  if (button === 4) return swap ? 'back' : 'forward'
  return undefined
}

export function normalizeLabel(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * Create one runtime instance bound to a Client plugin context.
 * The caller owns start/dispose through `ctx.effect`.
 */
export function createSidekeyRuntime(ctx, React, overrides = {}) {
  const win = overrides.window ?? globalThis.window
  const doc = overrides.document ?? win?.document
  const now = overrides.now ?? (() => Date.now())
  const setTimeoutFn = overrides.setTimeout ?? ((callback, ms) => win.setTimeout(callback, ms))
  const clearTimeoutFn = overrides.clearTimeout ?? ((id) => win.clearTimeout(id))
  const log = overrides.logger ?? globalThis.console
  const debounceMs = overrides.debounceMs ?? 120
  const settleMs = overrides.settleMs ?? 2500
  const dedupeMs = overrides.dedupeMs ?? 90
  const pressWindowMs = overrides.pressWindowMs ?? 400
  // Switching a global panel back to a Session can take a couple of seconds while the
  // conversation renders; a short timeout would make the restore look unavailable and
  // skip past the entry. Give an arriving target more room before giving up.
  const waitMs = overrides.waitMs ?? 4000
  const surfaceSwap = overrides.swapButtons === true
  const markerGroupsEnabled = overrides.markerGroups !== false
  const layout = overrides.layout ?? ctx.layout
  if (!win || !doc || !layout) throw new Error('sidekey-navigation: window, document, and ctx.layout are required')

  const history = new NavigationHistory({ limit: overrides.limit ?? 50 })
  const surfaces = new Map()
  const state = {
    started: false,
    disposed: false,
    replaying: false,
    flushing: false,
    dirty: false,
    replacePending: false,
    timer: null,
    restoreSeq: 0,
    sessionId: undefined,
    activeView: undefined,
    viewSession: undefined,
    lastComputed: null,
    lastHandled: null,
    probeAbort: null,
    probing: false,
    stopLayout: null,
    stopObserver: null,
    lastResult: null,
    pendingClick: null,
    markerGroups: new Map(),
    lastRecordAt: null,
    inputSinceRecord: false,
    flushPromise: null,
    travelling: false,
    queuedSteps: 0,
    press: null,
  }
  const diagnostics = {
    startedAt: null,
    recordedCount: 0,
    replacedCount: 0,
    inputEvents: [],
    ignored: [],
    errors: [],
  }

  function rememberError(error) {
    const message = error instanceof Error ? error.message : String(error)
    diagnostics.errors.push(message)
    if (diagnostics.errors.length > 20) diagnostics.errors.shift()
  }

  function reportError(error) {
    rememberError(error)
    try {
      log?.warn?.('[sidekey-navigation]', error)
    } catch {
      // Logging must never break navigation.
    }
  }

  /** Compact description of one element for diagnostics. */
  function describeNode(element) {
    if (!element || element.nodeType !== 1) return null
    const rect = element.getBoundingClientRect?.()
    return {
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute('role'),
      text: normalizeLabel(element.textContent).slice(0, 40),
      ...(rect === undefined ? {} : { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) }),
    }
  }

  /** Remember a side-button event that reached the page but was not turned into navigation. */
  function noteIgnored(reason, event, element) {
    diagnostics.ignored.push({
      reason,
      type: event.type,
      button: event.button,
      where: describeNode(element ?? event.target),
      time: now(),
    })
    if (diagnostics.ignored.length > 16) diagnostics.ignored.shift()
  }

  function setSession(sessionId) {
    const next = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined
    if (state.sessionId === next) return
    state.sessionId = next
    state.activeView = undefined
    state.viewSession = undefined
    // Opening another Session is a navigation the user made, not a page settling.
    if (!state.replaying) state.inputSinceRecord = true
    schedule()
  }

  function clearSession(sessionId) {
    if (state.sessionId === sessionId) setSession(undefined)
  }

  function activePanelId() {
    return layout.panelInfo.getSnapshot().activePanelId ?? 'conversation'
  }

  function isVisible(element) {
    if (!element || element.isConnected === false || element.hidden === true) return false
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true') return false
    }
    try {
      const rects = element.getClientRects?.()
      if (rects && rects.length === 0) return false
      const style = win.getComputedStyle?.(element)
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
    } catch {
      // A detached or test-host element without layout APIs is judged by connectivity/attributes.
    }
    return true
  }

  function closestElement(target, selector) {
    const element = target && target.nodeType === 1 ? target : target?.parentElement
    if (!element || typeof element.closest !== 'function') return null
    return element.closest(selector)
  }

  function conversationTablist() {
    return doc.querySelector('[data-conversation-tabs]')
  }

  function visibleTabs(tablist) {
    if (!tablist) return []
    return Array.from(tablist.querySelectorAll('[role="tab"]')).filter(isVisible)
  }

  /**
   * The main conversation content names its Session even while an unsent blank
   * Session hides the header chrome and with it the header Session probe.
   */
  function renderedSessionId() {
    for (const content of Array.from(doc.querySelectorAll('[data-conversation-content]'))) {
      const variant = content.getAttribute('data-conversation-variant')
      if (variant !== null && variant !== 'main') continue
      if (!isVisible(content)) continue
      const id = content.getAttribute('data-conversation-session')
      if (typeof id === 'string' && id.length > 0) return id
    }
    return undefined
  }

  /** The rendered conversation leads: its Session probe effect can lag behind a commit. */
  function conversationSessionId() {
    return renderedSessionId() ?? (typeof state.sessionId === 'string' && state.sessionId.length > 0 ? state.sessionId : undefined)
  }

  function selectedLabel(tablist) {
    const selected = visibleTabs(tablist).find((tab) => tab.getAttribute('aria-selected') === 'true')
    return selected ? normalizeLabel(selected.textContent) : undefined
  }

  function conversationMoreTrigger(tablist) {
    if (!tablist) return undefined
    const row = tablist.parentElement
    if (!row) return undefined
    const buttons = Array.from(row.querySelectorAll('button[aria-haspopup="menu"]')).filter(isVisible)
    return buttons[0]
  }

  function knownConversationViewLabels() {
    const labels = new Set()
    try {
      const entries = ctx.slots?.entries?.('conversation.view') ?? []
      for (const entry of entries) {
        let label = entry?.options?.label
        if (typeof label === 'function') {
          try {
            label = label()
          } catch {
            label = undefined
          }
        }
        const normalized = normalizeLabel(label ?? entry?.options?.id ?? entry?.id)
        if (normalized) labels.add(normalized)
      }
    } catch {
      // An older Host without the slot registry is handled by the capture fallback.
    }
    return labels
  }

  function visibleViewMenuItems() {
    return Array.from(doc.querySelectorAll('[role="menuitem"]')).filter(isVisible)
  }

  function findViewMenuItem(label) {
    return visibleViewMenuItems().find((item) => normalizeLabel(item.textContent) === label)
  }

  function currentViewMenuItem() {
    const current = visibleViewMenuItems().filter((item) => item.getAttribute('aria-current') === 'page')
    if (current.length === 0) return undefined
    const known = knownConversationViewLabels()
    return current.find((item) => known.has(normalizeLabel(item.textContent))) ?? current[0]
  }

  function controlLabel(element) {
    return normalizeLabel(element.textContent)
  }

  function controlSignature(element) {
    return signatureOf((element.getAttribute('class') ?? '').split(/\s+/), element.getAttribute('style') ?? '')
  }

  /** A control that may belong to a selection row: short label, plain activation, no menu, no outbound link. */
  function isPeerControl(element) {
    if (!element || !isVisible(element)) return false
    const tag = element.tagName.toLowerCase()
    const role = element.getAttribute('role')
    const interactive = tag === 'button' || tag === 'a'
      || role === 'button' || role === 'tab' || role === 'option' || role === 'radio' || role === 'menuitemradio'
    if (!interactive) return false
    if (element.getAttribute('type') === 'submit') return false
    if (element.hasAttribute('aria-haspopup') || element.hasAttribute('aria-expanded')) return false
    if (element.disabled === true || element.getAttribute('aria-disabled') === 'true') return false
    if (tag === 'a') {
      const href = element.getAttribute('href') ?? ''
      if (element.getAttribute('target') === '_blank' || /^[a-z][a-z0-9+.-]*:/i.test(href)) return false
    }
    if (element.closest('[role="tablist"], [role="dialog"], [role="alertdialog"], dialog, [role="menu"], [role="menubar"], [role="listbox"], [role="tree"], [role="grid"], [role="table"], [data-sidekey-ignore]')) return false
    const label = controlLabel(element)
    return label.length > 0 && label.length <= MAX_PEER_LABEL
  }

  function holderOnMarker(peer, container) {
    const own = onMarker((name) => peer.getAttribute(name))
    if (own !== undefined) return own
    const parent = peer.parentElement
    if (parent !== null && parent !== container && parent.querySelectorAll(PEER_SELECTOR).length === 1) {
      return onMarker((name) => parent.getAttribute(name))
    }
    return undefined
  }

  /** Peers styled alike: they share at least one class token, or none of them has any class. */
  function isHomogeneous(peers) {
    const sets = peers.map((peer) => new Set((peer.getAttribute('class') ?? '').split(/\s+/).filter((token) => token.length > 0)))
    if (sets.every((set) => set.size === 0)) return true
    for (const token of sets[0]) {
      if (sets.every((set) => set.has(token))) return true
    }
    return false
  }

  /** Class tokens shared by most peers: a row's style, independent of how many peers it has. */
  function modeClassTokens(peers) {
    const counts = new Map()
    for (const peer of peers) {
      const tokens = (peer.getAttribute('class') ?? '').split(/\s+/).filter((token) => token.length > 0).sort().join(' ')
      counts.set(tokens, (counts.get(tokens) ?? 0) + 1)
    }
    let mode = ''
    let best = -1
    for (const [tokens, count] of counts) {
      if (count > best) {
        mode = tokens
        best = count
      }
    }
    return mode
  }

  /**
   * The built-in Plugins panel keeps its internal view (list, "more" list, a
   * bundle/official item/row page, or a contributed tab's own page) in its own
   * store. The page marks those views in the DOM, so the route carries the
   * view separately from the header tabs, which only exist on list views.
   */
  function pluginPanelRoot() {
    const root = doc.querySelector('[data-plugin-panel]')
    return root && isVisible(root) ? root : undefined
  }

  /** Back crumb of a page a contributed Plugins tab draws itself (DetailTop). */
  function pluginCrumb(root) {
    for (const button of Array.from(root.querySelectorAll('button'))) {
      if (!isVisible(button) || !button.hasAttribute('aria-label')) continue
      const parent = button.parentElement
      if (parent !== null && parent.tagName.toLowerCase() === 'div' && parent.hasAttribute('data-window-drag')) return button
    }
    return undefined
  }

  function readPluginView(panelId = activePanelId()) {
    if (panelId !== PLUGIN_PANEL_ID) return undefined
    const root = pluginPanelRoot()
    if (!root) return { kind: 'list' }
    const bundle = root.querySelector('[data-plugin-detail]')
    if (bundle && isVisible(bundle)) {
      const name = bundle.getAttribute('data-plugin-detail')
      if (name) return { kind: 'bundle', name }
    }
    const item = root.querySelector('[data-plugin-item-detail]')
    if (item && isVisible(item)) {
      const id = item.getAttribute('data-plugin-item-detail')
      if (id) return { kind: 'item', id }
    }
    const row = root.querySelector('[data-plugin-row-detail]')
    if (row && isVisible(row)) {
      const key = row.getAttribute('data-plugin-row-detail')
      if (key) return { kind: 'row', key }
    }
    const more = root.querySelector('[data-plugin-group="more"]')
    if (more && isVisible(more)) return { kind: 'more' }
    if (pluginCrumb(root) !== undefined) return { kind: 'tabPage' }
    return { kind: 'list' }
  }

  /**
   * Every selection group of the active panel, in document order.
   * kind: `aria` (role=tablist), `exposed` (exactly one peer carries explicit state),
   * `marker` (opted in with data-sidekey-tablist), `confirmed` (class outlier proven to
   * follow clicks), `candidate` (nothing readable, not yet proven).
   */
  function panelGroups(panelId) {
    const root = doc.querySelector('[data-global-panel]')
    if (!root || !isVisible(root)) return []
    const groups = []
    const keyCounts = new Map()
    // A row is named by its own labels, not by its position: rows appearing or
    // disappearing elsewhere in the panel must not rename it. Rows that share
    // the same labels are told apart by document order.
    const keyFor = (labels, explicitName) => {
      const base = explicitName === null
        ? `panel:${panelId}:row:${rowSignature(labels)}`
        : `panel:${panelId}:${explicitName}`
      const ordinal = keyCounts.get(base) ?? 0
      keyCounts.set(base, ordinal + 1)
      return ordinal === 0 ? base : `${base}#${ordinal}`
    }
    const namedFor = (element) => {
      const explicit = element.getAttribute(TABLIST_MARKER)
      if (explicit) return explicit
      return element.closest('[data-plugin-header-part="tabs"]') ? 'header-tabs' : null
    }
    for (const list of Array.from(root.querySelectorAll('[role="tablist"]')).filter(isVisible)) {
      if (list.closest('[data-sidekey-ignore]') !== null) continue
      const peers = Array.from(list.querySelectorAll('[role="tab"]')).filter(isVisible)
      if (peers.length === 0) continue
      const labels = peers.map(controlLabel)
      groups.push({
        key: keyFor(labels, namedFor(list)),
        kind: 'aria',
        explicit: list.hasAttribute(TABLIST_MARKER),
        container: list,
        peers,
        labels,
        selectedIndex: peers.findIndex((tab) => tab.getAttribute('aria-selected') === 'true'),
        outlierIndex: -1,
      })
    }
    const controls = Array.from(root.querySelectorAll(PEER_SELECTOR)).filter(isPeerControl)
    const counts = new Map()
    for (const control of controls) {
      let node = control.parentElement
      for (let depth = 0; node !== null && node !== root.parentElement && depth < GROUP_WALK_DEPTH; depth++) {
        counts.set(node, (counts.get(node) ?? 0) + 1)
        node = node.parentElement
      }
    }
    // Each control joins the innermost ancestor that holds at least two peer controls.
    const byContainer = new Map()
    for (const control of controls) {
      let node = control.parentElement
      for (let depth = 0; node !== null && depth < GROUP_WALK_DEPTH; depth++) {
        if ((counts.get(node) ?? 0) >= MIN_EXPOSED_PEERS) {
          const list = byContainer.get(node)
          if (list) list.push(control)
          else byContainer.set(node, [control])
          break
        }
        node = node.parentElement
      }
    }
    const identityCount = new Map()
    for (const [container, peers] of byContainer) {
      // A container can hold two peers while only one of them chose it as its innermost
      // row (a card body with a header row and a footer row). One peer is not a row.
      if (peers.length < MIN_EXPOSED_PEERS) continue
      const labels = peers.map(controlLabel)
      const explicitName = container.getAttribute(TABLIST_MARKER)
      const key = keyFor(labels, explicitName)
      // Confirmations follow the row's style, so they survive peers being added or removed
      // and another row appearing or disappearing before it.
      const base = panelId + '\u0000' + modeClassTokens(peers)
      const ordinal = identityCount.get(base) ?? 0
      identityCount.set(base, ordinal + 1)
      const identity = base + '\u0000' + ordinal
      const markers = peers.map((peer) => holderOnMarker(peer, container))
      const outlier = markerGroupsEnabled ? outlierIndex(peers.map(controlSignature)) : -1
      let kind = 'candidate'
      let selectedIndex = -1
      if (markers.filter((marker) => marker !== undefined).length === 1) {
        kind = 'exposed'
        selectedIndex = markers.findIndex((marker) => marker !== undefined)
      } else if (markerGroupsEnabled && explicitName !== null) {
        kind = 'marker'
        selectedIndex = outlier
      } else if (markerGroupsEnabled && peers.length >= 3 && isHomogeneous(peers)) {
        const record = state.markerGroups.get(identity)
        if (record !== undefined) {
          if (matchLabel(labels, record.label) >= 0) {
            kind = 'confirmed'
            selectedIndex = matchLabel(labels, record.label)
          } else {
            state.markerGroups.delete(identity)
          }
        }
      }
      groups.push({
        key,
        identity,
        kind,
        explicit: explicitName !== null,
        container,
        peers,
        labels,
        selectedIndex,
        outlierIndex: outlier,
      })
    }
    return groups
  }

  function readGroupLabel(group) {
    if (group.kind === 'candidate') return undefined
    return group.selectedIndex >= 0 ? group.labels[group.selectedIndex] : undefined
  }

  function readPanelTabs(panelId) {
    const tabs = {}
    for (const group of panelGroups(panelId)) {
      const label = readGroupLabel(group)
      if (label !== undefined) tabs[group.key] = label
    }
    return tabs
  }

  function skeletonUnique(panelId, key, value) {
    if (panelId === 'conversation') return false
    const group = panelGroups(panelId).find((entry) => entry.key === key)
    if (group === undefined) return false
    return group.labels.filter((label) => skeleton(label) === value).length === 1
  }

  /** Settle a click on a peer control: confirm, refresh, or forget its class-outlier group. */
  function evaluatePendingClick(panelId) {
    const pending = state.pendingClick
    if (pending === null) return
    state.pendingClick = null
    if (pending.panelId !== panelId || !markerGroupsEnabled) return
    const group = panelGroups(panelId).find((entry) => entry.identity === pending.identity)
    if (group === undefined || group.kind === 'aria' || group.kind === 'exposed' || group.explicit) {
      state.markerGroups.delete(pending.identity)
      return
    }
    const samePeers = group.labels.length === pending.labels.length
      && group.labels.every((label, index) => skeleton(label) === skeleton(pending.labels[index]))
    const clickedIsOutlier = group.outlierIndex === pending.clickedIndex
    const eligible = group.peers.length >= 3 && isHomogeneous(group.peers)
    if (eligible && samePeers && clickedIsOutlier && pending.outlierBefore !== pending.clickedIndex) {
      // The marker moved to the clicked control without the row changing: a selection row.
      state.markerGroups.set(group.identity, {
        selected: pending.clickedIndex,
        label: group.labels[pending.clickedIndex],
      })
      backfillPreviousSelection(panelId, group, pending)
      return
    }
    if (samePeers && clickedIsOutlier) {
      const record = state.markerGroups.get(group.identity)
      if (record !== undefined) {
        record.selected = pending.clickedIndex
        record.label = group.labels[pending.clickedIndex]
      }
      return
    }
    state.markerGroups.delete(group.identity)
  }

  /**
   * The entry that was current before this click was recorded while the row was still
   * unproven, so it lacks the row. The click revealed both that the row is a selection
   * row and which control was current before it; put that selection back into the entry
   * so going back returns to what the user actually saw.
   */
  function backfillPreviousSelection(panelId, group, pending) {
    if (pending.outlierBefore < 0) return
    const current = history.current
    if (current === undefined || current.route.panelId !== panelId) return
    if (typeof current.route.sessionId === 'string' && current.route.sessionId !== state.sessionId) return
    const previousLabel = pending.labels[pending.outlierBefore]
    if (previousLabel === undefined) return
    const route = cloneRoute(current.route)
    route.tabs = { ...(route.tabs ?? {}), [group.key]: previousLabel }
    history.record(route, { replace: true })
  }

  function rememberSelection(panelId, peer, group, index) {
    if (group.explicit) return
    const current = panelGroups(panelId).find((entry) => entry.peers.includes(peer)) ?? group
    const position = current.peers.includes(peer) ? current.peers.indexOf(peer) : index
    state.markerGroups.set(current.identity, {
      selected: position,
      label: current.labels[position],
    })
  }

  function selectionState(panelId, peer, label, mode) {
    const groups = panelGroups(panelId)
    const group = groups.find((entry) => entry.peers.includes(peer))
      ?? groups.find((entry) => matchLabel(entry.labels, label) >= 0)
    if (group === undefined) return false
    const index = group.peers.includes(peer) ? group.peers.indexOf(peer) : matchLabel(group.labels, label)
    if (index < 0) return false
    if (mode === 'state') return (group.kind === 'aria' || group.kind === 'exposed') && group.selectedIndex === index
    return group.kind !== 'aria' && group.kind !== 'exposed' && group.outlierIndex === index
  }

  function tabByLabel(tablist, label) {
    return visibleTabs(tablist).find((tab) => normalizeLabel(tab.textContent) === label)
  }

  function withSurfaces(baseRoute) {
    const fields = {}
    for (const [id, surface] of surfaces) {
      try {
        if (surface.applies && !surface.applies(baseRoute)) continue
        const value = surface.read()
        if (value === undefined) continue
        fields[id] = cloneRoute(value)
      } catch (error) {
        reportError(error)
      }
    }
    return Object.keys(fields).length === 0 ? baseRoute : { ...baseRoute, surfaces: fields }
  }

  async function probeFoldedConversationView() {
    if (state.probeAbort) state.probeAbort.abort()
    const controller = new AbortController()
    state.probeAbort = controller
    const tablist = conversationTablist()
    const trigger = conversationMoreTrigger(tablist)
    if (!trigger) {
      if (state.probeAbort === controller) state.probeAbort = null
      return undefined
    }
    state.probing = true
    let openedHere = false
    try {
      if (trigger.getAttribute('aria-expanded') === 'true') {
        const current = currentViewMenuItem()
        return current ? normalizeLabel(current.textContent) : undefined
      }
      trigger.click()
      openedHere = true
      const item = await waitForValue(() => {
        const current = currentViewMenuItem()
        return current ? current : undefined
      }, controller.signal, 900)
      return item ? normalizeLabel(item.textContent) : undefined
    } catch (error) {
      reportError(error)
      return undefined
    } finally {
      if (openedHere && trigger.getAttribute('aria-expanded') === 'true') {
        try {
          trigger.click()
        } catch {
          // The trigger disappeared while probing.
        }
      }
      if (state.probeAbort === controller) state.probeAbort = null
      state.probing = false
    }
  }

  /**
   * Read the current location. `probe: false` never opens the folded-view menu,
   * so it is safe to call while a restore is in flight.
   */
  async function captureRoute({ probe = true } = {}) {
    const panelId = activePanelId()
    let route
    if (panelId === 'conversation') {
      const sessionId = conversationSessionId()
      if (!sessionId) return null
      const tablist = conversationTablist()
      const visible = tablist && isVisible(tablist) ? selectedLabel(tablist) : undefined
      if (visible) {
        state.activeView = visible
        state.viewSession = sessionId
      } else if (tablist && isVisible(tablist)) {
        if (probe && (!state.activeView || state.viewSession !== sessionId)) {
          const folded = await probeFoldedConversationView()
          if (conversationSessionId() !== sessionId || activePanelId() !== 'conversation') return null
          state.activeView = folded
          state.viewSession = sessionId
        } else if (!state.activeView || state.viewSession !== sessionId) {
          state.activeView = undefined
          state.viewSession = sessionId
        }
      } else {
        state.activeView = undefined
        state.viewSession = sessionId
      }
      route = { panelId: 'conversation', sessionId }
      if (state.activeView) route.tabs = { 'conversation.views': state.activeView }
    } else {
      route = { panelId }
      evaluatePendingClick(panelId)
      if (panelId === PLUGIN_PANEL_ID) {
        const view = readPluginView(panelId)
        if (view !== undefined) route.pluginView = view
      }
      const tabs = readPanelTabs(panelId)
      if (Object.keys(tabs).length > 0) route.tabs = tabs
    }
    return withSurfaces(route)
  }

  function flush() {
    if (state.disposed || state.replaying || state.probing || state.flushing || !state.started) {
      return state.flushPromise ?? undefined
    }
    const run = runFlush().finally(() => {
      if (state.flushPromise === run) state.flushPromise = null
    })
    state.flushPromise = run
    return run
  }

  async function runFlush() {
    state.flushing = true
    try {
      while (state.dirty && !state.disposed && !state.replaying && !state.probing && state.started) {
        state.dirty = false
        const replace = state.replacePending
        state.replacePending = false
        const route = await captureRoute()
        if (route === null || state.disposed || state.replaying || state.probing || !state.started) continue
        state.lastComputed = cloneRoute(route)
        const previous = history.current?.route
        const equivalent = previous !== undefined
          && routesEquivalent(previous, route, (key, value) => skeletonUnique(route.panelId, key, value))
        // A change the user did not make, soon after an entry was written, is that
        // entry's own page settling (data arriving, rows re-rendering): correct the
        // entry instead of adding a second one for the same visit.
        const settling = state.lastRecordAt !== null && !state.inputSinceRecord
          && now() - state.lastRecordAt <= settleMs
        const result = history.record(route, { replace: replace || equivalent || settling })
        if (result.kind === 'recorded') {
          // The user's action has been written down. Until the next one, later
          // changes are this page settling. A capture that saw nothing change
          // keeps the flag: the page may still answer the click a moment later.
          state.inputSinceRecord = false
          diagnostics.recordedCount++
        }
        if (result.kind === 'replaced') diagnostics.replacedCount++
        if (result.kind !== 'same') state.lastRecordAt = now()
      }
    } catch (error) {
      reportError(error)
    } finally {
      state.flushing = false
      if (state.dirty && !state.disposed && !state.replaying && !state.probing && state.started && state.timer === null) {
        schedule({ delay: 0 })
      }
    }
  }

  function schedule({ delay = debounceMs, replace = false } = {}) {
    if (state.disposed || state.replaying || state.probing || !state.started) return
    if (replace) state.replacePending = true
    state.dirty = true
    if (state.flushing) return
    if (state.timer !== null) clearTimeoutFn(state.timer)
    state.timer = setTimeoutFn(() => {
      state.timer = null
      void flush()
    }, delay)
  }

  function pause(ms, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve(false)
        return
      }
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const timer = setTimeoutFn(() => finish(true), ms)
      const onAbort = () => {
        clearTimeoutFn(timer)
        finish(false)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  function waitForValue(probe, signal, timeout) {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve(undefined)
        return
      }
      const deadline = now() + timeout
      let settled = false
      let timer = null
      const finish = (value) => {
        if (settled) return
        settled = true
        if (timer !== null) clearTimeoutFn(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const onAbort = () => finish(undefined)
      const tick = () => {
        if (settled) return
        if (signal?.aborted) {
          finish(undefined)
          return
        }
        let value
        try {
          value = probe()
        } catch {
          value = undefined
        }
        if (value !== undefined && value !== null && value !== false) {
          finish(value)
          return
        }
        if (now() >= deadline) {
          finish(undefined)
          return
        }
        timer = setTimeoutFn(tick, 20)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      tick()
    })
  }

  async function restorePanelGroup(panelId, key, label, signal) {
    const found = await waitForValue(() => {
      const groups = panelGroups(panelId)
      const direct = groups.find((group) => group.key === key)
      if (direct !== undefined) {
        const index = matchLabel(direct.labels, label)
        if (index >= 0) return { group: direct, index }
      }
      // A row appeared or disappeared and shifted the positional keys: match by label alone.
      const hits = []
      for (const group of groups) {
        const index = matchLabel(group.labels, label)
        if (index >= 0) hits.push({ group, index })
      }
      return hits.length === 1 ? hits[0] : undefined
    }, signal, waitMs)
    if (found === undefined) return false
    const { group, index } = found
    if (group.kind === 'candidate') return false
    const peer = group.peers[index]
    if (group.kind === 'aria' || group.kind === 'exposed') {
      if (group.selectedIndex === index) return true
      peer.click()
      const selected = await waitForValue(() => selectionState(panelId, peer, label, 'state') ? true : undefined, signal, 1000)
      return selected === true
    }
    if (group.outlierIndex === index) {
      rememberSelection(panelId, peer, group, index)
      return true
    }
    peer.click()
    const marked = await waitForValue(() => selectionState(panelId, peer, label, 'outlier') ? true : undefined, signal, 1000)
    if (marked === true) rememberSelection(panelId, peer, group, index)
    return marked === true
  }

  async function restoreConversationView(label, signal) {
    const tablist = await waitForValue(() => {
      const current = conversationTablist()
      return current && isVisible(current) ? current : undefined
    }, signal, waitMs)
    if (!tablist) return false
    const direct = tabByLabel(tablist, label)
    if (direct) {
      if (direct.getAttribute('aria-selected') === 'true') return true
      direct.click()
      const selected = await waitForValue(
        () => selectedLabel(conversationTablist()) === label ? true : undefined,
        signal,
        1000,
      )
      return selected === true
    }
    const trigger = conversationMoreTrigger(tablist)
    if (!trigger) return false
    state.probing = true
    let openedHere = false
    try {
      let item
      if (trigger.getAttribute('aria-expanded') === 'true') {
        item = findViewMenuItem(label)
      } else {
        trigger.click()
        openedHere = true
        item = await waitForValue(() => findViewMenuItem(label), signal, 900)
      }
      if (!item || signal?.aborted) return false
      item.click()
      const closed = await waitForValue(
        () => trigger.getAttribute('aria-expanded') === 'false' ? true : undefined,
        signal,
        1000,
      )
      return closed === true
    } finally {
      if (openedHere && trigger.getAttribute('aria-expanded') === 'true') {
        try {
          trigger.click()
        } catch {
          // The header disappeared while restoring.
        }
      }
      state.probing = false
    }
  }

  function getWorkspace() {
    // Optional service lookup: accessing an undeclared ctx property is guarded by Cordis.
    return overrides.workspace ?? ctx.get?.('uiWorkspace')
  }

  function getPluginNavigation() {
    // Optional service: the manager exposes it only while the Plugins panel has access.
    return overrides.pluginNavigation ?? ctx.get?.('pluginNavigation')
  }

  /** The "More" entry of the plugins list, the only list view that contains the more group. */
  function pluginMoreTrigger() {
    const root = pluginPanelRoot()
    if (!root) return undefined
    for (const section of Array.from(root.querySelectorAll('[data-plugin-group="extensions"]'))) {
      if (!isVisible(section)) continue
      for (const button of Array.from(section.querySelectorAll('button'))) {
        if (!isVisible(button) || button.getAttribute('role') === 'switch') continue
        const head = button.parentElement
        if (head === null || head.parentElement !== section) continue
        if (head.querySelector('h3') === null) continue
        return button
      }
    }
    return undefined
  }

  /** The configure control of one row on a bundle detail page, if the row renders one. */
  function pluginRowControl(key) {
    const hash = key.indexOf('#')
    if (hash <= 0 || hash === key.length - 1) return undefined
    const pkg = key.slice(0, hash)
    const rowId = key.slice(hash + 1)
    const root = pluginPanelRoot()
    if (!root) return undefined
    const detail = root.querySelector('[data-plugin-detail]')
    if (!detail || !isVisible(detail) || detail.getAttribute('data-plugin-detail') !== pkg) return undefined
    for (const item of Array.from(detail.querySelectorAll('li[data-plugin-row]'))) {
      if (!isVisible(item)) continue
      const marked = item.getAttribute('data-plugin-row')
      let matches = marked === rowId || marked === key
      if (!matches) {
        matches = Array.from(item.querySelectorAll('code')).some((code) => normalizeLabel(code.textContent) === rowId)
      }
      if (!matches) {
        matches = Array.from(item.querySelectorAll('button')).some((button) =>
          button.getAttribute('role') !== 'switch' && normalizeLabel(button.textContent) === rowId)
      }
      if (!matches) continue
      return Array.from(item.querySelectorAll('button')).find((button) =>
        button.getAttribute('role') !== 'switch' && isVisible(button))
    }
    return undefined
  }

  function waitForPluginView(match, signal) {
    return waitForValue(() => {
      const live = readPluginView(PLUGIN_PANEL_ID)
      return live !== undefined && match(live) ? true : undefined
    }, signal, waitMs).then((value) => value === true)
  }

  /**
   * Move the Plugins panel to a recorded internal view. List and "more" leave any
   * detail through the manager's own `openList()` first, because header tabs are
   * hidden inside details and the manager resets its tab to Installed there.
   * The tabs pass that follows picks a contributed tab again when the target
   * was on one.
   */
  async function restorePluginView(target, signal) {
    const view = target ?? { kind: 'list' }
    if (typeof view !== 'object') return false
    const nav = getPluginNavigation()
    if (view.kind === 'list') {
      if (typeof nav?.openList !== 'function') return false
      nav.openList()
      return waitForPluginView((live) => live.kind === 'list', signal)
    }
    if (view.kind === 'more') {
      if (typeof nav?.openList !== 'function') return false
      nav.openList()
      if (!(await waitForPluginView((live) => live.kind === 'list', signal))) return false
      const trigger = await waitForValue(() => pluginMoreTrigger(), signal, waitMs)
      if (!trigger) return false
      trigger.click()
      return waitForPluginView((live) => live.kind === 'more', signal)
    }
    if (view.kind === 'bundle') {
      if (typeof view.name !== 'string' || view.name.length === 0 || typeof nav?.openBundle !== 'function') return false
      nav.openBundle(view.name)
      return waitForPluginView((live) => live.kind === 'bundle' && live.name === view.name, signal)
    }
    if (view.kind === 'item') {
      if (typeof view.id !== 'string' || view.id.length === 0 || typeof nav?.openItem !== 'function') return false
      nav.openItem(view.id)
      return waitForPluginView((live) => live.kind === 'item' && live.id === view.id, signal)
    }
    if (view.kind === 'row') {
      if (typeof view.key !== 'string' || typeof nav?.openBundle !== 'function') return false
      const hash = view.key.indexOf('#')
      if (hash <= 0 || hash === view.key.length - 1) return false
      const pkg = view.key.slice(0, hash)
      nav.openBundle(pkg)
      if (!(await waitForPluginView((live) => live.kind === 'bundle' && live.name === pkg, signal))) return false
      const control = await waitForValue(() => pluginRowControl(view.key), signal, waitMs)
      if (!control) return false
      control.click()
      return waitForPluginView((live) => live.kind === 'row' && live.key === view.key, signal)
    }
    // A contributed tab's self-drawn page has no reachable opener here.
    return false
  }

  async function restoreRoute(route, options) {
    const sequence = ++state.restoreSeq
    state.replaying = true
    let outcome = false
    try {
      outcome = await restoreRouteInner(route, options)
      if (outcome === true) state.lastComputed = cloneRoute(route)
      return outcome
    } finally {
      if (sequence === state.restoreSeq) {
        state.replaying = false
        // No re-read here: a verified restore may be named by the live page with a
        // shifted key or a changed counter, and a failed or cancelled one must not
        // push an entry or cut the forward branch. The user's own next action
        // schedules the next capture.
      }
    }
  }

  async function restoreRouteInner(route, { signal }) {
    try {
      if (!route || typeof route !== 'object' || signal.aborted) return false
      const surfaceTargets = Object.entries(route.surfaces ?? {})
      for (const [id, value] of surfaceTargets) {
        const surface = surfaces.get(id)
        if (!surface) return false
        if (surface.validate && !surface.validate(cloneRoute(value))) return false
      }
      if (route.panelId === 'conversation') {
        if (typeof route.sessionId !== 'string' || route.sessionId.length === 0) return false
        const workspace = getWorkspace()
        if (!workspace) return false
        if (activePanelId() !== 'conversation' || conversationSessionId() !== route.sessionId) {
          workspace.openSession(route.sessionId)
        }
        const sessionReady = await waitForValue(
          () => activePanelId() === 'conversation' && conversationSessionId() === route.sessionId ? true : undefined,
          signal,
          waitMs,
        )
        if (sessionReady !== true) return false
        const wantedView = route.tabs?.['conversation.views']
        if (wantedView) {
          const restored = await restoreConversationView(wantedView, signal)
          if (!restored) return false
          state.activeView = wantedView
          state.viewSession = route.sessionId
        }
      } else {
        if (typeof route.panelId !== 'string' || route.panelId.length === 0) return false
        try {
          layout.selectPanel(route.panelId)
        } catch (error) {
          rememberError(error)
          return false
        }
        if (!(await pause(0, signal))) return false
        if (activePanelId() !== route.panelId) return false
        if (route.panelId === PLUGIN_PANEL_ID) {
          const restored = await restorePluginView(route.pluginView, signal)
          if (!restored) return false
        }
        for (const [key, label] of Object.entries(route.tabs ?? {})) {
          if (key === 'conversation.views') continue
          const restored = await restorePanelGroup(route.panelId, key, label, signal)
          if (!restored) return false
        }
      }
      for (const [id, value] of surfaceTargets) {
        if (signal.aborted) return false
        await surfaces.get(id).restore(cloneRoute(value))
      }
      return !signal.aborted
    } catch (error) {
      if (!signal.aborted) reportError(error)
      return false
    }
  }

  const navigator = new HistoryNavigator(history, {
    restore: restoreRoute,
    // A candidate the page already shows would make the press look like it did
    // nothing; travel past it to the nearest place that actually differs.
    isRedundant: async (route) => {
      if (state.disposed) return false
      const live = await captureRoute({ probe: false })
      if (live === null) return false
      return routesEquivalent(live, route, (key, value) => skeletonUnique(live.panelId, key, value))
    },
    onChange: (snapshot) => {
      diagnostics.lastResult = {
        index: snapshot.index,
        count: snapshot.entries.length,
        time: now(),
      }
    },
  })

  /**
   * One press: travel one step. Presses made while a step is still running are
   * queued and carried out in order once it finishes, so a second press is a
   * second step instead of a restart of the first.
   */
  async function go(kind) {
    const step = kind === 'back' ? -1 : 1
    if (state.disposed || !state.started) return { moved: false, reason: 'stopped', index: history.index }
    state.queuedSteps += step
    if (state.travelling) return { moved: false, reason: 'queued', index: history.index }
    state.travelling = true
    let result = { moved: false, reason: 'stopped', index: history.index }
    try {
      while (state.queuedSteps !== 0 && !state.disposed && state.started) {
        const direction = state.queuedSteps > 0 ? 1 : -1
        state.queuedSteps = 0
        if (state.probeAbort) state.probeAbort.abort()
        // Record where the user is before moving, so a click made just before
        // the press is not lost and does not turn into a later phantom entry.
        if (state.timer !== null) {
          clearTimeoutFn(state.timer)
          state.timer = null
        }
        await flush()
        if (state.flushPromise !== null) await state.flushPromise
        result = direction === -1 ? await navigator.back() : await navigator.forward()
        diagnostics.lastResult = {
          moved: result.moved === true,
          reason: result.reason,
          index: history.index,
          skipped: result.skipped ?? [],
          time: now(),
        }
        if (result.error) rememberError(result.error)
        if (result.moved !== true && state.queuedSteps === direction) {
          // Nowhere further in that direction; repeating it would do nothing.
          state.queuedSteps = 0
        }
      }
    } finally {
      state.travelling = false
    }
    return { ...result, error: undefined }
  }

  function isBlockedByModal() {
    try {
      return Array.from(doc.querySelectorAll(MODAL_SELECTOR)).some(isVisible)
    } catch {
      return false
    }
  }

  function onMouseEvent(event) {
    if (state.disposed || !state.started) return
    const direction = directionForButton(event.button, surfaceSwap)
    if (!direction) return
    const ignored = closestElement(event.target, IGNORE_SELECTOR)
    if (ignored) {
      noteIgnored('embedded', event, ignored)
      return
    }
    diagnostics.inputEvents.push({
      type: event.type,
      button: event.button,
      direction,
      trusted: event.isTrusted === true,
      time: now(),
    })
    if (diagnostics.inputEvents.length > 16) diagnostics.inputEvents.shift()

    // The DSH application owns these buttons, including at history boundaries.
    event.preventDefault()
    event.stopPropagation()
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
    if (isBlockedByModal()) {
      noteIgnored('modal', event, null)
      return
    }

    // One physical press arrives as pointerup, then mouseup, then auxclick. Only
    // the first event of a press navigates: later events of the same press are
    // recognised by being of a type this press has not produced yet, and a repeat
    // of a type already seen within a short moment is dropped as well.
    const time = now()
    const press = state.press
    const samePress = press !== null && press.button === event.button && time - press.time <= pressWindowMs
      && (!press.seen.has(event.type) || time - press.time < dedupeMs)
    if (samePress) {
      press.seen.add(event.type)
      return
    }
    state.press = { button: event.button, seen: new Set([event.type]), time }
    state.lastHandled = { direction, time }
    void go(direction)
  }

  function onDocumentClick(event) {
    if (state.disposed || state.replaying || state.probing || !state.started) return
    state.inputSinceRecord = true
    const tab = closestElement(event.target, '[role="tab"]')
    if (tab !== null && tab.closest('[role="tablist"]') !== null) {
      // ARIA tabs carry their state; the capture reads it once the click has settled.
      schedule()
      return
    }
    const panelId = activePanelId()
    if (panelId !== 'conversation') {
      const control = closestElement(event.target, PEER_SELECTOR)
      if (control !== null && isPeerControl(control)) {
        const group = panelGroups(panelId).find((entry) => entry.kind !== 'aria' && entry.peers.includes(control))
        if (group !== undefined && group.kind !== 'exposed') {
          state.pendingClick = {
            panelId,
            key: group.key,
            identity: group.identity,
            clickedIndex: group.peers.indexOf(control),
            labels: group.labels.slice(),
            outlierBefore: group.outlierIndex,
          }
        }
        schedule()
        return
      }
    }
    const item = closestElement(event.target, '[role="menuitem"]')
    if (!item) return
    const tablist = conversationTablist()
    const trigger = conversationMoreTrigger(tablist)
    if (!trigger || trigger.getAttribute('aria-expanded') !== 'true') return
    const label = normalizeLabel(item.textContent)
    if (!knownConversationViewLabels().has(label)) return
    // A folded view keeps every visible role=tab unselected. Remember the row
    // selected from the overflow menu until a visible tab takes over.
    state.activeView = label
    state.viewSession = state.sessionId
    schedule()
  }

  function onDocumentPointerDown(event) {
    if (state.disposed) return
    // Only an ordinary press takes over; the side buttons' own press-down must
    // not cancel the step it is about to complete.
    if (event.button !== 0) return
    if (!state.replaying) state.inputSinceRecord = true
    state.queuedSteps = 0
    if (navigator.busy) navigator.cancel()
    if (state.probeAbort) state.probeAbort.abort()
  }

  function onDocumentKeyDown(event) {
    if (state.disposed || state.replaying || state.probing || !state.started) return
    state.inputSinceRecord = true
    if (SELECTION_KEYS.has(event.key)) schedule()
  }

  function mutationIsRelevant(record) {
    if (record.type === 'attributes') {
      const target = record.target
      if (!target || target.nodeType !== 1) return false
      if (target.matches('[data-global-panel]')) return true
      if (record.attributeName === 'data-conversation-session') {
        return Boolean(target.hasAttribute?.('data-conversation-content'))
      }
      if (!GROUP_ATTRIBUTES.has(record.attributeName)) return false
      if (record.attributeName === 'hidden') {
        return Boolean(target.closest?.('[role="tablist"], [data-global-panel]')) || Boolean(target.querySelector?.('[role="tablist"]'))
      }
      return Boolean(target.closest?.('[role="tablist"], [data-global-panel]'))
    }
    for (const node of [...record.addedNodes, ...record.removedNodes]) {
      if (node.nodeType !== 1) continue
      if (node.matches?.('[role="tablist"], [role="tab"], [data-global-panel], [data-conversation-content]')) return true
      if (node.querySelector?.('[role="tablist"], [role="tab"], [data-global-panel], [data-conversation-content], button, a[href]')) return true
      if (node.closest?.('[data-global-panel]') && node.matches?.(PEER_SELECTOR)) return true
    }
    return false
  }

  function onMutations(records) {
    if (state.disposed || state.replaying || state.probing || !state.started) return
    if (records.some(mutationIsRelevant)) schedule()
  }

  function registerSurface(descriptor) {
    if (state.disposed) throw new Error('sidekey-navigation: plugin is disposed')
    if (!descriptor || typeof descriptor.id !== 'string' || descriptor.id.length === 0) {
      throw new TypeError('sidekey-navigation: surface.id must be a non-empty string')
    }
    if (surfaces.has(descriptor.id)) {
      throw new Error(`sidekey-navigation: surface "${descriptor.id}" is already registered`)
    }
    if (typeof descriptor.read !== 'function' || typeof descriptor.restore !== 'function') {
      throw new TypeError('sidekey-navigation: surface.read and surface.restore must be functions')
    }
    if (descriptor.subscribe !== undefined && typeof descriptor.subscribe !== 'function') {
      throw new TypeError('sidekey-navigation: surface.subscribe must be a function')
    }
    if (descriptor.applies !== undefined && typeof descriptor.applies !== 'function') {
      throw new TypeError('sidekey-navigation: surface.applies must be a function')
    }
    if (descriptor.validate !== undefined && typeof descriptor.validate !== 'function') {
      throw new TypeError('sidekey-navigation: surface.validate must be a function')
    }
    const record = { ...descriptor, unsubscribe: null }
    surfaces.set(record.id, record)
    let active = true
    try {
      if (record.subscribe) {
        record.unsubscribe = record.subscribe(() => {
          if (!active || state.disposed) return
          // A cooperating plugin reports its own navigation; it is never "settling".
          state.inputSinceRecord = true
          schedule()
        })
      }
    } catch (error) {
      surfaces.delete(record.id)
      throw error
    }
    schedule({ replace: true })
    return () => {
      if (!active) return
      active = false
      try {
        if (typeof record.unsubscribe === 'function') record.unsubscribe()
      } catch (error) {
        reportError(error)
      }
      if (surfaces.get(record.id) === record) surfaces.delete(record.id)
      schedule({ replace: true })
    }
  }

  function snapshot() {
    const stored = history.snapshot()
    return {
      version: '0.1.0',
      started: state.started,
      busy: navigator.busy,
      index: stored.index,
      limit: stored.limit,
      count: stored.entries.length,
      canGoBack: history.canGoBack,
      canGoForward: history.canGoForward,
      entries: stored.entries.map((entry, index) => ({
        index,
        active: index === stored.index,
        key: entry.key,
        route: entry.route,
      })),
      lastComputed: state.lastComputed ? cloneRoute(state.lastComputed) : null,
      sessionId: conversationSessionId() ?? null,
      activeView: state.activeView ?? null,
      surfaces: [...surfaces.keys()],
      diagnostics: {
        ...diagnostics,
        inputEvents: diagnostics.inputEvents.map((event) => ({ ...event })),
        ignored: diagnostics.ignored.map((event) => ({ ...event })),
        errors: diagnostics.errors.slice(),
        lastResult: diagnostics.lastResult ? { ...diagnostics.lastResult } : null,
        markerGroups: [...state.markerGroups.keys()],
      },
    }
  }

  /** Read-only DOM facts about tab-like controls in the active panel, for diagnosis. */
  function inspectTabs() {
    const root = doc.querySelector('[data-global-panel]')
    const describe = (element, detailed = true) => {
      const parent = element.parentElement
      const attrs = {}
      for (const attr of Array.from(element.attributes ?? [])) {
        attrs[attr.name] = attr.value.length > 60 ? attr.value.slice(0, 60) + '…' : attr.value
      }
      const siblings = parent
        ? Array.from(parent.querySelectorAll('button, a[href], [role="tab"], [role="button"], [role="option"], [role="radio"], [role="menuitemradio"], [role="switch"], [role="checkbox"]'))
            .filter(isVisible)
            .slice(0, 12)
            .map((node) => normalizeLabel(node.textContent).slice(0, 24))
        : []
      return {
        tag: element.tagName.toLowerCase(),
        role: element.getAttribute('role'),
        text: normalizeLabel(element.textContent).slice(0, 48),
        parent: parent ? parent.tagName.toLowerCase() + (parent.getAttribute('role') ? '[' + parent.getAttribute('role') + ']' : '') : null,
        selected: element.getAttribute('aria-selected'),
        current: element.getAttribute('aria-current'),
        pressed: element.getAttribute('aria-pressed'),
        checked: element.getAttribute('aria-checked'),
        expanded: element.getAttribute('aria-expanded'),
        state: element.getAttribute('data-state'),
        active: element.getAttribute('data-active'),
        marker: element.getAttribute(TABLIST_MARKER),
        disabled: element.disabled === true || element.getAttribute('aria-disabled') === 'true',
        ...(detailed ? { attrs, siblings } : {}),
      }
    }
    const interactive = 'button, a[href], [role="tab"], [role="button"], [role="option"], [role="radio"], [role="menuitemradio"], [role="switch"], [role="checkbox"]'
    const conversation = conversationTablist()
    const panelId = activePanelId()
    return {
      panelId,
      root: root ? { tag: root.tagName.toLowerCase(), panel: root.getAttribute('data-global-panel') } : null,
      conversation: conversation ? {
        visibleTabs: visibleTabs(conversation).map(describe),
        more: conversationMoreTrigger(conversation) ? describe(conversationMoreTrigger(conversation)) : null,
      } : null,
      ariaTablists: root ? Array.from(root.querySelectorAll('[role="tablist"]')).filter(isVisible).map((list) => ({
        ...describe(list),
        tabs: Array.from(list.querySelectorAll('[role="tab"]')).filter(isVisible).map(describe),
      })) : [],
      groups: panelId === 'conversation' ? [] : panelGroups(panelId).map((group) => ({
        key: group.key,
        kind: group.kind,
        explicit: group.explicit,
        peers: group.labels,
        selected: readGroupLabel(group) ?? null,
        outlier: group.outlierIndex,
      })),
      interactive: root
        ? Array.from(root.querySelectorAll(interactive)).filter(isVisible).slice(0, 200)
            .map((element, index) => describe(element, index < 45))
        : [],
      embeds: Array.from(doc.querySelectorAll('iframe, webview')).map(describeNode),
      modalBlockers: Array.from(doc.querySelectorAll(MODAL_SELECTOR)).filter(isVisible).map(describeNode),
    }
  }

  /** What a real press over the control with this label would hit, and whether it is covered or embedded. */
  function probeControl(text) {
    const found = Array.from(doc.querySelectorAll(PEER_SELECTOR))
      .find((element) => isVisible(element) && normalizeLabel(element.textContent) === text)
    if (found === undefined) return { found: false }
    const rect = found.getBoundingClientRect()
    const under = doc.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return {
      found: true,
      control: describeNode(found),
      under: describeNode(under),
      embedded: Boolean(under?.closest?.('iframe, webview')),
      covered: under !== null && under !== found && !found.contains(under),
    }
  }

  const service = {
    registerSurface,
    back: () => go('back'),
    forward: () => go('forward'),
    getSnapshot: snapshot,
  }

  function start() {
    if (state.started || state.disposed) return
    state.started = true
    diagnostics.startedAt = now()
    win.addEventListener('pointerup', onMouseEvent, true)
    win.addEventListener('mouseup', onMouseEvent, true)
    win.addEventListener('auxclick', onMouseEvent, true)
    doc.addEventListener('click', onDocumentClick, true)
    doc.addEventListener('pointerdown', onDocumentPointerDown, true)
    doc.addEventListener('mousedown', onDocumentPointerDown, true)
    doc.addEventListener('keydown', onDocumentKeyDown, true)
    if (typeof win.MutationObserver === 'function' || typeof globalThis.MutationObserver === 'function') {
      const Observer = win.MutationObserver ?? globalThis.MutationObserver
      const observer = new Observer(onMutations)
      observer.observe(doc.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [...GROUP_ATTRIBUTES],
      })
      state.stopObserver = () => observer.disconnect()
    }
    state.stopLayout = layout.panelInfo.subscribe(() => {
      if (state.disposed) return
      if (!state.replaying) state.inputSinceRecord = true
      state.activeView = undefined
      state.viewSession = undefined
      schedule()
    })
    const debug = {
      version: '0.1.0',
      snapshot,
      inspectTabs,
      probeControl,
      back: service.back,
      forward: service.forward,
      dispatchButton(direction, { text } = {}) {
        const button = direction === 'back' ? 3 : direction === 'forward' ? 4 : undefined
        if (button === undefined) return false
        const target = typeof text === 'string'
          ? Array.from(doc.querySelectorAll(PEER_SELECTOR)).find((element) => isVisible(element) && normalizeLabel(element.textContent) === text) ?? doc.body
          : doc.body
        const event = new win.MouseEvent('auxclick', { bubbles: true, cancelable: true, button })
        target.dispatchEvent(event)
        return event.defaultPrevented
      },
    }
    try {
      win[SIDEKEY_DEBUG_KEY] = debug
    } catch {
      // A locked-down window may reject diagnostics globals; core navigation still runs.
    }
    schedule({ delay: debounceMs })
  }

  function dispose() {
    if (state.disposed) return
    state.disposed = true
    state.started = false
    if (state.timer !== null) clearTimeoutFn(state.timer)
    state.timer = null
    state.dirty = false
    if (state.probeAbort) state.probeAbort.abort()
    navigator.cancel()
    try {
      state.stopObserver?.()
    } catch {
      // Already disconnected.
    }
    try {
      state.stopLayout?.()
    } catch {
      // Already detached.
    }
    win.removeEventListener('pointerup', onMouseEvent, true)
    win.removeEventListener('mouseup', onMouseEvent, true)
    win.removeEventListener('auxclick', onMouseEvent, true)
    doc.removeEventListener('click', onDocumentClick, true)
    doc.removeEventListener('pointerdown', onDocumentPointerDown, true)
    doc.removeEventListener('mousedown', onDocumentPointerDown, true)
    doc.removeEventListener('keydown', onDocumentKeyDown, true)
    for (const surface of surfaces.values()) {
      try {
        if (typeof surface.unsubscribe === 'function') surface.unsubscribe()
      } catch {
        // Cleanup continues.
      }
    }
    surfaces.clear()
    state.pendingClick = null
    state.markerGroups.clear()
    state.press = null
    state.queuedSteps = 0
    state.travelling = false
    try {
      if (win[SIDEKEY_DEBUG_KEY]?.snapshot === snapshot) delete win[SIDEKEY_DEBUG_KEY]
    } catch {
      // Ignore a non-configurable diagnostics slot.
    }
  }

  return { service, start, dispose, setSession, clearSession, snapshot }
}
