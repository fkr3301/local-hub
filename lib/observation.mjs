import { createHash } from 'node:crypto'

export function humanText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content.filter(block => typeof block === 'string' || ['text', 'input_text', 'output_text'].includes(block?.type))
    .map(block => typeof block === 'string' ? block : block.text ?? '').join('\n').trim()
}

export function shortText(text, limit = 260) {
  const value = String(text ?? '').replace(/\s+/gu, ' ').trim()
  return value.length > limit ? value.slice(0, limit) + '…' : value
}

export function eventId(event) {
  if (event.id) return String(event.id)
  return 'event-' + createHash('sha256').update(JSON.stringify([event.at, event.kind, event.role, event.text])).digest('hex').slice(0, 20)
}

export function summaryOf(events) {
  let user = null, assistant = null
  for (const event of events) {
    if (event.noise || event.synthetic || event.kind !== 'message') continue
    if (event.role === 'user') { user = event; assistant = null }
    else if (event.role === 'assistant') assistant = event
  }
  const brief = event => event ? { id: eventId(event), text: shortText(event.text), at: event.at ?? null } : null
  return { user: brief(user), assistant: brief(assistant) }
}

export function navigationFor(session) {
  if (session.platform === 'codex' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(session.id)) {
    return { level: 'conversation', url: `codex://threads/${encodeURIComponent(session.id)}`, label: '在此电脑的 Codex 打开', note: '打开原会话；暂不支持自动滚动到某条消息。可复制原句后在会话中查找。' }
  }
  return { level: 'search', url: null, label: '复制定位信息', note: '尚未接通该平台指定历史会话的打开入口。可复制标题、时间和原句，在原工作台查找。' }
}

export function observationRow(session) {
  const summary = session.summary ?? summaryOf((session.flow ?? []).map(node => ({ ...node, kind: node.kind, role: node.role ?? (node.mine ? 'user' : null), text: node.detail, id: node.eventId })))
  // A question is only a suggestion, never proof that the runtime is blocked.
  let attention = session.attention ?? null
  if (!attention && session.status !== 'running' && summary.assistant && /(?:请(?:你)?(?:确认|选择|提供|告诉我)|需要你(?:确认|提供|选择))/u.test(summary.assistant.text)) {
    attention = { level: 'waiting', rank: 3, reasons: ['AI 最新回复可能需要你确认或补充信息，请查看原文'], certainty: 'inferred', evidenceId: summary.assistant.id }
  }
  const contentHash = createHash('sha256').update(JSON.stringify({ title: session.title, parentId: session.parentId, summary, flow: session.flow, transcriptHash: session.transcriptHash })).digest('hex')
  return { ...session, summary, attention, contentHash }
}

export function observationDetail(detail, platform) {
  const events = (detail.events ?? []).map(event => ({ ...event, id: eventId(event) }))
  const session = observationRow({ ...detail.session, platform, summary: detail.session?.summary ?? summaryOf(events) })
  const level = session.attention?.level
  const evidence = session.attention?.evidenceId
    ? events.find(event => event.id === session.attention.evidenceId)
    : level === 'interrupted' ? events.findLast(event => event.kind === 'abort')
    : level === 'failed' ? events.findLast(event => event.kind === 'error' || event.kind === 'automation')
    : null
  return {
    ...detail, session, events,
    observation: { observedAt: Date.now(), evidenceId: evidence?.id ?? null, certainty: session.attention?.certainty ?? (['failed', 'interrupted', 'blocked'].includes(level) ? 'recorded' : 'inferred'), truncated: detail.truncated === true },
    navigation: navigationFor(session),
  }
}
