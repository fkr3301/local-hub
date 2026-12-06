import test from 'node:test'
import assert from 'node:assert/strict'

// timeline.js is a renderer script that hangs its API off `window`.
globalThis.window = globalThis
await import('../desktop/timeline.js')

const turns = globalThis.questionTimeline

const msg = (id, role, text, extra = {}) => ({ id, kind: 'message', role, text, at: 1, ordinal: 1, ...extra })

test('a round keeps the reply as the answer and the notes as progress', () => {
  const result = turns([
    msg('q1', 'user', '问题'),
    msg('p1', 'assistant', '我先看看', { progress: true }),
    msg('p2', 'assistant', '再读文件', { progress: true }),
    msg('a1', 'assistant', '最终答复'),
  ])
  assert.equal(result.length, 1)
  assert.equal(result[0].question, '问题')
  assert.deepEqual(result[0].answers.map(e => e.text), ['最终答复'])
  assert.deepEqual(result[0].progress.map(e => e.text), ['我先看看', '再读文件'])
})

test('a source that marks nothing shows every reply', () => {
  const result = turns([
    msg('q1', 'user', '问题'),
    msg('a1', 'assistant', '回复一'),
    msg('a2', 'assistant', '回复二'),
  ])
  assert.deepEqual(result[0].answers.map(e => e.text), ['回复一', '回复二'])
  assert.deepEqual(result[0].progress, [])
})

test('a round with only working notes has no answer yet', () => {
  const result = turns([
    msg('q1', 'user', '问题'),
    msg('p1', 'assistant', '我先看看', { progress: true }),
  ])
  assert.deepEqual(result[0].answers, [])
  assert.equal(result[0].progress.length, 1)
})

test('noise, synthetic and non-message records are ignored', () => {
  const result = turns([
    { id: 'n1', kind: 'message', role: 'assistant', text: '噪音', noise: true },
    { id: 's1', kind: 'message', role: 'user', text: '注入', synthetic: true },
    { id: 't1', kind: 'tool', role: 'assistant', text: '工具' },
    { id: 'x1', kind: 'message', role: 'system', text: '系统' },
    msg('q1', 'user', '真问题'),
    msg('a1', 'assistant', '真答复'),
  ])
  assert.equal(result.length, 1)
  assert.equal(result[0].question, '真问题')
  assert.deepEqual(result[0].answers.map(e => e.text), ['真答复'])
})

test('replies with no preceding question form their own round', () => {
  const result = turns([
    msg('a0', 'assistant', '孤立回复'),
    msg('q1', 'user', '问题'),
    msg('a1', 'assistant', '答复'),
  ])
  assert.equal(result.length, 2)
  assert.equal(result[0].question, null)
  assert.deepEqual(result[0].answers.map(e => e.text), ['孤立回复'])
})
