/**
 * Push notifier — sends one message through a user-configured channel.
 *
 * Supported channels: ntfy, Bark (iOS), WeCom group bot, Telegram bot, generic webhook.
 * Nothing here reads platform data; it only formats the message the hub already built.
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

/**
 * Send one notification.
 * @param config - `{ type, url, token, chatId }` from `config.json`
 * @param message - `{ title, body }` already formatted for humans
 * @returns `{ ok }`, `{ skipped }` when unconfigured, or `{ ok: false, error }`
 */
export async function sendNotify(config, message) {
  const type = typeof config?.type === 'string' ? config.type : ''
  if (type === '' || type === 'none') return { skipped: '未配置推送渠道' }
  const title = line(message?.title ?? 'local-hub', 80)
  const body = String(message?.body ?? '')
  const url = String(config?.url ?? '').trim()

  switch (type) {
    case 'ntfy': {
      if (url === '') return { skipped: 'ntfy 需要填写完整的 topic 地址' }
      return await post(url, {
        raw: true,
        headers: { Title: encodeURIComponent(title), Priority: 'default', Tags: 'robot' },
        body: body,
      })
    }
    case 'bark': {
      if (url === '') return { skipped: 'Bark 需要填写设备地址' }
      return await post(`${url.replace(/\/+$/u, '')}/${encodeURIComponent(title)}/${encodeURIComponent(body)}`, {
        body: { group: 'local-hub', level: 'active' },
      })
    }
    case 'wecom': {
      if (url === '') return { skipped: '企业微信需要群机器人 webhook 地址' }
      return await post(url, { body: { msgtype: 'markdown', markdown: { content: `**${title}**\n${body}` } } })
    }
    case 'telegram': {
      const token = String(config?.token ?? '').trim()
      const chatId = String(config?.chatId ?? '').trim()
      if (token === '' || chatId === '') return { skipped: 'Telegram 需要 bot token 与 chat id' }
      return await post(`https://api.telegram.org/bot${token}/sendMessage`, {
        body: { chat_id: chatId, text: `${title}\n${body}`, disable_web_page_preview: true },
      })
    }
    case 'generic': {
      if (url === '') return { skipped: '自定义 webhook 需要填写地址' }
      return await post(url, { body: { title, body, at: new Date().toISOString(), source: 'local-hub' } })
    }
    default:
      return { skipped: `未知渠道：${type}` }
  }
}

/** Render one attention batch into a title + body. */
export function formatAttention(events) {
  const lines = events.slice(0, 8).map((event) => {
    const reasons = (event.item.reasons ?? []).join('；')
    return `• [${event.item.platform}] ${line(event.item.title, 60)} — ${line(reasons, 80)}`
  })
  if (events.length > 8) lines.push(`…另有 ${events.length - 8} 条`)
  return {
    title: `${events.length} 件需要你处理`,
    body: lines.join('\n'),
  }
}

/** Render one completion batch ("a running session stopped"). */
export function formatCompletion(sessions) {
  const lines = sessions.slice(0, 8).map((session) => `• [${session.platform}] ${line(session.title, 60)} — ${session.status === 'failed' ? '失败' : '已结束'}`)
  return {
    title: `${sessions.length} 个会话跑完了`,
    body: lines.join('\n'),
  }
}
