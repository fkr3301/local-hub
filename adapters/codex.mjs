import { createHash as transcriptDigest } from 'node:crypto'
/**
 * Codex adapter — read-only.
 *
 * Sources on disk (never written to):
 *   ~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl   full transcript, one JSON per line
 *   ~/.codex/sqlite/codex.db (readOnly)                  local_thread_catalog, active_chat_turns
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { attentionOf } from '../lib/attention.mjs'
import { summaryOf, humanText } from '../lib/observation.mjs'

const ROOT = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
const SESSIONS_DIR = path.join(ROOT, 'sessions')
const DB_PATH = path.join(ROOT, 'sqlite', 'codex.db')
const MAX_EVENTS = 400
const MAX_TEXT = 240

let sqliteModule
let database = null
let databaseFailed = false

/** Load node:sqlite lazily so a runtime without it still serves transcripts. */
async function loadSqlite() {
  if (sqliteModule !== undefined) return sqliteModule
  try {
    sqliteModule = await import('node:sqlite')
  } catch {
    sqliteModule = null
  }
  return sqliteModule
}

/** Open the Codex database read-only once. */
async function openDatabase() {
  if (database !== null || databaseFailed) return database
  if (!(await exists(DB_PATH))) {
    databaseFailed = true
    return null
  }
  const sqlite = await loadSqlite()
  if (sqlite === null) {
    databaseFailed = true
    return null
  }
  try {
    database = new sqlite.DatabaseSync(DB_PATH, { readOnly: true })
  } catch {
    databaseFailed = true
    database = null
  }
  return database
}

/** Run one read-only query, degrading to null on any SQLite problem. */
async function query(sql, params = []) {
  const handle = await openDatabase()
  if (handle === null) return null
  try {
    return handle.prepare(sql).all(...params)
  } catch {
    return null
  }
}

/** Whether a path exists. */
async function exists(target) {
  try {
    await fsp.access(target)
    return true
  } catch {
    return false
  }
}

/** Titles come from the catalog table, newest first. */
async function catalog() {
  const rows = await query(
    'select thread_id, display_title, cwd, source_created_at, source_updated_at, model_provider, git_branch, conversation_origin from local_thread_catalog',
  )
  const map = new Map()
  for (const row of rows ?? []) {
    map.set(row.thread_id, {
      title: typeof row.display_title === 'string' ? row.display_title : null,
      cwd: typeof row.cwd === 'string' ? row.cwd : null,
      createdAt: typeof row.source_created_at === 'number' ? row.source_created_at * 1000 : null,
      updatedAt: typeof row.source_updated_at === 'number' ? row.source_updated_at * 1000 : null,
      model: typeof row.model_provider === 'string' ? row.model_provider : null,
      branch: typeof row.git_branch === 'string' ? row.git_branch : null,
      origin: typeof row.conversation_origin === 'string' ? row.conversation_origin : null,
    })
  }
  return map
}

/** Thread ids with an in-flight turn, with the observation timestamp. */
async function activeTurns() {
  const rows = await query('select thread_id, observed_at_ms from active_chat_turns')
  const map = new Map()
  for (const row of rows ?? []) {
    if (typeof row.thread_id !== 'string') continue
    map.set(row.thread_id, typeof row.observed_at_ms === 'number' ? row.observed_at_ms : null)
  }
  return map
}

/** Every rollout transcript, oldest path first. */
async function rolloutFiles() {
  const out = []
  const walk = async (dir, depth) => {
    if (depth > 4) return
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
        continue
      }
      if (entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl')) out.push(full)
    }
  }
  await walk(SESSIONS_DIR, 0)
  return out
}

/** Trim one string for the wire. */
function clip(value, limit = MAX_TEXT) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/** Concatenate text blocks of a Codex message. */
function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (typeof block === 'string') parts.push(block)
    else if (block !== null && typeof block === 'object' && typeof block.text === 'string') parts.push(block.text)
  }
  return humanText(content)
}

/** Human summary of one token accounting record. */
function usageText(payload) {
  const usage = payload?.info?.total_token_usage ?? payload?.usage ?? payload?.info ?? payload
  const pick = (keys) => {
    for (const key of keys) if (typeof usage?.[key] === 'number') return usage[key]
    return undefined
  }
  const input = pick(['input_tokens', 'inputTokens'])
  const cached = pick(['cached_input_tokens', 'cachedInputTokens'])
  const output = pick(['output_tokens', 'outputTokens'])
  const total = pick(['total_tokens', 'totalTokens'])
  if (input === undefined && output === undefined && total === undefined) return 'token 统计'
  const parts = []
  if (input !== undefined) parts.push(`输入 ${input}`)
  if (cached !== undefined) parts.push(`缓存 ${cached}`)
  if (output !== undefined) parts.push(`输出 ${output}`)
  if (total !== undefined) parts.push(`合计 ${total}`)
  return `tokens ${parts.join(' · ')}`
}

/** Describe one `event_msg` record. */
function describeEvent(at, payload) {
  const kind = typeof payload.type === 'string' ? payload.type : 'event'
  switch (kind) {
    case 'task_started':
      return { at, kind: 'turn-start', text: '开始执行' }
    case 'task_complete':
      return { at, kind: 'turn-end', text: '执行完成' }
    case 'turn_aborted':
      return { at, kind: 'abort', text: `轮次中断${payload.reason ? `：${clip(payload.reason, 80)}` : ''}` }
    case 'token_count':
      return { at, kind: 'usage', noise: true, text: usageText(payload) }
    case 'thread_settings_applied':
      return { at, kind: 'settings', noise: true, text: '应用线程设置' }
    case 'item_completed': {
      const item = payload.item ?? payload
      const label = item?.type ?? item?.item_type ?? 'item'
      return { at, kind: 'item', noise: true, text: `条目完成：${clip(label, 60)}` }
    }
    default:
      return { at, kind: 'event', noise: true, text: clip(kind, 80) }
  }
}

/** Codex injects fake user turns (environment, permissions, aborted markers). */
const SYNTHETIC_PREFIXES = [
  '<environment_context',
  '<user_instructions',
  '<turn_aborted',
  '<permissions',
  '<skills_instructions',
  '<system',
  '<developer',
  '<agent',
  '<user_shell',
  '<workspace',
  '<current_date',
]

/** Whether a "user" message is really machine-generated context. */
function isSynthetic(text) {
  const trimmed = String(text ?? '').trimStart().toLowerCase()
  if (SYNTHETIC_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) return true
  if (trimmed.startsWith('the following is the codex agent history')) return true
  if (trimmed.startsWith('## computer and browser use')) return true
  return false
}

/** Describe one `response_item` record. */
function describeItem(at, payload) {
  const kind = typeof payload.type === 'string' ? payload.type : 'item'
  switch (kind) {
    case 'message': {
      const role = typeof payload.role === 'string' ? payload.role : 'assistant'
      const text = contentText(payload.content).trim()
      if (text === '') return { at, kind: 'empty', role, noise: true, text: '（非文字消息）' }
      if (role !== 'user' && role !== 'assistant') {
        return { at, kind: 'instructions', role, noise: true, text: clip(`[${role}] ${text}`, 180) }
      }
      if (role === 'user' && isSynthetic(text)) {
        return { at, kind: 'system-injected', role, synthetic: true, noise: true, text: clip(text, 120) }
      }
      return { at, kind: 'message', role, channel: payload.channel ?? null, text: text.slice(0, 32000), truncated: text.length > 32000 }
    }
    case 'reasoning':
      return { at, kind: 'reasoning', noise: true, text: clip(contentText(payload.summary ?? payload.content) || '思考') }
    case 'function_call':
    case 'custom_tool_call': {
      const name = payload.name ?? payload.tool_name ?? 'tool'
      return { at, kind: 'tool', noise: true, text: clip(`${name} ${payload.arguments ?? payload.input ?? ''}`) }
    }
    case 'function_call_output':
    case 'custom_tool_call_output':
      return { at, kind: 'tool-result', noise: true, text: clip(payload.output ?? payload.content ?? '结果') }
    default:
      return { at, kind: 'item', noise: true, text: clip(kind, 80) }
  }
}

/** Parse one Codex record into { at, kind, text }. */
function describe(record) {
  const payload = record.payload ?? {}
  const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : null
  switch (record.type) {
    case 'session_meta':
      return { at, kind: 'session', noise: true, text: `会话开始${payload.model ? ` · ${payload.model}` : ''}` }
    case 'turn_context':
      return { at, kind: 'turn', noise: true, text: clip(`轮次 ${payload.turn_id ?? ''} · ${payload.cwd ?? ''}`) }
    case 'world_state':
      return { at, kind: 'context', noise: true, text: '环境状态快照' }
    case 'event_msg':
      return describeEvent(at, payload)
    case 'response_item':
      return describeItem(at, payload)
    case 'token_usage_record':
      return { at, kind: 'usage', noise: true, text: usageText(payload) }
    default:
      return { at, kind: typeof record.type === 'string' ? record.type : 'unknown', noise: true, text: '' }
  }
}

/** Parsed transcript cache keyed by file path and stat identity. */
const transcriptCache = new Map()

/** Parse one rollout file, reusing the cached result while the file is unchanged. */
async function parseRollout(file) {
  const stat = await fsp.stat(file)
  const cached = transcriptCache.get(file)
  if (cached !== undefined && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.value

  const text = await fsp.readFile(file, 'utf8')
  const value = {
    meta: null,
    turns: 0,
    tools: 0,
    messages: 0,
    aborted: false,
    completed: false,
    last: null,
    events: [],
    total: 0,
    usage: null,
    recentMessages: [],
    turnId: null,
    lastTurnStart: null,
  }
  value.transcriptHash = transcriptDigest('sha256').update(text).digest('hex')
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    value.total += 1
    if (value.meta === null && record.type === 'session_meta') {
      value.meta = {
        threadId: record.payload?.id ?? null,
        parentId: record.payload?.parent_thread_id ?? record.payload?.source?.subagent?.thread_spawn?.parent_thread_id ?? null,
        agentName: record.payload?.agent_path ?? record.payload?.agent_nickname ?? null,
        internal: Boolean(record.payload?.source?.subagent?.other),
        model: record.payload?.model ?? null,
        cwd: record.payload?.cwd ?? null,
        startedAt: typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : null,
      }
    }
    if (record.type === 'event_msg') {
      const kind = record.payload?.type
      if (kind === 'task_started') {
        value.turns += 1
        value.completed = false
        value.aborted = false
        value.turnId = record.payload?.turn_id ?? `turn-${value.turns}`
        value.lastTurnStart = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : null
      } else if (kind === 'task_complete') {
        value.completed = true
        value.aborted = false
      } else if (kind === 'turn_aborted') {
        value.aborted = true
      } else if (kind === 'token_count') {
        value.usage = record.payload?.usage ?? record.payload ?? null
      }
    } else if (record.type === 'response_item') {
      const kind = record.payload?.type
      if (kind === 'function_call' || kind === 'custom_tool_call') value.tools += 1
      else if (kind === 'message') value.messages += 1
    }
    const described = describe(record)
    value.last = described
    const ordinal = record.ordinal ?? value.total - 1
    const event = { raw: record, ordinal, id: `codex-${ordinal}`, turnId: value.turnId, ...described }
    value.events.push(event)
    if (event.kind === 'message' && !event.noise) {
      value.recentMessages.push(event)
      if (value.recentMessages.length > 8) value.recentMessages.shift()
    }
    if (value.events.length > MAX_EVENTS) value.events.shift()
  }

  transcriptCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, value })
  value.mtimeMs = stat.mtimeMs
  return value
}

/** threadId → rollout file, refreshed on each list. */
let fileIndex = new Map()

/** Rebuild the threadId → file index from transcript metadata. */
async function refreshIndex(files) {
  const next = new Map()
  for (const file of files) {
    try {
      const parsed = await parseRollout(file)
      const id = parsed.meta?.threadId
      if (typeof id === 'string' && id !== '') next.set(id, file)
    } catch {
      /* an unreadable rollout must not hide the others */
    }
  }
  fileIndex = next
}

/** Decide the display status of one thread. */
function statusOf({ activeAt, parsed, updatedAt, now }) {
  if (activeAt !== null && activeAt !== undefined && now - activeAt < 30 * 60 * 1000) return 'running'
  if (parsed?.aborted === true && parsed?.completed !== true) return 'interrupted'
  if (parsed?.completed === true) return 'completed'
  if (updatedAt !== null && updatedAt !== undefined && now - updatedAt < 10 * 60 * 1000) return 'recent'
  return 'ended'
}

/** Pick a short, readable flow of the newest interesting events. */
function flowOf(parsed) {
  if (parsed === null || parsed?.events === undefined) return []
  const interesting = new Set(['turn-start', 'turn-end', 'message', 'abort'])
  const picked = parsed.events.filter((event) => interesting.has(event.kind) && !event.noise && !event.synthetic).slice(-5)
  return picked.map((event) => ({
    eventId: event.id,
    role: event.role,
    kind: event.kind,
    label: event.kind === 'tool' ? '工具' : event.kind === 'tool-result' ? '结果' : event.kind === 'message' ? (event.role === 'user' ? '你说' : 'AI 回复') : event.kind === 'abort' ? '中断' : event.kind === 'turn-start' ? '开始' : '完成',
    detail: clip(event.text ?? ''),
    status: event.kind === 'abort' ? 'interrupted' : event.kind === 'turn-end' ? 'completed' : event.kind === 'turn-start' ? 'running' : 'idle',
    at: event.at ?? null,
    mine: event.role === 'user',
  }))
}

/** What deserves the user's attention in one thread. */
function codexAttention(parsed, running, now) {
  if (parsed === null || parsed === undefined) return null
  const reasons = []
  let level = null
  if (parsed.aborted === true && parsed.completed !== true) {
    level = 'interrupted'
    reasons.push('本轮执行中断，可能是主动停止；请查看原文确认是否需要继续')
  }
  if (parsed.completed !== true && (parsed.turns ?? 0) > 0 && running !== true) {
    level = level ?? 'unfinished'
    reasons.push('尚未读到本轮结束记录，当前进度需要确认')
  }
  if (running === true && typeof parsed.mtimeMs === 'number' && now - Math.max(parsed.mtimeMs, parsed.last?.at ?? 0) > 20 * 60 * 1000) {
    level = level ?? 'stale'
    reasons.push('标记运行中，但 20 分钟没有新记录；可能仍在执行或等待')
  }
  return attentionOf(level, reasons)
}

/** Build one normalized session row. */
function toSession(threadId, catalogRow, parsed, file, now, activeAt) {
  const updatedAt = Math.max(
    catalogRow?.updatedAt ?? 0,
    parsed?.last?.at ?? 0,
    parsed?.meta?.startedAt ?? 0,
  )
  const title =
    (typeof catalogRow?.title === 'string' && catalogRow.title.trim() !== '' ? catalogRow.title.trim() : null) ??
    (typeof catalogRow?.cwd === 'string' ? path.basename(catalogRow.cwd) : null) ??
    (parsed?.meta?.cwd ? path.basename(parsed.meta.cwd) : null) ??
    `codex-${threadId.slice(0, 8)}`
  const status = statusOf({ activeAt, parsed, updatedAt, now })
  return {
    platform: 'codex',
    id: threadId,
    parentId: parsed?.meta?.parentId ?? null,
    agentName: parsed?.meta?.agentName ?? null,
    internal: parsed?.meta?.internal === true,
    title: clip(title, 120),
    cwd: catalogRow?.cwd ?? parsed?.meta?.cwd ?? null,
    model: catalogRow?.model ?? parsed?.meta?.model ?? null,
    branch: catalogRow?.branch ?? null,
    createdAt: catalogRow?.createdAt ?? parsed?.meta?.startedAt ?? null,
    updatedAt: updatedAt === 0 ? null : updatedAt,
    status,
    runningSince: activeAt ?? null,
    counters: {
      turns: parsed?.turns ?? 0,
      tools: parsed?.tools ?? 0,
      messages: parsed?.messages ?? 0,
      events: parsed?.total ?? 0,
    },
    usage: parsed?.usage ?? null,
    lastActivity: parsed?.last ?? null,
    flow: flowOf(parsed),
    summary: summaryOf(parsed?.recentMessages ?? []),
    transcriptHash: parsed?.transcriptHash,
    source: { mode: 'transcript', readable: parsed !== null, observedAt: now },
    attention: codexAttention(parsed, status === 'running', now),
    transcript: file === undefined ? null : path.basename(file),
  }
}

export const codexAdapter = {
  id: 'codex',
  label: 'Codex',
  watchPaths: [SESSIONS_DIR, path.join(ROOT, 'sqlite')],

  /** Is Codex installed for this user, and is its database readable. */
  async probe() {
    const hasSessions = await exists(SESSIONS_DIR)
    const hasDb = await exists(DB_PATH)
    const sqlite = await loadSqlite()
    return {
      available: hasSessions,
      root: ROOT,
      detail: {
        sessionsDir: hasSessions ? SESSIONS_DIR : null,
        database: hasDb && sqlite !== null ? DB_PATH : null,
        sqlite: sqlite !== null,
      },
    }
  },

  /** Every Codex thread known from transcripts or the local catalog. */
  async listSessions() {
    const now = Date.now()
    const files = await rolloutFiles()
    await refreshIndex(files)
    const [catalogRows, active] = await Promise.all([catalog(), activeTurns()])
    const sessions = []
    const seen = new Set()

    for (const [threadId, file] of fileIndex) {
      let parsed = null
      try {
        parsed = await parseRollout(file)
      } catch {
        parsed = null
      }
      const row = toSession(threadId, catalogRows.get(threadId) ?? null, parsed, file, now, active.get(threadId) ?? null)
      sessions.push(row)
      seen.add(threadId)
    }

    for (const [threadId, catalogRow] of catalogRows) {
      if (seen.has(threadId)) continue
      sessions.push(toSession(threadId, catalogRow, null, undefined, now, active.get(threadId) ?? null))
      seen.add(threadId)
    }

    return sessions
  },

  /** One thread with its most recent transcript events. */
  async readSession(id) {
    const files = await rolloutFiles()
    await refreshIndex(files)
    const file = fileIndex.get(id)
    const catalogRows = await catalog()
    const active = await activeTurns()
    const now = Date.now()
    if (file === undefined) {
      const row = catalogRows.get(id)
      if (row === undefined) return null
      return { session: toSession(id, row, null, undefined, now, active.get(id) ?? null), events: [], note: '该会话只存在于本地目录，没有找到 rollout 转录文件' }
    }
    const parsed = await parseRollout(file)
    const session = toSession(id, catalogRows.get(id) ?? null, parsed, file, now, active.get(id) ?? null)
    return {
      session,
      events: [...new Map([...parsed.events, ...parsed.recentMessages].map(event => [event.id, event])).values()].sort((a,b) => a.ordinal-b.ordinal),
      truncated: parsed.total > MAX_EVENTS,
      transcriptPath: file,
    }
  },
}
