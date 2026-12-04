import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

function setup() {
  const context = { window: {} }
  vm.runInNewContext(fs.readFileSync(new URL('../desktop/task-ledger.js', import.meta.url), 'utf8'), context)
  const data = new Map()
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) }
  return { Ledger: context.window.TaskLedger, storage }
}

test('new results require review; acknowledgements and handwritten notes survive refresh and restart', () => {
  const { Ledger, storage } = setup()
  const ledger = new Ledger(storage)
  const node = { platform: 'codex', id: 'example', status: 'completed', summary: { user: { id: 'q', text: 'Question' }, assistant: { id: 'a', text: 'Result' } } }
  ledger.sync([])
  ledger.sync([node])
  assert.equal(ledger.info(node).pending, false)
  node.status = 'running'; ledger.sync([node])
  node.status = 'completed'; ledger.sync([node])
  assert.equal(ledger.info(node).pending, true)
  ledger.setNote(node, 'Verify tomorrow')
  ledger.handle(node, true)
  node.updatedAt = Date.now(); ledger.sync([node])
  assert.equal(ledger.info(node).pending, false)
  const restored = new Ledger(storage)
  assert.equal(restored.info(node).handled, true)
  node.summary.assistant = { id: 'b', text: 'New result' }; restored.sync([node])
  assert.equal(restored.info(node).pending, true)
  assert.equal(restored.info(node).note, 'Verify tomorrow')
  node.status = 'ended'; restored.sync([node])
  assert.equal(restored.info(node).pending, false)
  node.status = 'waiting'; restored.sync([node])
  assert.equal(restored.info(node).pending, true)
  restored.handle(node, true); restored.sync([]); restored.sync([node])
  assert.equal(restored.info(node).pending, false)
  restored.handle(node, false)
  assert.equal(restored.info(node).pending, true)
})

test('storage failures are reported without crashing observation', () => {
  const { Ledger } = setup()
  const ledger = new Ledger({ getItem: () => null, setItem: () => { throw Error('quota') } })
  ledger.sync([{ platform: 'test', id: 'one', status: 'completed' }])
  assert.equal(ledger.failed, true)
})

test('v1 upgrade baselines missing history while preserving existing pending and notes', () => {
  const { Ledger, storage } = setup()
  storage.setItem('work-observation-review-v1', JSON.stringify({version:1,initialized:true,items:{'x:a':{eligible:true,handled:false,note:'keep'}}}))
  const ledger = new Ledger(storage)
  const a={platform:'x',id:'a',status:'completed',contentHash:'one'}, b={...a,id:'b'}
  ledger.sync([a,b])
  assert.equal(ledger.info(a).pending,true)
  assert.equal(ledger.info(b).pending,false)
  assert.equal(ledger.info(a).note,'keep')
  b.contentHash='two';ledger.sync([a,b])
  assert.equal(ledger.info(b).pending,true)
  assert.equal(ledger.data.items['x:b'].changed,true)
})

test('explicit baseline clears current alerts and retains notes and acknowledgements',()=>{
 const {Ledger,storage}=setup(),ledger=new Ledger(storage),node={platform:'x',id:'one',status:'completed',contentHash:'a'}
 ledger.sync([node]);ledger.setNote(node,'keep');ledger.handle(node,true);ledger.rebaseline([node])
 assert.equal(ledger.info(node).handled,true);assert.equal(ledger.info(node).note,'keep');assert.equal(ledger.info(node).pending,false)
 node.contentHash='b';ledger.sync([node]);assert.equal(ledger.info(node).pending,true)
})
