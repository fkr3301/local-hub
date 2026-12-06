import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

async function waitForHealth(url, child) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}`)
    try {
      const response = await fetch(`${url}/api/health`, { headers: { authorization: 'Bearer test-token' } })
      if (response.ok) return
    } catch {
      // The server may not have bound the port yet.
    }
    await pause(100)
  }
  throw new Error('server did not become healthy')
}

test('GET /api/tree returns the same session total as the flat snapshot', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'local-hub-server-'))
  const log=path.join(temp,'live.json')
  await fs.writeFile(log,JSON.stringify([{role:'user',text:'baseline question'}]))
  await fs.writeFile(path.join(temp,'sources.json'),JSON.stringify({sources:[{id:'fixture',label:'Fixture',type:'json',path:log}]}))
  const port = await freePort()
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      LOCAL_HOST: '127.0.0.1',
      LOCAL_HUB_HOST: '127.0.0.1',
      LOCAL_HUB_PORT: String(port),
      LOCAL_HUB_TOKEN: 'test-token',
      LOCAL_HUB_DATA_DIR: temp,
      NODE_NO_WARNINGS: '1',
      LOCAL_HUB_SOURCES: path.join(temp, 'sources.json'),
      CODEX_HOME: path.join(temp, 'codex'),
      DSH_HOME: path.join(temp, 'dsh'),
      QODER_HOME: path.join(temp, 'qoder'),
      WORKBUDDY_HOME: path.join(temp, 'workbuddy'),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })

  try {
    const base = `http://127.0.0.1:${port}`
    await waitForHealth(base, child)
    const headers = { authorization: 'Bearer test-token' }
    const treeResponse = await fetch(`${base}/api/tree?nocustom=1`, { headers })
    assert.equal(treeResponse.status, 200)
    const tree = await treeResponse.json()
    const sessionsResponse = await fetch(`${base}/api/sessions?nocustom=1`, { headers })
    const sessions = await sessionsResponse.json()
    assert.equal(tree.counts.total, sessions.sessions.length)
    assert.ok(Array.isArray(tree.platforms))
    assert.equal(typeof tree.at, 'number')
    let activity
    for(let i=0;i<100;i++){activity=await (await fetch(base+'/api/events',{headers})).json();if(activity.initialized)break;await pause(100)}
    assert.equal(activity.initialized,true)
    assert.equal(activity.events.length,0)
    await fs.writeFile(log,JSON.stringify([{role:'user',text:'baseline question'},{role:'assistant',text:'live reply'}]))
    for(let i=0;i<100;i++){activity=await (await fetch(base+'/api/events',{headers})).json();if(activity.events.some(e=>e.message?.text==='live reply'))break;await pause(100)}
    assert.ok(activity.events.some(e=>e.message?.text==='live reply'))
    const replay=await (await fetch(base+'/api/events?after='+activity.cursor+'&epoch='+activity.epoch,{headers})).json()
    assert.equal(replay.events.length,0)
    assert.equal((await fetch(base+'/api/events?after=-1',{headers})).status,400)
    assert.equal((await fetch(base+'/api/events')).status,401)
    const connection=await (await fetch(base+'/api/agents/connection',{headers})).json()
    const packet={agent:{id:'test-agent',name:'Test Agent'},session:{id:'one',title:'External task',status:'running'},sequence:1,messages:[{id:'q',role:'user',text:'hello'}]}
    assert.equal((await fetch(base+'/api/agents/ingest',{method:'POST',headers,body:JSON.stringify(packet)})).status,401)
    const push=await fetch(base+'/api/agents/ingest',{method:'POST',headers:{authorization:'Bearer '+connection.key},body:JSON.stringify(packet)})
    assert.equal(push.status,200)
    const external=await (await fetch(base+'/api/session?platform=external:test-agent&id=test-agent:one',{headers})).json()
    assert.equal(external.events[0].text,'hello')
    const externalTree=await (await fetch(base+'/api/tree?platform=external:test-agent',{headers})).json()
    assert.equal(externalTree.counts.total,1);assert.equal(externalTree.platforms.find(p=>p.id==='external:test-agent').label,'Test Agent')
    assert.equal((await fetch(base+'/api/sessions',{headers:{authorization:'Bearer '+connection.key}})).status,401)
    child.send('shutdown')
    const [exitCode] = await once(child, 'exit')
    assert.equal(exitCode, 0)
  } finally {
    if (child.exitCode === null) child.kill()
    await fs.rm(temp, { recursive: true, force: true })
    if (stderr.trim() !== '') process.stderr.write(stderr)
  }
})
