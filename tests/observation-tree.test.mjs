import test from 'node:test'
import assert from 'node:assert/strict'
import { buildObservationTree } from '../lib/observation-tree.mjs'

const session = (platform, id, extra = {}) => ({
  platform,
  id,
  title: id,
  status: 'completed',
  attention: null,
  updatedAt: 0,
  ...extra,
})

const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children)])

test('groups platforms and nests assistant sessions under their real parent', () => {
  const tree = buildObservationTree([
    session('codex', 'main', { title: '主会话', updatedAt: 100 }),
    session('codex', 'helper', { title: '助手分支', parentId: 'main', status: 'running', updatedAt: 200 }),
    session('qoder', 'qoder-main', { title: 'Qoder 主会话', status: 'failed', attention: { level: 'failed', rank: 5, reasons: ['失败'] } }),
  ])

  const codex = tree.platforms.find(platform => platform.id === 'codex')
  assert.equal(codex.sessions.length, 1)
  assert.equal(codex.sessions[0].title, '主会话')
  assert.equal(codex.sessions[0].children.length, 1)
  assert.equal(codex.sessions[0].children[0].id, 'helper')
  assert.equal(codex.sessions[0].children[0].branchType, 'assistant')
  assert.equal(codex.counts.total, 2)
  assert.equal(codex.counts.running, 1)
})

test('orphans, cycles, duplicate ids and cross-platform parents remain visible without false edges', () => {
  const tree = buildObservationTree([
    session('codex', 'a', { parentId: 'b' }),
    session('codex', 'b', { parentId: 'a' }),
    session('codex', 'c', { parentId: 'missing' }),
    session('codex', 'a', { title: '重复会话' }),
    session('qoder', 'd', { parentId: 'a' }),
  ])

  const codex = tree.platforms.find(platform => platform.id === 'codex')
  const qoder = tree.platforms.find(platform => platform.id === 'qoder')
  assert.equal(flatten(codex.sessions).length, 3)
  assert.equal(codex.sessions.length, 3)
  assert.equal(qoder.sessions.length, 1)
  assert.equal(qoder.sessions[0].children.length, 0)
  assert.ok(flatten(codex.sessions).every(node => node.id !== 'missing'))
})

test('aggregates descendant attention, running state and totals onto ancestors and platforms', () => {
  const tree = buildObservationTree([
    session('codex', 'main'),
    session('codex', 'helper', { parentId: 'main', status: 'failed', attention: { level: 'failed', rank: 5, reasons: ['明确失败'] } }),
    session('codex', 'worker', { parentId: 'helper', status: 'running' }),
  ])

  const codex = tree.platforms[0]
  const main = codex.sessions[0]
  assert.equal(main.aggregate.total, 3)
  assert.equal(main.aggregate.attentionCount, 1)
  assert.equal(main.aggregate.running, 1)
  assert.equal(main.aggregate.level, 'failed')
  assert.equal(codex.counts.total, 3)
  assert.equal(codex.counts.attention, 1)
  assert.equal(codex.counts.running, 1)
  assert.equal(codex.attention.level, 'failed')
})

test('sorts roots and children by attention, running state and recent activity', () => {
  const tree = buildObservationTree([
    session('codex', 'done', { updatedAt: 400 }),
    session('codex', 'stale', { updatedAt: 300, attention: { level: 'stale', rank: 2, reasons: ['久未更新'] } }),
    session('codex', 'running', { status: 'running', updatedAt: 200 }),
    session('codex', 'failed', { updatedAt: 100, attention: { level: 'failed', rank: 5, reasons: ['失败'] } }),
  ])

  assert.deepEqual(tree.platforms[0].sessions.map(node => node.id), ['failed', 'stale', 'running', 'done'])
})

test('ignores entries without a usable platform and id', () => {
  const tree = buildObservationTree([
    null,
    session('', 'bad'),
    session('codex', ''),
    session('codex', 'good'),
  ])

  assert.equal(tree.counts.total, 1)
  assert.equal(tree.platforms.length, 1)
  assert.equal(tree.platforms[0].sessions[0].id, 'good')
})
