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
const AFTER_NOW = () => Date.now() + 60_000

/** One journal event carrying a single message. */
const event = (message, seenAt, progress = false) => ({
  platform: 'codex',
  sessionId: 'main',
  status: 'running',
  at: seenAt,
  message: { ...message, progress },
})

const message = (id, role, text, at, ordinal) => ({ id, role, text, at, ordinal })

test('intermediate notes do not become the reply on a result card', () => {
  const tree = fresh()
  const plan = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  const at = AFTER_NOW()
  tree.ingest([
    event(message('q1', 'user', '问题 1', at, 10), at),
    event(message('p1', 'assistant', '我先看看', at + 1, 11), at + 1, true),
    event(message('p2', 'assistant', '再读文件', at + 2, 12), at + 2, true),
    event(message('a1', 'assistant', '最终答复', at + 3, 13), at + 3),
  ])
  const results = tree.children(plan.id).filter(n => n.kind === 'result')
  assert.equal(results.length, 1, 'one round makes one card')
  const card = results[0]
  assert.deepEqual(card.answers.map(a => a.text), ['最终答复'], 'only the real reply is an answer')
  assert.equal(card.progressCount, 2, 'the working notes are counted, not shown')
  assert.equal(card.status, 'replied')
})

test('a round that only has working notes so far waits for the reply', () => {
  const tree = fresh()
  const plan = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  const at = AFTER_NOW()
  tree.ingest([
    event(message('q1', 'user', '问题 1', at, 10), at),
    event(message('p1', 'assistant', '我先看看', at + 1, 11), at + 1, true),
  ])
  const card = tree.children(plan.id).find(n => n.kind === 'result')
  assert.equal(card.status, 'waiting', 'progress alone is not an answer')
  assert.deepEqual(card.answers, [])

  // The reply arrives later and updates the same card rather than adding one.
  tree.ingest([event(message('a1', 'assistant', '最终答复', at + 5, 15), at + 5)])
  const cards = tree.children(plan.id).filter(n => n.kind === 'result')
  assert.equal(cards.length, 1, 'no duplicate card for the same round')
  assert.equal(cards[0].status, 'replied')
  assert.deepEqual(cards[0].answers.map(a => a.text), ['最终答复'])
  assert.equal(cards[0].progressCount, 1)
})

test('a later working note updates the existing card instead of forking a new one', () => {
  const tree = fresh()
  const plan = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  const at = AFTER_NOW()
  tree.ingest([
    event(message('q1', 'user', '问题 1', at, 10), at),
    event(message('a1', 'assistant', '答复', at + 1, 11), at + 1),
  ])
  const before = tree.children(plan.id).find(n => n.kind === 'result')
  // A note that the platform marks as progress arrives after the reply.
  tree.ingest([event(message('p9', 'assistant', '补充说明', at + 9, 19), at + 9, true)])
  const cards = tree.children(plan.id).filter(n => n.kind === 'result')
  assert.equal(cards.length, 1, 'still one card')
  assert.equal(cards[0].id, before.id, 'the same card was updated')
  assert.deepEqual(cards[0].answers.map(a => a.text), ['答复'], 'the reply is unchanged')
})

test('sources that mark nothing keep every reply visible', () => {
  const tree = fresh()
  const plan = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  const at = AFTER_NOW()
  tree.ingest([
    event(message('q1', 'user', '问题 1', at, 10), at),
    event(message('a1', 'assistant', '回复一', at + 1, 11), at + 1),
    event(message('a2', 'assistant', '回复二', at + 2, 12), at + 2),
  ])
  const card = tree.children(plan.id).find(n => n.kind === 'result')
  assert.deepEqual(card.answers.map(a => a.text), ['回复一', '回复二'], 'nothing is hidden when unmarked')
  assert.equal(card.progressCount, 0)
})

test('progress notes never break the plan progress numbers', () => {
  const tree = fresh()
  const plan = tree.createPlan({ parentId: ROOT, title: '计划 A', sourceSessionKey: 'codex:main' })
  const at = AFTER_NOW()
  tree.ingest([
    event(message('q1', 'user', '问题 1', at, 10), at),
    event(message('p1', 'assistant', '过程', at + 1, 11), at + 1, true),
    event(message('p2', 'assistant', '过程', at + 2, 12), at + 2, true),
    event(message('a1', 'assistant', '答复', at + 3, 13), at + 3),
  ])
  const progress = tree.planProgress(plan.id)
  assert.equal(progress.results, 1, 'one round, not three messages')
  assert.equal(progress.answered, 1)
  assert.equal(progress.latestReply, '答复', 'the summary is the reply, not a working note')
})
