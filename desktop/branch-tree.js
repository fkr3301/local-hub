/* Local, read-only branch renderer. Nodes are sessions; edges are recorded parent links. */
(() => {
  const NS = 'http://www.w3.org/2000/svg'
  const W = 300, H = 252, DX = 374, DY = 286
  const keyOf = n => `${n.platform}:${n.id}`
  function layout(root) {
    const nodes=[], edges=[], seen=new Set(), stack=[{node:root,depth:0,parent:null}], order=[]
    let maxDepth=0, leaf=0
    while(stack.length){
      const entry=stack.pop(), key=keyOf(entry.node)
      if(seen.has(key))continue
      seen.add(key)
      const item={node:entry.node,key,x:30+entry.depth*DX,y:0,children:[]}
      nodes.push(item);order.push(item);maxDepth=Math.max(maxDepth,entry.depth)
      if(entry.parent){entry.parent.children.push(item);edges.push({from:entry.parent,to:item})}
      for(const child of [...(entry.node.children||[])].reverse())stack.push({node:child,depth:entry.depth+1,parent:item})
    }
    for(const item of nodes)if(!item.children.length)item.y=30+leaf++*DY
    for(const item of order.reverse())if(item.children.length)item.y=(item.children[0].y+item.children.at(-1).y)/2
    return {nodes,edges,width:60+maxDepth*DX+W,height:60+Math.max(0,leaf-1)*DY+H}
  }
  const el = (tag, cls, text) => {
    const n = document.createElement(tag); n.className = cls
    if (text !== undefined) n.textContent = text
    return n
  }
  const svg = (tag, attrs) => {
    const n = document.createElementNS(NS, tag)
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v)
    return n
  }
  class BranchTree {
    constructor(host, onSelect, labels, taskInfo = () => ({})) {
      this.onSelect = onSelect; this.labels = labels
      this.taskInfo = taskInfo
      this.scale = 1; this.x = 0; this.y = 0; this.fitMode = true
      this.host = host; this.model = null; this.signature = ''
      this.toolbar = el('div', 'bt-toolbar')
      this.count = el('span', 'bt-count')
      const controls = el('div', 'bt-controls')
      const button = (text, label, fn) => { const b = el('button', 'bt-control', text); b.type = 'button'; b.setAttribute('aria-label', label); b.addEventListener('click', fn); controls.append(b); return b }
      button('−', '缩小分支树', () => this.zoom(1 / 1.2))
      this.zoomLabel = el('span', 'bt-zoom', '100%'); controls.append(this.zoomLabel)
      button('+', '放大分支树', () => this.zoom(1.2))
      button('查看全树', '缩放到整棵分支树', () => { this.fitMode = true; this.fitAll = true; this.fit() })
      button('易读布局', '恢复易读的节点布局', () => { this.fitMode = true; this.fitAll = false; this.fit() })
      button('1:1', '按原始大小阅读节点', () => this.zoom(1 / this.scale))
      this.toolbar.append(this.count, controls)
      this.viewport = el('div', 'bt-viewport'); this.viewport.tabIndex = 0
      this.viewport.setAttribute('role', 'region'); this.viewport.setAttribute('aria-label', '对话分支树。拖动平移，滚轮缩放，方向键移动视野。')
      this.world = el('div', 'bt-world')
      this.edges = svg('svg', { class: 'bt-edges', 'aria-hidden': 'true' })
      this.cards = el('div', 'bt-cards'); this.world.append(this.edges, this.cards)
      this.mini = el('div', 'bt-minimap'); this.mini.append(el('span', '', '全树导航'))
      this.map = svg('svg', { role: 'img', 'aria-label': '分支全貌与当前视野，点击定位' }); this.mini.append(this.map)
      this.viewport.append(this.world, el('span', 'bt-hint', '拖动平移 · 滚轮缩放'), this.mini)
      host.replaceChildren(this.toolbar, this.viewport)
      let pan = null
      this.viewport.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('button,.bt-minimap')) return
        pan = { x: e.clientX, y: e.clientY, left: this.x, top: this.y }; this.fitMode = false
        this.viewport.setPointerCapture(e.pointerId)
      })
      this.viewport.addEventListener('pointermove', e => { if (pan) { this.x = pan.left + e.clientX - pan.x; this.y = pan.top + e.clientY - pan.y; this.draw() } })
      const stop = () => { pan = null }
      this.viewport.addEventListener('pointerup', stop); this.viewport.addEventListener('pointercancel', stop)
      this.viewport.addEventListener('wheel', e => { e.preventDefault(); const r = this.viewport.getBoundingClientRect(); this.zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top) }, { passive: false })
      this.viewport.addEventListener('keydown', e => {
        if (e.target !== this.viewport) return
        const move = { ArrowLeft: [50, 0], ArrowRight: [-50, 0], ArrowUp: [0, 50], ArrowDown: [0, -50] }[e.key]
        if (move) { e.preventDefault(); this.fitMode = false; this.x += move[0]; this.y += move[1]; this.draw() }
      })
      this.map.addEventListener('pointerdown', e => {
        e.stopPropagation(); if (!this.model) return
        const matrix = this.map.getScreenCTM(); if (!matrix) return
        const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse())
        this.fitMode = false; this.x = this.viewport.clientWidth / 2 - p.x * this.scale; this.y = this.viewport.clientHeight / 2 - p.y * this.scale; this.draw()
      })
      new ResizeObserver(() => this.fitMode ? this.fit() : this.draw()).observe(this.viewport)
    }
    update(root, selected) {
      if (!root) { this.model = null; this.signature = ''; this.rootKey = null; this.cards.replaceChildren(); this.edges.replaceChildren(); this.map.replaceChildren(); this.count.textContent = ''; return }
      const model = layout(root)
      const signature = JSON.stringify(model.nodes.map(n => [n.key, n.x, n.y]))
      const changedRoot = this.rootKey !== keyOf(root)
      this.rootKey = keyOf(root); this.model = model
      if (signature === this.signature) {
        this.paintCards(selected)
      } else {
        this.signature = signature
        this.edges.setAttribute('width', model.width); this.edges.setAttribute('height', model.height)
        this.edges.replaceChildren(...model.edges.map(({ from: a, to: b }) => svg('path', { d: `M${a.x + W} ${a.y + H / 2} C${a.x + W + 38} ${a.y + H / 2},${b.x - 38} ${b.y + H / 2},${b.x} ${b.y + H / 2}` })))
        this.cards.replaceChildren(...model.nodes.map(item => {
          const card = el('button', 'bt-card'); card.type = 'button'; card.dataset.key = item.key
          card.style.left = `${item.x}px`; card.style.top = `${item.y}px`
          card.append(el('span', 'bt-card-meta'), el('strong', 'bt-card-title'), el('span', 'bt-review-status'), el('span', 'bt-question'), el('span', 'bt-card-summary'), el('span', 'bt-next'))
          card.addEventListener('click', () => { const current = this.model.nodes.find(n => n.key === item.key); if (current) this.onSelect(current.node) })
          card.addEventListener('focus', () => { if (document.activeElement === card && card.matches(':focus-visible')) this.center(item) })
          return card
        }))
        this.map.setAttribute('viewBox', `0 0 ${model.width} ${model.height}`)
        this.map.replaceChildren(...model.nodes.map(item => svg('rect', { class: 'bt-mini-node', x: item.x, y: item.y, width: W, height: H, rx: 12, 'data-key': item.key })), svg('rect', { class: 'bt-mini-view' }))
        this.paintCards(selected)
      }
      this.count.textContent = `${model.nodes.length} 个会话 · ${model.edges.length} 条分支`
      if (changedRoot) { this.fitMode = true; this.fitAll = false }
      if (this.fitMode) this.fit(); else this.draw()
    }
    paintCards(selected) {
      const byKey = new Map(this.model.nodes.map(i => [i.key, i.node]))
      for (const card of this.cards.children) {
        const n = byKey.get(card.dataset.key)
        card.classList.toggle('selected', card.dataset.key === selected)
        card.setAttribute('aria-pressed', String(card.dataset.key === selected))
        const status = this.labels[n.status] || n.status || '未知'
        const review = this.taskInfo(n)
        card.querySelector('.bt-card-meta').textContent = `${n.platform} · ${status} · ${n.parentKey ? '分支' : '主会话'}`
        card.classList.toggle('needs-review', Boolean(review.pending))
        card.querySelector('.bt-review-status').textContent = review.label || status
        card.dataset.status = n.status || ''
        card.querySelector('.bt-card-title').textContent = n.title || '未命名会话'
        const question = n.summary?.user?.text || '暂无可读取的问题原文'
        const summary = n.summary?.assistant?.text || '暂无可读取的回复'
        card.querySelector('.bt-question').textContent = '问题：' + question
        card.querySelector('.bt-card-summary').textContent = '最近回复：' + summary
        card.querySelector('.bt-next').textContent = '我的下一步：' + (review.next || '查看详情')
        card.title = `${n.title || '未命名会话'}\n${status}\n${String(summary).slice(0, 350)}`
      }
      for (const r of this.map.querySelectorAll('.bt-mini-node')) r.classList.toggle('selected', r.dataset.key === selected)
    }
    fit() {
      if (!this.model || this.viewport.clientWidth === 0 || this.viewport.clientHeight === 0) return
      this.scale = Math.min(1, (this.viewport.clientWidth - 38) / this.model.width, (this.viewport.clientHeight - 38) / this.model.height)
      if (!this.fitAll) this.scale = Math.max(.65, this.scale)
      this.x = this.fitAll ? (this.viewport.clientWidth - this.model.width * this.scale) / 2 : Math.max(20, (this.viewport.clientWidth - this.model.width * this.scale) / 2)
      this.y = this.fitAll ? (this.viewport.clientHeight - this.model.height * this.scale) / 2 : this.viewport.clientHeight / 2 - (this.model.nodes[0].y + H / 2) * this.scale
      this.draw()
    }
    zoom(factor, x = this.viewport.clientWidth / 2, y = this.viewport.clientHeight / 2) {
      const next = Math.min(2, Math.max(.025, this.scale * factor))
      this.x = x - (x - this.x) * next / this.scale; this.y = y - (y - this.y) * next / this.scale
      this.scale = next; this.fitMode = false; this.draw()
    }
    center(item) { this.fitMode = false; this.x = this.viewport.clientWidth / 2 - (item.x + W / 2) * this.scale; this.y = this.viewport.clientHeight / 2 - (item.y + H / 2) * this.scale; this.draw() }
    draw() {
      this.world.style.transform = `translate(${this.x}px,${this.y}px) scale(${this.scale})`
      for(const card of this.cards.children){
        const left=Number.parseFloat(card.style.left)*this.scale+this.x, top=Number.parseFloat(card.style.top)*this.scale+this.y
        card.hidden=left+W*this.scale < -150 || top+H*this.scale < -150 || left > this.viewport.clientWidth+150 || top > this.viewport.clientHeight+150
      }
      this.zoomLabel.textContent = `${Math.round(this.scale * 100)}%`
      const view = this.map.querySelector('.bt-mini-view')
      if (view) for (const [k, v] of Object.entries({ x: -this.x / this.scale, y: -this.y / this.scale, width: this.viewport.clientWidth / this.scale, height: this.viewport.clientHeight / this.scale })) view.setAttribute(k, v)
    }
  }
  window.BranchTree = BranchTree
  window.layoutBranches = layout
})()
