/**
 * Custom sources adapter — user-declared trunks.
 *
 * Reads `sources.json` (or LOCAL_HUB_SOURCES) and turns each entry into one
 * platform trunk. Supports:
 *   { id, label, type: 'jsonl', path }   one or more JSONL transcripts (a file = a session)
 *   { id, label, type: 'json',  path }   one JSON file or array of events
 *   { id, label, type: 'hub',   url }    another local-hub instance (merged read-only)
 *
 * Everything stays read-only: local files are only read, remote hubs are only GET.
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { attentionOf } from '../lib/attention.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SOURCES_FILE = process.env.LOCAL_HUB_SOURCES ?? path.join(ROOT, 'sources.json')
const MAX_EVENTS = 120
const MAX_TEXT = 240
const RECENT_MS = 5 * 60 * 1000
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/u

/** Trim one string for the wire. */
function clip(value, limit = MAX_TEXT) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/** Read `sources.json`, tolerating a missing or broken file. */
export async function readSources() {
  try {
    const raw = await fsp.readFile(SOURCES_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    const list = Array.isArray(parsed?.sources) ? parsed.sources : []
    return list.filter((entry) => entry !== null && typeof entry === 'object' && ID_PATTERN.test(String(entry.id ?? '')))
  } catch {
    return []
  }
}

/** Persist the source list atomically. */
export async function writeSources(sources) {
  const payload = { version: 1, sources }
  const temp = `${SOURCES_FILE}.tmp`
  await fsp.writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  await fsp.rename(temp, SOURCES_FILE)
  return SOURCES_FILE
}

/** Convert a wildcard mask into a RegExp. */
function maskToRegExp(mask) {
  const escaped = mask.replace(/[.+^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*').replace(/\?/gu, '.')
  return new RegExp(`^${escaped}$`, 'iu')
}

/** Expand a path or wildcard pattern into concrete files (directories walk two levels). */
async function expand(target) {
  if (typeof target !== 'string' || target.trim() === '') return []
  if (/[*?]/u.test(target)) {
    const dir = path.dirname(target)
    const pattern = maskToRegExp(path.basename(target))
    let names = []
    try {
      names = await fsp.readdir(dir)
    } catch {
      return []
    }
    return names.filter((name) => pattern.test(name)).map((name) => path.join(dir, name))
  }
  let stat
  try {
    stat = await fsp.stat(target)
  } catch {
    return []
  }
  if (!stat.isDirectory()) return [target]
  const out = []
  const walk = async (dir, depth) => {
    if (depth > 2) return
    let entries = []
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full, depth + 1)
      else if (/\.(jsonl|json)$/iu.test(entry.name)) out.push(full)
    }
  }
  await walk(target, 0)
  return out
}

/** Concatenate text from a content value that may be a string or block array. */
function contentText(value) {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  const parts = []
  for (const block of value) {
    if (typeof block === 'string') parts.push(block)
    else if (block !== null && typeof block === 'object' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join(' ')
}

/** Normalise one arbitrary record into { at, role, text }. */
function normalizeEvent(record) {
  if (record === null || typeof record !== 'object') return { raw: record, at: null, role: 'event', text: clip(record) }
  const rawTime = record.time ?? record.timestamp ?? record.ts ?? record.at ?? record.created_at ?? record.createdAt
  const at = typeof rawTime === 'number'
    ? (rawTime < 1e12 ? rawTime * 1000 : rawTime)
    : typeof rawTime === 'string'
      ? Date.parse(rawTime)
      : null
  const role = String(record.role ?? record.type ?? record.event ?? record.kind ?? 'event')
  const text =
    contentText(record.text ?? record.content ?? record.message ?? record.delta ?? record.output) ||
    (typeof record.message === 'string' ? record.message : '') ||
    clip(JSON.stringify(record), 180)
  return { raw: record, at: Number.isFinite(at) ? at : null, role, text }
}

/** Parse one JSONL transcript. */
async function readJsonl(file) {
  const stat = await fsp.stat(file)
  const text = (await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/u, '')
  const events = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      events.push(normalizeEvent(JSON.parse(line)))
    } catch {
      /* skip malformed lines instead of dropping the file */
    }
  }
  return { events, mtimeMs: stat.mtimeMs }
}

/** Parse one JSON transcript (array, {messages}, {events}, or one object). */
async function readJsonFile(file) {
  const stat = await fsp.stat(file)
  const text = (await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/u, '')
  const parsed = JSON.parse(text)
  const rows = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.messages)
      ? parsed.messages
      : Array.isArray(parsed?.events)
        ? parsed.events
        : Array.isArray(parsed?.conversation)
          ? parsed.conversation
          : [parsed]
  return { events: rows.map(normalizeEvent), mtimeMs: stat.mtimeMs }
}

/** Attention for a free-form transcript. */
function customAttention(events, mtimeMs, now) {
  const last = events[events.length - 1]
  const failedHit = events.some((event) => /\b(error|failed|exception|timeout)\b/iu.test(event.text ?? ''))
  const reasons = []
  let level = null
  if (failedHit) {
    level = 'failed'
    reasons.push('转录里出现错误/失败关键字')
  }
  const lastIsUser = last !== undefined && /user|human|prompt/iu.test(last.role ?? '')
  if (lastIsUser && now - mtimeMs > 30 * 60 * 1000) {
    level = level ?? 'unfinished'
    reasons.push('最后一条是你的提问，30 分钟没有回复')
  }
  if (events.length > 0 && now - mtimeMs > 24 * 60 * 60 * 1000) {
    level = level ?? 'stale'
    reasons.push('超过 1 天没有新内容')
  }
  return attentionOf(level, reasons)
}

/** Build chips for the newest interesting events. */
function flowOf(events) {
  return events.slice(-5).map((event) => ({
    kind: ['user','assistant'].includes(event.role) ? 'message' : event.role,
    label: clip(event.role, 18),
    detail: event.text,
    status: /error|failed/iu.test(event.text ?? '') ? 'failed' : 'idle',
    at: event.at,
  }))
}

/** One custom transcript file becomes one session row. */
function toSession(source, file, parsed, now) {
  const base = path.basename(file)
  const firstUser = parsed.events.find((event) => /user|human|prompt/iu.test(event.role ?? ''))
  const title = clip(firstUser?.text ?? base, 120)
  const isRecent = now - parsed.mtimeMs < RECENT_MS
  return {
    platform: source.id,
    id: `${source.id}:${base}`,
    title,
    cwd: path.dirname(file),
    model: null,
    branch: null,
    createdAt: parsed.events.find((event) => event.at !== null)?.at ?? null,
    updatedAt: parsed.mtimeMs,
    status: isRecent ? 'recent' : 'ended',
    runningSince: null,
    counters: {
      turns: parsed.events.filter((event) => /user|human|prompt/iu.test(event.role ?? '')).length,
      messages: parsed.events.length,
      events: parsed.events.length,
    },
    usage: null,
    lastActivity: parsed.events.at(-1) ?? null,
    flow: flowOf(parsed.events),
    attention: customAttention(parsed.events, parsed.mtimeMs, now),
    transcript: file,
    transcriptHash: createHash('sha256').update(JSON.stringify(parsed.events)).digest('hex'),
  }
}

/** Remote hub rows, namespaced under the source id. */
function fromHub(source, remote) {
  const id = `${source.id}:${remote.platform}:${remote.id}`
  return {
    ...remote,
    platform: source.id,
    id,
    title: clip(remote.title ?? remote.id, 120),
    flow: Array.isArray(remote.flow) ? remote.flow : [],
    attention: remote.attention ?? null,
    remote: { platform: remote.platform, id: remote.id },
  }
}

/** Fetch one remote hub's session list. */
async function fetchHub(source) {
  const url = `${String(source.url).replace(/\/+$/u, '')}/api/sessions?nocustom=1`
  const response = await fetch(url, { signal: AbortSignal.timeout(3000), headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const data = await response.json()
  return Array.isArray(data?.sessions) ? data.sessions : []
}

export const customAdapter = {
  id: 'custom',
  label: '自定义来源',
  watchPaths: [SOURCES_FILE],

  /** One platform descriptor per declared source. */
  async describe() {
    const sources = await readSources()
    return await Promise.all(sources.map(async (source) => ({
      id: source.id,
      label: typeof source.label === 'string' && source.label !== '' ? source.label : source.id,
      available: true,
      detail: { type: source.type, target: source.url ?? source.path, custom: true },
      sessions: 0,
    })))
  },

  /** Sessions from every local file source plus every remote hub. */
  async listSessions() {
    const now = Date.now()
    const sources = await readSources()
    const rows = []
    for (const source of sources) {
      if (source.type === 'hub') {
        try {
          for (const remote of await fetchHub(source)) rows.push(fromHub(source, remote))
        } catch {
          /* a dead remote hub must not hide the local sources */
        }
        continue
      }
      const files = await expand(source.path)
      for (const file of files) {
        try {
          const parsed = file.toLowerCase().endsWith('.json') ? await readJsonFile(file) : await readJsonl(file)
          if (parsed.events.length === 0) continue
          rows.push(toSession(source, file, parsed, now))
        } catch {
          /* one unreadable file must not hide the others */
        }
      }
    }
    return rows
  },

  /** One custom session: local transcript events, or a proxied remote hub read. */
  async readSession(id) {
    const [sourceId, ...rest] = String(id).split(':')
    const sources = await readSources()
    const source = sources.find((candidate) => candidate.id === sourceId)
    if (source === undefined) return null
    if (source.type === 'hub') {
      const remoteId = rest.slice(1).join(':')
      const remotePlatform = rest[0]
      const url = `${String(source.url).replace(/\/+$/u, '')}/api/session?platform=${encodeURIComponent(remotePlatform)}&id=${encodeURIComponent(remoteId)}`
      const response = await fetch(url, { signal: AbortSignal.timeout(3000), headers: { accept: 'application/json' } })
      if (!response.ok) return null
      const data = await response.json()
      return { ...data, note: `来自远程集线器 ${source.url}` }
    }
    const base = rest.join(':')
    const files = await expand(source.path)
    const file = files.find((candidate) => path.basename(candidate) === base)
    if (file === undefined) return null
    const parsed = file.toLowerCase().endsWith('.json') ? await readJsonFile(file) : await readJsonl(file)
    const now = Date.now()
    return {
      session: toSession(source, file, parsed, now),
      events: parsed.events.slice(-MAX_EVENTS).map((event, index) => ({
        id: `custom-${Math.max(0, parsed.events.length - MAX_EVENTS) + index}`,
        ordinal: Math.max(0, parsed.events.length - MAX_EVENTS) + index,
        raw: event.raw,
        role: event.role,
        at: event.at,
        kind: ['user','assistant'].includes(event.role) ? 'message' : event.role,
        text: event.text,
      })),
      truncated: parsed.events.length > MAX_EVENTS,
      transcriptPath: file,
      note: '来自你添加的本地来源（只读解析）',
    }
  },
}

export { SOURCES_FILE, ID_PATTERN }
