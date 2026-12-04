import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ActivityJournal } from '../lib/activity-journal.mjs'
test('durable deltas baseline history, detect edits and replay after restart without duplicates',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'hub-activity-'))
 try {
  const file=path.join(dir,'events.json');let journal=await ActivityJournal.open(file,3)
  let rows=[{platform:'x',id:'one',title:'task',status:'running',contentHash:'a'}]
  let messages=[{id:'q',kind:'message',role:'user',text:'old question'}]
  const read=async()=>({events:messages})
  assert.equal((await journal.reconcile(rows,read)).length,0)
  messages.push({id:'a',kind:'message',role:'assistant',text:'answer'})
  rows[0].contentHash='b'
  const first=await journal.reconcile(rows,read)
  assert.equal(first.length,1);assert.equal(first[0].type,'message.created')
  const epoch=journal.data.epoch
  journal=await ActivityJournal.open(file,3)
  assert.equal((await journal.reconcile(rows,read)).length,0)
  assert.equal(journal.page(0,epoch).events.length,1)
  rows[0].contentHash='c';messages[1].text='edited';rows[0].status='completed'
  const edits=await journal.reconcile(rows,read)
  assert.deepEqual(edits.map(e=>e.type),['status','message.updated'])
  assert.equal(journal.page(1,epoch).events.length,2)
  rows[0].contentHash='d';messages.push({id:'q2',kind:'message',role:'user',text:'next'})
  await journal.reconcile(rows,read)
  rows[0].contentHash='e';messages.push({id:'a2',kind:'message',role:'assistant',text:'next reply'})
  await journal.reconcile(rows,read)
  assert.equal(journal.page(1,epoch).reset,true)
  assert.equal(journal.page(5,'different-epoch').reset,true)
 } finally {await fs.rm(dir,{recursive:true,force:true})}
})
test('failed persistence does not acknowledge events and retry can replay them',async()=>{
 const journal=new ActivityJournal('/invalid-placeholder', {version:1,epoch:'x',seq:0,initialized:true,sessions:{},events:[]})
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'hub-fail-'))
 try{
  const blocker=path.join(dir,'file');await fs.writeFile(blocker,'not a directory');journal.file=path.join(blocker,'events.json')
  const rows=[{platform:'x',id:'one',contentHash:'a'}]
  await assert.rejects(journal.reconcile(rows,async()=>({events:[]})))
  assert.equal(journal.data.seq,0)
  journal.file=path.join(dir,'events.json')
  assert.equal((await journal.reconcile(rows,async()=>({events:[]}))).length,1)
 }finally{await fs.rm(dir,{recursive:true,force:true})}
})
