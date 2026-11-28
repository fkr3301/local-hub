/**
 * local-hub — read-only aggregator for AI coding platforms.
 *
 * Serves a small JSON API and one page on 127.0.0.1. Every adapter only reads
 * files (or opens SQLite read-only); nothing here writes to another platform.
 */
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { codexAdapter } from './adapters/codex.mjs'
import { qoderAdapter } from './adapters/qoder.mjs'
import { workbuddyAdapter } from './adapters/workbuddy.mjs'
import { dshAdapter } from './adapters/dsh.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.LOCAL_HUB_PORT ?? 7801)
const HOST = '127.0.0.1'
const STARTED_AT = Date.now()

/** Registered adapters. Add one import and one entry to cover another platform. */
const adapters = [dshAdapter, codexAdapter, qoderAdapter, workbuddyAdapter]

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
async function listAll(onlyPlatform = '') {
  const rows = []
  const platforms = []
  for (const adapter of adapters) {
    if (onlyPlatform !== '' && adapter.id !== onlyPlatform) continue
    const started = Date.now()
    const probe = await adapter.probe()
    platforms.push({ id: adapter.id, label: adapter.label, ...probe })
    if (!probe.available) continue
    try {
      const sessions = await adapter.listSessions()
      for (const session of sessions) rows.push(session)
      platforms[platforms.length - 1].sessions = sessions.length
    } catch (error) {
      platforms[platforms.length - 1].error = error instanceof Error ? error.message : String(error)
    }
    platforms[platforms.length - 1].ms = Date.now() - started
  }
  const rank = (session) => session?.attention?.rank ?? 0
  rows.sort((left, right) => rank(right) - rank(left) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
  const counts = {}
  for (const row of rows) counts[row.platform] = (counts[row.platform] ?? 0) + 1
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
    for (const adapter of adapters) platforms.push({ id: adapter.id, label: adapter.label, ...(await adapter.probe()) })
    sendJson(response, 200, { platforms })
    return
  }
  if (route === '/api/attention') {
    const all = await listAll()
    sendJson(response, 200, { at: all.at, count: all.attentionCount, items: all.attention })
    return
  }
  if (route === '/api/sessions') {
    sendJson(response, 200, await listAll(url.searchParams.get('platform') ?? ''))
    return
  }
  if (route === '/api/session') {
    const platform = url.searchParams.get('platform') ?? ''
    const id = url.searchParams.get('id') ?? ''
    const adapter = adapters.find((candidate) => candidate.id === platform)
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
})
