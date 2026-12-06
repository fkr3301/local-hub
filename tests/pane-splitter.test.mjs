import test from 'node:test'
import assert from 'node:assert/strict'
import { installDom } from './dom-stub.mjs'

const { Node } = installDom()

// The module attaches itself to `window`, so the DOM stub must exist first.
await import('../desktop/pane-splitter.js')

/** A store that behaves like ObservationStore's getItem/setItem pair. */
function makeStore(initial = null) {
  const map = new Map()
  if (initial !== null) map.set('work-observation-pane-v1', JSON.stringify(initial))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem(key, value) { map.set(key, value); return Promise.resolve() },
    raw: map,
  }
}

/** Build a host column with a pane and a handle inside it. */
function makeRig({ hostHeight = 900, handleHeight = 12, store = makeStore() } = {}) {
  const host = new Node('div')
  // The shared stub exposes these as read-only getters; a rig needs its own size.
  Object.defineProperty(host, 'clientHeight', { value: hostHeight, configurable: true })
  const pane = new Node('div')
  const handle = new Node('div')
  Object.defineProperty(handle, 'offsetHeight', { value: handleHeight, configurable: true })
  handle.ownerDocument = globalThis.document
  host.append(pane, handle)
  const splitter = new window.PaneSplitter({ handle, pane, host, store, fallback: 340, min: 120, reserve: 240 })
  return { host, pane, handle, splitter, store }
}

test('a fresh pane starts at the default height and publishes it to CSS', () => {
  const { pane, handle, splitter } = makeRig()
  assert.equal(splitter.height, 340)
  assert.equal(pane.style.getPropertyValue('--activity-height'), '340px')
  assert.equal(handle.getAttribute('aria-valuenow'), '340')
})

test('dragging the handle down grows the pane by the pointer travel', () => {
  const { handle, splitter } = makeRig()
  handle.dispatch('pointerdown', { button: 0, clientY: 500, pointerId: 1 })
  handle.dispatch('pointermove', { clientY: 580 })
  assert.equal(splitter.height, 420, '80px of travel grows the pane by 80px')
  handle.dispatch('pointerup', {})
})

test('dragging up shrinks the pane', () => {
  const { handle, splitter } = makeRig()
  handle.dispatch('pointerdown', { button: 0, clientY: 500, pointerId: 1 })
  handle.dispatch('pointermove', { clientY: 440 })
  assert.equal(splitter.height, 280)
  handle.dispatch('pointerup', {})
})

test('the pane never shrinks below its minimum', () => {
  const { handle, splitter } = makeRig()
  handle.dispatch('pointerdown', { button: 0, clientY: 500, pointerId: 1 })
  handle.dispatch('pointermove', { clientY: 0 })
  assert.equal(splitter.height, 120, 'clamped to the minimum')
  handle.dispatch('pointerup', {})
})

test('the pane stops growing so the tree keeps a usable height', () => {
  // host 900 - reserve 240 - handle 12 = 648 is the ceiling.
  const { handle, splitter } = makeRig({ hostHeight: 900, handleHeight: 12 })
  handle.dispatch('pointerdown', { button: 0, clientY: 100, pointerId: 1 })
  handle.dispatch('pointermove', { clientY: 5000 })
  assert.equal(splitter.height, 648, 'the tree keeps its reserved space')
  handle.dispatch('pointerup', {})
})

test('a drag is ignored unless the primary button started it', () => {
  const { handle, splitter } = makeRig()
  handle.dispatch('pointerdown', { button: 2, clientY: 500, pointerId: 1 })
  handle.dispatch('pointermove', { clientY: 900 })
  assert.equal(splitter.height, 340, 'a right-button press must not start a drag')
})

test('releasing the pointer ends the drag and persists the height', () => {
  const { handle, splitter, store } = makeRig()
  handle.dispatch('pointerdown', { button: 0, clientY: 500, pointerId: 1 })
  handle.dispatch('pointermove', { clientY: 600 })
  handle.dispatch('pointerup', {})
  // A later move must not move anything.
  handle.dispatch('pointermove', { clientY: 900 })
  assert.equal(splitter.height, 440)
  assert.deepEqual(JSON.parse(store.raw.get('work-observation-pane-v1')), { activity: 440 })
})

test('a cancelled drag still ends cleanly', () => {
  const { handle, splitter } = makeRig()
  handle.dispatch('pointerdown', { button: 0, clientY: 500, pointerId: 1 })
  handle.dispatch('pointermove', { clientY: 560 })
  handle.dispatch('pointercancel', {})
  handle.dispatch('pointermove', { clientY: 900 })
  assert.equal(splitter.height, 400, 'the pane stays where the drag ended')
})

test('the height survives a restart', () => {
  const first = makeRig()
  first.handle.dispatch('pointerdown', { button: 0, clientY: 500, pointerId: 1 })
  first.handle.dispatch('pointermove', { clientY: 610 })
  first.handle.dispatch('pointerup', {})

  // A brand new splitter over the same store, as after a reload.
  const second = makeRig({ store: first.store })
  assert.equal(second.splitter.height, 450, 'restored from the store')
})

test('a stored height that no longer fits the window is clamped back', () => {
  const store = makeStore({ activity: 2000 })
  const { splitter } = makeRig({ hostHeight: 600, handleHeight: 12, store })
  assert.equal(splitter.height, 348, '600 - 240 - 12')
})

test('a corrupt stored value falls back to the default', () => {
  const store = makeStore()
  store.raw.set('work-observation-pane-v1', '{not json')
  const { splitter } = makeRig({ store })
  assert.equal(splitter.height, 340)
})

test('a non-numeric stored height falls back to the default', () => {
  const { splitter } = makeRig({ store: makeStore({ activity: 'tall' }) })
  assert.equal(splitter.height, 340)
})

test('double click restores the default height and persists it', () => {
  const { handle, splitter, store } = makeRig()
  handle.dispatch('pointerdown', { button: 0, clientY: 500, pointerId: 1 })
  handle.dispatch('pointermove', { clientY: 700 })
  handle.dispatch('pointerup', {})
  assert.equal(splitter.height, 540)
  handle.dispatch('dblclick', {})
  assert.equal(splitter.height, 340)
  assert.deepEqual(JSON.parse(store.raw.get('work-observation-pane-v1')), { activity: 340 })
})

test('the keyboard moves the pane in small steps', () => {
  const { handle, splitter } = makeRig()
  handle.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(splitter.height, 360)
  handle.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(splitter.height, 340)
})

test('shift makes the keyboard step larger', () => {
  const { handle, splitter } = makeRig()
  handle.dispatch('keydown', { key: 'ArrowDown', shiftKey: true })
  assert.equal(splitter.height, 400)
})

test('Home and End jump to the limits', () => {
  const { handle, splitter } = makeRig({ hostHeight: 900, handleHeight: 12 })
  handle.dispatch('keydown', { key: 'End' })
  assert.equal(splitter.height, 648)
  handle.dispatch('keydown', { key: 'Home' })
  assert.equal(splitter.height, 120)
})

test('an unrelated key is left alone', () => {
  const { handle, splitter } = makeRig()
  handle.dispatch('keydown', { key: 'a' })
  assert.equal(splitter.height, 340)
})

test('the handle reports its range to assistive technology', () => {
  const { handle } = makeRig({ hostHeight: 900, handleHeight: 12 })
  assert.equal(handle.getAttribute('aria-valuemin'), '120')
  assert.equal(handle.getAttribute('aria-valuemax'), '648')
})

test('a missing handle or pane is tolerated', () => {
  assert.doesNotThrow(() => new window.PaneSplitter({ handle: null, pane: null, host: null, store: makeStore() }))
})

test('a failing store does not break resizing', () => {
  const store = { getItem: () => null, setItem: () => { throw Error('disk full') } }
  const { handle, splitter } = makeRig({ store })
  assert.doesNotThrow(() => handle.dispatch('pointerdown', { button: 0, clientY: 500, pointerId: 1 }))
  assert.doesNotThrow(() => handle.dispatch('pointermove', { clientY: 560 }))
  assert.doesNotThrow(() => handle.dispatch('pointerup', {}))
  assert.equal(splitter.height, 400)
})

test('a rejected store write does not surface as an unhandled rejection', async () => {
  const store = { getItem: () => null, setItem: () => Promise.reject(Error('quota')) }
  const { handle } = makeRig({ store })
  handle.dispatch('pointerdown', { button: 0, clientY: 500, pointerId: 1 })
  handle.dispatch('pointermove', { clientY: 560 })
  handle.dispatch('pointerup', {})
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.ok(true, 'no unhandled rejection escaped')
})
