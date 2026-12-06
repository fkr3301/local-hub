import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { questionOf, markRounds, readTranscript } from '../lib/workbuddy-transcript.mjs'

/** One transcript record, shaped like the real files. */
const record = (over = {}) => ({
  id: over.id ?? `id-${Math.random().toString(36).slice(2, 10)}`,
  timestamp: String(over.at ?? 1796478517592),
  type: over.type ?? 'message',
  role: over.role,
  content: over.content,
  sessionId: 's1',
})

const userText = text => [{ type: 'input_text', text }]
const replyText = text => [{ type: 'output_text', text }]

test('the real question is taken out of the injected context', () => {
  const wrapped = '<system-reminder data-role="user-context">\nOS Version: win32\n</system-reminder>\n<user_query>\n帮我看看这个分支树\n</user_query>'
  assert.equal(questionOf(wrapped), '帮我看看这个分支树')
})

test('machine-injected user records are not treated as questions', () => {
  for (const text of [
    '<cb_summary>\nSummary of the conversation so far',
    '<conversation_history_summary>\nSummary',
    '<task-notification>\n<task-id>x</task-id>',
    '<system-reminder data-role="additional-data">\n<current_time>',
    'Your previous response was truncated due to output length limits.',
  ]) {
    assert.equal(questionOf(text), null, `should reject: ${text.slice(0, 30)}`)
  }
})

test('a plain human message with no wrapper is still a question', () => {
  assert.equal(questionOf('  你好  '), '你好')
  assert.equal(questionOf('   '), null)
})

test('only the last reply of a round is the answer; earlier ones are progress', () => {
  const events = [
    { id: 'q1', role: 'user', text: '问题', ordinal: 1 },
    { id: 'a1', role: 'assistant', text: '我先看看', ordinal: 2 },
    { id: 'a2', role: 'assistant', text: '再读文件', ordinal: 3 },
    { id: 'a3', role: 'assistant', text: '最终答复', ordinal: 4 },
    { id: 'q2', role: 'user', text: '第二个问题', ordinal: 5 },
    { id: 'a4', role: 'assistant', text: '第二个答复', ordinal: 6 },
  ]
  const rounds = markRounds(events)
  assert.equal(rounds.length, 2)
  assert.deepEqual(rounds[0].answers.map(e => [e.id, e.progress]), [['a1', true], ['a2', true], ['a3', false]])
  assert.deepEqual(rounds[1].answers.map(e => [e.id, e.progress]), [['a4', false]])
})

test('replies before any question form their own round rather than being dropped', () => {
  const rounds = markRounds([
    { id: 'a1', role: 'assistant', text: '孤立回复', ordinal: 1 },
    { id: 'q1', role: 'user', text: '问题', ordinal: 2 },
  ])
  assert.equal(rounds.length, 2)
  assert.equal(rounds[0].question, null)
  assert.equal(rounds[0].answers.at(-1).progress, false)
})

test('non-message records and empty replies are not turned into messages', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-transcript-'))
  const file = path.join(dir, 's1.jsonl')
  await fs.writeFile(file, [
    JSON.stringify(record({ type: 'function_call', content: undefined })),
    JSON.stringify(record({ type: 'reasoning', content: undefined })),
    JSON.stringify(record({ type: 'ai-title', content: undefined, id: 't' })),
    JSON.stringify(record({ role: 'assistant', content: replyText('   ') })),
    JSON.stringify(record({ role: 'user', content: userText('<user_query>真问题</user_query>') })),
    JSON.stringify(record({ role: 'assistant', content: replyText('真答复') })),
  ].join('\n') + '\n', 'utf8')

  const value = await readTranscript(file)
  assert.deepEqual(value.events.map(e => [e.role, e.text]), [['user', '真问题'], ['assistant', '真答复']])
  assert.equal(value.tools, 1)
  assert.equal(value.reasoning, 1)
  assert.equal(value.skipped, 0)
  await fs.rm(dir, { recursive: true, force: true })
})

test('an appended file is parsed incrementally and matches a full read', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-transcript-'))
  const file = path.join(dir, 's2.jsonl')
  const lines = []
  lines.push(JSON.stringify(record({ id: 'q1', role: 'user', at: 1000, content: userText('<user_query>问题一</user_query>') })))
  for (let i = 0; i < 5; i++) {
    lines.push(JSON.stringify(record({ id: `p${i}`, role: 'assistant', at: 1001 + i, content: replyText(`过程 ${i}`) })))
  }
  lines.push(JSON.stringify(record({ id: 'a1', role: 'assistant', at: 1010, content: replyText('答复一') })))

  await fs.writeFile(file, lines.slice(0, 4).join('\n') + '\n', 'utf8')
  const first = await readTranscript(file)
  assert.equal(first.events.length, 4)
  assert.equal(first.resumeAt, Buffer.byteLength(lines.slice(0, 4).join('\n') + '\n', 'utf8'))

  await fs.appendFile(file, lines.slice(4).join('\n') + '\n', 'utf8')
  const second = await readTranscript(file)
  assert.equal(second.events.length, 7)
  assert.equal(second.ordinal, 7)
  assert.equal(second.tools, first.tools)
  // The appended read must agree with reading the whole file at once.
  assert.deepEqual(second.events.map(e => e.id), ['q1', 'p0', 'p1', 'p2', 'p3', 'p4', 'a1'])
  assert.deepEqual(second.events.map(e => e.text), ['问题一', '过程 0', '过程 1', '过程 2', '过程 3', '过程 4', '答复一'])
  assert.equal(second.rounds[0].answers.at(-1).progress, false)
  assert.equal(second.rounds[0].answers.filter(e => e.progress).length, 5)
  await fs.rm(dir, { recursive: true, force: true })
})

test('a half-written final line is left for the next read', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-transcript-'))
  const file = path.join(dir, 's3.jsonl')
  const good = JSON.stringify(record({ id: 'q1', role: 'user', content: userText('<user_query>问题</user_query>') }))
  const partial = JSON.stringify(record({ id: 'a1', role: 'assistant', content: replyText('答复') })).slice(0, 40)
  await fs.writeFile(file, good + '\n' + partial, 'utf8')

  const first = await readTranscript(file)
  assert.equal(first.events.length, 1, 'the unterminated line must not be parsed')
  const resumeAt = first.resumeAt
  assert.ok(resumeAt < Buffer.byteLength(good + '\n' + partial, 'utf8'), 'resume before the partial line')

  // The writer finishes the line; the next read picks it up whole.
  const full = JSON.stringify(record({ id: 'a1', role: 'assistant', content: replyText('答复') }))
  await fs.writeFile(file, good + '\n' + full + '\n', 'utf8')
  const second = await readTranscript(file)
  assert.deepEqual(second.events.map(e => e.text), ['问题', '答复'])
  await fs.rm(dir, { recursive: true, force: true })
})

test('a rewritten file is parsed again instead of resuming into garbage', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-transcript-'))
  const file = path.join(dir, 's4.jsonl')
  const first = JSON.stringify(record({ id: 'q1', role: 'user', content: userText('<user_query>旧内容</user_query>') }))
  await fs.writeFile(file, first + '\n', 'utf8')
  await readTranscript(file)

  const second = JSON.stringify(record({ id: 'q2', role: 'user', content: userText('<user_query>新内容</user_query>') }))
  await fs.writeFile(file, second + '\n', 'utf8')
  const value = await readTranscript(file)
  assert.deepEqual(value.events.map(e => e.text), ['新内容'])
  await fs.rm(dir, { recursive: true, force: true })
})

test('a missing file yields null rather than throwing', async () => {
  assert.equal(await readTranscript(path.join(os.tmpdir(), 'wb-does-not-exist.jsonl')), null)
})
