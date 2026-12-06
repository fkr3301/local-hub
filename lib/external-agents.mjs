import {promises as fs} from 'node:fs'
import path from 'node:path'
import {randomBytes,createHash} from 'node:crypto'
import {summaryOf} from './observation.mjs'
const validId=v=>typeof v==='string' && /^[a-zA-Z0-9._-]{1,80}$/.test(v)
const statuses=['running','completed','waiting','blocked','failed','interrupted','ended','idle']
export class ExternalAgents {
 static async open(dir){const file=path.join(dir,'external-agents.json');let data;try{data=JSON.parse(await fs.readFile(file,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e;data={version:1,key:randomBytes(32).toString('hex'),agents:{},sessions:{}};await fs.mkdir(dir,{recursive:true});await fs.writeFile(file,JSON.stringify(data))}return new ExternalAgents(file,data)}
 constructor(file,data){this.file=file;this.data=data;this.queue=Promise.resolve()}
 ingest(payload){const work=this.queue.catch(()=>{}).then(()=>this.commit(payload));this.queue=work;return work}
 async commit(p){
  if(!validId(p?.agent?.id)||!validId(p?.session?.id)||!Number.isSafeInteger(p.sequence)||p.sequence<1)throw Error('agent.id/session.id must be simple IDs; sequence must be a positive integer')
  if(!statuses.includes(p.session.status))throw Error('invalid status')
  if(p.session.parentId!=null && (!validId(p.session.parentId)||p.session.parentId===p.session.id))throw Error('invalid parentId')
  if(typeof p.agent.name!=='string'||p.agent.name.length>100||typeof p.session.title!=='string'||p.session.title.length>500)throw Error('agent.name and session.title required (max 100/500)')
  if(!Array.isArray(p.messages)||p.messages.length>100)throw Error('messages must be an array of up to 100 entries')
  for(const m of p.messages)if(!validId(m.id)||!['user','assistant','tool','system'].includes(m.role)||typeof m.text!=='string'||m.text.length>30000||(m.at!=null&&(!Number.isSafeInteger(m.at)||m.at<0)))throw Error('invalid message')
  const key=p.agent.id+':'+p.session.id,old=this.data.sessions[key]
  if(old && p.sequence<=old.sequence)return {accepted:false,duplicate:true,sequence:old.sequence}
  const next=structuredClone(this.data),events=new Map((old?.events||[]).map(e=>[e.id,e]))
  for(const m of p.messages)events.set(m.id,{id:m.id,role:m.role,kind:['user','assistant'].includes(m.role)?'message':m.role,text:m.text,at:m.at??Date.now(),raw:m})
  if(events.size>10000)throw Error('session message limit exceeded (10000)')
  if(!old&&Object.keys(next.sessions).length>=2000)throw Error('session limit exceeded (2000)')
  const row={platform:'external:'+p.agent.id,platformLabel:p.agent.name,id:key,parentId:p.session.parentId?p.agent.id+':'+p.session.parentId:null,title:p.session.title,status:p.session.status,updatedAt:Date.now(),createdAt:old?.session.createdAt??Date.now(),summary:summaryOf([...events.values()]),attention:['waiting','blocked','failed','interrupted'].includes(p.session.status)?{level:p.session.status,rank:3,reasons:['Agent 主动上报状态']}:null}
  next.agents[p.agent.id]={id:row.platform,label:p.agent.name,available:true}
  next.sessions[key]={sequence:p.sequence,session:row,events:[...events.values()],raw:{agent:p.agent,session:p.session}}
  await fs.writeFile(this.file+'.tmp',JSON.stringify(next));await fs.rename(this.file+'.tmp',this.file);this.data=next
  return {accepted:true,sequence:p.sequence,platform:row.platform,id:key}
 }
 async describe(){return Object.values(this.data.agents)}
 async listSessions(){return Object.values(this.data.sessions).map(v=>({...v.session,transcriptHash:createHash('sha256').update(JSON.stringify(v.events.map(e=>[e.id,e.role,e.text]))).digest('hex')}))}
 async readSession(id){const row=this.data.sessions[id];if(!row)return null;return {session:row.session,events:row.events.slice(-400),truncated:row.events.length>400,raw:row.raw}}
}
