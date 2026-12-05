import test from 'node:test'
import assert from 'node:assert/strict'
import {CompletionTracker} from '../desktop/completions.mjs'
const tree=(a,b)=>({platforms:[{label:'Codex',sessions:[{platform:'codex',id:'a',status:a,children:[]}]},{label:'Qoder',sessions:[{platform:'qoder',id:'b',status:b,children:[]}]}]})
test('historical completion is silent; new transitions aggregate, deduplicate and acknowledge',()=>{
 const t=new CompletionTracker();t.observe(tree('completed','running'));assert.equal(t.drain(),null)
 t.observe(tree('running','running'));t.observe(tree('completed','completed'))
 assert.equal(t.drain().platforms,2);assert.equal(t.summary().tasks,2)
 t.observe(tree('completed','completed'));assert.equal(t.drain(),null)
 t.acknowledge();assert.equal(t.summary().tasks,0)
 t.observe(tree('completed','completed'));assert.equal(t.drain(),null)
})
test('ended or failed never counts as completed; resumed work cancels pending notice',()=>{
 const t=new CompletionTracker();t.observe(tree('running','running'));t.observe(tree('ended','failed'));assert.equal(t.drain(),null)
 t.observe(tree('completed','running'));t.observe(tree('running','running'));assert.equal(t.drain(),null)
})
