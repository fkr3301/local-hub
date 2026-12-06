import test from 'node:test'
import assert from 'node:assert/strict'
import '../desktop/plan-tree.js'
import '../desktop/branch-tree.js'

const { PlanTree, planSessionNodeId, buildBranchModel } = globalThis

class MemoryStore {
  constructor() { this.map = new Map() }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null }
  setItem(key, value) { this.map.set(key, String(value)); return Promise.resolve() }
}

const session = (id, extra = {}) => ({ platform: 'codex', id, title: id, status: 'running', children: [], ...extra })
const message = (id, role, text, at, ordinal) => ({ id, role, text, at, ordinal })
const AFTER_NOW = () => Date.now() + 60_000
const round = (n, seenAt) => [
  { platform: 'codex', sessionId: 'main', status: 'running', at: seenAt, message: message(`q${n}`, 'user', `问题 ${n}`, seenAt, n * 10) },
  { platform: 'codex', sessionId: 'main', status: 'running', at: seenAt + 1, message: message(`a${n}`, 'assistant', `回复 ${n}`, seenAt + 1, n * 10 + 1) },
]

const ROOT = planSessionNodeId('codex', 'main')

test('local cards hang off the card they were created from, never the root', () => {
  const tree = new PlanTree(new MemoryStore())
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  const c = tree.createPlan({ parentId: first.id, title: '计划 C', sourceSessionKey: 'codex:main' })

  const model = buildBranchModel({ ...session('main'), kind: 'session' }, tree)
  const at = key => model.nodes.find(n => n.key === key)
  const rootCard = at(ROOT)
  assert.equal(rootCard.kind, 'session')
  assert.equal(at(a.id).x, rootCard.x + 374, 'A sits to the right of the session card')
  assert.equal(at(b.id).x, at(first.id).x + 374, 'B branches from the result card')
  assert.equal(at(c.id).x, at(b.id).x, 'C is a sibling of B, not a child')
  assert.equal(at(b.id).node.parentId, first.id, 'B hangs off the result card')
  assert.equal(at(c.id).node.parentId, first.id, 'C hangs off the same result card')
  // B before C in the recorded creation order.
  const siblings = model.nodes.filter(n => n.node.parentId === first.id)
  assert.deepEqual(siblings.map(n => n.node.title), ['计划 B', '计划 C'])
})

test('platform edges and local edges are distinguishable', () => {
  const tree = new PlanTree(new MemoryStore())
  tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  const root = session('main', { children: [session('helper', { parentId: 'main' })] })
  const model = buildBranchModel({ ...root, kind: 'session' }, tree)
  const local = model.edges.filter(e => e.local)
  const platform = model.edges.filter(e => !e.local)
  assert.equal(local.length, 1, 'the plan edge is local')
  assert.equal(platform.length, 1, 'the assistant branch edge is a platform edge')
})

test('a new message does not reorder the existing cards', () => {
  const tree = new PlanTree(new MemoryStore())
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  const c = tree.createPlan({ parentId: first.id, title: '计划 C', sourceSessionKey: 'codex:main' })

  const before = buildBranchModel({ ...session('main'), kind: 'session' }, tree)
  const positions = new Map(before.nodes.map(n => [n.key, { x: n.x, y: n.y }]))

  // A new round arrives under B; B is not the newest-by-time card any more.
  tree.ingest(round(2, AFTER_NOW()))
  const after = buildBranchModel({ ...session('main'), kind: 'session' }, tree)

  for (const [key, at] of positions) {
    const now = after.nodes.find(n => n.key === key)
    assert.deepEqual({ x: now.x, y: now.y }, at, `node ${key} kept its position`)
  }
  const siblings = after.nodes.filter(n => n.node.parentId === first.id)
  assert.deepEqual(siblings.map(n => n.node.title), ['计划 B', '计划 C'], 'creation order survives new activity')
})

test('deleting a plan keeps the surviving branches in place and in order', () => {
  const tree = new PlanTree(new MemoryStore())
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  tree.createPlan({ parentId: first.id, title: '计划 C', sourceSessionKey: 'codex:main', setCurrent: false })
  // Later rounds go to B, so B owns a record that must survive B's removal.
  tree.ingest(round(2, AFTER_NOW()))
  const bResult = tree.children(b.id)[0]
  assert.ok(bResult, 'B owns a record of its own')

  tree.deletePlan(b.id)
  const model = buildBranchModel({ ...session('main'), kind: 'session' }, tree)
  const siblings = model.nodes.filter(n => n.node.parentId === first.id)
  const promoted = model.nodes.find(n => n.key === bResult.id)
  assert.equal(promoted.node.parentId, first.id, 'the record re-attached to the deleted plan parent')
  // Creation order is preserved and nothing is renumbered: C was created before
  // B's result, so C still comes first.
  assert.deepEqual(siblings.map(n => n.node.kind === 'result' ? '结果' : n.node.title), ['计划 C', '结果'])
  assert.ok(siblings[0].node.order < siblings[1].node.order, 'relative order kept, no renumbering')
})

test('the model never loses a node or invents one', () => {
  const tree = new PlanTree(new MemoryStore())
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const model = buildBranchModel({ ...session('main'), kind: 'session' }, tree)
  const local = Object.values(tree.data.nodes)
  assert.equal(model.nodes.length, 1 + local.length)
  assert.equal(model.edges.length, local.length)
})
