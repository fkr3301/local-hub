import test from 'node:test'
import assert from 'node:assert/strict'
import { displayForPoint, getPanelBounds, interpolateBounds } from '../desktop/window-layout.mjs'

const workArea = { x: 0, y: 0, width: 1920, height: 1040 }

test('page mode fills work area and restoring returns the original sidebar bounds', () => {
  const area = { x: -1707, y: 20, width: 1707, height: 1019 }
  assert.deepEqual(getPanelBounds(area, true, { pageMode: true }), area)
  assert.deepEqual(getPanelBounds(area, true, { pageMode: false }), getPanelBounds(area, true))
  assert.deepEqual(getPanelBounds(area, false, { pageMode: true }), getPanelBounds(area, false))
})

test('collapsed panel keeps its full native width and slides offscreen to expose the handle', () => {
  assert.deepEqual(getPanelBounds(workArea, false), { x: 1872, y: 0, width: 560, height: 1040 })
})

test('expanded panel stays attached to the right edge and respects work area height', () => {
  assert.deepEqual(getPanelBounds(workArea, true), { x: 1360, y: 0, width: 560, height: 1040 })
})

test('panel width never exceeds a narrow work area', () => {
  assert.deepEqual(getPanelBounds({ x: 100, y: 20, width: 320, height: 700 }, false), { x: 372, y: 20, width: 320, height: 700 })
  assert.deepEqual(getPanelBounds({ x: 100, y: 20, width: 320, height: 700 }, true), { x: 100, y: 20, width: 320, height: 700 })
})

test('slide interpolation keeps the native width stable while moving the panel', () => {
  const from = getPanelBounds(workArea, false)
  const to = getPanelBounds(workArea, true)
  assert.deepEqual(interpolateBounds(from, to, 0), from)
  assert.deepEqual(interpolateBounds(from, to, 1), to)
  assert.deepEqual(interpolateBounds(from, to, 0.5), { x: 1616, y: 0, width: 560, height: 1040 })
})

test('window opens on the display containing the cursor and falls back to primary', () => {
  const displays = [
    { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    { id: 2, workArea: { x: 1920, y: 0, width: 2560, height: 1400 } },
  ]
  assert.equal(displayForPoint(displays, { x: 2500, y: 300 }, 1).id, 2)
  assert.equal(displayForPoint(displays, { x: -500, y: -200 }, 1).id, 1)
})
