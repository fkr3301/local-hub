export class CompletionTracker {
  constructor(){this.previous=new Map();this.unread=new Map();this.pending=new Map()}
  observe(tree){
    const stack=(tree.platforms||[]).flatMap(p=>p.sessions.map(n=>({node:n,label:p.label})))
    while(stack.length){
      const {node,label}=stack.pop(), key=node.platform+':'+node.id, before=this.previous.get(key)
      if(before && before!=='completed' && node.status==='completed'){
        const item={key,platform:node.platform,label};this.unread.set(key,item);this.pending.set(key,item)
      } else if(node.status!=='completed'){this.unread.delete(key);this.pending.delete(key)}
      this.previous.set(key,node.status)
      for(const child of node.children||[])stack.push({node:child,label})
    }
  }
  summary(){const labels=[...new Set([...this.unread.values()].map(i=>i.label))];return {tasks:this.unread.size,platforms:labels.length,labels}}
  drain(){const changed=this.pending.size>0;this.pending.clear();return changed?this.summary():null}
  acknowledge(){this.unread.clear();this.pending.clear()}
}
