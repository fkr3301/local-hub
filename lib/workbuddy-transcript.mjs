/**
 * WorkBuddy transcript reader — read-only.
 *
 * Source on disk (never written to):
 *   ~/.workbuddy/projects/<project>/<sessionId>.jsonl
 *
 * One JSON object per line, appended as the conversation runs. Records we care
 * about are `type: "message"` with a `role`; everything else (tool calls,
 * reasoning, snapshots, usage) is counted but not turned into a message.
 *
 * Three things this reader has to get right:
 *   1. A "user" record carries the real question wrapped in <user_query>…</user_query>,
 *      surrounded by machine-injected context. Only the question is a message.
 *   2. An assistant turn is many short progress notes followed by one real reply.
 *      The reply is the last text record of the round; earlier ones are progress.
 *   3. The file is append-only, so a second read should only parse what was added.
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { humanText } from './observation.mjs'

const ROOT = process.env.WORKBUDDY_HOME ?? path.join(os.homedir(), '.workbuddy')
export const PROJECTS_DIR = path.join(ROOT, 'projects')

/** Text of one record, clipped so a huge paste cannot blow up the page. */
const MAX_TEXT = 32000
/** Progress notes kept per session, newest first. */
const MAX_EVENTS = 400

const QUESTION = /<user_query>([\s\S]*?)<\/user_query>/u
/** Machine-injected "user" records that are not the person speaking. */
const INJECTED = [
  '<cb_summary',
  '<conversation_history_summary',
  '<task-notification',
  '<system-reminder',
  '<image_local_path',
  'Your previous response was truncated',
  '<environment_context',
  '<user_instructions',
]

/** Is this "user" text machine context rather than something the person typed? */
function isInjected(text) {
  const head = text.trimStart().slice(0, 200).toLowerCase()
  return INJECTED.some(prefix => head.startsWith(prefix.toLowerCase()))
}

/**
 * The person's question, or null when the record is machine context.
 * Falls back to the whole text when it carries no wrapper but is still human.
 */
export function questionOf(text) {
  const raw = String(text ?? '')
  const wrapped = raw.match(QUESTION)
  if (wrapped) return wrapped[1].trim()
  if (isInjected(raw)) return null
  const trimmed = raw.trim()
  return trimmed === '' ? null : trimmed
}

/** Record text from its content blocks, ignoring image references. */
function recordText(record) {
  const content = record.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return humanText(content)
}

/** One parsed record, or null when it is not a message we keep. */
function toEvent(record, ordinal) {
  if (record?.type !== 'message') return null
  const role = record.role
  if (role !== 'user' && role !== 'assistant') return null
  const at = Number(record.timestamp)
  const text = recordText(record)
  const id = String(record.id ?? `wb-${ordinal}`)
  if (role === 'user') {
    const question = questionOf(text)
    if (question === null) return null
    return { id, ordinal, at: Number.isFinite(at) ? at : null, kind: 'message', role: 'user', text: question.slice(0, MAX_TEXT), truncated: question.length > MAX_TEXT }
  }
  const reply = text.trim()
  if (reply === '') return null
  return { id, ordinal, at: Number.isFinite(at) ? at : null, kind: 'message', role: 'assistant', text: reply.slice(0, MAX_TEXT), truncated: reply.length > MAX_TEXT }
}

/**
 * Mark the last assistant reply of each round as the answer and the earlier
 * notes as progress, so a card can show one reply and still reveal the rest.
 * A round starts at a question; replies before any question form their own round.
 */
export function markRounds(events) {
  const rounds = []
  let current = null
  for (const event of events) {
    if (event.role === 'user') {
      current = { question: event, answers: [] }
      rounds.push(current)
    } else {
      if (!current) {
        current = { question: null, answers: [] }
        rounds.push(current)
      }
      current.answers.push(event)
    }
  }
  for (const round of rounds) {
    round.answers.forEach((event, index) => {
      event.progress = index < round.answers.length - 1
    })
  }
  return rounds
}

/** Every transcript file under the projects root. */
export async function transcriptFiles() {
  const out = []
  let projects
  try {
    projects = await fs.readdir(PROJECTS_DIR, { withFileTypes: true })
  } catch {
    return out
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const dir = path.join(PROJECTS_DIR, project.name)
    let files
    try {
      files = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue
      out.push({ sessionId: file.name.slice(0, -6), file: path.join(dir, file.name) })
    }
  }
  return out
}

/** sessionId → transcript file, for adapters that already know the id. */
export async function transcriptIndex() {
  const map = new Map()
  for (const entry of await transcriptFiles()) map.set(entry.sessionId, entry.file)
  return map
}

/**
 * Parse one transcript, reusing what was already read while the file only grew.
 * A shrunken or rewritten file is parsed again from the start.
 */
const cache = new Map()

export async function readTranscript(file) {
  let stat
  try {
    stat = await fs.stat(file)
  } catch {
    return null
  }
  const cached = cache.get(file)
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.value

  // Only parse the bytes we have not seen; the file is append-only.
  let offset = 0
  let events = []
  let ordinal = 0
  let tools = 0
  let reasoning = 0
  let title = null
  let hash = null
  if (cached && cached.size < stat.size) {
    offset = cached.size
    events = cached.value.events
    ordinal = cached.value.ordinal
    tools = cached.value.tools
    reasoning = cached.value.reasoning
    title = cached.value.title
    hash = cached.value.hash
  }

  let added = ''
  if (offset < stat.size) {
    const handle = await fs.open(file, 'r')
    try {
      const buffer = Buffer.alloc(stat.size - offset)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
      added = buffer.subarray(0, bytesRead).toString('utf8')
    } finally {
      await handle.close()
    }
  }

  // Track consumed bytes directly: character counts would drift on multi-byte text.
  let consumed = 0
  let skipped = 0
  const lines = added.split('\n')
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const last = index === lines.length - 1
    const bytes = Buffer.byteLength(line, 'utf8') + (last ? 0 : 1)
    if (line.trim() === '') {
      if (!last) consumed += bytes
      continue
    }
    let record
    try {
      record = JSON.parse(line)
    } catch {
      // An unterminated final line is a write in flight: leave it for next read.
      if (last && !added.endsWith('\n')) break
      skipped += 1
      consumed += bytes
      continue
    }
    consumed += bytes
    ordinal += 1
    if (record.type === 'function_call') tools += 1
    else if (record.type === 'reasoning') reasoning += 1
    else if (record.type === 'ai-title' && typeof record.aiTitle === 'string') title = record.aiTitle
    const event = toEvent(record, ordinal)
    if (event) events.push(event)
  }

  const rounds = markRounds(events)
  const value = {
    events: events.slice(-MAX_EVENTS),
    rounds,
    ordinal,
    tools,
    reasoning,
    title,
    skipped,
    truncated: events.length > MAX_EVENTS || skipped > 0,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    hash: hash ?? createHash('sha256').update(added).digest('hex'),
    resumeAt: Math.min(offset + consumed, stat.size),
  }
  // The cached size must be the consumed prefix, not the whole file, so a
  // partially written last line is picked up on the next read.
  cache.set(file, { size: value.resumeAt, mtimeMs: stat.mtimeMs, value })
  if (cache.size > 96) cache.delete(cache.keys().next().value)
  return value
}

/** Newest question and reply of a transcript, for list views. */
export function latestRound(value) {
  const rounds = value?.rounds ?? []
  for (let index = rounds.length - 1; index >= 0; index--) {
    const round = rounds[index]
    const answer = round.answers.at(-1)
    if (round.question || answer) return { question: round.question ?? null, answer: answer ?? null }
  }
  return { question: null, answer: null }
}

/** Short readable progress of the newest round. */
export function flowOf(value) {
  const rounds = value?.rounds ?? []
  const round = rounds.at(-1)
  if (!round) return []
  const picked = []
  if (round.question) picked.push({ event: round.question, label: '你说' })
  const answer = round.answers.at(-1)
  if (answer) picked.push({ event: answer, label: 'AI 回复' })
  return picked.map(({ event, label }) => ({
    eventId: event.id,
    role: event.role,
    kind: 'message',
    label,
    detail: event.text.replace(/\s+/gu, ' ').slice(0, 160),
    status: 'idle',
    at: event.at,
    mine: event.role === 'user',
  }))
}
