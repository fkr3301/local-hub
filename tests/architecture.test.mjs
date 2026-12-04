import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { observationRow } from '../lib/observation.mjs'
import { buildObservationTree } from '../lib/observation-tree.mjs'
function browserScript(name) { const context={window:{}};vm.runInNewContext(fs.readFileSync(new URL('../desktop/'+name,import.meta.url),'utf8'),context);return context.window }
test('snapshot hash ignores heartbeat and detects content and source revisions',()=>{
 const a={id:'a',title:'title',summary:{user:{text:'q'}}}
 assert.equal(observationRow(a).contentHash,observationRow({...a,updatedAt:999}).contentHash)
 assert.notEqual(observationRow(a).contentHash,observationRow({...a,transcriptHash:'edited'}).contentHash)
})
test('missing and cyclic parents have explicit orphan reasons and retain original links',()=>{
 const tree=buildObservationTree([{platform:'x',id:'a',parentId:'missing'},{platform:'x',id:'b',parentId:'c'},{platform:'x',id:'c',parentId:'b'}])
 const nodes=tree.platforms[0].sessions
 assert.equal(nodes.find(n=>n.id==='a').orphanReason,'missing-parent')
 assert.equal(nodes.find(n=>n.id==='a').originalParentKey,'x:missing')
 assert.equal(nodes.find(n=>n.id==='b').orphanReason,'cycle')
})
test('timeline preserves unanswered questions, multiple answers and leading orphan reply',()=>{
 const timeline=browserScript('timeline.js').questionTimeline
 const events=[['assistant','old'],['user','q1'],['assistant','a1'],['assistant','a2'],['user','q2']].map(([role,text],i)=>({id:String(i),kind:'message',role,text}))
 const turns=timeline(events)
 assert.equal(turns.length,3);assert.equal(turns[0].question,null);assert.equal(turns[1].answers.length,2);assert.equal(turns[2].answers.length,0)
})
test('layout handles 3000 deep nodes without recursion and separates siblings',()=>{
 const layout=browserScript('branch-tree.js').layoutBranches
 const root={id:'0',platform:'x',children:[]};let n=root
 for(let i=1;i<3000;i++){const child={id:String(i),platform:'x',children:[]};n.children=[child];n=child}
 assert.equal(layout(root).nodes.length,3000)
 root.children=Array.from({length:400},(_,i)=>({id:String(i+1),platform:'x',children:[]}))
 const result=layout(root);assert.equal(new Set(result.nodes.slice(1).map(n=>n.y)).size,400)
})
