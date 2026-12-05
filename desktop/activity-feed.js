(() => {
  class ActivityFeed {
    constructor(store,api,onSelect,onMessages=async()=>{}) {
      this.store=store;this.api=api;this.onMessages=onMessages;this.onSelect=onSelect;this.busy=false;this.limit=50;this.pending=0
      this.data=JSON.parse(store.getItem('activity-feed-v1') || '{"cursor":0,"epoch":null,"events":[]}')
      this.list=document.querySelector('#activity-list');this.notice=document.querySelector('#activity-new');this.status=document.querySelector('#activity-state')
      this.notice.addEventListener('click',()=>{this.pending=0;this.limit=50;this.render();this.list.scrollTop=0})
      document.querySelector('#activity-more').addEventListener('click',()=>{const top=this.list.scrollTop;this.limit+=50;this.render();this.list.scrollTop=top})
      this.render()
      if(!api.getEvents){this.status.textContent='当前服务暂不支持动态接口';return}
      api.onActivity?.(()=>void this.sync())
      this.timer=setInterval(()=>void this.sync(),5000)
      void this.sync()
    }
    async sync() {
      if(this.busy)return
      this.busy=true
      try {
        let page
        do {
          page=await this.api.getEvents(this.data.cursor,this.data.epoch)
          if(page.error)throw Error(page.error)
          const map=new Map(this.data.events.map(e=>[e.epoch+':'+e.id,e]))
          let added=0
          const timelines=new Map()
          for(const event of page.events){
            const key=page.epoch+':'+event.id
            if(map.has(key))continue
            map.set(key,{...event,epoch:page.epoch});added++
            if(event.message){
              const timelineKey='timeline:'+event.platform+':'+event.sessionId
              if(!timelines.has(timelineKey))timelines.set(timelineKey,new Map(JSON.parse(this.store.getItem(timelineKey)||'[]').map(e=>[e.id,e])))
              const events=timelines.get(timelineKey), old=events.get(event.message.id)
              events.set(event.message.id,{...old,...event.message,kind:'message'})
            }
          }
          for(const [key,events] of timelines)await this.store.setItem(key,JSON.stringify([...events.values()]))
          await this.onMessages(page.events)
          const next={epoch:page.epoch,cursor:page.cursor,events:[...map.values()].slice(-5000),gap:this.data.gap || page.reset || (!this.data.epoch && page.retainedFrom>1)}
          await this.store.setItem('activity-feed-v1',JSON.stringify(next))
          const empty=this.data.events.length===0
          this.data=next
          if(empty)this.render();else if(added){this.pending+=added;this.notice.hidden=false;this.notice.textContent=`有 ${this.pending} 条新动态 · 点击查看`;this.count()}
        } while(page.hasMore)
        this.status.textContent=page.initialized===false ? '正在建立初始基线，旧消息不会批量通知…' : this.data.gap ? '已恢复连接；部分较早事件已超出服务保留范围，请到原会话核对。' : '已连接 · 只记录启用后的变化 · 最近保留 5000 条动态'
      } catch(error) {this.status.textContent='动态暂未同步，恢复后自动补齐：'+error.message}
      finally {this.busy=false}
    }
    count(){document.querySelector('#activity-count').textContent=`· ${this.data.events.length} 条${this.pending ? ' · 有更新' : ''}`}
    render() {
      this.count();this.notice.hidden=this.pending===0
      const labels={'message.created':'新消息','message.updated':'消息修改',status:'状态变化',session:'新会话'}
      const rows=this.data.events.slice(-this.limit).reverse()
      this.list.replaceChildren(...rows.map(event=>{
        const button=document.createElement('button');button.type='button';button.className='activity-item'
        const meta=document.createElement('span');meta.textContent=new Date(event.at).toLocaleString('zh-CN')+' · '+event.platform+' · '+(labels[event.type]||event.type)
        const title=document.createElement('strong');title.textContent=event.title || event.sessionId
        const body=document.createElement('p');body.textContent=event.message ? (event.message.role==='user'?'你：':'AI：')+event.message.text.slice(0,500) : '状态：'+event.status
        button.append(meta,title,body)
        button.addEventListener('click',()=>this.onSelect(event));return button
      }))
      document.querySelector('#activity-more').hidden=this.limit>=this.data.events.length
    }
  }
  window.ActivityFeed=ActivityFeed
})()
