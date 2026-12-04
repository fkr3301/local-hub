/**
 * DSH adapter — read-only.
 *
 * Primary source: the Agent Workbench plugin inside the running DSH process.
 *   The desktop app picks a random port on every launch, so the base URL is
 *   discovered: explicit DSH_HUB_URL first, then a probe of localhost listeners.
 * Fallback source: session logs on disk
 *   ~/.dsh/sessions/<encoded-workspace>/<sessionId>/session.v4.jsonl.zstd
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { attentionOf } from '../lib/attention.mjs'
import { readDshTranscript } from '../lib/dsh-transcript.mjs'

const run = promisify(execFile)
const ROOT = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const SESSIONS = path.join(ROOT, 'sessions')
const ENV_BASE = (process.env.DSH_HUB_URL ?? '').trim().replace(/\/+$/u, '')
const SELF_PORT = Number(process.env.LOCAL_HUB_PORT ?? 7801)
const BASE_CACHE_MS = 60_000
const RECENT_MS = 5 * 60 * 1000

let cachedBase = ENV_BASE === '' ? null : ENV_BASE
let cachedAt = cachedBase === null ? 0 : Date.now()

/** Probe one base URL for the workbench snapshot endpoint. */
async function probeBase(base) {
  try {
    const response = await fetch(`${base}/api/workbench/snapshot`, {
      signal: AbortSignal.timeout(700),
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return false
    const data = await response.json()
    return Array.isArray(data?.roots)
  } catch {
    return false
  }
}

/** Every localhost TCP port currently listening. */
async function listeningPorts() {
  const ports = new Set()
  try {
    const { stdout } = await run('netstat', ['-ano'], { timeout: 4000, windowsHide: true })
    for (const match of stdout.matchAll(/(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)\s+\S+\s+LISTENING/giu)) {
      ports.add(Number(match[1]))
    }
  } catch {
    try {
      const { stdout } = await run('ss', ['-ltn'], { timeout: 4000 })
      for (const match of stdout.matchAll(/:(\d+)\s/gu)) ports.add(Number(match[1]))
    } catch {
      /* no port list available; discovery degrades to the cache only */
    }
  }
  ports.delete(SELF_PORT)
  return [...ports].sort((left, right) => left - right)
}

/** Resolve the DSH workbench base URL, rediscovering after a port change. */
async function resolveBase() {
  if (cachedBase !== null && Date.now() - cachedAt < BASE_CACHE_MS) {
    if (await probeBase(cachedBase)) return cachedBase
  }
  if (ENV_BASE !== '' && await probeBase(ENV_BASE)) {
    cachedBase = ENV_BASE
    cachedAt = Date.now()
    return cachedBase
  }
  const ports = await listeningPorts()
  for (let index = 0; index < ports.length; index += 8) {
    const batch = ports.slice(index, index + 8)
    const results = await Promise.all(batch.map(async (port) => ({ port, ok: await probeBase(`http://127.0.0.1:${port}`) })))
    const hit = results.find((result) => result.ok)
    if (hit !== undefined) {
      cachedBase = `http://127.0.0.1:${hit.port}`
      cachedAt = Date.now()
      return cachedBase
    }
  }
  cachedBase = null
  return null
}

/** GET one workbench endpoint, throwing when DSH is not reachable. */
async function apiGet(route) {
  const base = await resolveBase()
  if (base === null) throw new Error('DSH 工作台接口不可达')
  const response = await fetch(`${base}${route}`, {
    signal: AbortSignal.timeout(2500),
    headers: { accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json()
}

/** Decode one DSH workspace directory name back into a path. */
function decodeWorkspace(name) {
  let text = name
  if (text.startsWith('--')) text = text.slice(2)
  if (text.endsWith('--')) text = text.slice(0, -2)
  text = text.replace(/~([0-9A-Fa-f]{2,6})~/gu, (_match, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
  return text.replace(/-/gu, '\\')
}

/** Trim one string for the wire. */
function clip(value, limit = 160) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/** Map every on-disk root conversation to its log facts plus a readable title. */
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const MAX_HISTORY = 60
const metaCache = new Map()

/** First text block of one user message event. */
function extractUserText(data) {
  const content = data?.content
  if (typeof content === 'string') return clip(content, 120)
  if (!Array.isArray(content)) return ''
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') return clip(block.text, 120)
  }
  return ''
}

/**
 * Read the first zstd frames of one session log.
 * DSH appends one frame per event batch, so the header and the opening
 * messages live in the first few frames; stop as soon as a title is known.
 */
async function readSessionMeta(file, stat) {
  const cached = metaCache.get(file)
  if (cached !== undefined && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.value
  const value = { title: null, cwd: null, createdAt: null }
  try {
    const handle = await fsp.open(file, 'r')
    try {
      const length = Math.min(stat.size, 192 * 1024)
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, 0)
      const offsets = []
      let index = buffer.indexOf(ZSTD_MAGIC)
      while (index !== -1 && offsets.length < 60) {
        offsets.push(index)
        index = buffer.indexOf(ZSTD_MAGIC, index + 4)
      }
      for (let frame = 0; frame < offsets.length; frame += 1) {
        const start = offsets[frame]
        const end = frame + 1 < offsets.length ? offsets[frame + 1] : buffer.length
        let text = ''
        try {
          text = zlib.zstdDecompressSync(buffer.subarray(start, end)).toString('utf8')
        } catch {
          continue
        }
        for (const line of text.split('\n')) {
          if (line === '') continue
          let event
          try {
            event = JSON.parse(line)
          } catch {
            continue
          }
          if (event.type === 'session') {
            value.cwd = value.cwd ?? (typeof event.cwd === 'string' ? event.cwd : null)
            value.createdAt = value.createdAt ?? (typeof event.createdAt === 'number' ? event.createdAt : null)
          } else if ((event.type === 'title' || event.type === 'session/title') && typeof event.data?.title === 'string' && value.title === null) {
            value.title = clip(event.data.title, 120)
          } else if (value.title === null && event.type === 'user/message') {
            const text = extractUserText(event.data)
            if (text !== '') value.title = text
          }
        }
        if (value.title !== null) break
      }
    } finally {
      await handle.close()
    }
  } catch {
    /* an unreadable log still shows up by id and time */
  }
  metaCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, value })
  return value
}

async function diskSessions() {
  const map = new Map()
  let workspaces
  try {
    workspaces = await fsp.readdir(SESSIONS, { withFileTypes: true })
  } catch {
    return map
  }
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue
    const workspaceDir = path.join(SESSIONS, workspace.name)
    let entries
    try {
      entries = await fsp.readdir(workspaceDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      // Root conversations are named session-*; bare uuid directories are subagent sessions.
      if (!entry.isDirectory() || !entry.name.startsWith('session-')) continue
      const file = path.join(workspaceDir, entry.name, 'session.v4.jsonl.zstd')
      let stat
      try {
        stat = await fsp.stat(file)
      } catch {
        continue
      }
      const meta = await readSessionMeta(file, stat)
      map.set(entry.name, {
        file,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        cwd: meta.cwd ?? decodeWorkspace(workspace.name),
        title: meta.title,
        createdAt: meta.createdAt,
      })
    }
  }
  return map
}

/** One historical conversation that is not open in the running app. */
function diskRow(id, file, now) {
  return {
    platform: 'dsh',
    id,
    title: clip(file.title ?? `DSH 会话 ${id.slice(8, 16)}`, 120),
    cwd: file.cwd ?? null,
    model: null,
    branch: null,
    createdAt: file.createdAt ?? null,
    updatedAt: file.mtimeMs,
    status: now - file.mtimeMs < RECENT_MS ? 'recent' : 'ended',
    runningSince: null,
    counters: { logBytes: file.size },
    usage: null,
    lastActivity: null,
    flow: [],
    note: '来自磁盘的会话记录（当前没有在 DSH 里打开）',
  }
}

/** What deserves attention on a DSH task board. */
function dshAttention(agents, tasks, running) {
  const open = tasks.filter((task) => task.status !== 'completed')
  if (open.length === 0) return null
  const blocked = open.filter((task) => task.status === 'pending' && task.ready !== true)
  const doing = open.filter((task) => task.status === 'in_progress')
  const idleDoing = doing.filter((task) => !agents.some((agent) => agent.id === task.ownerId && agent.running === true))
  const claimable = open.filter((task) => task.status === 'pending' && task.ready === true && task.ownerId === null)
  const reasons = []
  let level = null
  if (blocked.length > 0) {
    level = 'blocked'
    reasons.push(`${blocked.length} 个任务被依赖阻塞`)
  }
  if (idleDoing.length > 0) {
    level = level ?? 'stale'
    reasons.push(`${idleDoing.length} 个进行中任务的负责人没在跑`)
  }
  if (claimable.length > 0) {
    level = level ?? 'unfinished'
    reasons.push(`${claimable.length} 个任务待认领`)
  }
  if (!running) {
    level = level ?? 'unfinished'
    reasons.push(`${open.length} 个任务未完成，当前没有 agent 在跑`)
  }
  return attentionOf(level, reasons)
}

/** Build one normalized row from a workbench root. */
function fromRoot(root, disk, snapshotAt, now) {
  const agents = Array.isArray(root.agents) ? root.agents : []
  const tasks = Array.isArray(root.tasks) ? root.tasks : []
  const running = root.running === true || agents.some((agent) => agent.running === true)
  const done = tasks.filter((task) => task.status === 'completed').length
  const file = disk.get(root.id) ?? null
  const status = running
    ? 'running'
    : tasks.length > 0 && done === tasks.length
      ? 'completed'
      : file !== null && now - file.mtimeMs < RECENT_MS
        ? 'recent'
        : 'ended'
  return {
    platform: 'dsh',
    id: root.id,
    title: clip(root.title ?? (root.cwd ? path.basename(root.cwd) : root.id.slice(0, 8)), 120),
    cwd: root.cwd ?? file?.cwd ?? null,
    model: null,
    branch: null,
    createdAt: root.createdAt ?? null,
    updatedAt: file?.mtimeMs ?? root.createdAt ?? null,
    status,
    runningSince: null,
    counters: {
      turns: agents.reduce((max, agent) => Math.max(max, agent.lastTurn ?? 0), 0),
      agents: agents.length,
      tasks: tasks.length,
      tasksDone: done,
    },
    usage: null,
    lastActivity: tasks.length > 0
      ? { at: null, kind: 'task', text: clip(`${tasks[tasks.length - 1].status} · ${tasks[tasks.length - 1].subject}`) }
      : null,
    flow: [
      ...agents.slice(0, 3).map((agent) => ({
        kind: 'agent',
        label: agent.running ? '运行中' : agent.ended ? '已收工' : '空闲',
        detail: `${agent.name ?? (agent.depth === 0 ? 'lead' : String(agent.id).slice(0, 8))} · ${agent.lastTurn ?? 0} 轮`,
        status: agent.running ? 'running' : 'idle',
        at: null,
      })),
      ...tasks.slice(0, 3).map((task) => ({
        kind: 'task',
        label: task.status,
        detail: task.subject ?? '',
        status: task.status === 'completed' ? 'completed' : task.status === 'in_progress' ? 'running' : 'idle',
        at: null,
      })),
    ],
    liveAgents: agents.filter((agent) => agent.running === true).length,
    attention: dshAttention(agents, tasks, running),
  }
}

export const dshAdapter = {
  id: 'dsh',
  label: 'DSH',
  watchPaths: [SESSIONS],

  /** Is the DSH workbench API up, and are session logs present. */
  async probe() {
    let api = false
    let base = null
    try {
      const snapshot = await apiGet('/api/workbench/snapshot')
      api = Array.isArray(snapshot?.roots)
      if (api) base = cachedBase
    } catch {
      api = false
    }
    let logs = true
    try {
      await fsp.access(SESSIONS)
    } catch {
      logs = false
    }
    return {
      available: api || logs,
      root: ROOT,
      detail: { api, apiUrl: api && base !== null ? `${base}/api/workbench/snapshot` : null, sessionsDir: logs ? SESSIONS : null },
    }
  },

  /** Live DSH sessions from the workbench API, or logs when it is unreachable. */
  async listSessions() {
    const now = Date.now()
    const disk = await diskSessions()
    // Live conversations first, then the rest of the history from disk.
    const rows = []
    const seen = new Set()
    try {
      const snapshot = await apiGet('/api/workbench/snapshot')
      const at = typeof snapshot?.at === 'number' ? snapshot.at : now
      for (const root of snapshot.roots ?? []) {
        rows.push(fromRoot(root, disk, at, now))
        seen.add(root.id)
      }
    } catch {
      /* the live API is optional; history still shows up below */
    }
    const history = [...disk.entries()]
      .filter(([id]) => !seen.has(id))
      .sort((left, right) => right[1].mtimeMs - left[1].mtimeMs)
      .slice(0, MAX_HISTORY)
      .map(([id, file]) => diskRow(id, file, now))
    const combined = [...rows, ...history]
    for (const row of combined) {
      const log = disk.get(row.id)
      if (!log) continue
      const transcript = await readDshTranscript(log.file).catch(() => null)
      if (transcript) { row.summary = transcript.summary; row.transcriptHash = transcript.contentHash }
    }
    return combined
  },

  /** One DSH session: team tasks, agents, and the latest assistant text. */
  async readSession(id) {
    let snapshot
    try {
      snapshot = await apiGet('/api/workbench/snapshot')
    } catch {
      snapshot = null
    }
    const now = Date.now()
    const disk = await diskSessions()
    const log = disk.get(id)
    const transcript = log ? await readDshTranscript(log.file).catch(() => null) : null
    const root = (snapshot?.roots ?? []).find((candidate) => candidate.id === id)
    if (root === undefined) {
      const file = disk.get(id)
      if (file === undefined) return null
      return {
        session: {
          platform: 'dsh',
          id,
          title: clip(file.title ?? (path.basename(file.cwd ?? '') || id.slice(0, 8)), 120),
          cwd: file.cwd ?? null,
          status: now - file.mtimeMs < RECENT_MS ? 'recent' : 'ended',
          updatedAt: file.mtimeMs,
        },
        events: transcript?.events ?? [],
        truncated: transcript?.truncated ?? false,
        transcriptPath: file.file,
        note: (snapshot ? 'DSH 接口在线；这条会话未载入当前进程。' : 'DSH 实时接口暂不可达，当前运行状态未知。') + (transcript?.events.length ? '下面展示已保存的对话。' : '暂未解析出对话正文。'),
      }
    }
    const events = transcript ? [...transcript.events] : []
    for (const agent of root.agents ?? []) {
      events.push({
        at: null,
        kind: 'agent',
        noise: true,
        text: `${agent.name ?? (agent.depth === 0 ? 'lead' : agent.id.slice(0, 8))} · ${agent.running ? '运行中' : agent.ended ? '已收工' : '空闲'} · ${agent.lastTurn ?? 0} 轮`,
      })
    }
    for (const task of root.tasks ?? []) {
      events.push({
        at: null,
        kind: 'task',
        noise: true,
        text: `${task.status} · ${task.subject}${task.ownerName ? ` · ${task.ownerName}` : ''}`,
      })
    }
    try {
      const detail = await apiGet(`/api/workbench/detail?id=${encodeURIComponent(id)}`)
      if (!transcript?.events.length && typeof detail?.text === 'string' && detail.text !== '') {
        events.push({ at: null, kind: 'message', role: 'assistant', text: detail.text.slice(0, 32000) })
      }
    } catch {
      /* the latest text is optional */
    }
    return {
      session: fromRoot(root, disk, typeof snapshot?.at === 'number' ? snapshot.at : now, now),
      raw: root,
      events,
      truncated: transcript?.truncated ?? false,
      transcriptPath: log?.file ?? null,
      note: '状态来自 DSH 工作台接口；对话正文来自本机已保存的日志。',
    }
  },
}
