/**
 * Minimal DOM stand-in for runtime tests: elements, a document, and a window.
 * It implements only what the navigation runtime touches, and fails loudly on
 * an unsupported selector instead of silently matching nothing.
 */

function matchesSimple(element, selector) {
  const parsed = /^([a-z][a-z0-9]*)?((?:[#.][\w-]+|\[[^\]]+\])*)$/i.exec(selector)
  if (parsed === null) throw new Error(`fake-dom: unsupported selector "${selector}"`)
  const [, tag, rest] = parsed
  if (tag !== undefined && element.tag !== tag.toLowerCase()) return false
  for (const part of rest.match(/[#.][\w-]+|\[[^\]]+\]/g) ?? []) {
    if (part[0] === '#') {
      if (element.getAttribute('id') !== part.slice(1)) return false
    } else if (part[0] === '.') {
      if (!(element.getAttribute('class') ?? '').split(/\s+/).includes(part.slice(1))) return false
    } else {
      const inner = part.slice(1, -1)
      const equals = inner.indexOf('=')
      if (equals === -1) {
        if (!element.hasAttribute(inner)) return false
      } else {
        const name = inner.slice(0, equals)
        const value = inner.slice(equals + 1).replace(/^["']|["']$/g, '')
        if (element.getAttribute(name) !== value) return false
      }
    }
  }
  return true
}

export class FakeElement {
  constructor(tag, attrs = {}, children = [], text = '') {
    this.tag = tag
    this.attrs = { ...attrs }
    this.text = text
    this.parent = null
    this.root = null
    this.onClick = null
    this.nodeType = 1
    this._children = []
    this.style = {}
    for (const child of children) this.append(child)
  }

  append(child) {
    child.parent = this
    this._children.push(child)
    child.adopt(this.root)
    return child
  }

  remove() {
    if (this.parent === null) return
    const index = this.parent._children.indexOf(this)
    if (index >= 0) this.parent._children.splice(index, 1)
    this.parent = null
    this.adopt(null)
  }

  /** Point this subtree at its owning document (or at nothing when detached). */
  adopt(root) {
    this.root = root
    for (const child of this._children) child.adopt(root)
  }

  get tagName() { return this.tag.toUpperCase() }
  get parentElement() { return this.parent }
  get children() { return this._children.slice() }
  get isConnected() {
    let node = this
    while (node.parent !== null) node = node.parent
    return node.root !== null && node.root === this.root
  }
  get hidden() { return Object.hasOwn(this.attrs, 'hidden') }
  get disabled() { return Object.hasOwn(this.attrs, 'disabled') }
  get textContent() { return this.text + this._children.map((child) => child.textContent).join('') }
  set textContent(value) {
    for (const child of this._children) child.adopt(null)
    this._children = []
    this.text = String(value ?? '')
  }
  get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({ name, value })) }

  getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name) }
  setAttribute(name, value) { this.attrs[name] = String(value) }
  removeAttribute(name) { delete this.attrs[name] }

  descendants() {
    const result = []
    for (const child of this._children) {
      result.push(child)
      result.push(...child.descendants())
    }
    return result
  }

  matches(selector) {
    return selector.split(',').some((part) => matchesSimple(this, part.trim()))
  }

  closest(selector) {
    let node = this
    while (node !== null) {
      if (node.matches(selector)) return node
      node = node.parent
    }
    return null
  }

  querySelectorAll(selector) {
    return this.descendants().filter((element) => element.matches(selector))
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }

  getClientRects() { return [{}] }

  /** Run document capture listeners first, then the element's own handler, like a real click. */
  click() {
    if (this.root === null) throw new Error('fake-dom: clicking a detached element')
    this.root.dispatchClick(this)
  }
}

class FakeDocument {
  constructor(body) {
    this.body = body
    this.listeners = new Map()
    this.appClick = null
    body.root = this
    body.adopt(this)
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
  }

  dispatchClick(target) {
    const event = {
      type: 'click',
      target,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() {},
      stopImmediatePropagation() {},
    }
    for (const listener of [...(this.listeners.get('click') ?? [])]) listener(event)
    this.appClick?.(target)
    target.onClick?.()
  }

  createElement(tag) { return new FakeElement(tag) }

  querySelector(selector) { return this.body.querySelector(selector) }
  querySelectorAll(selector) { return this.body.querySelectorAll(selector) }
}

/** Build an element: `el('button', { type: 'button' }, [children], 'label')`. */
export function el(tag, attrs = {}, children = [], text = '') {
  return new FakeElement(tag, attrs, children, text)
}

/** A window + document whose body holds `children`. */
export function fakePage(children) {
  const body = new FakeElement('body', {}, children)
  const document = new FakeDocument(body)
  const listeners = new Map()
  const observers = []
  const win = {
    document,
    addEventListener(type, listener) {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) ?? []
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
    },
    /** Deliver one window-level event, such as a mouse button release. */
    dispatch(type, event) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event)
    },
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    /** Stands in for a real MutationObserver; tests deliver records explicitly. */
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback
        observers.push(this)
      }
      observe() {}
      disconnect() { this.callback = null }
    },
    emitMutation(records) {
      for (const observer of [...observers]) observer.callback?.(records)
    },
    MouseEvent: class {
      constructor(type, init) { Object.assign(this, { type }, init) }
    },
  }
  return { win, document, body }
}

/** A row of class-marked buttons whose "current" marker follows clicks, like a CSS-module tab row. */
export function markerRow(labels, selected, { base = 'tab', mark = 'on', container = 'head' } = {}) {
  const paint = (index) => {
    buttons.forEach((button, position) => {
      button.setAttribute('class', position === index ? `${base} ${mark}` : base)
    })
  }
  const buttons = labels.map((label) => el('button', { type: 'button', class: base }, [], label))
  buttons.forEach((button, index) => { button.onClick = () => paint(index) })
  paint(selected)
  return { row: el('div', { class: container }, buttons), buttons, paint }
}
