(() => {
  class PlanLedger {
    constructor(store){this.store=store;this.data=JSON.parse(store.getItem('plan-ledger-v1')||'{"roots":{}}');this.sessionRoots=new Map()}
    register(tree){
      this.sessionRoots.clear()
      for(const p of tree.platforms||[])for(const root of p.sessions||[]){const key=root.platform+':'+root.id,stack=[root];while(stack.length){const n=stack.pop();this.sessionRoots.set(n.platform+':'+n.id,key);stack.push(...(n.children||[]))}}
    }
    root(key){return this.data.roots[key] ||= {plans:[],changes:[],draft:{title:'',body:''}}}
    save(){return this.store.setItem('plan-ledger-v1',JSON.stringify(this.data))}
    activate(key,id,at=Date.now()){const r=this.root(key);r.changes.push({at,id});return this.save()}
    async ingest(events){
      let changed=false
      for(const event of events){
        if(!event.message)continue
        const session=event.platform+':'+event.sessionId, key=this.sessionRoots.get(session), r=this.data.roots[key]
        if(!r)continue
        const messageKey=session+':'+event.message.id
        let owner=r.plans.find(p=>p.messages.some(m=>m.key===messageKey))
        if(!owner){const active=[...r.changes].reverse().find(c=>c.at<=event.at);owner=r.plans.find(p=>p.id===active?.id)}
        if(!owner)continue
        const record={key:messageKey,sessionId:event.sessionId,platform:event.platform,...event.message,kind:'message'}
        const index=owner.messages.findIndex(m=>m.key===messageKey)
        if(index<0)owner.messages.push(record);else owner.messages[index]=record
        changed=true
      }
      if(changed){await this.save();window.dispatchEvent(new Event('plans-updated'))}
    }
  }
  window.PlanLedger=PlanLedger
})()
