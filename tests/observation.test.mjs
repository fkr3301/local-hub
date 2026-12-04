import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { navigationFor, observationDetail, observationRow, summaryOf, humanText } from '../lib/observation.mjs'
import { readDshTranscript } from '../lib/dsh-transcript.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixture = await fs.mkdtemp(path.join(here, 'fixtures-'))
process.env.CODEX_HOME = fixture
const { codexAdapter } = await import('../adapters/codex.mjs')
const id = '11111111-2222-3333-4444-555555555555'
const transcript = path.join(fixture, 'sessions', 'rollout-test.jsonl')
await fs.mkdir(path.dirname(transcript))
const stamp = new Date(Date.now()-3600000).toISOString()
const meta = {type:'session_meta',timestamp:stamp,payload:{id,cwd:'C:/example'}}
const evt = type => ({type:'event_msg',timestamp:stamp,payload:{type}})
const msg = (role, text) => ({type:'response_item',timestamp:stamp,payload:{type:'message',role,content:[{type:'input_text',text}]}})
const write = rows => fs.writeFile(transcript, rows.map(r=>JSON.stringify(r)).join('\n'))

test('a previous abort does not fail a subsequent turn, and completion clears attention', async () => {
  await write([meta,evt('task_started'),evt('turn_aborted'),evt('task_started'),msg('user','新的任务')])
  let detail = await codexAdapter.readSession(id)
  assert.equal(detail.session.attention.level,'unfinished')
  assert.notEqual(detail.session.status,'failed')
  await write([meta,evt('task_started'),evt('turn_aborted'),evt('task_started'),msg('user','新的任务'),evt('task_complete')])
  detail = await codexAdapter.readSession(id)
  assert.equal(detail.session.status,'completed')
  assert.equal(detail.session.attention,null)
})

test('a current abort is interrupted, and human messages survive a long tool tail',async () => {
  await write([meta,evt('task_started'),msg('user','请检查这个问题'),msg('assistant','已检查\n第二行'),...Array.from({length:410},()=>evt('token_count')),evt('turn_aborted')])
  const detail = observationDetail(await codexAdapter.readSession(id),'codex')
  assert.equal(detail.session.status,'interrupted')
  assert.equal(detail.session.summary.user.text,'请检查这个问题')
  assert.ok(detail.events.some(e=>e.text==='已检查\n第二行'))
  assert.deepEqual(detail.events.find(e=>e.text==='已检查\n第二行').raw, msg('assistant','已检查\n第二行'))
  assert.ok(detail.observation.evidenceId)
})

test('synthetic user context never appears as the user request or in the flow',async()=>{
  await write([meta,evt('task_started'),msg('user','<environment_context>hidden</environment_context>'),msg('user','真正的要求'),msg('assistant','实际回复')])
  const detail=await codexAdapter.readSession(id)
  assert.equal(detail.session.summary.user.text,'真正的要求')
  assert.ok(detail.session.flow.every(n=>!n.detail.includes('environment_context')))
  assert.ok(detail.session.flow.find(n=>n.mine)?.eventId)
})

test('native navigation is limited to verified Codex thread IDs',()=>{
  assert.equal(navigationFor({platform:'codex',id}).url,`codex://threads/${id}`)
  for(const session of [{platform:'qoder',id},{platform:'dsh',id},{platform:'codex',id:'javascript:alert(1)'}])assert.equal(navigationFor(session).url,null)
})

test('new user requests do not borrow an old answer, and questions remain inferred',()=>{
  const events=[{id:'a',kind:'message',role:'assistant',text:'旧的结果'},{id:'b',kind:'message',role:'user',text:'新的要求'}]
  assert.equal(summaryOf(events).assistant,null)
  const row=observationRow({status:'completed',summary:{assistant:{text:'请确认报告格式',id:'c'}}})
  assert.equal(row.attention.level,'waiting')
  assert.equal(row.attention.certainty,'inferred')
  assert.equal(humanText([{type:'reasoning',text:'private'},{type:'text',text:'公开回复'}]),'公开回复')
})

test('DSH reads all independent frames, retains source IDs and excludes reasoning',async()=>{
  const records=[
    {type:'session',id:'session-test'},
    {type:'user/message',seq:0,time:500,data:{role:'user',source:{kind:'runtime-context'},content:[{type:'text',text:'machine context'}]}},
    {type:'user/message',seq:1,time:1000,data:{role:'user',content:[{type:'text',text:'用户正文'}]}},
    {type:'assistant/message',seq:2,time:2000,data:{message:{content:[{type:'reasoning',text:'hidden'},{type:'text',text:'回复\n保留换行'}]}}},
  ]
  const log=path.join(fixture,'session.zstd')
  const frames = records.map(r => zlib.zstdCompressSync(Buffer.from(JSON.stringify(r) + '\n')))
  await fs.writeFile(log, Buffer.concat(frames))
  const data=await readDshTranscript(log)
  assert.equal(data.events.length,2)
  assert.equal(data.events[1].id,'dsh-2')
  assert.deepEqual(data.events[1].raw, records[3])
  assert.equal(data.events[1].text,'回复\n保留换行')
  assert.equal(data.summary.user.text,'用户正文')
})

test('UI script parses and every literal detail reference has a matching ID',async()=>{
  const html=await fs.readFile(path.join(here,'../public/index.html'),'utf8')
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1]
  assert.doesNotThrow(()=>new Function(script))
  assert.ok(html.includes('data-open-id'))
  assert.ok(html.includes('event-${esc(e.id)}'))
})

test.after(async()=>{await fs.rm(fixture,{recursive:true,force:true})})
