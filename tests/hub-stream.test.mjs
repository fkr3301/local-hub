import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { consumeHubStream } from '../desktop/hub-stream.mjs'

async function serve(handler) {
  const server = http.createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, url: `http://127.0.0.1:${server.address().port}/api/stream` }
}

test('consumes snapshots split across chunks and authenticates with a header', async () => {
  let authorization = ''
  const { server, url } = await serve((request, response) => {
    authorization = request.headers.authorization ?? ''
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(': connected\n\nevent: sessions\nda')
    setTimeout(() => {
      response.write('ta: {"sessions":[{"id":"one"}]}\n\nevent: sessions\ndata: {"sessions":[{"id":"two"}]}\n\n')
      response.end()
    }, 10)
  })

  const snapshots = []
  await consumeHubStream(url, 'secret', {
    onSnapshot: payload => snapshots.push(payload),
    signal: new AbortController().signal,
  })

  assert.equal(authorization, 'Bearer secret')
  assert.deepEqual(snapshots, [{ sessions: [{ id: 'one' }] }, { sessions: [{ id: 'two' }] }])
  await new Promise(resolve => server.close(resolve))
})

test('stops reading when the stream is aborted', async t => {
  const controller = new AbortController()
  let closed = false
  let markClosed
  const closedPromise = new Promise(resolve => { markClosed = resolve })
  const { server, url } = await serve((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
    response.on('close', () => { closed = true; markClosed() })
  })
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })

  const reading = consumeHubStream(url, '', {
    onSnapshot: () => {},
    signal: controller.signal,
  })
  setTimeout(() => controller.abort(), 20)
  await Promise.race([
    reading,
    new Promise((_, reject) => setTimeout(() => reject(new Error('stream did not stop after abort')), 1000)),
  ])

  await Promise.race([
    closedPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('server did not observe stream close')), 1000)),
  ])

  assert.equal(closed, true)
})

test('activity frames do not overwrite session snapshots',async()=>{
 const {server,url}=await serve((_request,response)=>{response.writeHead(200,{'content-type':'text/event-stream'});response.end('event: activity\ndata: {"cursor":4}\n\nevent: sessions\ndata: {"sessions":[]}\n\n')})
 try{
  const snapshots=[],activity=[]
  await consumeHubStream(url,'',{onSnapshot:p=>snapshots.push(p),onActivity:p=>activity.push(p),signal:new AbortController().signal})
  assert.deepEqual(activity,[{cursor:4}]);assert.deepEqual(snapshots,[{sessions:[]}])
 }finally{await new Promise(resolve=>server.close(resolve))}
})
