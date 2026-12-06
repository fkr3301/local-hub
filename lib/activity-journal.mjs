import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export class ActivityJournal {
  constructor(file, data, limit = 5000) { this.file=file; this.data=data; this.limit=limit }
  static async open(file, limit) {
    let data
    try { data=JSON.parse(await fs.readFile(file,'utf8')); if(data.version!==1 || !Array.isArray(data.events) || !data.sessions)throw Error('Invalid activity journal') }
    catch(error) { if(error.code!=='ENOENT')throw error; data={version:1,epoch:randomUUID(),seq:0,initialized:false,sessions:{},events:[]} }
    return new ActivityJournal(file,data,limit)
  }
  async reconcile(rows, readDetail) {
    const next=structuredClone(this.data), added=[]
    const emit=(row,type,message=null)=>{
      const event={id:++next.seq,at:Date.now(),platform:row.platform,sessionId:row.id,title:row.title,type,status:row.status,message}
      next.events.push(event);added.push(event)
    }
    let changed=!next.initialized
    for(const row of rows){
      const key=JSON.stringify([row.platform,row.id]), old=next.sessions[key]
      const revision=hash([row.contentHash,row.status])
      if(old?.revision===revision)continue
      let detail
      try { detail=await readDetail(row); if(!detail)continue } catch { continue }
      const messages=(detail.events||[]).filter(e=>e.kind==='message' && ['user','assistant'].includes(e.role) && !e.noise && !e.synthetic)
      const fingerprints={...(old?.messages||{})}
      if(next.initialized && old && old.status!==row.status)emit(row,'status')
      if(next.initialized && !old)emit(row,'session')
      for(const event of messages){
        const fingerprint=hash([event.role,event.text]), prior=old?.messages?.[event.id]
        if(next.initialized && prior!==fingerprint)emit(row,prior ? 'message.updated' : 'message.created', {id:event.id,ordinal:event.ordinal,at:event.at,role:event.role,text:event.text,progress:event.progress===true})
        fingerprints[event.id]=fingerprint
      }
      next.sessions[key]={revision,status:row.status,messages:fingerprints};changed=true
    }
    if(!changed)return []
    next.initialized=true;next.events=next.events.slice(-this.limit)
    await fs.mkdir(path.dirname(this.file),{recursive:true})
    await fs.writeFile(this.file+'.tmp',JSON.stringify(next),'utf8')
    await fs.rename(this.file+'.tmp',this.file)
    this.data=next
    return added
  }
  page(after=0, epoch=null, limit=200) {
    const d=this.data, first=d.events[0]?.id ?? d.seq+1
    const reset=Boolean(epoch && epoch!==d.epoch) || after>d.seq || (after>0 && after<first-1)
    const start=reset ? 0 : after
    const events=d.events.filter(e=>e.id>start).slice(0,Math.min(200,limit))
    const cursor=events.at(-1)?.id ?? d.seq
    return {initialized:d.initialized,epoch:d.epoch,events,cursor,hasMore:cursor<d.seq,reset,retainedFrom:first,limit:this.limit}
  }
}
