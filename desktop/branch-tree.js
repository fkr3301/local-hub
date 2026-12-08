/* Local, read-only branch renderer.
 *
 * Nodes come from two clearly separated sources:
 *   platform — real conversations reported by the local observation service.
 *   local    — plan cards and result cards this app records itself.
 * Local cards are drawn with a dashed outline and a "本地" tag so they can never
 * be mistaken for something the platform created.
 *
 * Positions come from the recorded creation relationships only. A new message
 * updates the one card it belongs to; the viewport is never moved for the user.
 */
(() => {
  const NS = 'http://www.w3.org/2000/svg'
  const W = 300, H = 252, DX = 374, DY = 286
  const keyOf = n => `${n.platform}:${n.id}`
  /** A platform session is addressed in the plan table by its session node id. */
  const sessionNodeIdOf = n => `s:${n.platform}:${n.id}`
  /** Card key: local cards use their node id, sessions use their session node id. */
  const cardKeyOf = n => (n.kind === 'session' ? sessionNodeIdOf(n) : n.id)

  /** Merge a platform session subtree with the local cards hung beneath it. */
  function buildModel(root, planTree) {
    const nodes = [], edges = [], seen = new Set()
    let maxDepth = 0, leaf = 0
    const walk = (node, depth, parent) => {
      const isSession = node.kind === 'session'
      const key = cardKeyOf(node)
      if (seen.has(key)) return
      seen.add(key)
      const item = { node, key, kind: node.kind, sessionKey: isSession ? keyOf(node) : node.sourceSessionKey, x: 30 + depth * DX, y: 0, children: [] }
      nodes.push(item)
      maxDepth = Math.max(maxDepth, depth)
      if (parent) { parent.children.push(item); edges.push({ from: parent, to: item, local: !isSession }) }
      // Platform children keep the service's order; local cards follow in creation order.
      for (const child of node.children ?? []) walk({ ...child, kind: 'session' }, depth + 1, item)
      if (planTree) for (const local of planTree.children(key)) walk(local, depth + 1, item)
    }
    walk(root, 0, null)
    const order = [...nodes]
    for (const item of nodes) if (!item.children.length) item.y = 30 + leaf++ * DY
    for (const item of order.reverse()) if (item.children.length) item.y = (item.children[0].y + item.children.at(-1).y) / 2
    return { nodes, edges, width: 60 + maxDepth * DX + W, height: 60 + Math.max(0, leaf - 1) * DY + H }
  }

  /** Layout for a platform-only tree, kept for the existing callers and tests. */
  function layout(root) { return buildModel({ ...root, kind: 'session' }, null) }

  function branchFitScale(viewportWidth, viewportHeight, model, fitAll) {
    if (!fitAll) return 1
    return Math.min(1, (viewportWidth - 38) / model.width, (viewportHeight - 38) / model.height)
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
    /**
     * @param host      container element
     * @param onSelect  called with the clicked node
     * @param labels    status label map
     * @param taskInfo  review info for a platform node
     * @param planTree  PlanTree instance, or null for a platform-only tree
     * @param actions   callbacks for the local plan actions
     */
    constructor(host, onSelect, labels, taskInfo = () => ({}), planTree = null, actions = {}) {
      this.onSelect = onSelect; this.labels = labels
      this.taskInfo = taskInfo; this.planTree = planTree; this.actions = actions
      this.scale = 1; this.x = 0; this.y = 0; this.fitMode = true
      this.host = host; this.model = null; this.signature = ''; this.rootKey = null
      this.cards = new Map()
      this.editor = null
      this.pending = []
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
      this.cardLayer = el('div', 'bt-cards'); this.world.append(this.edges, this.cardLayer)
      this.mini = el('div', 'bt-minimap'); this.mini.append(el('span', '', '全树导航'))
      this.map = svg('svg', { role: 'img', 'aria-label': '分支全貌与当前视野，点击定位' }); this.mini.append(this.map)
      // Shown instead of moving the viewport when something new lands off screen.
      this.locate = el('button', 'bt-locate'); this.locate.type = 'button'; this.locate.hidden = true
      this.locate.addEventListener('click', () => this.jumpToPending())
      this.viewport.append(this.world, el('span', 'bt-hint', '拖动平移 · 滚轮缩放'), this.locate, this.mini)
      host.replaceChildren(this.toolbar, this.viewport)
      let pan = null
      this.viewport.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('button,.bt-minimap,.bt-editor')) return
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

    /* ------------------------------------------------------------- rendering */

    update(root, selected) {
      if (!root) {
        this.model = null; this.signature = ''; this.rootKey = null
        this.cards.clear(); this.cardLayer.replaceChildren(); this.edges.replaceChildren(); this.map.replaceChildren()
        this.count.textContent = ''; this.closeEditor(); this.locate.hidden = true; this.pending = []
        return
      }
      const model = buildModel({ ...root, kind: 'session' }, this.planTree)
      const signature = JSON.stringify(model.nodes.map(n => [n.key, n.x, n.y]))
      const changedRoot = this.rootKey !== sessionNodeIdOf(root)
      const known = new Set(this.cards.keys())
      this.rootKey = sessionNodeIdOf(root); this.model = model
      if (signature !== this.signature) {
        this.signature = signature
        this.edges.setAttribute('width', model.width); this.edges.setAttribute('height', model.height)
        this.edges.replaceChildren(...model.edges.map(({ from: a, to: b, local }) => svg('path', {
          class: local ? 'bt-edge-local' : 'bt-edge-platform',
          d: `M${a.x + W} ${a.y + H / 2} C${a.x + W + 38} ${a.y + H / 2},${b.x - 38} ${b.y + H / 2},${b.x} ${b.y + H / 2}`,
        })))
        // Reuse the existing element for every node still present, so a message
        // update never destroys a card the user is reading or editing.
        const next = new Map()
        for (const item of model.nodes) {
          let card = this.cards.get(item.key)
          if (!card) { card = this.createCard(item); this.cardLayer.append(card) }
          card.style.left = `${item.x}px`; card.style.top = `${item.y}px`
          next.set(item.key, card)
        }
        for (const [key, card] of this.cards) if (!next.has(key)) card.remove()
        this.cards = next
        this.map.setAttribute('viewBox', `0 0 ${model.width} ${model.height}`)
        this.map.replaceChildren(...model.nodes.map(item => svg('rect', {
          class: `bt-mini-node${item.kind === 'session' ? '' : ' local'}`,
          x: item.x, y: item.y, width: W, height: H, rx: 12, 'data-key': item.key,
        })), svg('rect', { class: 'bt-mini-view' }))
      }
      this.paintCards(selected)
      const added = model.nodes.filter(item => !known.has(item.key) && !changedRoot)
      this.count.textContent = `${model.nodes.length} 个节点 · ${model.edges.length} 条连线`
      if (changedRoot) { this.fitMode = true; this.fitAll = false; this.locate.hidden = true; this.pending = [] }
      if (this.fitMode) this.fit(); else this.draw()
      if (added.length) this.offerLocate(added)
      this.keepEditorAttached()
    }

    createCard(item) {
      const card = el('button', `bt-card ${item.kind === 'session' ? 'bt-session' : 'bt-local'}`)
      card.type = 'button'; card.dataset.key = item.key; card.dataset.kind = item.kind
      if (item.kind === 'session') {
        card.append(
          el('span', 'bt-card-meta'), el('strong', 'bt-card-title'), el('span', 'bt-review-status'),
          el('span', 'bt-question'), el('span', 'bt-card-summary'), el('span', 'bt-next'),
          this.branchButton(item.key, '＋计划分支'),
        )
      } else if (item.kind === 'plan') {
        card.append(
          el('span', 'bt-card-meta'), el('strong', 'bt-card-title'), el('span', 'bt-plan-flag'),
          el('span', 'bt-plan-progress'), el('span', 'bt-plan-latest'), el('span', 'bt-plan-body'),
          el('span', 'bt-plan-actions'),
        )
        card.querySelector('.bt-plan-actions').append(
          this.smallButton('设为当前计划', '把后续问答归入这个计划', () => this.actions.setCurrent?.(item.node)),
          this.smallButton('暂停自动归入', '停止把新问答归入计划', () => this.actions.pause?.(item.node)),
          this.smallButton('删除计划', '只移除这张计划卡片，保留其后的记录', () => this.actions.remove?.(item.node)),
          this.branchButton(item.key, '＋计划分支'),
        )
      } else {
        card.append(
          el('span', 'bt-card-meta'), el('strong', 'bt-card-title'), el('span', 'bt-result-status'),
          el('span', 'bt-question'), el('span', 'bt-card-summary'), el('span', 'bt-next'),
          this.branchButton(item.key, '＋计划分支'),
        )
      }
      card.addEventListener('click', event => {
        if (event.target.closest('.bt-card-action')) return
        const current = this.model?.nodes.find(n => n.key === item.key); if (current) this.onSelect(current.node)
      })
      card.addEventListener('focus', () => { if (document.activeElement === card && card.matches(':focus-visible')) this.center(item) })
      return card
    }

    branchButton(nodeKey, text) {
      const b = el('button', 'bt-card-action bt-branch-button', text)
      b.type = 'button'; b.dataset.node = nodeKey
      b.setAttribute('aria-label', '从这个卡片创建计划分支')
      b.addEventListener('click', event => { event.stopPropagation(); this.openEditor(nodeKey) })
      return b
    }

    smallButton(text, label, fn) {
      const b = el('button', 'bt-card-action', text)
      b.type = 'button'; b.setAttribute('aria-label', label)
      b.addEventListener('click', event => { event.stopPropagation(); fn() })
      return b
    }

    paintCards(selected) {
      if (!this.model) return
      const byKey = new Map(this.model.nodes.map(i => [i.key, i.node]))
      for (const [key, card] of this.cards) {
        const n = byKey.get(key); if (!n) continue
        card.classList.toggle('selected', key === selected)
        card.setAttribute('aria-pressed', String(key === selected))
        if (n.kind === 'session') this.paintSession(card, n)
        else if (n.kind === 'plan') this.paintPlan(card, n)
        else this.paintResult(card, n)
      }
      for (const r of this.map.querySelectorAll('.bt-mini-node')) r.classList.toggle('selected', r.dataset.key === selected)
    }

    paintSession(card, n) {
      const status = this.labels[n.status] || n.status || '未知'
      const review = this.taskInfo(n)
      card.querySelector('.bt-card-meta').textContent = `${n.platform} · ${status} · ${n.parentKey ? '平台分支' : '平台主会话'}`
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

    paintPlan(card, n) {
      const tree = this.planTree
      const progress = tree.planProgress(n.id)
      const current = tree.currentEntry(n.sourceSessionKey)
      const isCurrent = !tree.isPaused(n.sourceSessionKey) && current?.planId === n.id
      const paused = tree.isPaused(n.sourceSessionKey) && current?.planId === n.id
      const session = this.sessionTitleOf(n.sourceSessionKey)
      card.querySelector('.bt-card-meta').textContent = `本地计划 · ${session}`
      card.querySelector('.bt-card-title').textContent = n.title
      const flag = card.querySelector('.bt-plan-flag')
      flag.textContent = isCurrent ? '当前计划' : paused ? '已暂停自动归入' : '非当前计划'
      flag.classList.toggle('current', isCurrent)
      flag.classList.toggle('paused', paused)
      card.classList.toggle('is-current', isCurrent)
      const parts = [`${progress.results} 个结果`]
      if (progress.answered) parts.push(`${progress.answered} 已回复`)
      if (progress.waiting) parts.push(`${progress.waiting} 等待回复`)
      if (progress.completed) parts.push(`${progress.completed} 已完成`)
      card.querySelector('.bt-plan-progress').textContent = '进展：' + parts.join(' · ')
      card.querySelector('.bt-plan-latest').textContent = '最新回复：' + (progress.latestReply || '暂无回复')
      const body = [n.change && `要改：${n.change}`, n.steps && `步骤：${n.steps}`, n.acceptance && `验收：${n.acceptance}`].filter(Boolean).join('\n')
      card.querySelector('.bt-plan-body').textContent = body || '未填写改动内容'
      card.title = `${n.title}\n${body}`
    }

    paintResult(card, n) {
      const label = { waiting: '等待回复', replied: '已回复', completed: '已完成' }[n.status] ?? '状态未知'
      card.dataset.status = n.status
      card.querySelector('.bt-card-meta').textContent = `本地记录 · ${n.platform} · ${this.sessionTitleOf(n.sourceSessionKey)}`
      card.querySelector('.bt-card-title').textContent = n.questionText ? n.questionText.slice(0, 60) : '缺少可读取的前置问题'
      const status = card.querySelector('.bt-result-status')
      status.textContent = label
      status.classList.toggle('waiting', n.status === 'waiting')
      status.classList.toggle('completed', n.status === 'completed')
      card.querySelector('.bt-question').textContent = '问题：' + (n.questionText || '此片段未提供前置问题')
      const reply = n.answers.map(a => a.text).filter(t => String(t).trim() !== '')
      card.querySelector('.bt-card-summary').textContent = '回复：' + (reply.length ? reply.at(-1) : '尚未读取到回复')
      card.querySelector('.bt-next').textContent = n.status === 'waiting' ? '等待 AI 回复' : n.status === 'completed' ? '已完成，可验收或继续分叉' : '已回复，尚未确认完成'
      card.title = `${n.questionText || '缺少前置问题'}\n\n${reply.join('\n\n')}`
    }

    sessionTitleOf(sessionKey) {
      const node = this.model?.nodes.find(item => item.kind === 'session' && keyOf(item.node) === sessionKey)
      return node ? (node.node.title || '未命名会话') : sessionKey
    }

    /** The plan table's session key for a card, whichever kind of card it is. */
    sourceSessionKeyOfItem(item) {
      return item.kind === 'session' ? keyOf(item.node) : item.node.sourceSessionKey
    }

    /* ------------------------------------------------------- inline editor */

    /** Open the plan editor beside the card that was clicked. */
    openEditor(nodeKey) {
      const item = this.model?.nodes.find(n => n.key === nodeKey)
      if (!item || !this.planTree) return
      this.closeEditor()
      const draft = this.planTree.getDraft(nodeKey)
      const sourceSessionKey = this.sourceSessionKeyOfItem(item)
      const form = el('form', 'bt-editor')
      form.setAttribute('aria-label', '新建计划分支')
      form.append(el('h3', '', '从这张卡片延伸计划分支'))
      form.append(el('p', 'note', `分支起点：${item.kind === 'session' ? (item.node.title || '未命名会话') : (item.node.title || item.node.questionText || '结果卡片')}`))
      const field = (label, name, rows, placeholder) => {
        const wrap = el('label', 'bt-editor-field')
        wrap.append(el('span', '', label))
        const input = rows > 1 ? el('textarea', '') : el('input', '')
        if (rows > 1) input.rows = rows
        else input.type = 'text'
        input.name = name; input.placeholder = placeholder; input.value = draft[name] ?? ''
        wrap.append(input)
        form.append(wrap)
        return input
      }
      const title = field('计划名称', 'title', 1, '例如：改成用 DMA 刷新屏幕')
      const change = field('需要修改的内容', 'change', 2, '要改什么')
      const steps = field('具体步骤', 'steps', 3, '一步步怎么做')
      const acceptance = field('预期结果或验收要求', 'acceptance', 2, '怎样算完成')
      const check = el('label', 'bt-editor-check')
      const box = el('input', ''); box.type = 'checkbox'; box.checked = draft.setCurrent !== false
      check.append(box, el('span', '', '设为当前计划（后续问答自动归入）'))
      form.append(check)
      const message = el('p', 'bt-editor-message')
      const actions = el('div', 'bt-editor-actions')
      const save = el('button', 'action-button primary', '保存计划到本机'); save.type = 'submit'
      const cancel = el('button', 'action-button', '取消'); cancel.type = 'button'
      cancel.addEventListener('click', () => this.closeEditor())
      actions.append(save, cancel)
      form.append(message, actions)
      form.append(el('p', 'note', '计划只保存在本机，用于组织和记录。保存不会发送给 AI，也不会让 AI 开始执行；需要执行时请到原会话发送。'))
      const persist = () => { this.planTree.setDraft(nodeKey, { title: title.value, change: change.value, steps: steps.value, acceptance: acceptance.value, setCurrent: box.checked }) }
      for (const input of [title, change, steps, acceptance]) input.addEventListener('input', persist)
      box.addEventListener('change', persist)
      form.addEventListener('submit', async event => {
        event.preventDefault()
        if (title.value.trim() === '') { message.textContent = '请填写计划名称'; title.focus(); return }
        try {
          await this.actions.createPlan?.({
            parentId: nodeKey,
            sourceSessionKey,
            title: title.value, change: change.value, steps: steps.value, acceptance: acceptance.value,
            setCurrent: box.checked,
          })
          this.planTree.clearDraft(nodeKey)
          await this.planTree.save()
          this.closeEditor()
        } catch (error) {
          message.textContent = '保存失败：' + (error instanceof Error ? error.message : String(error))
        }
      })
      form.addEventListener('keydown', event => { event.stopPropagation(); if (event.key === 'Escape') this.closeEditor() })
      this.editor = { form, nodeKey }
      this.cardLayer.append(form)
      this.keepEditorAttached()
      title.focus()
    }

    closeEditor() {
      if (!this.editor) return
      this.editor.form.remove()
      this.editor = null
    }

    /** Keep the editor beside its card without disturbing what the user typed. */
    keepEditorAttached() {
      if (!this.editor || !this.model) return
      const item = this.model.nodes.find(n => n.key === this.editor.nodeKey)
      if (!item) { this.closeEditor(); return }
      this.editor.form.style.left = `${item.x + W + 14}px`
      this.editor.form.style.top = `${item.y}px`
    }

    /* ------------------------------------------------------ off-screen hint */

    /** A new card outside the viewport gets a hint; the view is never moved. */
    offerLocate(items) {
      const offscreen = items.filter(item => !this.isVisible(item))
      if (!offscreen.length) return
      this.pending = offscreen
      this.locate.hidden = false
      this.locate.textContent = offscreen.length === 1
        ? '有 1 张新卡片在视野外 · 点击定位'
        : `有 ${offscreen.length} 张新卡片在视野外 · 点击定位`
    }

    isVisible(item) {
      const left = item.x * this.scale + this.x, top = item.y * this.scale + this.y
      return left + W * this.scale > 0 && top + H * this.scale > 0
        && left < this.viewport.clientWidth && top < this.viewport.clientHeight
    }

    jumpToPending() {
      const item = this.pending?.[0]
      if (!item) { this.locate.hidden = true; return }
      this.pending = this.pending.slice(1)
      this.center(item)
      if (!this.pending.length) this.locate.hidden = true
      else this.locate.textContent = `还有 ${this.pending.length} 张新卡片在视野外 · 点击定位`
    }

    /* --------------------------------------------------------- viewport */

    fit() {
      if (!this.model || this.viewport.clientWidth === 0 || this.viewport.clientHeight === 0) return
      this.scale = branchFitScale(this.viewport.clientWidth, this.viewport.clientHeight, this.model, this.fitAll)
      this.x = this.fitAll ? (this.viewport.clientWidth - this.model.width * this.scale) / 2 : Math.max(20, (this.viewport.clientWidth - this.model.width * this.scale) / 2)
      this.y = this.fitAll ? (this.viewport.clientHeight - this.model.height * this.scale) / 2 : this.viewport.clientHeight / 2 - (this.model.nodes[0].y + H / 2) * this.scale
      this.draw()
    }

    zoom(factor, x = this.viewport.clientWidth / 2, y = this.viewport.clientHeight / 2) {
      const next = Math.min(2, Math.max(.025, this.scale * factor))
      this.x = x - (x - this.x) * next / this.scale; this.y = y - (y - this.y) * next / this.scale
      this.scale = next; this.fitMode = false; this.draw()
    }

    center(item) {
      this.fitMode = false
      this.x = this.viewport.clientWidth / 2 - (item.x + W / 2) * this.scale
      this.y = this.viewport.clientHeight / 2 - (item.y + H / 2) * this.scale
      this.draw()
    }

    draw() {
      this.world.style.transform = `translate(${this.x}px,${this.y}px) scale(${this.scale})`
      for (const [key, card] of this.cards) {
        const item = this.model?.nodes.find(n => n.key === key); if (!item) continue
        const left = item.x * this.scale + this.x, top = item.y * this.scale + this.y
        card.hidden = left + W * this.scale < -150 || top + H * this.scale < -150 || left > this.viewport.clientWidth + 150 || top > this.viewport.clientHeight + 150
      }
      this.zoomLabel.textContent = `${Math.round(this.scale * 100)}%`
      const view = this.map.querySelector('.bt-mini-view')
      if (view) for (const [k, v] of Object.entries({ x: -this.x / this.scale, y: -this.y / this.scale, width: this.viewport.clientWidth / this.scale, height: this.viewport.clientHeight / this.scale })) view.setAttribute(k, v)
      this.keepEditorAttached()
    }
  }

  // Publish on both targets: a vm sandbox exposes `window` but not `globalThis`,
  // while a plain Node import has no `window` at all.
  const target = typeof globalThis !== 'undefined' ? globalThis : window
  for (const scope of new Set([target, typeof window !== 'undefined' ? window : null].filter(Boolean))) {
    scope.BranchTree = BranchTree
    scope.layoutBranches = layout
    scope.buildBranchModel = buildModel
    scope.branchFitScale = branchFitScale
  }
})()
