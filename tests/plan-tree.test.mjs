import test from 'node:test'
import assert from 'node:assert/strict'
import '../desktop/plan-tree.js'

const { PlanTree, planSessionNodeId } = globalThis

class MemoryStore {
  constructor() { this.map = new Map() }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null }
  setItem(key, value) { this.map.set(key, String(value)); return Promise.resolve() }
}

const fresh = () => new PlanTree(new MemoryStore())

const ROOT = planSessionNodeId('codex', 'main')
const message = (id, role, text, at, ordinal) => ({ id, role, text, at, ordinal })

/**
 * A round the local journal observed at `seenAt`. `seenAt` is the arrival clock
 * the model compares against "when the plan became current"; `message.at` is the
 * platform's own timestamp and plays no part in that decision.
 */
const round = (n, seenAt) => [
  { platform: 'codex', sessionId: 'main', status: 'running', at: seenAt, message: message(`q${n}`, 'user', `问题 ${n}`, seenAt, n * 10) },
  { platform: 'codex', sessionId: 'main', status: 'running', at: seenAt + 1, message: message(`a${n}`, 'assistant', `回复 ${n}`, seenAt + 1, n * 10 + 1) },
]

/** Anything that arrives strictly after "now" is unambiguously new activity. */
const AFTER_NOW = () => Date.now() + 60_000

test('a plan branches from the card that was clicked, not from the root', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  assert.equal(a.parentId, ROOT)
  assert.equal(a.kind, 'plan')

  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  assert.equal(first.kind, 'result')

  // Fork from the result card, and from the same result again.
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  const c = tree.createPlan({ parentId: first.id, title: '计划 C', sourceSessionKey: 'codex:main' })
  assert.equal(b.parentId, first.id)
  assert.equal(c.parentId, first.id)
  assert.notEqual(b.parentId, ROOT)
  assert.ok(b.order < c.order, 'B and C keep a stable creation order')
  assert.deepEqual(tree.children(first.id).map(n => n.id), [b.id, c.id])
})

test('new rounds land under the current plan and old records never move', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const aResults = tree.children(a.id)
  assert.equal(aResults.length, 1)

  const b = tree.createPlan({ parentId: aResults[0].id, title: '计划 B', sourceSessionKey: 'codex:main' })
  assert.equal(tree.currentPlan('codex:main').id, b.id)

  tree.ingest(round(2, AFTER_NOW()))
  assert.equal(tree.children(b.id).length, 1, 'the new round goes to B')
  assert.equal(tree.children(a.id).length, 1, 'A keeps exactly its own record')
  assert.equal(tree.children(a.id)[0].id, aResults[0].id, 'the old record did not move')
})

test('replaying, streaming and editing a message updates the same card', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  const touched = tree.ingest(round(1, AFTER_NOW()))
  const card = tree.children(a.id)[0]
  assert.equal(touched.length, 1)

  // Same events again: no new card.
  tree.ingest(round(1, AFTER_NOW()))
  assert.equal(tree.children(a.id).length, 1)

  // Streaming update of the reply text: same card, new text.
  tree.ingest([{ platform: 'codex', sessionId: 'main', status: 'running', at: AFTER_NOW(), message: message('a1', 'assistant', '回复 1（流式补全）', 1001, 11) }])
  const after = tree.children(a.id)
  assert.equal(after.length, 1)
  assert.equal(after[0].id, card.id)
  assert.equal(after[0].answers[0].text, '回复 1（流式补全）')
})

test('an unanswered question waits, and completion needs a reliable status', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest([{ platform: 'codex', sessionId: 'main', status: 'running', at: AFTER_NOW(), message: message('q1', 'user', '问题 1', 1000, 10) }])
  assert.equal(tree.children(a.id)[0].status, 'waiting')

  tree.ingest([{ platform: 'codex', sessionId: 'main', status: 'running', at: AFTER_NOW(), message: message('a1', 'assistant', '回复 1', 1001, 11) }])
  assert.equal(tree.children(a.id)[0].status, 'replied', 'text alone is not completion')

  tree.refreshStatuses('codex:main', 'completed')
  assert.equal(tree.children(a.id)[0].status, 'completed')
})

test('a reply with no readable question is reported, not dropped', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest([{ platform: 'codex', sessionId: 'main', status: 'running', at: AFTER_NOW(), message: message('a9', 'assistant', '孤立回复', 1000, 90) }])
  const card = tree.children(a.id)[0]
  assert.equal(card.questionText, null)
  assert.equal(card.answers.length, 1)
})

test('backfilled history is not dumped into the current plan', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  // Old messages the platform already had before the plan existed.
  tree.markKnown('codex:main', [message('q0', 'user', '旧问题', 10, 1), message('a0', 'assistant', '旧回复', 11, 2)])
  tree.ingest([
    { platform: 'codex', sessionId: 'main', status: 'running', at: 1, message: message('q0', 'user', '旧问题', 10, 1) },
    { platform: 'codex', sessionId: 'main', status: 'running', at: 2, message: message('a0', 'assistant', '旧回复', 11, 2) },
  ])
  assert.equal(tree.children(a.id).length, 0, 'old history stays out of the plan')
})

test('switching plans only affects later messages', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const b = tree.createPlan({ parentId: ROOT, title: '计划 B', sourceSessionKey: 'codex:main' })
  tree.ingest(round(2, AFTER_NOW()))
  assert.equal(tree.children(a.id).length, 1)
  assert.equal(tree.children(b.id).length, 1)
})

test('one current plan per session, and pausing stops attribution', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  const b = tree.createPlan({ parentId: ROOT, title: '计划 B', sourceSessionKey: 'codex:main' })
  assert.equal(tree.currentPlan('codex:main').id, b.id, 'the newest selection wins')

  tree.setCurrent('codex:main', a.id)
  assert.equal(tree.currentPlan('codex:main').id, a.id)

  tree.pause('codex:main')
  assert.equal(tree.currentPlan('codex:main'), null)
  tree.ingest(round(3, AFTER_NOW()))
  assert.equal(tree.children(a.id).length, 0, 'paused means nothing is attributed')

  tree.resume('codex:main')
  assert.equal(tree.currentPlan('codex:main').id, a.id)
})

test('messages from another session or workbench never mix in', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest([
    { platform: 'codex', sessionId: 'other', status: 'running', at: AFTER_NOW(), message: message('x1', 'user', '别的会话', 1000, 1) },
    { platform: 'dsh', sessionId: 'main', status: 'running', at: AFTER_NOW(), message: message('x2', 'user', '别的工作台', 1000, 1) },
  ])
  assert.equal(tree.children(a.id).length, 0)
})

test('deleting a plan keeps its records, order and numbering', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  tree.ingest(round(2, AFTER_NOW()))
  const bResult = tree.children(b.id)[0]
  const orderBefore = bResult.order

  const impact = tree.impactOf(b.id)
  assert.equal(impact.isCurrent, true)
  assert.equal(impact.results, 1)
  assert.deepEqual(impact.promoted.map(p => p.id), [bResult.id])

  tree.deletePlan(b.id)
  assert.equal(tree.get(b.id), null)
  assert.equal(bResult.parentId, first.id, 'the record re-attaches to the deleted plan parent')
  assert.equal(bResult.order, orderBefore, 'no renumbering')
  assert.deepEqual(tree.children(first.id).map(n => n.id), [bResult.id])
  assert.equal(tree.isPaused('codex:main'), true, 'deleting the current plan pauses attribution')
  assert.equal(tree.currentPlan('codex:main'), null)
})

test('undo restores the original relationships exactly', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  tree.ingest(round(2, AFTER_NOW()))
  const bResult = tree.children(b.id)[0]
  const parentBefore = bResult.parentId
  const orderBefore = b.order

  tree.deletePlan(b.id)
  tree.undo()

  assert.equal(tree.get(b.id)?.title, '计划 B')
  assert.equal(tree.get(b.id).parentId, first.id)
  assert.equal(tree.get(b.id).order, orderBefore)
  assert.equal(bResult.parentId, parentBefore)
  assert.equal(tree.currentPlan('codex:main').id, b.id, 'the current plan is restored')
  assert.equal(tree.isPaused('codex:main'), false)
})

test('sibling branches keep their order across a delete and an undo', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  const c = tree.createPlan({ parentId: first.id, title: '计划 C', sourceSessionKey: 'codex:main' })

  tree.deletePlan(b.id)
  assert.deepEqual(tree.children(first.id).map(n => n.title), ['计划 C'])
  tree.undo()
  assert.deepEqual(tree.children(first.id).map(n => n.title), ['计划 B', '计划 C'])
  assert.equal(tree.get(c.id).parentId, first.id)
})

test('state survives a restart and replays without duplicating or mis-attributing', () => {
  const store = new MemoryStore()
  const tree = new PlanTree(store)
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  tree.ingest(round(2, AFTER_NOW()))

  // Restart: a brand new instance over the same storage.
  const reopened = new PlanTree(store)
  assert.equal(reopened.currentPlan('codex:main').id, b.id)
  assert.deepEqual(reopened.children(a.id).map(n => n.id), [first.id])
  assert.equal(reopened.children(b.id).length, 1)

  // The same events arrive again after the restart.
  reopened.ingest([...round(1, AFTER_NOW()), ...round(2, AFTER_NOW())])
  assert.equal(reopened.children(a.id).length, 1)
  assert.equal(reopened.children(b.id).length, 1)
  assert.equal(reopened.get(first.id).parentId, a.id, 'the old record keeps its own plan')
})

test('plan progress summarises the results beneath it', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  tree.ingest([{ platform: 'codex', sessionId: 'main', status: 'running', at: AFTER_NOW(), message: message('q2', 'user', '问题 2', 2000, 20) }])
  const progress = tree.planProgress(a.id)
  assert.equal(progress.results, 2)
  assert.equal(progress.answered, 1)
  assert.equal(progress.waiting, 1)
  assert.equal(progress.latestReply, '回复 1')
})

test('drafts persist per branch point', () => {
  const store = new MemoryStore()
  const tree = new PlanTree(store)
  tree.setDraft(ROOT, { title: '半成品', change: '改这里', steps: '', acceptance: '', setCurrent: false })
  const reopened = new PlanTree(store)
  assert.equal(reopened.getDraft(ROOT).title, '半成品')
  assert.equal(reopened.getDraft(ROOT).setCurrent, false)
})

test('a plan must belong to its own session', () => {
  const tree = fresh()
  const a = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  assert.throws(() => tree.setCurrent('codex:other', a.id))
})
