import test from 'node:test'
import assert from 'node:assert/strict'
import {promises as fs} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {ExternalAgents} from '../lib/external-agents.mjs'
test('external reports persist, deduplicate, keep parent links and isolate agents',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'external-agent-'))
 try{
 let store=await ExternalAgents.open(dir)
 const p={agent:{id:'demo',name:'Demo'},session:{id:'child',parentId:'root',title:'Test',status:'running'},sequence:1,messages:[{id:'m1',role:'assistant',text:'first'}]}
 await store.ingest(p);assert.equal((await store.ingest(p)).duplicate,true)
 await store.ingest({...p,sequence:2,messages:[{id:'m1',role:'assistant',text:'edited'}]})
 store=await ExternalAgents.open(dir);const detail=await store.readSession('demo:child')
 assert.equal(detail.events.length,1);assert.equal(detail.events[0].text,'edited');assert.equal(detail.session.parentId,'demo:root')
 await store.ingest({...p,agent:{id:'other',name:'Other'}});assert.equal((await store.listSessions()).length,2)
 await assert.rejects(store.ingest({...p,agent:{id:'../evil',name:'bad'}}))
 await assert.rejects(store.ingest({...p,sequence:3,session:{...p.session,status:'unknown'}}))
 }finally{await fs.rm(dir,{recursive:true,force:true})}
})
