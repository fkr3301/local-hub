(() => {
  const el=(tag,cls,text)=>{const n=document.createElement(tag);n.className=cls||'';if(text!==undefined)n.textContent=text;return n}
  class PlanWorkspace {
    constructor(host,ledger,api,onOpen){
      this.host=host;this.ledger=ledger;this.api=api;this.onOpen=onOpen;this.key=null;this.selected=null;this.request=0
      const main=el('section','plan-main'),aside=el('aside','plan-side')
      this.title=el('h2');this.status=el('p','note');this.chat=el('div','plan-chat');this.chat.setAttribute('aria-label','主会话消息')
      const refresh=el('button','action-button','刷新主会话原文');refresh.onclick=()=>this.load()
      const open=el('button','action-button','打开完整问答与原会话入口');open.onclick=()=>this.onOpen(this.node)
      this.name=el('input');this.name.placeholder='这一步计划的名称';this.name.setAttribute('aria-label','计划名称')
      this.body=el('textarea');this.body.placeholder='写下要改什么、具体步骤，以及怎样算完成…';this.body.setAttribute('aria-label','计划内容');this.body.rows=6
      this.saved=el('span','note')
      const draft=()=>{const r=this.ledger.root(this.key);r.draft={title:this.name.value,body:this.body.value,selected:this.selected};this.persist()}
      this.name.oninput=draft;this.body.oninput=draft
      const actions=el('div','plan-actions'),save=el('button','action-button','保存并设为当前计划'),fresh=el('button','action-button','新建计划'),pause=el('button','action-button','暂停自动归入')
      fresh.onclick=()=>{this.selected=null;this.name.value='';this.body.value='';draft();this.name.focus()}
      save.onclick=async()=>{
        if(!this.name.value.trim() || !this.body.value.trim()){this.saved.textContent='请填写计划名称和内容';return}
        const key=this.key,r=this.ledger.root(key);let p=r.plans.find(p=>p.id===this.selected)
        if(!p){p={id:crypto.randomUUID(),messages:[],createdAt:Date.now()};r.plans.push(p)}
        p.title=this.name.value.trim();p.body=this.body.value;this.selected=p.id;r.draft={title:p.title,body:p.body,selected:p.id}
        if(r.changes.at(-1)?.id!==p.id)r.changes.push({at:Date.now(),id:p.id})
        await this.persist();if(this.key===key)this.renderBranches()
      }
      pause.onclick=async()=>{await this.ledger.activate(this.key,null).catch(()=>{});this.renderBranches()}
      const copy=el('button','action-button','复制计划到原会话');copy.onclick=()=>this.api.copyText(this.name.value+'\n\n'+this.body.value)
      actions.append(save,fresh,pause,copy)
      main.append(this.title,this.status,el('h3','','这一步的改动与计划'),this.name,this.body,actions,this.saved,el('p','note','计划保存在本机。设为当前计划后，新读取的消息归入该分支；需要 AI 执行时，请到原会话发送计划。'),el('h3','','主会话原文'),refresh,open,this.chat)
      this.branches=el('div','plan-branches');this.result=el('div','plan-result');aside.append(el('h3','','主会话 → 计划分支'),this.branches,this.result)
      host.replaceChildren(main,aside)
      window.addEventListener('plans-updated',()=>{if(this.key)this.renderBranches()})
    }
    async persist(){this.saved.textContent='正在保存…';try{await this.ledger.save();this.saved.textContent='已保存到本机'}catch{this.saved.textContent='保存失败，请保留输入并重试'}}
    update(root){
      this.host.hidden=!root;if(!root)return
      this.node=root;this.title.textContent=root.title||'当前主会话';this.status.textContent='主会话 · '+root.platform+' · '+(root.status||'状态未知')
      const key=root.platform+':'+root.id;if(key===this.key)return
      this.key=key;const r=this.ledger.root(key);this.selected=r.draft.selected||null;this.name.value=r.draft.title;this.body.value=r.draft.body;this.saved.textContent='';this.renderBranches();void this.load()
    }
    async load(){
      const request=++this.request,node=this.node;this.chat.textContent='正在读取主会话…'
      try{const detail=await this.api.getDetail(node.platform,node.id);if(request!==this.request)return
        const messages=(detail.events||[]).filter(e=>e.kind==='message'&&!e.noise&&!e.synthetic&&['user','assistant'].includes(e.role)).slice(-20)
        this.chat.replaceChildren(...messages.map(m=>{const box=el('div','plan-message '+m.role);box.append(el('strong','',m.role==='user'?'你':'AI'),el('p','',m.text));return box}))
        if(!messages.length)this.chat.textContent='该来源暂无可读取的问答正文。你仍可在下方记录计划。'
      }catch(error){if(request===this.request)this.chat.textContent='读取失败：'+error.message}
    }
    renderBranches(){
      const r=this.ledger.root(this.key),active=r.changes.at(-1)?.id
      this.branches.replaceChildren(...r.plans.map(p=>{const b=el('button','plan-branch'+(p.id===active?' active':''));b.type='button';b.append(el('strong','',p.title),el('span','',(p.id===active?'当前计划 · ':'')+p.messages.length+' 条消息'));b.onclick=()=>{this.selected=p.id;this.name.value=p.title;this.body.value=p.body;r.draft={title:p.title,body:p.body,selected:p.id};void this.persist();this.renderBranches()};return b}))
      if(!r.plans.length)this.branches.textContent='保存第一项计划后，这里会长出计划分支。'
      const p=r.plans.find(p=>p.id===this.selected)
      const opened=new Set([...this.result.querySelectorAll('details[open]')].map(n=>n.dataset.key))
      const top=this.result.scrollTop
      this.result.replaceChildren()
      if(p){this.result.append(el('h4','',p.title),el('p','plan-body',p.body));for(const m of p.messages){const box=el('details','plan-record');box.dataset.key=m.key;box.open=opened.has(m.key);box.append(el('summary','',(m.role==='user'?'问题：':'回复：')+m.text.slice(0,65)),el('p','plan-body',m.text));this.result.append(box)}}
      this.result.scrollTop=top
    }
  }
  window.PlanWorkspace=PlanWorkspace
})()
