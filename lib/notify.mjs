/**
 * Push notifier — sends one message through a user-configured channel.
 *
 * Supported channels: ntfy, Bark (iOS), WeCom group bot, Telegram bot, generic webhook.
 * Nothing here reads platform data; it only formats the message the hub already built.
 *
 * Message shape: `{ title, body, links?: [{ label, url }], url? }`
 * Each channel renders those links in whatever way it can open them.
 */

/** POST JSON or text with a hard timeout; never throws to the caller. */
async function post(url, { headers = {}, body, raw = false } = {}) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: raw ? { 'content-type': 'text/plain; charset=utf-8', ...headers } : { 'content-type': 'application/json; charset=utf-8', ...headers },
      body: raw ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    })
    return { ok: response.ok, status: response.status }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Trim one line for a notification body. */
function line(text, limit = 120) {
  const value = String(text ?? '').replace(/\s+/gu, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

/** Escape the few characters Telegram HTML mode cares about. */
function escapeHtml(text) {
  return String(text ?? '').replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

/**
 * Send one notification.
 * @param config - `{ type, url, token, chatId }` from `config.json`
 * @param message - `{ title, body, links?, url? }` already formatted for humans
 * @returns `{ ok }`, `{ skipped }` when unconfigured, or `{ ok: false, error }`
 */
export async function sendNotify(config, message) {
  const type = typeof config?.type === 'string' ? config.type : ''
  if (type === '' || type === 'none') return { skipped: '未配置推送渠道' }
  const title = line(message?.title ?? 'local-hub', 80)
  const body = String(message?.body ?? '')
  const links = Array.isArray(message?.links) ? message.links.filter((link) => link && link.url) : []
  const primary = message?.url ?? links[0]?.url ?? ''
  const url = String(config?.url ?? '').trim()

  switch (type) {
    case 'ntfy': {
      if (url === '') return { skipped: 'ntfy 需要填写完整的 topic 地址' }
      const headers = { Title: encodeURIComponent(title), Priority: 'default', Tags: 'robot' }
      if (primary !== '') headers.Click = primary
      return await post(url, { raw: true, headers, body })
    }
    case 'bark': {
      if (url === '') return { skipped: 'Bark 需要填写设备地址' }
      return await post(url.replace(/\/+$/u, ''), {
        body: { title, body, group: 'local-hub', level: 'active', ...(primary === '' ? {} : { url: primary }) },
      })
    }
    case 'wecom': {
      if (url === '') return { skipped: '企业微信需要群机器人 webhook 地址' }
      const withLinks = links.length > 0
        ? `${body}\n\n${links.map((link) => `[${line(link.label, 40)}](${link.url})`).join('\n')}`
        : body
      return await post(url, { body: { msgtype: 'markdown', markdown: { content: `**${title}**\n${withLinks}` } } })
    }
    case 'telegram': {
      const token = String(config?.token ?? '').trim()
      const chatId = String(config?.chatId ?? '').trim()
      if (token === '' || chatId === '') return { skipped: 'Telegram 需要 bot token 与 chat id' }
      const html = [
        `<b>${escapeHtml(title)}</b>`,
        escapeHtml(body),
        ...links.map((link) => `<a href="${escapeHtml(link.url)}">${escapeHtml(line(link.label, 40))}</a>`),
      ].filter(Boolean).join('\n')
      return await post(`https://api.telegram.org/bot${token}/sendMessage`, {
        body: { chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true },
      })
    }
    case 'generic': {
      if (url === '') return { skipped: '自定义 webhook 需要填写地址' }
      return await post(url, { body: { title, body, url: primary, links, at: new Date().toISOString(), source: 'local-hub' } })
    }
    default:
      return { skipped: `未知渠道：${type}` }
  }
}

/** Render one attention batch into a message with per-session links. */
export function formatAttention(events, publicUrl) {
  const lines = events.slice(0, 8).map((event) => {
    const reasons = (event.item.reasons ?? []).join('；')
    return `• [${event.item.platform}] ${line(event.item.title, 60)} — ${line(reasons, 80)}`
  })
  if (events.length > 8) lines.push(`…另有 ${events.length - 8} 条`)
  const links = events.slice(0, 8).map((event) => ({
    label: `${event.item.platform} · ${line(event.item.title, 30)}`,
    url: sessionUrl(publicUrl, event.item.platform, event.item.id),
  })).filter((link) => link.url !== '')
  return {
    title: `${events.length} 件需要你处理`,
    body: lines.join('\n'),
    links,
  }
}

/** Render one completion batch ("a running session stopped"). */
export function formatCompletion(sessions, publicUrl) {
  const lines = sessions.slice(0, 8).map((session) => `• [${session.platform}] ${line(session.title, 60)} — ${session.status === 'failed' ? '失败' : '已结束'}`)
  const links = sessions.slice(0, 8).map((session) => ({
    label: `${session.platform} · ${line(session.title, 30)}`,
    url: sessionUrl(publicUrl, session.platform, session.id),
  })).filter((link) => link.url !== '')
  return {
    title: `${sessions.length} 个会话跑完了`,
    body: lines.join('\n'),
    links,
  }
}

/** Deep link that opens one session in the page. */
export function sessionUrl(publicUrl, platform, id) {
  const base = String(publicUrl ?? '').trim().replace(/\/+$/u, '')
  if (base === '') return ''
  return `${base}/?open=${encodeURIComponent(platform)}&id=${encodeURIComponent(id)}`
}

/** Daily digest text for one day of activity. */
export function formatDigest({ date, rows, attention }, publicUrl) {
  const total = rows.length
  const completed = rows.filter((row) => row.status === 'completed').length
  const failed = rows.filter((row) => row.status === 'failed').length
  const byPlatform = new Map()
  for (const row of rows) {
    const bucket = byPlatform.get(row.platform) ?? { touched: 0, done: 0 }
    bucket.touched += 1
    if (row.status === 'completed') bucket.done += 1
    byPlatform.set(row.platform, bucket)
  }
  const lines = [`${date}：动过 ${total} 个会话，完成 ${completed}，失败 ${failed}，仍待处理 ${attention.length}。`, '']
  for (const [platform, bucket] of byPlatform) {
    lines.push(`• ${platform}：${bucket.touched} 个会话，完成 ${bucket.done}`)
  }
  if (attention.length > 0) {
    lines.push('', '还需要你：')
    for (const item of attention.slice(0, 5)) {
      lines.push(`• [${item.platform}] ${line(item.title, 50)} — ${line((item.reasons ?? []).join('；'), 60)}`)
    }
  }
  const links = attention.slice(0, 5).map((item) => ({
    label: `${item.platform} · ${line(item.title, 30)}`,
    url: sessionUrl(publicUrl, item.platform, item.id),
  })).filter((link) => link.url !== '')
  return { title: `昨日汇总 · ${date}`, body: lines.join('\n'), links }
}
