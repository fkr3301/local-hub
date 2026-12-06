/**
 * Minimal DOM good enough for BranchTree's rendering path.
 *
 * This is not a browser: it exists so the real branch-tree.js and plan-tree.js
 * can be exercised end to end (card creation, incremental updates, the inline
 * editor, the off-screen hint) in plain Node, where Electron cannot start here.
 */
class ClassList {
  constructor(node) { this.node = node; this.set = new Set() }
  _sync() { this.node._class = [...this.set].join(' ') }
  add(...names) { for (const n of names) if (n) this.set.add(n); this._sync() }
  remove(...names) { for (const n of names) this.set.delete(n); this._sync() }
  toggle(name, force) {
    const on = force === undefined ? !this.set.has(name) : Boolean(force)
    if (on) this.set.add(name); else this.set.delete(name)
    this._sync()
    return on
  }
  contains(name) { return this.set.has(name) }
}

/** Enough of CSSStyleDeclaration for code that sets and reads custom properties. */
class Style {
  constructor() { this._props = new Map() }
  setProperty(name, value) { this._props.set(String(name), String(value)) }
  getPropertyValue(name) { return this._props.get(String(name)) ?? '' }
  removeProperty(name) { const old = this.getPropertyValue(name); this._props.delete(String(name)); return old }
}

class Node {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.children = []
    this.parentNode = null
    this.attributes = {}
    this.dataset = {}
    this.style = new Style()
    this._class = ''
    this.classList = new ClassList(this)
    this._text = ''
    this.listeners = new Map()
    this.hidden = false
    this.disabled = false
    this.value = ''
    this.checked = false
    this.type = ''
    this.rows = 0
    this.name = ''
    this.placeholder = ''
    this.title = ''
  }
  get className() { return this._class }
  set className(value) { this._class = String(value ?? ''); this.classList.set = new Set(this._class.split(/\s+/).filter(Boolean)) }
  get textContent() {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map(c => c.textContent).join('')
  }
  set textContent(value) { this._text = String(value ?? ''); this.children = [] }
  append(...nodes) { for (const n of nodes) { n.parentNode = this; this.children.push(n) } }
  prepend(...nodes) { for (const n of nodes.reverse()) { n.parentNode = this; this.children.unshift(n) } }
  replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes) }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this) }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') this.className = value }
  getAttribute(name) { return this.attributes[name] ?? null }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn) }
  dispatch(type, event = {}) {
    const e = { type, target: event.target ?? this, stopPropagation() {}, preventDefault() {}, ...event }
    let node = this
    while (node) { for (const fn of node.listeners.get(type) ?? []) fn(e); node = node.parentNode }
    return e
  }
  /** Depth-first search, mirroring what the renderer asks of the DOM. */
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  querySelectorAll(selector) {
    const out = []
    const match = node => {
      // Supports "tag", ".class", "[attr]", "[attr=\"v\"]" and "tag.class".
      const attrMatch = /\[([a-z-]+)(?:="([^"]*)")?\]/u.exec(selector)
      const classMatch = /\.([a-z0-9-]+)/iu.exec(selector)
      const tagMatch = /^([a-z]+)/iu.exec(selector)
      if (tagMatch && node.tagName !== tagMatch[1].toUpperCase()) return false
      if (classMatch && !node.classList.contains(classMatch[1])) return false
      if (attrMatch) {
        const actual = node.dataset[attrMatch[1]] ?? node.attributes[attrMatch[1]]
        if (actual === undefined) return false
        if (attrMatch[2] !== undefined && String(actual) !== attrMatch[2]) return false
      }
      return true
    }
    const walk = node => { for (const child of node.children) { if (match(child)) out.push(child); walk(child) } }
    walk(this)
    return out
  }
  closest(selector) {
    let node = this
    while (node) { if (node.querySelectorAll && matchSingle(node, selector)) return node; node = node.parentNode }
    return null
  }
  matches(selector) { return matchSingle(this, selector) }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 } }
  setPointerCapture() {}
  focus() { globalThis.document.activeElement = this }
  get clientWidth() { return 800 }
  get clientHeight() { return 600 }
  get scrollHeight() { return 600 }
}

function matchSingle(node, selector) {
  const attrMatch = /\[([a-z-]+)(?:="([^"]*)")?\]/u.exec(selector)
  const classMatch = /\.([a-z0-9-]+)/iu.exec(selector)
  const tagMatch = /^([a-z]+)/iu.exec(selector)
  if (tagMatch && node.tagName !== tagMatch[1].toUpperCase()) return false
  if (classMatch && !node.classList.contains(classMatch[1])) return false
  if (attrMatch) {
    const actual = node.dataset[attrMatch[1]] ?? node.attributes[attrMatch[1]]
    if (actual === undefined) return false
    if (attrMatch[2] !== undefined && String(actual) !== attrMatch[2]) return false
  }
  return true
}

/** Install a document good enough for the renderer, and return a reset hook. */
export function installDom() {
  const body = new Node('body')
  globalThis.document = {
    body,
    createElement: tag => new Node(tag),
    createElementNS: (_ns, tag) => new Node(tag),
    createTextNode: text => { const n = new Node('#text'); n._text = String(text); return n },
    createDocumentFragment: () => new Node('#fragment'),
    querySelector: sel => body.querySelector(sel),
    querySelectorAll: sel => body.querySelectorAll(sel),
    activeElement: null,
    addEventListener: () => {},
  }
  globalThis.window = globalThis
  globalThis.DOMPoint = class { constructor(x, y) { this.x = x; this.y = y } matrixTransform() { return this } }
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  globalThis.CSS = { escape: v => String(v) }
  globalThis.requestAnimationFrame = fn => setTimeout(fn, 0)
  globalThis.localStorage = {
    _m: new Map(),
    getItem(k) { return this._m.has(k) ? this._m.get(k) : null },
    setItem(k, v) { this._m.set(k, String(v)) },
  }
  return { body, Node }
}
