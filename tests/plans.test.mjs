import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
function setup(data){const values=new Map(data);const store={getItem:k=>values.get(k),setItem:async(k,v)=>values.set(k,v)};const ctx={window:{dispatchEvent(){}},Event:class{}};vm.runInNewContext(fs.readFileSync(new URL('../desktop/plan-ledger.js',import.meta.url),'utf8'),ctx);return {ledger:new ctx.window.PlanLedger(store),values}}
const tree={platforms:[{sessions:[{platform:'x',id:'root',children:[{platform:'x',id:'child',children:[]}]}]}]}
const message=(id,at,text,sessionId='child')=>({platform:'x',sessionId,at,message:{id,role:'user',text}})
test('plans assign only subsequent scoped messages and preserve ownership across switches and replay',async()=>{
 const {ledger,values}=setup();ledger.register(tree);const r=ledger.root('x:root');r.plans=[{id:'a',messages:[]},{id:'b',messages:[]}]
 await ledger.activate('x:root','a',100)
 await ledger.ingest([message('old',90,'old'),message('q',110,'first'),message('other',120,'unrelated','outside')])
 assert.equal(r.plans[0].messages.length,1)
 await ledger.activate('x:root','b',200)
 await ledger.ingest([message('q',210,'edited'),message('q2',220,'second')])
 assert.equal(r.plans[0].messages[0].text,'edited');assert.equal(r.plans[1].messages.length,1)
 const restored=setup(values).ledger;restored.register(tree)
 await restored.ingest([message('q2',220,'second')]);assert.equal(restored.root('x:root').plans[1].messages.length,1)
 await restored.activate('x:root',null,300);await restored.ingest([message('q3',310,'paused')]);assert.equal(restored.root('x:root').plans[1].messages.length,1)
})
