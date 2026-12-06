/**
 * local-hub — read-only aggregator for AI coding platforms.
 *
 * Serves a small JSON API and one page on 127.0.0.1. Every adapter only reads
 * files (or opens SQLite read-only); nothing here writes to another platform.
 */
import http from 'node:http'
import {ExternalAgents} from './lib/external-agents.mjs'
import { ActivityJournal } from './lib/activity-journal.mjs'
import { readFile, stat as statFile, readdir, mkdir, writeFile, unlink } from 'node:fs/promises'
import { watch } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import os from 'node:os'
import { codexAdapter } from './adapters/codex.mjs'
import { qoderAdapter } from './adapters/qoder.mjs'
import { workbuddyAdapter } from './adapters/workbuddy.mjs'
import { dshAdapter } from './adapters/dsh.mjs'
import { customAdapter, readSources, writeSources, ID_PATTERN, SOURCES_FILE } from './adapters/custom.mjs'
import { observationRow, observationDetail } from './lib/observation.mjs'
import { buildObservationTree } from './lib/observation-tree.mjs'
import { sendNotify, formatAttention, formatCompletion, formatDigest } from './lib/notify.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.LOCAL_HUB_PORT ?? 7801)
const HOST = (process.env.LOCAL_HUB_HOST ?? '127.0.0.1').trim() || '127.0.0.1'
const TOKEN = (process.env.LOCAL_HUB_TOKEN ?? '').trim()
const LOOPBACK = HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost'
const STARTED_AT = Date.now()

// Talking to the network without a shared secret is not offered: refuse to boot.
if (!LOOPBACK && TOKEN === '') {
  console.error(
    'local-hub: 监听非本机地址必须设置访问口令，例如：\n' +
    '  $env:LOCAL_HUB_HOST="0.0.0.0"; $env:LOCAL_HUB_TOKEN="改成你自己的口令"; node server.mjs\n' +
    '用手机第一次访问 http://<电脑IP>:7801/?token=<口令> 即可记住。',
  )
  process.exit(1)
}

/** Registered adapters. Add one import and one entry to cover another platform. */
const externalAdapter = await ExternalAgents.open(process.env.LOCAL_HUB_DATA_DIR || path.join(os.homedir(), '.local-hub'))
const adapters = [externalAdapter,dshAdapter, codexAdapter, qoderAdapter, workbuddyAdapter, customAdapter]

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
const activityJournal = await ActivityJournal.open(path.join(process.env.LOCAL_HUB_DATA_DIR || path.join(os.homedir(), '.local-hub'), 'activity.json'))
let activityError = null
async function readActivityDetail(row) {
  const adapter = row.platform.startsWith('external:') ? externalAdapter : adapters.find(a=>a.id===row.platform) || customAdapter
  const detail = await adapter.readSession(row.id)
  return detail ? observationDetail(detail,row.platform) : null
}
const watchers = []
let refreshTimer = null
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
    try {
      const events = await activityJournal.reconcile(payload.sessions,readActivityDetail)
      activityError = null
      if(events.length) for(const client of streamClients) client.write('event: activity\ndata: '+JSON.stringify({cursor:events.at(-1).id})+'\n\n')
    } catch(error) { activityError = '动态记录保存失败：'+error.message }
    const { at: _at, ...rest } = payload
    const signature = JSON.stringify(rest)
    if (signature !== lastSignature) {
      lastSignature = signature
      broadcast(payload)
      await notifyChanges(payload)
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

/* ------------------------------------------------------------------ notify */

const LEVEL_RANK = { failed: 4, blocked: 3, stale: 2, unfinished: 1 }
let previousAttention = new Map()
let previousRunning = new Set()
let notifyPrimed = false
const notifiedKeys = new Map()

/** Turn snapshot changes into phone notifications (new / escalated / finished). */
async function notifyChanges(payload) {
  const currentAttention = new Map((payload.attention ?? []).map((item) => [item.id, item]))
  const currentRunning = new Set((payload.sessions ?? []).filter((session) => session.status === 'running').map((session) => session.id))

  const events = []
  for (const [id, item] of currentAttention) {
    const previous = previousAttention.get(id)
    if (previous === undefined) events.push({ kind: 'new', item })
    else if ((LEVEL_RANK[item.level] ?? 0) > (LEVEL_RANK[previous.level] ?? 0)) events.push({ kind: 'escalate', item })
  }
  const finished = [...previousRunning]
    .filter((id) => !currentRunning.has(id))
    .map((id) => (payload.sessions ?? []).find((session) => session.id === id))
    .filter(Boolean)

  previousAttention = currentAttention
  previousRunning = currentRunning
  if (!notifyPrimed) {
    // First snapshot only establishes the baseline; nobody wants 6 pushes at boot.
    notifyPrimed = true
    return
  }

  const config = await readConfig()
  const channel = config?.notify ?? null
  if (channel === null || typeof channel !== 'object' || channel.type === 'none' || channel.type === '') return

  const now = Date.now()
  const fresh = []
  for (const event of events) {
    const key = `${event.item.id}:${event.item.level}`
    const last = notifiedKeys.get(key) ?? 0
    if (now - last < 30 * 60 * 1000) continue
    notifiedKeys.set(key, now)
    fresh.push(event)
  }

  try {
    const publicUrl = typeof config?.publicUrl === 'string' ? config.publicUrl : ''
    if (fresh.length > 0) {
      const result = await sendNotify(channel, formatAttention(fresh, publicUrl))
      console.log(`local-hub: notify attention ${JSON.stringify(result)}`)
    }
    if (channel.notifyCompletion !== false && finished.length > 0) {
      const result = await sendNotify(channel, formatCompletion(finished, publicUrl))
      console.log(`local-hub: notify completion ${JSON.stringify(result)}`)
    }
  } catch (error) {
    console.log(`local-hub: notify failed ${error instanceof Error ? error.message : String(error)}`)
  }
}

/* ------------------------------------------------------------------ digest */

const digestTimer = { handle: null }

/** Schedule the daily digest at the configured local hour. */
async function scheduleDigest() {
  if (digestTimer.handle !== null) clearTimeout(digestTimer.handle)
  digestTimer.handle = null
  const config = await readConfig()
  const digest = config?.digest ?? {}
  if (digest.enabled === false) return
  const hour = Number.isInteger(digest.hour) ? Math.min(23, Math.max(0, digest.hour)) : 9
  const now = new Date()
  const next = new Date(now)
  next.setHours(hour, 0, 0, 0)
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
  digestTimer.handle = setTimeout(async () => {
    await sendDigest()
    await scheduleDigest()
  }, next.getTime() - now.getTime())
  digestTimer.handle.unref?.()
  console.log(`local-hub: digest scheduled for ${next.toLocaleString('zh-CN')}`)
}

/** Build and send the "yesterday" summary through the configured channel. */
async function sendDigest() {
  const config = await readConfig()
  const channel = config?.notify ?? null
  if (channel === null || typeof channel !== 'object' || channel.type === 'none' || channel.type === '') {
    return { skipped: '未配置推送渠道' }
  }
  const payload = await listAll()
  const start = new Date()
  start.setDate(start.getDate() - 1)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  const rows = (payload.sessions ?? []).filter((session) => typeof session.updatedAt === 'number'
    && session.updatedAt >= start.getTime()
    && session.updatedAt < end.getTime())
  const message = formatDigest({
    date: `${start.getMonth() + 1}月${start.getDate()}日`,
    rows,
    attention: payload.attention ?? [],
  }, config?.publicUrl ?? '')
  const result = await sendNotify(channel, message)
  await writeConfig({ ...config, digest: { ...(config?.digest ?? {}), lastSentAt: new Date().toISOString() } })
  return { ...result, sessions: rows.length }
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
        const watcher = watch(target, { recursive: true, persistent: false }, () => schedule())
        watchers.push(watcher)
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

/** Send one static asset from `public/`. */
async function sendAsset(response, name, type) {
  try {
    const body = await readAsset(name)
    response.writeHead(200, {
      'content-type': type,
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
    })
    response.end(body)
  } catch {
    sendJson(response, 404, { error: `${name} not found` })
  }
}

/** Ask for the shared secret; a correct `?token=` sets a cookie. */
function sendLogin(response) {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>需要口令 · local-hub</title>
<style>
body{margin:0;height:100vh;display:grid;place-items:center;background:#0f1216;color:#e6e9ee;font:14px/1.6 "Segoe UI",system-ui,sans-serif}
form{display:flex;flex-direction:column;gap:10px;width:min(320px,86vw);padding:20px;border:1px solid #262c35;border-radius:12px;background:#171b21}
h1{margin:0;font-size:15px}p{margin:0;color:#97a1ad;font-size:12px}
input{height:36px;padding:0 10px;border:1px solid #262c35;border-radius:8px;background:#0f1216;color:#e6e9ee;font:inherit}
button{height:36px;border:0;border-radius:8px;background:#4f8cff;color:#fff;font:inherit;cursor:pointer}
</style></head><body><form method="get" action="/">
<h1>本地集线器</h1><p>请输入启动时设置的口令（LOCAL_HUB_TOKEN）。</p>
<input name="token" type="password" autofocus autocomplete="current-password" placeholder="口令" />
<button type="submit">进入</button></form></body></html>`
  response.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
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
        for (const session of sessions) if(!onlyPlatform || session.platform===onlyPlatform)rows.push(observationRow(session))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        for (const item of described) item.error = message
      }
      for (const item of described) platforms.push({ ...item, ms: Date.now() - started })
      continue
    }

    if (onlyPlatform !== '' && adapter.id !== onlyPlatform) continue
    const probe = await adapter.probe().catch(error => ({ available: false, error: String(error.message ?? error) }))
    platforms.push({ id: adapter.id, label: adapter.label, ...probe })
    if (!probe.available) continue
    try {
      const sessions = await adapter.listSessions()
      for (const session of sessions) rows.push(observationRow(session))
    } catch (error) {
      platforms[platforms.length - 1].error = error instanceof Error ? error.message : String(error)
    }
    platforms[platforms.length - 1].ms = Date.now() - started
  }
  const rank = (session) => session?.attention?.rank ?? 0
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].internal) rows.splice(i, 1)
  for (const child of rows.filter(row => row.parentId)) {
    const parent = rows.find(row => row.platform === child.platform && row.id === child.parentId)
    if (parent) parent.flow = [...(parent.flow ?? []), { kind: 'branch', label: '助手分支', detail: child.agentName ?? child.title, status: child.status, targetId: child.id, targetPlatform: child.platform }]
  }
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

  if(route==='/api/agents/ingest'){
    if(method!=='POST'){sendJson(response,405,{error:'POST required'});return}
    if(request.headers.authorization!=='Bearer '+externalAdapter.data.key){sendJson(response,401,{error:'invalid agent key'});return}
    if(request.headers.origin){sendJson(response,403,{error:'browser-origin writes are not supported'});return}
    try{const result=await externalAdapter.ingest(await readJsonBody(request));sendJson(response,200,result);void refreshAndPush()}catch(error){sendJson(response,400,{error:error.message})}
    return
  }
  // A shared secret is required whenever the listener is reachable from the network.
  if (TOKEN !== '') {
    const cookie = request.headers.cookie ?? ''
    const match = /(?:^|;\s*)hub_token=([^;]*)/u.exec(cookie)
    const provided = url.searchParams.get('token') ?? ''
    const bearer = (request.headers.authorization ?? '').replace(/^Bearer\s+/iu, '')
    const fromCookie = match === null ? '' : decodeURIComponent(match[1])
    if (provided === TOKEN || fromCookie === TOKEN || bearer === TOKEN) {
      if (provided === TOKEN) {
        response.setHeader('set-cookie', `hub_token=${encodeURIComponent(TOKEN)}; Path=/; SameSite=Lax; Max-Age=2592000`)
      }
    } else {
      if (route.startsWith('/api/')) sendJson(response, 401, { error: '登录已失效，请重新输入口令' })
      else sendLogin(response)
      return
    }
  }

  if (route === '/' || route === '/index.html') {
    await sendAsset(response, 'index.html', 'text/html; charset=utf-8')
    return
  }
  if (route === '/manifest.webmanifest') {
    await sendAsset(response, 'manifest.webmanifest', 'application/manifest+json; charset=utf-8')
    return
  }
  if (route === '/icon.svg') {
    await sendAsset(response, 'icon.svg', 'image/svg+xml')
    return
  }
  if (route === '/api/events') {
    const after=Number(url.searchParams.get('after') || 0)
    if(!Number.isSafeInteger(after) || after<0){sendJson(response,400,{error:'invalid cursor'});return}
    sendJson(response,200,{...activityJournal.page(after,url.searchParams.get('epoch')),error:activityError})
    return
  }
  if(route==='/api/agents/connection'){sendJson(response,200,{protocol:1,key:externalAdapter.data.key,path:'/api/agents/ingest'});return}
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
      if ('notify' in body) {
        const raw = body.notify ?? {}
        next.notify = {
          type: String(raw.type ?? 'none').trim(),
          url: String(raw.url ?? '').trim(),
          token: String(raw.token ?? '').trim(),
          chatId: String(raw.chatId ?? '').trim(),
          notifyCompletion: raw.notifyCompletion !== false,
        }
      }
      if ('publicUrl' in body) next.publicUrl = String(body.publicUrl ?? '').trim().replace(/\/+$/u, '')
      if ('digest' in body) {
        const raw = body.digest ?? {}
        next.digest = {
          ...(next.digest ?? {}),
          enabled: raw.enabled !== false,
          hour: Number.isInteger(raw.hour) ? Math.min(23, Math.max(0, raw.hour)) : 9,
        }
      }
      await writeConfig(next)
      await scheduleDigest()
      sendJson(response, 200, { file: CONFIG_FILE, config: next })
      return
    }
    sendJson(response, 405, { error: `方法不支持：${method}` })
    return
  }
  if (route === '/api/notify/test') {
    if (method !== 'POST') {
      sendJson(response, 405, { error: `方法不支持：${method}` })
      return
    }
    const config = await readConfig()
    const channel = config?.notify ?? null
    if (channel === null || channel.type === 'none' || channel.type === '') {
      sendJson(response, 200, { ok: false, error: '还没有配置推送渠道' })
      return
    }
    const result = await sendNotify(channel, {
      title: 'local-hub 测试推送',
      body: '如果你在手机上看到这条，说明通道可用。',
    })
    sendJson(response, 200, { channel: channel.type, ...result })
    return
  }
  if (route === '/api/digest/test') {
    if (method !== 'POST') {
      sendJson(response, 405, { error: `方法不支持：${method}` })
      return
    }
    sendJson(response, 200, await sendDigest())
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
  if (route === '/api/tree') {
    const all = await listAll({
      onlyPlatform: url.searchParams.get('platform') ?? '',
      skipCustom: url.searchParams.get('nocustom') === '1',
    })
    const tree = buildObservationTree(all.sessions)
    for (const platform of all.platforms) {
      if (tree.platforms.some(item => item.id === platform.id)) continue
      tree.platforms.push({
        id: platform.id,
        label: platform.label ?? platform.id,
        sessions: [],
        counts: { total: 0, running: 0, attention: 0 },
        attention: null,
        available: platform.available !== false,
      })
    }
    tree.counts.platforms = tree.platforms.length
    sendJson(response, 200, tree)
    return
  }
  if (route === '/api/session') {
    const platform = url.searchParams.get('platform') ?? ''
    const id = url.searchParams.get('id') ?? ''
    let adapter = platform.startsWith('external:') ? externalAdapter : adapters.find((candidate) => candidate.id === platform)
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
    sendJson(response, 200, observationDetail(detail, platform))
    return
  }
  sendJson(response, 404, { error: `unknown route ${route}` })
}

server.listen(PORT, HOST, () => {
  console.log(`local-hub listening on http://${HOST}:${PORT}`)
  if (!LOOPBACK) {
    const nets = networkInterfaces()
    for (const [name, addresses] of Object.entries(nets)) {
      for (const address of addresses ?? []) {
        if (address.family !== 'IPv4' || address.internal) continue
        console.log(`  手机访问：http://${address.address}:${PORT}/?token=<口令>   （${name}）`)
      }
    }
  }
  startWatchers()
  void scheduleDigest()
  // A slow tick keeps DSH liveness fresh even when nothing on disk changes.
  refreshTimer = setInterval(() => { void refreshAndPush() }, 4000)
  refreshTimer.unref?.()
})

let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  if (refreshTimer !== null) clearInterval(refreshTimer)
  if (pendingBuild !== null) clearTimeout(pendingBuild)
  if (digestTimer.handle !== null) clearTimeout(digestTimer.handle)
  for (const client of streamClients) client.end()
  for (const watcher of watchers) watcher.close()
  server.closeIdleConnections?.()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2000).unref?.()
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
process.on('message', message => {
  if (message === 'shutdown') shutdown()
})
