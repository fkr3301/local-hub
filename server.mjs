/**
 * local-hub — read-only aggregator for AI coding platforms.
 *
 * Serves a small JSON API and one page on 127.0.0.1. Every adapter only reads
 * files (or opens SQLite read-only); nothing here writes to another platform.
 */
import http from 'node:http'
import { readFile, stat as statFile, readdir, mkdir, writeFile, unlink } from 'node:fs/promises'
import { watch } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { codexAdapter } from './adapters/codex.mjs'
import { qoderAdapter } from './adapters/qoder.mjs'
import { workbuddyAdapter } from './adapters/workbuddy.mjs'
import { dshAdapter } from './adapters/dsh.mjs'
import { customAdapter, readSources, writeSources, ID_PATTERN, SOURCES_FILE } from './adapters/custom.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.LOCAL_HUB_PORT ?? 7801)
const HOST = '127.0.0.1'
const STARTED_AT = Date.now()

/** Registered adapters. Add one import and one entry to cover another platform. */
const adapters = [dshAdapter, codexAdapter, qoderAdapter, workbuddyAdapter, customAdapter]

/** Platform ids the user may not take over. */
const RESERVED_IDS = new Set(['dsh', 'codex', 'qoder', 'workbuddy', 'custom'])

/** Well-known conversation stores this hub can suggest. */
const DETECT_CANDIDATES = [
  { label: 'Claude Code', path: path.join(os.homedir(), '.claude', 'projects'), type: 'jsonl' },
  { label: 'Cursor', path: path.join(os.homedir(), '.cursor'), type: 'jsonl' },
  { label: 'Continue', path: path.join(os.homedir(), '.continue'), type: 'jsonl' },
  { label: 'Gemini CLI', path: path.join(os.homedir(), '.gemini'), type: 'jsonl' },
  { label: 'Aider', path: path.join(os.homedir(), '.aider.chat.history.md'), type: 'jsonl' },
]

/* ------------------------------------------------------------------ live push */

/** Open `/api/stream` responses. */
const streamClients = new Set()
let pendingBuild = null
let building = false
let dirty = false
let lastSignature = ''

/** Send one snapshot to every connected page. */
function broadcast(payload) {
  const frame = `event: sessions\ndata: ${JSON.stringify(payload)}\n\n`
  for (const client of streamClients) {
    try {
      client.write(frame)
    } catch {
      streamClients.delete(client)
    }
  }
}

/** Rebuild the snapshot and push it when the content actually changed. */
async function refreshAndPush() {
  if (building) {
    dirty = true
    return
  }
  building = true
  try {
    const payload = await listAll()
    const { at: _at, ...rest } = payload
    const signature = JSON.stringify(rest)
    if (signature !== lastSignature) {
      lastSignature = signature
      broadcast(payload)
    }
  } catch {
    /* a failed build keeps the previous snapshot on screen */
  } finally {
    building = false
    if (dirty) {
      dirty = false
      setTimeout(() => { void refreshAndPush() }, 200).unref?.()
    }
  }
}

/** Debounced rebuild after a filesystem change. */
function schedule() {
  if (pendingBuild !== null) return
  pendingBuild = setTimeout(() => {
    pendingBuild = null
    void refreshAndPush()
  }, 500)
  pendingBuild.unref?.()
}

/** Watch every adapter's data roots read-only. */
function startWatchers() {
  for (const adapter of adapters) {
    for (const target of adapter.watchPaths ?? []) {
      try {
        watch(target, { recursive: true, persistent: false }, () => schedule())
      } catch (error) {
        console.log(`local-hub: watch skipped ${target} (${error instanceof Error ? error.message : String(error)})`)
      }
    }
  }
}

/** Read one local file as text. */
async function readAsset(name) {
  return await readFile(path.join(here, 'public', name), 'utf8')
}

/** Send one JSON response. */
function sendJson(response, status, value) {
  const text = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  response.end(text)
}

/** Send one HTML response. */
function sendHtml(response, status, html) {
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(html),
  })
  response.end(html)
}

/** Collect every adapter's availability and session list. */
async function listAll(options = {}) {
  const onlyPlatform = options.onlyPlatform ?? ''
  const skipCustom = options.skipCustom === true
  const rows = []
  const platforms = []
  for (const adapter of adapters) {
    if (skipCustom && adapter === customAdapter) continue
    const started = Date.now()

    // A multi-platform adapter (custom sources) describes each source itself.
    if (typeof adapter.describe === 'function') {
      const described = await adapter.describe()
      const wanted = onlyPlatform === '' ? described : described.filter((item) => item.id === onlyPlatform)
      if (wanted.length === 0) continue
      try {
        const sessions = await adapter.listSessions()
        for (const session of sessions) rows.push(session)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        for (const item of described) item.error = message
      }
      for (const item of described) platforms.push({ ...item, ms: Date.now() - started })
      continue
    }

    if (onlyPlatform !== '' && adapter.id !== onlyPlatform) continue
    const probe = await adapter.probe()
    platforms.push({ id: adapter.id, label: adapter.label, ...probe })
    if (!probe.available) continue
    try {
      const sessions = await adapter.listSessions()
      for (const session of sessions) rows.push(session)
    } catch (error) {
      platforms[platforms.length - 1].error = error instanceof Error ? error.message : String(error)
    }
    platforms[platforms.length - 1].ms = Date.now() - started
  }
  const rank = (session) => session?.attention?.rank ?? 0
  rows.sort((left, right) => rank(right) - rank(left) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
  const counts = {}
  for (const row of rows) counts[row.platform] = (counts[row.platform] ?? 0) + 1
  for (const platform of platforms) platform.sessions = counts[platform.id] ?? 0
  const attention = rows
    .filter((row) => row.attention !== null && row.attention !== undefined)
    .map((row) => ({
      platform: row.platform,
      id: row.id,
      title: row.title,
      level: row.attention.level,
      reasons: row.attention.reasons,
      updatedAt: row.updatedAt ?? null,
      status: row.status,
    }))
  return { at: Date.now(), platforms, counts, attentionCount: attention.length, attention, sessions: rows }
}

/** Read one JSON request body with a hard size cap. */
async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 64 * 1024) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  const parsed = JSON.parse(text)
  return parsed !== null && typeof parsed === 'object' ? parsed : {}
}

/** Validate one new custom source declaration. */
function validateSource(body, existing) {
  const id = String(body?.id ?? '').trim().toLowerCase()
  if (!ID_PATTERN.test(id)) throw new Error('id 只能用小写字母、数字、连字符，长度 1–32')
  if (RESERVED_IDS.has(id) || existing.some((source) => source.id === id)) {
    throw new Error(`id "${id}" 已被占用（内置平台或已存在的来源）`)
  }
  const label = String(body?.label ?? '').trim() || id
  const type = String(body?.type ?? 'jsonl').trim()
  if (!['jsonl', 'json', 'hub'].includes(type)) throw new Error('类型只能是 jsonl / json / hub')
  const target = String(type === 'hub' ? body?.url ?? '' : body?.path ?? '').trim()
  if (target === '') throw new Error(type === 'hub' ? '请填写 hub 地址' : '请填写文件路径或通配符')
  if (type === 'hub' && !/^https?:\/\//u.test(target)) throw new Error('hub 地址必须以 http:// 或 https:// 开头')
  return { id, label, type, ...(type === 'hub' ? { url: target } : { path: target }) }
}

/** Where the plugin's own configuration lives. */
const CONFIG_FILE = path.join(here, 'config.json')
const BACKUP_DIR = path.join(here, 'backups')
const BACKUP_KEEP = 20

/** Read the hub's own settings (never platform data). */
async function readConfig() {
  try {
    const parsed = JSON.parse(await readFile(CONFIG_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Persist the hub's own settings. */
async function writeConfig(config) {
  await writeFile(CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
}

/** Copy `sources.json` into a timestamped local snapshot, then mirror it to the
 *  configured backup folder (for example a OneDrive directory). */
async function backupSources(reason) {
  const sources = await readSources()
  const now = new Date()
  const stamp = now.toISOString().replace(/[:.]/gu, '-')
  await mkdir(BACKUP_DIR, { recursive: true })
  const payload = JSON.stringify({ savedAt: now.toISOString(), reason, sources }, null, 2)
  const file = path.join(BACKUP_DIR, `sources-${stamp}.json`)
  await writeFile(file, `${payload}\n`, 'utf8')

  const existing = (await readdir(BACKUP_DIR)).filter((name) => name.startsWith('sources-')).sort()
  for (const old of existing.slice(0, Math.max(0, existing.length - BACKUP_KEEP))) {
    await unlink(path.join(BACKUP_DIR, old)).catch(() => {})
  }

  const config = await readConfig()
  let mirrored = null
  if (typeof config.backupDir === 'string' && config.backupDir.trim() !== '') {
    try {
      await mkdir(config.backupDir.trim(), { recursive: true })
      mirrored = path.join(config.backupDir.trim(), 'local-hub-sources.json')
      await writeFile(mirrored, `${payload}\n`, 'utf8')
    } catch (error) {
      mirrored = `镜像失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
  return { file, mirrored, sources: sources.length, at: now.toISOString() }
}

/** Start the HTTP server. */
const server = http.createServer((request, response) => {
  handle(request, response).catch((error) => {
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) })
  })
})

// A second launch while the hub already runs is harmless: report and exit.
server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    console.log(`local-hub already running on http://${HOST}:${PORT}`)
    process.exit(0)
  }
  throw error
})

async function handle(request, response) {
  const url = new URL(request.url ?? '/', `http://${HOST}:${PORT}`)
  const route = url.pathname
  const method = (request.method ?? 'GET').toUpperCase()

  if (route === '/' || route === '/index.html') {
    sendHtml(response, 200, await readAsset('index.html'))
    return
  }
  if (route === '/api/health') {
    sendJson(response, 200, { ok: true, uptimeMs: Date.now() - STARTED_AT, port: PORT })
    return
  }
  if (route === '/api/platforms') {
    const platforms = []
    for (const adapter of adapters) {
      if (typeof adapter.describe === 'function') {
        platforms.push(...(await adapter.describe()))
        continue
      }
      platforms.push({ id: adapter.id, label: adapter.label, ...(await adapter.probe()) })
    }
    sendJson(response, 200, { platforms })
    return
  }
  if (route === '/api/attention') {
    const all = await listAll()
    sendJson(response, 200, { at: all.at, count: all.attentionCount, items: all.attention })
    return
  }
  if (route === '/api/stream') {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    response.write(': connected\n\n')
    streamClients.add(response)
    const ping = setInterval(() => {
      try {
        response.write(': ping\n\n')
      } catch {
        /* the page is gone; close() cleans up */
      }
    }, 20000)
    ping.unref?.()
    const close = () => {
      clearInterval(ping)
      streamClients.delete(response)
    }
    request.on('close', close)
    response.on('close', close)
    listAll()
      .then((payload) => {
        try {
          response.write(`event: sessions\ndata: ${JSON.stringify(payload)}\n\n`)
        } catch {
          /* closed before the first frame */
        }
      })
      .catch(() => {})
    return
  }
  if (route === '/api/sources') {
    if (method === 'GET') {
      sendJson(response, 200, { file: SOURCES_FILE, sources: await readSources() })
      return
    }
    if (method === 'POST') {
      const body = await readJsonBody(request)
      const sources = await readSources()
      const source = validateSource(body, sources)
      sources.push(source)
      await writeSources(sources)
      const backup = await backupSources(`add:${source.id}`)
      schedule()
      sendJson(response, 200, { file: SOURCES_FILE, sources, backup })
      return
    }
    if (method === 'DELETE') {
      const id = url.searchParams.get('id') ?? ''
      const sources = (await readSources()).filter((entry) => entry.id !== id)
      await writeSources(sources)
      const backup = await backupSources(`remove:${id}`)
      schedule()
      sendJson(response, 200, { file: SOURCES_FILE, sources, backup })
      return
    }
    sendJson(response, 405, { error: `方法不支持：${method}` })
    return
  }
  if (route === '/api/config') {
    if (method === 'GET') {
      sendJson(response, 200, { file: CONFIG_FILE, config: await readConfig() })
      return
    }
    if (method === 'POST') {
      const body = await readJsonBody(request)
      const current = await readConfig()
      const next = { ...current }
      if ('backupDir' in body) next.backupDir = String(body.backupDir ?? '').trim()
      await writeConfig(next)
      sendJson(response, 200, { file: CONFIG_FILE, config: next })
      return
    }
    sendJson(response, 405, { error: `方法不支持：${method}` })
    return
  }
  if (route === '/api/backup') {
    if (method === 'POST') {
      sendJson(response, 200, await backupSources('manual'))
      return
    }
    if (method === 'GET') {
      const config = await readConfig()
      let items = []
      try {
        items = (await readdir(BACKUP_DIR)).filter((name) => name.startsWith('sources-')).sort().reverse()
      } catch {
        items = []
      }
      const rows = []
      for (const name of items.slice(0, 10)) {
        try {
          const info = await statFile(path.join(BACKUP_DIR, name))
          rows.push({ name, bytes: info.size, at: info.mtime.toISOString() })
        } catch {
          /* skip vanished snapshots */
        }
      }
      sendJson(response, 200, {
        dir: BACKUP_DIR,
        keep: BACKUP_KEEP,
        items: rows,
        mirrored: typeof config.backupDir === 'string' && config.backupDir.trim() !== ''
          ? path.join(config.backupDir.trim(), 'local-hub-sources.json')
          : null,
      })
      return
    }
    sendJson(response, 405, { error: `方法不支持：${method}` })
    return
  }
  if (route === '/api/detect') {
    const candidates = []
    for (const candidate of DETECT_CANDIDATES) {
      let exists = false
      let files = 0
      try {
        const info = await statFile(candidate.path)
        exists = true
        if (info.isDirectory()) {
          const names = await readdir(candidate.path)
          files = names.filter((name) => /\.(jsonl|json)$/iu.test(name)).length
        } else {
          files = 1
        }
      } catch {
        exists = false
      }
      candidates.push({ ...candidate, exists, files })
    }
    sendJson(response, 200, { candidates, builtin: ['dsh', 'codex', 'qoder', 'workbuddy'] })
    return
  }
  if (route === '/api/sessions') {
    sendJson(response, 200, await listAll({
      onlyPlatform: url.searchParams.get('platform') ?? '',
      skipCustom: url.searchParams.get('nocustom') === '1',
    }))
    return
  }
  if (route === '/api/session') {
    const platform = url.searchParams.get('platform') ?? ''
    const id = url.searchParams.get('id') ?? ''
    let adapter = adapters.find((candidate) => candidate.id === platform)
    if (adapter === undefined && typeof customAdapter.describe === 'function') {
      const described = await customAdapter.describe()
      if (described.some((item) => item.id === platform)) adapter = customAdapter
    }
    if (adapter === undefined) {
      sendJson(response, 404, { error: `unknown platform ${platform}` })
      return
    }
    const detail = await adapter.readSession(id)
    if (detail === null) {
      sendJson(response, 404, { error: `session ${id} not found` })
      return
    }
    sendJson(response, 200, detail)
    return
  }
  sendJson(response, 404, { error: `unknown route ${route}` })
}

server.listen(PORT, HOST, () => {
  console.log(`local-hub listening on http://${HOST}:${PORT}`)
  startWatchers()
  // A slow tick keeps DSH liveness fresh even when nothing on disk changes.
  setInterval(() => { void refreshAndPush() }, 4000).unref?.()
})
