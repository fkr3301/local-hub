/**
 * WorkBuddy adapter — read-only.
 *
 * Sources on disk (never written to):
 *   ~/.workbuddy/workbuddy.db (readOnly)   sessions, session_usage, automation_runs
 *   ~/.workbuddy/traces/<pid>/*.jsonl      trace_start / span_start records
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { attentionOf } from '../lib/attention.mjs'

const ROOT = process.env.WORKBUDDY_HOME ?? path.join(os.homedir(), '.workbuddy')
const DB_PATH = path.join(ROOT, 'workbuddy.db')
const TRACES = path.join(ROOT, 'traces')
const LIVE_MS = 10 * 60 * 1000

let sqliteModule
let database = null
let databaseFailed = false

/** Load node:sqlite lazily. */
async function loadSqlite() {
  if (sqliteModule !== undefined) return sqliteModule
  try {
    sqliteModule = await import('node:sqlite')
  } catch {
    sqliteModule = null
  }
  return sqliteModule
}

/** Open the WorkBuddy database read-only once. */
async function openDatabase() {
  if (database !== null || databaseFailed) return database
  try {
    await fsp.access(DB_PATH)
  } catch {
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

/** Run one read-only query, degrading to null on error. */
async function query(sql, params = []) {
  const handle = await openDatabase()
  if (handle === null) return null
  try {
    return handle.prepare(sql).all(...params)
  } catch {
    return null
  }
}

/** Trim one string for the wire. */
function clip(value, limit = 160) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/** Map a WorkBuddy status value onto the shared vocabulary. */
function statusOf(value) {
  switch (String(value ?? '').toLowerCase()) {
    case 'active':
      return 'running'
    case 'completed':
      return 'completed'
    case 'error':
    case 'failed':
      return 'failed'
    case 'terminated':
    case 'cancelled':
      return 'ended'
    default:
      return 'ended'
  }
}

/** What deserves attention on one WorkBuddy session. */
function workbuddyAttention(row, now) {
  const status = String(row.status ?? '').toLowerCase()
  const reasons = []
  let level = null
  if (status === 'error' || status === 'failed') {
    level = 'failed'
    reasons.push('平台明确记录本轮执行失败')
  } else if (status === 'terminated' || status === 'cancelled') {
    level = 'interrupted'
    reasons.push('本轮已停止，可能是主动取消；请确认是否需要继续')
  } else if (status === 'active') {
    const age = now - (typeof row.updated_at === 'number' ? row.updated_at : now)
    if (age > 20 * 60 * 1000) {
      level = 'stale'
      reasons.push(`标记 active，但 ${Math.round(age / 60000)} 分钟没有更新`)
    }
  }
  return attentionOf(level, reasons)
}

/** Live trace starts: running traces whose file changed recently. */
async function liveTraces(now) {
  const out = []
  let pids
  try {
    pids = await fsp.readdir(TRACES, { withFileTypes: true })
  } catch {
    return out
  }
  for (const pid of pids) {
    if (!pid.isDirectory()) continue
    const dir = path.join(TRACES, pid.name)
    let files
    try {
      files = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue
      const full = path.join(dir, file.name)
      let stat
      try {
        stat = await fsp.stat(full)
      } catch {
        continue
      }
      if (now - stat.mtimeMs > LIVE_MS) continue
      let head
      try {
        const handle = await fsp.open(full, 'r')
        try {
          const buffer = Buffer.alloc(2048)
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
          head = buffer.subarray(0, bytesRead).toString('utf8').split('\n')[0]
        } finally {
          await handle.close()
        }
      } catch {
        continue
      }
      try {
        const record = JSON.parse(head)
        if (record.type !== 'trace_start') continue
        const trace = record.trace ?? {}
        if (trace.status !== 'running') continue
        out.push({
          traceId: trace.traceId ?? file.name,
          name: trace.name ?? 'trace',
          workerPid: trace.workerPid ?? pid.name,
          startedAt: trace.startedAt ? Date.parse(trace.startedAt) : null,
          spans: trace.spanCount ?? 0,
          tokens: trace.totalTokens ?? 0,
          file: full,
        })
      } catch {
        /* a broken trace head must not hide the others */
      }
    }
  }
  return out
}

export const workbuddyAdapter = {
  id: 'workbuddy',
  label: 'WorkBuddy',
  watchPaths: [ROOT],

  /** Is WorkBuddy installed for this user and is its database readable. */
  async probe() {
    let available = true
    try {
      await fsp.access(DB_PATH)
    } catch {
      available = false
    }
    const sqlite = await loadSqlite()
    return {
      available,
      root: ROOT,
      detail: { database: available && sqlite !== null ? DB_PATH : null, sqlite: sqlite !== null, traces: TRACES },
    }
  },

  /** Every WorkBuddy session with its token usage. */
  async listSessions() {
    const now = Date.now()
    const rows = await query(
      'select id, cwd, title, custom_title, status, created_at, updated_at, model, source_mode, deleted_at from sessions where deleted_at is null order by updated_at desc',
    )
    const usageRows = await query('select session_id, used, size from session_usage')
    const usage = new Map()
    for (const row of usageRows ?? []) usage.set(row.session_id, { used: row.used ?? null, size: row.size ?? null })
    const traces = await liveTraces(now)
    const runningSessions = new Set((rows ?? []).filter((row) => statusOf(row.status) === 'running').map((row) => row.id))

    return (rows ?? []).map((row) => {
      const use = usage.get(row.id) ?? null
      const mine = 0 // Global traces cannot be attributed to a session without a verified session id.
      const flow = []
      if (use !== null) {
        flow.push({
          kind: 'usage',
          label: 'tokens',
          detail: `${use.used ?? '?'} / ${use.size ?? '?'}`,
          status: 'idle',
          at: null,
        })
      }
      if (mine > 0) {
        flow.push({ kind: 'trace', label: '实时', detail: `${mine} 个运行中的 trace`, status: 'running', at: null })
      }
      return {
        platform: 'workbuddy',
        id: row.id,
        title: clip(row.custom_title ?? row.title ?? row.id.slice(0, 8), 120),
        cwd: typeof row.cwd === 'string' ? row.cwd : null,
        model: typeof row.model === 'string' ? row.model : null,
        branch: null,
        createdAt: typeof row.created_at === 'number' ? row.created_at : null,
        updatedAt: typeof row.updated_at === 'number' ? row.updated_at : null,
        status: statusOf(row.status),
        runningSince: null,
        counters: {
          turns: null,
          tools: null,
          messages: null,
          events: null,
          tokens: use?.used ?? null,
          contextSize: use?.size ?? null,
        },
        usage: use,
        lastActivity: null,
        flow,
        attention: workbuddyAttention(row, now),
        liveTraces: mine,
      }
    })
  },

  /** One session plus its usage and any live traces. */
  async readSession(id) {
    const rows = await query(
      'select id, cwd, title, custom_title, status, created_at, updated_at, model, source_mode from sessions where id = ?',
      [id],
    )
    const row = (rows ?? [])[0]
    if (row === undefined) return null
    const usageRows = await query('select session_id, used, size, updated_at from session_usage where session_id = ?', [id])
    const use = (usageRows ?? [])[0] ?? null
    const runs = await query(
      'select thread_id, automation_id, status, thread_title, result_success, created_at, updated_at, failure_code, reason_code from automation_runs order by updated_at desc limit 500',
    )
    const mine = (runs ?? []).filter((run) => String(run.thread_id ?? '') === id)
    const traces = await liveTraces(Date.now())
    const events = []
    events.push({ id: `status-${row.status}-${row.updated_at}`, at: row.updated_at ?? null, kind: ['error', 'failed'].includes(row.status) ? 'error' : ['terminated', 'cancelled'].includes(row.status) ? 'abort' : 'state', text: `平台记录的会话状态：${row.status}` })
    if (use !== null) {
      events.push({
        at: typeof use.updated_at === 'number' ? use.updated_at : null,
        kind: 'usage',
        noise: true,
        text: `tokens 已用 ${use.used ?? '?'} / 上下文 ${use.size ?? '?'}`,
      })
    }
    for (const run of mine.slice(0, 20)) {
      events.push({
        at: typeof run.updated_at === 'number' ? run.updated_at : null,
        kind: 'automation',
        text: `${run.status ?? '?'}${run.result_success === 1 ? ' · 成功' : ''}${run.failure_code ? ` · ${run.failure_code}` : ''}${run.reason_code ? ` · ${run.reason_code}` : ''}`,
      })
    }
    for (const trace of []) { // Do not attach unrelated global traces to this conversation.
      events.push({
        at: trace.startedAt,
        kind: 'trace',
        text: `${trace.name} · PID ${trace.workerPid} · span ${trace.spans} · token ${trace.tokens}`,
      })
    }
    return {
      session: {
        platform: 'workbuddy',
        id,
        title: clip(row.custom_title ?? row.title ?? id.slice(0, 8), 120),
        cwd: typeof row.cwd === 'string' ? row.cwd : null,
        model: typeof row.model === 'string' ? row.model : null,
        status: statusOf(row.status),
        updatedAt: typeof row.updated_at === 'number' ? row.updated_at : null,
        counters: { tokens: use?.used ?? null, contextSize: use?.size ?? null },
        attention: workbuddyAttention(row, Date.now()),
      },
      events,
      raw: { session: row, usage: use, automationRuns: mine },
      note: 'WorkBuddy 的会话内容存在它自己的数据库里，这里只读取会话元数据、用量与自动化运行记录，不解析对话正文。',
    }
  },
}
