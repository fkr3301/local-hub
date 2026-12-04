export async function consumeHubStream(url, token, { onSnapshot, onActivity = () => {}, signal }) {
  const headers = token === '' ? {} : { authorization: `Bearer ${token}` }
  try {
    const response = await fetch(url, { headers, signal })
    if (!response.ok || response.body === null) throw new Error(`实时连接返回 HTTP ${response.status}`)

    const decoder = new TextDecoder()
    const reader = response.body.getReader()
    const cancel = () => { void reader.cancel() }
    signal.addEventListener('abort', cancel, { once: true })
    let buffer = ''
    const handleFrame = frame => {
      const data = frame
        .split(/\r?\n/u)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /u, ''))
        .join('\n')
      const type = frame.split(/\r?\n/u).find(line=>line.startsWith('event:'))?.slice(6).trim() || 'sessions'
      if (data !== '') { if(type==='sessions')onSnapshot(JSON.parse(data)); else if(type==='activity')onActivity(JSON.parse(data)) }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let boundary = /\r?\n\r?\n/u.exec(buffer)
        while (boundary !== null) {
          handleFrame(buffer.slice(0, boundary.index))
          buffer = buffer.slice(boundary.index + boundary[0].length)
          boundary = /\r?\n\r?\n/u.exec(buffer)
        }
      }
      buffer += decoder.decode()
      if (buffer.trim() !== '') handleFrame(buffer)
    } finally {
      signal.removeEventListener('abort', cancel)
      reader.releaseLock()
    }
  } catch (error) {
    if (!signal.aborted) throw error
  }
}
