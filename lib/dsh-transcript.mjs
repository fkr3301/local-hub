import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import zlib from 'node:zlib'
import { humanText, summaryOf } from './observation.mjs'

const cache = new Map()
const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const MAX_BYTES = 32 * 1024 * 1024

/** DSH writes independent zstd frames. Read only the bounded tail and text blocks. */
export async function readDshTranscript(file) {
  const stat = await fs.stat(file)
  const old = cache.get(file)
  if (old?.size === stat.size && old?.mtimeMs === stat.mtimeMs) return old.value
  const handle = await fs.open(file, 'r')
  let bytes
  try {
    bytes = Buffer.alloc(Math.min(stat.size, MAX_BYTES))
    await handle.read(bytes, 0, bytes.length, Math.max(0, stat.size - bytes.length))
  } finally { await handle.close() }
  const offsets = []
  for (let i = bytes.indexOf(magic); i !== -1; i = bytes.indexOf(magic, i + 4)) offsets.push(i)
  const events = []
  let skipped = 0, turn = null, lastEnd = null
  for (let index = 0; index < offsets.length; index++) {
    let text
    try { text = zlib.zstdDecompressSync(bytes.subarray(offsets[index], offsets[index + 1] ?? bytes.length), { maxOutputLength: 8 * 1024 * 1024 }).toString('utf8') }
    catch { skipped++; continue }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let raw
      try { raw = JSON.parse(line) } catch { skipped++; continue }
      const data = raw.data ?? {}
      if (raw.type === 'turn/start') { turn = data.turn; lastEnd = null }
      const event = { raw, id: `dsh-${raw.seq}`, at: typeof raw.time === 'number' ? raw.time : null, turnId: data.turn ?? turn }
      if (raw.type === 'user/message' || raw.type === 'assistant/message') {
        const message = raw.type === 'user/message' ? data : data.message
        if (raw.type === 'user/message' && message?.source?.kind && message.source.kind !== 'user') continue
        const content = humanText(message?.content)
        if (!content || (raw.type === 'user/message' && message?.role && message.role !== 'user')) continue
        events.push({ ...event, kind: 'message', role: raw.type === 'user/message' ? 'user' : 'assistant', text: content.slice(0, 32000), truncated: content.length > 32000 })
      } else if (raw.type === 'turn/start') {
        events.push({ ...event, kind: 'turn-start', text: '开始执行' })
      } else if (raw.type === 'turn/end') {
        lastEnd = data.reason ?? null
        const interrupted = /interrupt|abort|cancel/u.test(String(lastEnd))
        const failed = /error|fail/u.test(String(lastEnd))
        events.push({ ...event, kind: interrupted ? 'abort' : failed ? 'error' : 'turn-end', text: interrupted ? '本轮执行中断' : failed ? '本轮执行出错' : '本轮执行结束', reason: lastEnd })
      }
    }
  }
  const value = { contentHash: createHash('sha256').update(bytes).digest('hex'), events: events.slice(-400), summary: summaryOf(events), truncated: stat.size > MAX_BYTES || events.length > 400 || skipped > 0, lastEnd }
  if (cache.size >= 64) cache.delete(cache.keys().next().value)
  cache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, value })
  return value
}
