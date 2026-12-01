const storageKey = 'work-observation-sidebar-v1'
const statusLabels = {
  running: '运行中',
  failed: '失败',
  interrupted: '已中断',
  blocked: '阻塞',
  waiting: '待确认',
  stale: '久未更新',
  unfinished: '未完成',
  completed: '已完成',
  ended: '已结束',
  recent: '最近活动',
}

const saved = (() => {
  try { return JSON.parse(localStorage.getItem(storageKey) ?? '{}') } catch { return {} }
})()

const state = {
  snapshot: null,
  service: { connected: false, stale: false, error: null, lastSnapshotAt: null },
  window: { expanded: false, pinned: false },
  filter: saved.filter === 'all' ? 'all' : 'attention',
  selectedKey: saved.selectedKey ?? null,
  expandedPlatforms: new Set(saved.expandedPlatforms ?? ['codex', 'dsh', 'qoder', 'workbuddy']),
  expandedNodes: new Set(saved.expandedNodes ?? []),
  knownNodes: new Set(),
  treeScroll: 0,
}

const tree = document.querySelector('#tree')
const content = document.querySelector('#content')
const treeView = document.querySelector('#tree-view')
const detailView = document.querySelector('#detail-view')
const emptyState = document.querySelector('#empty-state')
const syncState = document.querySelector('#sync-state')
const serviceBanner = document.querySelector('#service-banner')
const summaryCount = document.querySelector('#summary-count')
const filterAttention = document.querySelector('#filter-attention')
const filterAll = document.querySelector('#filter-all')
const pinButton = document.querySelector('#pin-button')

function saveState() {
  localStorage.setItem(storageKey, JSON.stringify({
    filter: state.filter,
    selectedKey: state.selectedKey,
    expandedPlatforms: [...state.expandedPlatforms],
    expandedNodes: [...state.expandedNodes],
  }))
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function formatTime(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '时间未知'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

function badge(status) {
  return element('span', `badge ${statusLabels[status] ? status : 'neutral'}`, statusLabels[status] ?? status ?? '未知')
}

function nodeKey(node) {
  return `${node.platform}:${node.id}`
}

function visibleNode(node) {
  const children = node.children.map(visibleNode).filter(Boolean)
  const include = state.filter === 'all'
    || node.aggregate.attentionCount > 0
    || node.aggregate.running > 0
    || children.length > 0
  return include ? { ...node, children } : null
}

function rememberNodes(nodes) {
  for (const node of nodes) {
    const key = nodeKey(node)
    if (!state.knownNodes.has(key)) {
      state.knownNodes.add(key)
      if (node.aggregate.attentionCount > 0 || node.aggregate.running > 0) state.expandedNodes.add(key)
    }
    rememberNodes(node.children)
  }
}

/** Flatten a session's assistant branches in display order, keeping depth. */
function flattenBranches(node, depth, out = []) {
  for (const child of node.children) {
    out.push({ node: child, depth })
    flattenBranches(child, depth + 1, out)
  }
  return out
}

/** One assistant branch: a small chip hanging to the right of its session card. */
function renderBranchChip(entry) {
  const key = nodeKey(entry.node)
  const chip = element('button', `branch-chip${state.selectedKey === key ? ' selected' : ''}`)
  chip.type = 'button'
  chip.dataset.depth = String(Math.min(entry.depth, 4))
  if (entry.node.aggregate.attentionCount > 0) chip.classList.add('attention')
  chip.append(element('span', 'chip-arrow', '→'))
  chip.append(element('span', 'chip-title', entry.node.title))
  chip.append(element('span', 'chip-meta', statusLabels[entry.node.status] ?? entry.node.status ?? ''))
  chip.title = entry.node.title
  chip.addEventListener('click', event => {
    event.stopPropagation()
    selectNode(entry.node)
  })
  return chip
}

/** One execution step of the conversation (your words / AI reply / tool / break point). */
function renderFlowChip(step, node) {
  const chip = element('button', 'branch-chip flow-chip')
  chip.type = 'button'
  chip.dataset.kind = String(step.kind ?? 'step')
  if (step.mine === true) chip.classList.add('mine')
  if (step.status === 'failed' || step.kind === 'abort') chip.classList.add('attention')
  chip.append(element('span', 'chip-arrow', '→'))
  chip.append(element('span', 'chip-step', step.label ?? step.kind ?? ''))
  if (typeof step.detail === 'string' && step.detail !== '') {
    chip.append(element('span', 'chip-detail', step.detail.length > 70 ? `${step.detail.slice(0, 70)}…` : step.detail))
  }
  chip.title = step.detail ?? step.label ?? ''
  chip.addEventListener('click', event => {
    event.stopPropagation()
    selectNode(node)
  })
  return chip
}

/**
 * One root conversation as a horizontal lane: the card on the left, its
 * execution steps (and assistant branches) flowing to the right. The chain is a
 * wrapping flex row, so widening the panel reveals more of it.
 */
function renderLane(node) {
  const key = nodeKey(node)
  const lane = element('div', 'branch-lane')
  lane.dataset.selected = state.selectedKey === key ? 'true' : 'false'

  const card = element('div', 'branch-card')
  card.tabIndex = 0
  card.setAttribute('role', 'button')
  card.setAttribute('aria-label', `${node.title}，${statusLabels[node.status] ?? node.status}`)

  const head = element('div', 'branch-head')
  const toggle = element('button', 'branch-toggle', node.children.length === 0 ? '' : state.expandedNodes.has(key) ? '▾' : '▸')
  toggle.type = 'button'
  toggle.disabled = node.children.length === 0
  toggle.setAttribute('aria-label', state.expandedNodes.has(key) ? '收起分支' : '展开分支')
  toggle.addEventListener('click', event => {
    event.stopPropagation()
    if (state.expandedNodes.has(key)) state.expandedNodes.delete(key)
    else state.expandedNodes.add(key)
    saveState()
    renderTree()
  })
  head.append(toggle)
  head.append(element('div', 'branch-title', node.title))
  card.append(head)

  const meta = element('div', 'branch-meta')
  meta.append(badge(node.status))
  if (node.aggregate.attentionCount > 0) meta.append(element('span', 'attention-count', `${node.aggregate.attentionCount} 项关注`))
  if (node.aggregate.total > 1) meta.append(element('span', '', `${node.aggregate.total} 个会话`))
  card.append(meta)

  card.addEventListener('click', () => selectNode(node))
  card.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      selectNode(node)
    }
  })
  lane.append(card)

  const chain = element('div', 'branch-chain')
  const flow = Array.isArray(node.flow) ? node.flow : []
  for (const step of flow) chain.append(renderFlowChip(step, node))
  // Platforms with a thin step list still answer the two questions that matter.
  const hasUser = flow.some(step => step.mine === true)
  const hasReply = flow.some(step => step.kind === 'message' || step.kind === 'assistant' || step.kind === 'task')
  const userText = node.summary?.user?.text
  const assistantText = node.summary?.assistant?.text
  if (!hasUser && typeof userText === 'string' && userText !== '') {
    chain.append(renderFlowChip({ kind: 'user', label: '你说', detail: userText, mine: true, status: 'idle' }, node))
  }
  if (!hasReply && typeof assistantText === 'string' && assistantText !== '') {
    chain.append(renderFlowChip({ kind: 'assistant', label: 'AI', detail: assistantText, status: 'idle' }, node))
  }
  if (node.children.length > 0 && state.expandedNodes.has(key)) {
    for (const entry of flattenBranches(node, 1)) chain.append(renderBranchChip(entry))
  }
  lane.append(chain)
  return lane
}

function renderTree() {
  if (state.snapshot === null) return
  const scrollTop = content.scrollTop
  const previous = new Map()
  for (const platform of state.snapshot.platforms) {
    const collect = nodes => {
      for (const node of nodes) {
        previous.set(nodeKey(node), node)
        collect(node.children)
      }
    }
    collect(platform.sessions)
  }
  rememberNodes(previous.values())

  tree.replaceChildren()
  let visiblePlatforms = 0
  for (const platform of state.snapshot.platforms) {
    const sessions = platform.sessions.map(visibleNode).filter(Boolean)
    if (sessions.length === 0) continue
    visiblePlatforms += 1
    const section = element('section', 'platform')
    const header = element('button', 'platform-header')
    header.type = 'button'
    const open = state.expandedPlatforms.has(platform.id)
    header.append(element('span', 'platform-name', platform.label))
    header.append(element('span', 'platform-counts', `${platform.counts.total} 会话 · ${platform.counts.running} 运行 · ${platform.counts.attention} 关注`))
    header.addEventListener('click', () => {
      if (state.expandedPlatforms.has(platform.id)) state.expandedPlatforms.delete(platform.id)
      else state.expandedPlatforms.add(platform.id)
      saveState()
      renderTree()
    })
    section.append(header)
    if (open) {
      const body = element('div', 'platform-body')
      for (const node of sessions) body.append(renderLane(node))
      section.append(body)
    }
    tree.append(section)
  }

  emptyState.hidden = visiblePlatforms !== 0
  summaryCount.textContent = `${state.snapshot.counts.total} 会话 · ${state.snapshot.counts.attention} 关注`
  content.scrollTop = scrollTop
}

function selectNode(node) {
  state.selectedKey = nodeKey(node)
  state.treeScroll = content.scrollTop
  saveState()
  renderTree()
  treeView.hidden = true
  detailView.hidden = false
  content.scrollTop = 0
  void loadDetail(node)
}

async function loadDetail(node) {
  const article = document.querySelector('#detail')
  article.replaceChildren(element('p', 'note', '正在读取会话详情…'))
  try {
    const detail = await window.desktopApi.getDetail(node.platform, node.id)
    renderDetail(detail)
  } catch (error) {
    article.replaceChildren(element('p', 'note', `读取详情失败：${error instanceof Error ? error.message : String(error)}`))
  }
}

function messageCard(label, text, kind) {
  const card = element('div', `message-card ${kind}`)
  card.append(element('span', 'label', label))
  card.append(element('span', '', text))
  return card
}

function renderDetail(detail) {
  const article = document.querySelector('#detail')
  const session = detail.session ?? {}
  article.replaceChildren()
  article.append(element('h2', '', session.title ?? '未命名会话'))
  const sub = element('div', 'detail-sub')
  sub.append(badge(session.status))
  sub.append(document.createTextNode(` ${session.platform ?? ''} · 更新于 ${formatTime(session.updatedAt)}`))
  article.append(sub)

  const summary = session.summary ?? {}
  if (summary.user?.text) {
    const section = element('section', 'detail-section')
    section.append(element('h3', '', '你最近的要求'))
    section.append(messageCard('你说', summary.user.text, 'user'))
    article.append(section)
  }
  if (summary.assistant?.text) {
    const section = element('section', 'detail-section')
    section.append(element('h3', '', 'AI 最新回复'))
    section.append(messageCard('AI 回复', summary.assistant.text, 'assistant'))
    article.append(section)
  }

  if (session.attention?.reasons?.length) {
    const section = element('section', 'detail-section')
    section.append(element('h3', '', '需要关注'))
    const list = element('ul', 'reason-list')
    for (const reason of session.attention.reasons) list.append(element('li', '', reason))
    section.append(list)
    article.append(section)
  }

  const evidenceId = detail.observation?.evidenceId
  const evidence = evidenceId ? (detail.events ?? []).find(event => event.id === evidenceId) : null
  if (session.attention) {
    const section = element('section', 'detail-section')
    section.append(element('h3', '', '判断依据'))
    section.append(evidence
      ? messageCard('原文依据', evidence.text, 'problem')
      : element('p', 'note', '当前提醒来自状态记录，没有可定位的聊天原句。'))
    article.append(section)
  }

  const navigation = detail.navigation ?? { url: null, label: '复制定位信息', note: '尚未接通该平台指定历史会话的打开入口。' }
  const actions = element('div', 'detail-actions')
  if (navigation.url) {
    const open = element('button', 'action-button primary', navigation.label ?? '打开原会话')
    open.type = 'button'
    open.addEventListener('click', () => {
      void window.desktopApi.openExternal(navigation.url).catch(error => {
        alert(`打开失败：${error instanceof Error ? error.message : String(error)}`)
      })
    })
    actions.append(open)
  }
  const copy = element('button', 'action-button', '复制定位信息')
  copy.type = 'button'
  copy.addEventListener('click', () => {
    const lines = [
      `标题：${session.title ?? ''}`,
      `平台：${session.platform ?? ''}`,
      `会话编号：${session.id ?? ''}`,
      `时间：${formatTime(session.updatedAt)}`,
      summary.user?.text ? `我的要求：${summary.user.text}` : '',
      summary.assistant?.text ? `AI 回复：${summary.assistant.text}` : '',
      evidence?.text ? `问题原句：${evidence.text}` : '',
    ].filter(Boolean)
    void window.desktopApi.copyText(lines.join('\n'))
    copy.textContent = '已复制'
    setTimeout(() => { copy.textContent = '复制定位信息' }, 1200)
  })
  actions.append(copy)
  article.append(actions)
  article.append(element('p', 'note', navigation.note ?? ''))

  const events = (detail.events ?? []).filter(event => event.kind === 'message' && !event.noise).slice(-40)
  if (events.length > 0) {
    const section = element('section', 'detail-section')
    section.append(element('h3', '', '最近原文'))
    const list = element('div', 'events')
    for (const event of events) {
      const row = element('div', `event ${event.role ?? ''}${event.id === evidenceId ? ' highlight' : ''}`)
      row.id = `event-${event.id}`
      row.append(element('div', 'event-meta', `${event.role === 'user' ? '你' : event.role === 'assistant' ? 'AI' : '记录'} · ${formatTime(event.at)}`))
      row.append(element('div', '', event.text))
      list.append(row)
    }
    section.append(list)
    article.append(section)
    if (evidenceId) requestAnimationFrame(() => document.querySelector(`#event-${CSS.escape(evidenceId)}`)?.scrollIntoView({ block: 'center' }))
  }
}

function renderService() {
  const service = state.service
  syncState.textContent = service.connected
    ? `已同步 ${formatTime(service.lastSnapshotAt ?? Date.now())}`
    : service.stale
      ? '连接中断，当前显示上次数据'
      : '正在连接本机观察服务…'
  serviceBanner.hidden = !service.error
  serviceBanner.textContent = service.error ?? ''
  serviceBanner.classList.toggle('error', !service.connected)
}

function renderWindowState() {
  document.body.classList.toggle('collapsed', !state.window.expanded)
  pinButton.classList.toggle('active', state.window.pinned)
  pinButton.textContent = state.window.pinned ? '固' : '钉'
  pinButton.title = state.window.pinned ? '取消固定' : '固定展开'
}

function setFilter(filter) {
  state.filter = filter
  filterAttention.classList.toggle('active', filter === 'attention')
  filterAll.classList.toggle('active', filter === 'all')
  saveState()
  renderTree()
}

filterAttention.addEventListener('click', () => setFilter('attention'))
filterAll.addEventListener('click', () => setFilter('all'))
document.querySelector('#back-button').addEventListener('click', () => {
  treeView.hidden = false
  detailView.hidden = true
  content.scrollTop = state.treeScroll
})
document.querySelector('#collapse-button').addEventListener('click', () => window.desktopApi.collapse())
document.querySelector('#quit-button').addEventListener('click', () => window.desktopApi.quit())
pinButton.addEventListener('click', () => window.desktopApi.setPinned(!state.window.pinned))
document.querySelector('#handle').addEventListener('mouseenter', () => window.desktopApi.setExpanded(true))
document.querySelector('#handle').addEventListener('click', () => window.desktopApi.setPinned(true))
document.querySelector('#panel').addEventListener('mouseenter', () => window.desktopApi.setHovered(true))
document.querySelector('#panel').addEventListener('mouseleave', () => window.desktopApi.setHovered(false))
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') window.desktopApi.collapse()
})

window.desktopApi.onSnapshot(snapshot => {
  state.snapshot = snapshot
  renderTree()
})
window.desktopApi.onService(service => {
  state.service = service
  renderService()
})
window.desktopApi.onWindowState(windowState => {
  state.window = windowState
  renderWindowState()
})

setFilter(state.filter)
void window.desktopApi.getWindowState().then(windowState => {
  state.window = windowState
  renderWindowState()
})
void window.desktopApi.getSnapshot().then(snapshot => {
  state.snapshot = snapshot
  renderTree()
})
