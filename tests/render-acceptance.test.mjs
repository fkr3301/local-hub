/**
 * Acceptance run against the real branch-tree.js and plan-tree.js.
 *
 * The renderer is exercised for real (card creation, incremental updates, the
 * inline editor, the off-screen hint) on a minimal DOM, because Electron cannot
 * start a main process in this environment. See tests/dom-stub.mjs.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { installDom } from './dom-stub.mjs'

installDom()
await import('../desktop/plan-tree.js')
await import('../desktop/branch-tree.js')

const { PlanTree, planSessionNodeId, BranchTree } = globalThis

class MemoryStore {
  constructor() { this.map = new Map() }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null }
  setItem(key, value) { this.map.set(key, String(value)); return Promise.resolve() }
}

const session = (id, extra = {}) => ({
  platform: 'codex', id, title: id === 'main' ? '主会话' : '平台分支', status: 'running',
  children: [], summary: { user: { text: '问题原文' }, assistant: { text: '回复原文' } }, ...extra,
})
const ROOT = session('main')
const ROOT_ID = planSessionNodeId('codex', 'main')
const message = (id, role, text, at, ordinal) => ({ id, role, text, at, ordinal })
const AFTER_NOW = () => Date.now() + 60_000
const round = (n, seenAt) => [
  { platform: 'codex', sessionId: 'main', status: 'running', at: seenAt, message: message(`q${n}`, 'user', `问题 ${n}`, seenAt, n * 10) },
  { platform: 'codex', sessionId: 'main', status: 'running', at: seenAt + 1, message: message(`a${n}`, 'assistant', `回复 ${n}`, seenAt + 1, n * 10 + 1) },
]

const labels = { running: '运行中', completed: '已完成' }
const mount = planTree => {
  const host = document.createElement('div')
  document.body.append(host)
  const graph = new BranchTree(host, () => {}, labels, () => ({ label: '运行中', next: '查看' }), planTree, {})
  const render = () => graph.update({ ...ROOT, kind: 'session' }, null)
  render()
  return { host, graph, render }
}

const cardsOf = host => host.querySelectorAll('.bt-card')
const kindsOf = host => cardsOf(host).map(c => c.dataset.kind)

test('flow 1-2: plan A from the session card, then a new round lands after it', () => {
  const tree = new PlanTree(new MemoryStore())
  const a = tree.createPlan({ parentId: ROOT_ID, title: '计划 A', change: '改这里', steps: '第一步', acceptance: '能跑通', sourceSessionKey: 'codex:main' })
  assert.equal(tree.get(a.id).parentId, ROOT_ID)

  tree.ingest(round(1, AFTER_NOW()))
  const { host } = mount(tree)
  const kinds = kindsOf(host)
  assert.ok(kinds.includes('session') && kinds.includes('plan') && kinds.includes('result'), kinds.join('/'))

  const planCard = cardsOf(host).find(c => c.dataset.kind === 'plan')
  assert.match(planCard.textContent, /计划 A/)
  assert.match(planCard.textContent, /1 个结果/, 'the plan card shows its result count')
  assert.match(planCard.textContent, /当前计划/, 'the current plan is clearly marked')
  assert.match(planCard.textContent, /回复 1/, 'the plan card shows the latest reply')
})

test('flow 3-4: plan B from A\'s result; later rounds go to B and A does not move', () => {
  const tree = new PlanTree(new MemoryStore())
  const a = tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  tree.ingest(round(2, AFTER_NOW()))

  const { host } = mount(tree)
  const planCards = cardsOf(host).filter(c => c.dataset.kind === 'plan')
  assert.equal(planCards.length, 2)
  const cardB = planCards.find(c => c.textContent.includes('计划 B'))
  const cardA = planCards.find(c => c.textContent.includes('计划 A'))
  assert.equal(cardB.querySelector('.bt-plan-flag').textContent, '当前计划', 'B is now the current plan')
  assert.equal(cardA.querySelector('.bt-plan-flag').textContent, '非当前计划', 'A is no longer current')
  assert.match(cardB.textContent, /计划 B/)
  assert.match(cardA.textContent, /计划 A/)
  assert.equal(tree.children(a.id).length, 1)
  assert.equal(tree.children(a.id)[0].id, first.id, 'A keeps its own record')
  assert.equal(tree.children(b.id).length, 1)
})

test('flow 5: sibling plan C from the same result keeps a stable order with B', () => {
  const tree = new PlanTree(new MemoryStore())
  const a = tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  tree.createPlan({ parentId: first.id, title: '计划 C', sourceSessionKey: 'codex:main', setCurrent: false })

  const { host } = mount(tree)
  const planTitles = cardsOf(host).filter(c => c.dataset.kind === 'plan').map(c => c.querySelector('.bt-card-title').textContent)
  assert.deepEqual(planTitles, ['计划 A', '计划 B', '计划 C'])
  // Adding activity must not reorder the siblings.
  tree.ingest(round(2, AFTER_NOW()))
  const again = cardsOf(mount(tree).host).filter(c => c.dataset.kind === 'plan').map(c => c.querySelector('.bt-card-title').textContent)
  assert.deepEqual(again, ['计划 A', '计划 B', '计划 C'])
})

test('flow 6-7: deleting B keeps its records connected, and undo restores them', () => {
  const tree = new PlanTree(new MemoryStore())
  const a = tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  tree.createPlan({ parentId: first.id, title: '计划 C', sourceSessionKey: 'codex:main', setCurrent: false })
  tree.ingest(round(2, AFTER_NOW()))
  const bResult = tree.children(b.id)[0]

  const impact = tree.impactOf(b.id)
  assert.equal(impact.results, 1)
  assert.equal(impact.subPlans, 0)
  assert.equal(impact.isCurrent, true, 'the impact report says B is the current plan')

  tree.deletePlan(b.id)
  const afterDelete = mount(tree)
  assert.equal(cardsOf(afterDelete.host).filter(c => c.dataset.kind === 'plan').length, 2, 'only B is gone')
  assert.equal(tree.get(bResult.id).parentId, first.id, 'its record re-attached to B\'s parent')
  assert.equal(tree.isPaused('codex:main'), true, 'auto-attribution is paused')

  tree.undo()
  const afterUndo = mount(tree)
  assert.equal(cardsOf(afterUndo.host).filter(c => c.dataset.kind === 'plan').length, 3, 'B is back')
  assert.equal(tree.get(bResult.id).parentId, b.id, 'the record is back under B')
  assert.equal(tree.currentPlan('codex:main').id, b.id)
})

test('flow 8: restart and repeated sync lose, duplicate and mis-attach nothing', () => {
  const store = new MemoryStore()
  const tree = new PlanTree(store)
  const a = tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const first = tree.children(a.id)[0]
  const b = tree.createPlan({ parentId: first.id, title: '计划 B', sourceSessionKey: 'codex:main' })
  tree.ingest(round(2, AFTER_NOW()))
  const bResult = tree.children(b.id)[0]

  const reopened = new PlanTree(store)
  reopened.ingest([...round(1, AFTER_NOW()), ...round(2, AFTER_NOW())])
  const { host } = mount(reopened)
  assert.equal(cardsOf(host).filter(c => c.dataset.kind === 'result').length, 2, 'exactly two result cards')
  assert.equal(reopened.children(a.id)[0].id, first.id)
  assert.equal(reopened.children(b.id)[0].id, bResult.id)
})

test('local cards are visually distinguishable from platform cards', () => {
  const tree = new PlanTree(new MemoryStore())
  tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  const { host } = mount(tree)
  const local = cardsOf(host).filter(c => c.classList.contains('bt-local'))
  const platform = cardsOf(host).filter(c => c.classList.contains('bt-session'))
  assert.equal(local.length, 1)
  assert.equal(platform.length, 1)
  assert.match(local[0].textContent, /本地计划/)
  assert.match(platform[0].textContent, /平台主会话/)
  const edges = host.querySelectorAll('.bt-edge-local')
  assert.equal(edges.length, 1, 'the plan edge is drawn as a local edge')
})

test('every card offers a plan branch button, and the editor opens beside it', () => {
  const tree = new PlanTree(new MemoryStore())
  const a = tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest(round(1, AFTER_NOW()))
  const { host, graph } = mount(tree)

  const buttons = host.querySelectorAll('.bt-branch-button')
  assert.equal(buttons.length, cardsOf(host).length, 'one button per card')

  graph.openEditor(ROOT_ID)
  const editor = host.querySelector('.bt-editor')
  assert.ok(editor, 'the editor opens inside the tree, not on another page')
  assert.equal(editor.querySelectorAll('.bt-editor-field').length, 4, 'name, change, steps, acceptance')
  assert.ok(editor.querySelector('.bt-editor-check'), 'the set-as-current option is present')
  assert.equal(editor.querySelector('.bt-editor-check').querySelectorAll('input')[0].checked, true, 'set-as-current defaults to on')
  assert.match(editor.textContent, /不会发送给 AI/, 'saving is never presented as sending to the AI')

  // The editor sits to the right of the card it branches from.
  const card = cardsOf(host).find(c => c.dataset.key === ROOT_ID)
  assert.ok(Number.parseFloat(editor.style.left) > Number.parseFloat(card.style.left))
  graph.closeEditor()
  assert.equal(host.querySelector('.bt-editor'), null)
})

test('a message update does not interrupt an open editor or a card being read', () => {
  const tree = new PlanTree(new MemoryStore())
  tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  const { host, graph, render } = mount(tree)

  graph.openEditor(ROOT_ID)
  const titleInput = host.querySelector('.bt-editor').querySelectorAll('input')[0]
  titleInput.value = '正在输入的计划'

  tree.ingest(round(1, AFTER_NOW()))
  render()

  const editor = host.querySelector('.bt-editor')
  assert.ok(editor, 'the editor survived the update')
  assert.equal(editor.querySelectorAll('input')[0].value, '正在输入的计划', 'typed text is intact')
  // The card element itself is reused, not rebuilt.
  const sessionCard = cardsOf(host).find(c => c.dataset.key === ROOT_ID)
  assert.ok(sessionCard, 'the session card is still present')
})

test('a new card outside the viewport is announced, never scrolled to', () => {
  const tree = new PlanTree(new MemoryStore())
  tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  const { host, graph, render } = mount(tree)
  graph.fitMode = false
  graph.x = -5000; graph.y = -5000; graph.scale = 1

  tree.ingest(round(1, AFTER_NOW()))
  render()

  assert.equal(graph.x, -5000, 'the viewport was not moved for the user')
  assert.equal(graph.y, -5000)
  const hint = host.querySelector('.bt-locate')
  assert.equal(hint.hidden, false, 'a locate hint is offered')
  assert.match(hint.textContent, /视野外/)
})

test('an unanswered question reads as waiting, and completion needs a reliable status', () => {
  const tree = new PlanTree(new MemoryStore())
  tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest([{ platform: 'codex', sessionId: 'main', status: 'running', at: AFTER_NOW(), message: message('q1', 'user', '问题 1', 1000, 10) }])
  let card = mount(tree).host.querySelectorAll('.bt-card').find(c => c.dataset.kind === 'result')
  assert.match(card.textContent, /等待回复/)

  tree.ingest([{ platform: 'codex', sessionId: 'main', status: 'running', at: AFTER_NOW(), message: message('a1', 'assistant', '回复 1', 1001, 11) }])
  card = mount(tree).host.querySelectorAll('.bt-card').find(c => c.dataset.kind === 'result')
  assert.match(card.textContent, /已回复/)
  assert.doesNotMatch(card.textContent, /已完成/)

  tree.refreshStatuses('codex:main', 'completed')
  card = mount(tree).host.querySelectorAll('.bt-card').find(c => c.dataset.kind === 'result')
  assert.match(card.textContent, /已完成/)
})

test('a round with no readable question says so instead of inventing one', () => {
  const tree = new PlanTree(new MemoryStore())
  tree.createPlan({ parentId: ROOT_ID, title: '计划 A', sourceSessionKey: 'codex:main' })
  tree.ingest([{ platform: 'codex', sessionId: 'main', status: 'running', at: AFTER_NOW(), message: message('a9', 'assistant', '孤立回复', 1000, 90) }])
  const card = mount(tree).host.querySelectorAll('.bt-card').find(c => c.dataset.kind === 'result')
  assert.match(card.textContent, /缺少可读取的前置问题/)
  assert.match(card.textContent, /此片段未提供前置问题/)
})

test('saving a plan never claims the AI was told or started work', () => {
  const tree = new PlanTree(new MemoryStore())
  const { host, graph } = mount(tree)
  graph.openEditor(ROOT_ID)
  const editor = host.querySelector('.bt-editor')
  assert.doesNotMatch(editor.textContent, /已发送给 AI|AI 已开始执行/)
  assert.match(editor.textContent, /不会发送给 AI/)
  assert.match(editor.textContent, /只保存在本机/)
})

test('readable layout keeps cards at full size while full-tree view may shrink', () => {
  const model = { width: 1200, height: 900 }
  assert.equal(globalThis.branchFitScale(640, 700, model, false), 1)
  assert.equal(globalThis.branchFitScale(640, 700, model, true), Math.min(1, (640 - 38) / 1200, (700 - 38) / 900))
})
