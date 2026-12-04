import { createHash as transcriptDigest } from 'node:crypto'
/**
 * Qoder adapter — read-only.
 *
 * Sources on disk (never written to):
 *   ~/.qoder-cn/projects/<encoded-cwd>/<sessionId>.jsonl   conversation transcript
 *   ~/.qoder-cn/tasks/<taskId>/<n>.json                    plan items (subject/status/blockedBy)
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { attentionOf } from '../lib/attention.mjs'
import { summaryOf, humanText } from '../lib/observation.mjs'

const ROOT = process.env.QODER_HOME ?? path.join(os.homedir(), '.qoder-cn')
const PROJECTS = path.join(ROOT, 'projects')
const TASKS = path.join(ROOT, 'tasks')
const MAX_EVENTS = 120
const MAX_TEXT = 240
const RECENT_MS = 5 * 60 * 1000

/** Trim one string for the wire. */
function clip(value, limit = MAX_TEXT) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/** Concatenate text blocks of a Qoder/Anthropic-style message. */
function contentText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (typeof block === 'string') parts.push(block)
    else if (block !== null && typeof block === 'object' && typeof block.text === 'string') parts.push(block.text)
  }
  return humanText(content)
}

/** Count tool invocations inside one assistant message. */
function toolCount(message) {
  const content = message?.content
  if (!Array.isArray(content)) return 0
  let count = 0
  for (const block of content) {
    if (block !== null && typeof block === 'object' && (block.type === 'tool_use' || block.type === 'tool_call')) count += 1
  }
  return count
}

/** Describe one transcript record. */
function describe(record) {
  const at = typeof record.timestamp === 'number'
    ? record.timestamp
    : typeof record.timestamp === 'string'
      ? Date.parse(record.timestamp)
      : null
  switch (record.type) {
    case 'user':
    case 'assistant': {
      const role = record.type === 'user' ? 'user' : 'assistant'
      const text = contentText(record.message).trim()
      if (text === '') return { at, kind: 'empty', role, noise: true, text: '（非文字消息）' }
      return { at, kind: 'message', role, text: text.slice(0, 32000), truncated: text.length > 32000 }
    }
    case 'attachment':
      return { at, kind: 'attachment', noise: true, text: clip(record.attachment?.content ?? record.attachment?.name ?? '附件') }
    case 'runtime-config':
      return { at, kind: 'config', noise: true, text: clip(`模型 ${record.model ?? '未知'}`) }
    case 'last-prompt':
      return { at, kind: 'prompt', noise: true, text: clip(record.lastPrompt ?? '') }
    case 'workspace-directories':
      return { at, kind: 'context', noise: true, text: clip(`工作目录 ${(record.directories ?? []).join(', ')}`) }
    case 'active-leaf':
      return { at, kind: 'leaf', noise: true, text: '会话焦点切换' }
    default:
      return { at, kind: typeof record.type === 'string' ? record.type : 'unknown', noise: true, text: '' }
  }
}

/** Parsed transcript cache keyed by file path and stat identity. */
const cache = new Map()

/** Parse one Qoder transcript. */
async function parseTranscript(file) {
  const stat = await fsp.stat(file)
  const cached = cache.get(file)
  if (cached !== undefined && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return { ...cached.value, mtimeMs: stat.mtimeMs }
  }
  const text = await fsp.readFile(file, 'utf8')
  const value = {
    sessionId: path.basename(file, '.jsonl'),
    cwd: null,
    model: null,
    prompt: null,
    firstUser: null,
    messages: 0,
    replies: 0,
    tools: 0,
    last: null,
    events: [],
    total: 0,
    recentMessages: [],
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
    if (record.type === 'workspace-directories' && value.cwd === null) {
      const first = Array.isArray(record.directories) ? record.directories[0] : null
      if (typeof first === 'string') value.cwd = first
    } else if (record.type === 'runtime-config' && value.model === null) {
      value.model = typeof record.model === 'string' ? record.model : null
    } else if (record.type === 'last-prompt') {
      value.prompt = typeof record.lastPrompt === 'string' ? record.lastPrompt : value.prompt
    } else if (record.type === 'user') {
      value.messages += 1
      if (value.firstUser === null) value.firstUser = contentText(record.message)
    } else if (record.type === 'assistant') {
      value.replies += 1
      value.tools += toolCount(record.message)
    }
    const described = { raw: record, id: `qoder-${value.total}`, ...describe(record) }
    if (described.kind === 'message') { value.recentMessages.push(described); if (value.recentMessages.length > 8) value.recentMessages.shift() }
    value.last = described
    value.events.push(described)
    if (value.events.length > MAX_EVENTS) value.events.shift()
  }
  cache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, value })
  return { ...value, mtimeMs: stat.mtimeMs }
}

/** Read the plan items of one task directory. */
async function readPlan(taskId) {
  const dir = path.join(TASKS, taskId)
  let entries
  try {
    entries = await fsp.readdir(dir)
  } catch {
    return null
  }
  const items = []
  for (const name of entries) {
    if (!/^\d+\.json$/u.test(name)) continue
    try {
      const raw = await fsp.readFile(path.join(dir, name), 'utf8')
      const item = JSON.parse(raw)
      items.push({
        id: String(item.id ?? name.replace('.json', '')),
        subject: clip(item.subject ?? '', 160),
        status: typeof item.status === 'string' ? item.status : 'unknown',
        blockedBy: Array.isArray(item.blockedBy) ? item.blockedBy : [],
        stage: item.businessInfo?.stage ?? null,
      })
    } catch {
      /* one unreadable plan item must not hide the rest */
    }
  }
  items.sort((left, right) => Number(left.id) - Number(right.id))
  return items
}

/** Every project transcript file. */
async function transcriptFiles() {
  const out = []
  let projects
  try {
    projects = await fsp.readdir(PROJECTS, { withFileTypes: true })
  } catch {
    return out
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const dir = path.join(PROJECTS, project.name)
    let files
    try {
      files = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const file of files) {
      if (file.isFile() && file.name.endsWith('.jsonl')) out.push({ file: path.join(dir, file.name), project: project.name })
    }
  }
  return out
}

/** Short flow: plan items when they exist, newest messages otherwise. */
function flowOf(items, parsed) {
  const chips = []
  for (const item of (items ?? []).slice(0, 5)) {
    chips.push({
      kind: 'task',
      label: item.status === 'completed' ? '完成' : item.status === 'in_progress' ? '进行' : '待办',
      detail: item.subject,
      status: item.status === 'completed' ? 'completed' : item.status === 'in_progress' ? 'running' : 'idle',
      at: null,
    })
  }
  if (chips.length === 0) {
    const messages = (parsed?.events ?? []).filter((event) => event.kind === 'message').slice(-4)
    for (const event of messages) {
      chips.push({
        eventId: event.id,
        role: event.role,
        kind: 'message',
        label: event.role === 'user' ? '你说' : '回复',
        detail: clip(event.text),
        status: 'idle',
        at: event.at ?? null,
        mine: event.role === 'user',
      })
    }
  }
  return chips
}

/** What deserves attention: failed or still-open plan items. */
function qoderAttention(items, mtimeMs, now) {
  const open = (items ?? []).filter((item) => item.status !== 'completed')
  if (open.length === 0) return null
  const failed = open.filter((item) => item.status === 'failed')
  const quiet = now - mtimeMs > 30 * 60 * 1000
  const reasons = []
  let level = quiet ? 'stale' : 'unfinished'
  if (failed.length > 0) {
    level = 'failed'
    reasons.push(`${failed.length} 项失败`)
  }
  reasons.push(`${open.length} 项未完成`)
  if (quiet) reasons.push('30 分钟没有新写入')
  return attentionOf(level, reasons)
}

/** Decide status from plan items and transcript freshness. */
function statusOf(plan, mtimeMs, now) {
  const items = plan?.items ?? []
  if (items.some((item) => item.status === 'in_progress')) return 'running'
  if (items.length > 0 && items.every((item) => item.status === 'completed')) return 'completed'
  if (now - mtimeMs < RECENT_MS) return 'recent'
  if (items.some((item) => item.status === 'failed')) return 'failed'
  return 'ended'
}

export const qoderAdapter = {
  id: 'qoder',
  label: 'Qoder',
  watchPaths: [PROJECTS, TASKS],

  /** Is Qoder installed for this user. */
  async probe() {
    let available = true
    try {
      await fsp.access(PROJECTS)
    } catch {
      available = false
    }
    return { available, root: ROOT, detail: { projects: available ? PROJECTS : null, tasks: TASKS } }
  },

  /** Every Qoder session: one transcript per conversation, plan items when present. */
  async listSessions() {
    const now = Date.now()
    const files = await transcriptFiles()
    const rows = []
    for (const entry of files) {
      let parsed
      try {
        parsed = await parseTranscript(entry.file)
      } catch {
        continue
      }
      const planItems = await readPlan(parsed.sessionId)
      const done = (planItems ?? []).filter((item) => item.status === 'completed').length
      const title = parsed.prompt ?? parsed.firstUser ?? parsed.sessionId.slice(0, 8)
      rows.push({
        platform: 'qoder',
        id: parsed.sessionId,
        title: clip(title, 120),
        cwd: parsed.cwd,
        model: parsed.model,
        branch: null,
        createdAt: null,
        updatedAt: parsed.mtimeMs,
        status: statusOf({ items: planItems ?? [] }, parsed.mtimeMs, now),
        runningSince: null,
        counters: {
          turns: parsed.messages,
          tools: parsed.tools,
          messages: parsed.replies,
          events: parsed.total,
          tasks: planItems?.length ?? 0,
          tasksDone: done,
        },
        usage: null,
        lastActivity: parsed.last,
        flow: flowOf(planItems, parsed),
        summary: summaryOf(parsed.recentMessages),
          transcriptHash: parsed.transcriptHash,
        attention: qoderAttention(planItems, parsed.mtimeMs, now),
        transcript: path.basename(entry.file),
      })
    }
    return rows
  },

  /** One session with recent events and its plan items. */
  async readSession(id) {
    const files = await transcriptFiles()
    const entry = files.find((candidate) => candidate.file.endsWith(`${id}.jsonl`))
    const planItems = await readPlan(id)
    const now = Date.now()
    if (entry === undefined) {
      if (planItems === null) return null
      return {
        session: {
          platform: 'qoder',
          id,
          title: clip(planItems[0]?.subject ?? id.slice(0, 8), 120),
          cwd: null,
          status: statusOf({ items: planItems }, now, now),
          counters: { tasks: planItems.length, tasksDone: planItems.filter((item) => item.status === 'completed').length },
        },
        events: [],
        tasks: planItems,
        note: '只找到计划项，没有找到对话转录',
      }
    }
    const parsed = await parseTranscript(entry.file)
    const done = (planItems ?? []).filter((item) => item.status === 'completed').length
    return {
      session: {
        platform: 'qoder',
        id,
        title: clip(parsed.prompt ?? parsed.firstUser ?? id.slice(0, 8), 120),
        cwd: parsed.cwd,
        model: parsed.model,
        status: statusOf({ items: planItems ?? [] }, parsed.mtimeMs, now),
        updatedAt: parsed.mtimeMs,
        counters: {
          turns: parsed.messages,
          tools: parsed.tools,
          messages: parsed.replies,
          events: parsed.total,
          tasks: planItems?.length ?? 0,
          tasksDone: done,
        },
        lastActivity: parsed.last,
        summary: summaryOf(parsed.recentMessages),
          transcriptHash: parsed.transcriptHash,
        attention: qoderAttention(planItems, parsed.mtimeMs, now),
      },
      events: [...new Map([...parsed.recentMessages, ...parsed.events].map(event => [event.id, event])).values()].sort((a,b) => Number(a.id.split('-').pop())-Number(b.id.split('-').pop())),
      truncated: parsed.total > MAX_EVENTS,
      tasks: planItems ?? [],
      transcriptPath: entry.file,
    }
  },
}
