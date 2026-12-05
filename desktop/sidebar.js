void (async () => {
const observationStore = await window.ObservationStore.open()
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
  try { return JSON.parse(observationStore.getItem(storageKey) ?? '{}') } catch { return {} }
})()

const state = {
  snapshot: null,
  service: { connected: false, stale: false, error: null, lastSnapshotAt: null },
  window: { expanded: false, pinned: false },
  filter: saved.historyVersion === 1 && saved.filter === 'attention' ? 'attention' : 'all',
  selectedKey: saved.selectedKey ?? null,
  focusPlatform: null,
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
const filterPending = document.querySelector('#filter-pending')
const taskLedger = new window.TaskLedger(observationStore)
const planLedger = new window.PlanLedger(observationStore)
const planWorkspace = new window.PlanWorkspace(document.querySelector('#plan-workspace'),planLedger,window.desktopApi,node=>selectNode(node))
let currentTaskNode = null
function allNodes() {
  const nodes = []
  const walk = node => { nodes.push(node); node.children.forEach(walk) }
  for (const platform of state.snapshot?.platforms || []) platform.sessions.forEach(walk)
  return nodes
}

function saveState() {
  observationStore.setItem(storageKey, JSON.stringify({
    filter: state.filter,
    historyVersion: 1,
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


let activeRootKey = null
let roots = []
let detailRequest = 0
let historyLimit = 30
const historySearch = document.querySelector('#history-search')
historySearch.addEventListener('input', () => { historyLimit = 30; renderHistory() })
document.querySelector('#history-more').addEventListener('click', () => { historyLimit += 30; renderHistory() })
function renderHistory() {
  document.querySelector('#history-browser').hidden = state.filter === 'attention' && !state.focusPlatform
  if ((state.filter === 'attention' && !state.focusPlatform) || !state.snapshot) return
  const rows = []
  for (const platform of state.snapshot.platforms) {
    if(state.focusPlatform && platform.id!==state.focusPlatform)continue
    const walk = (node, root) => {
      rows.push({ node, root, label: platform.label })
      node.children.forEach(child => walk(child, root))
    }
    platform.sessions.forEach(root => walk(root, root))
  }
  const query = historySearch.value.trim().toLocaleLowerCase()
  const filtered = rows.filter(({node,label}) => (state.filter !== 'pending' || taskLedger.info(node).pending) && [node.title,label,node.summary?.user?.text,node.summary?.assistant?.text,taskLedger.info(node).note].some(v => String(v || '').toLocaleLowerCase().includes(query)))
    .sort((a,b) => (b.node.updatedAt || 0) - (a.node.updatedAt || 0))
  document.querySelector('#history-count').textContent = `找到 ${filtered.length} 个会话 · 本机已读取 ${rows.length} 个 · 按最近更新排序`
  const list = document.querySelector('#history-list')
  const scroll = document.querySelector('#history-browser').scrollTop
  list.replaceChildren(...filtered.slice(0,historyLimit).map(({node,root,label}) => {
    const button = element('button','history-item' + (state.selectedKey === nodeKey(node) ? ' selected' : ''))
    button.type = 'button'
    button.append(element('span','history-title',node.title || '未命名会话'))
    button.append(element('span','history-meta',`${label} · ${taskLedger.info(node).label} · ${formatTime(node.updatedAt)}${node !== root ? ' · 分支' : ''}`))
    button.title = node.title || '未命名会话'
    if (node.orphanReason) button.append(element('span','history-meta','孤儿会话 · 原父节点：' + (node.originalParentKey || '未知')))
    button.addEventListener('click', () => { activeRootKey = nodeKey(root); selectNode(node) })
    return button
  }))
  document.querySelector('#history-more').hidden = filtered.length <= historyLimit
  document.querySelector('#history-browser').scrollTop = scroll
}
const rootPicker = document.querySelector('#root-picker')
const branchGraph = new window.BranchTree(tree, selectNode, statusLabels, node => taskLedger.info(node))
rootPicker.addEventListener('change', () => {
  activeRootKey = rootPicker.value
  detailRequest += 1
  detailView.hidden = true
  content.classList.remove('has-detail')
  renderTree()
})

function openWorkbench(platform) {
  state.focusPlatform=platform.id;activeRootKey=null;historyLimit=30;historySearch.value=''
  detailRequest++;detailView.hidden=true;content.classList.remove('has-detail')
  window.desktopApi.setPageMode(true)
  renderTree();content.scrollTop=0
}
document.querySelector('#workbench-back').addEventListener('click',()=>{setFilter('attention');content.scrollTop=0})
function renderWorkbenches(nodes) {
  const overview=state.filter==='attention' && !state.focusPlatform
  document.querySelector('#workbench-overview').hidden=!overview
  document.querySelector('#workbench-detail').hidden=overview
  document.querySelector('#workbench-heading').hidden=!state.focusPlatform
  const focused=state.snapshot.platforms.find(p=>p.id===state.focusPlatform)
  document.querySelector('#workbench-title').textContent=focused ? focused.label+' 工作台' : ''
  if(!overview)return
  detailView.hidden=true;content.classList.remove('has-detail')
  const cards=state.snapshot.platforms.map(platform=>{
    const own=nodes.filter(n=>n.platform===platform.id)
    const running=own.filter(n=>n.status==='running').length, pending=own.filter(n=>taskLedger.info(n).pending).length
    const attention=own.filter(n=>n.attention).length
    const card=element('button','workbench-card');card.type='button';card.dataset.platform=platform.id
    card.append(element('span','workbench-name',platform.label),element('span','workbench-counts',running+' 运行中 · '+pending+' 待我处理 · '+attention+' 需关注'))
    const recent=[...own].sort((a,b)=>Number(b.status==='running')-Number(a.status==='running') || (b.updatedAt||0)-(a.updatedAt||0)).slice(0,3)
    for(const node of recent){
      const preview=element('span','workbench-preview')
      preview.append(element('strong','',node.title||'未命名会话'),element('span','',taskLedger.info(node).label+' · '+(node.summary?.assistant?.text||node.summary?.user?.text||'暂无正文摘要').slice(0,105)))
      card.append(preview)
    }
    if(!own.length)card.append(element('span','workbench-preview',platform.available===false?'暂未连接，连接后自动显示':'暂无已读取会话'))
    card.append(element('span','workbench-open','展开工作台 · 全部 '+own.length+' 个会话 →'))
    card.addEventListener('click',()=>openWorkbench(platform));return card
  })
  const host=document.querySelector('#workbench-overview')
  const focusedPlatform=host.contains(document.activeElement)?document.activeElement.dataset.platform:null
  host.replaceChildren(...cards)
  if(focusedPlatform)cards.find(c=>c.dataset.platform===focusedPlatform)?.focus({preventScroll:true})
}
function renderTree() {
  if (state.snapshot === null) return
  const nodes = allNodes()
  planLedger.register(state.snapshot)
  taskLedger.sync(nodes)
  filterPending.textContent = `待我处理 · ${nodes.filter(node => taskLedger.info(node).pending).length}`
  const containsPending = node => taskLedger.info(node).pending || node.children.some(containsPending)
  roots = []
  const groups = []
  for (const platform of state.snapshot.platforms) {
    if(state.focusPlatform && platform.id!==state.focusPlatform)continue
    // Filter root conversations, never remove completed children from their tree.
    const sessions = platform.sessions.filter(node => state.filter === 'all' || Boolean(state.focusPlatform) || (state.filter === 'pending' ? containsPending(node) : node.aggregate.attentionCount > 0 || node.aggregate.running > 0 || containsPending(node)))
    if (!sessions.length) continue
    const group = document.createElement('optgroup')
    const orphans = document.createElement('optgroup')
    orphans.label = platform.label + ' · 孤儿会话（父会话缺失或关系异常）'
    group.label = platform.label
    for (const node of sessions) {
      roots.push(node)
      const option = element('option', '', node.title + ' · ' + node.aggregate.total + ' 会话')
      option.value = nodeKey(node)
      if (node.orphanReason) { option.textContent = '⚠ ' + option.textContent; orphans.append(option) } else group.append(option)
    }
    if (group.children.length) groups.push(group)
    if (orphans.children.length) groups.push(orphans)
  }
  rootPicker.replaceChildren(...groups)
  if (!roots.some(n => nodeKey(n) === activeRootKey)) {
    const contains = n => nodeKey(n) === state.selectedKey || n.children.some(contains)
    activeRootKey = nodeKey(roots.find(contains) || roots[0] || { platform: '', id: '' })
    detailRequest += 1
    detailView.hidden = true
    content.classList.remove('has-detail')
  }
  rootPicker.value = activeRootKey
  const root = roots.find(n => nodeKey(n) === activeRootKey)
  branchGraph.update(root, state.selectedKey)
  planWorkspace.update(root)
  document.querySelector('#source-branches').hidden=!root
  document.querySelector('#plan-panel').hidden=!root
  tree.hidden = !root
  rootPicker.disabled = !root
  emptyState.hidden = Boolean(root)
  summaryCount.textContent = state.snapshot.counts.total + ' 会话 · ' + state.snapshot.counts.attention + ' 关注'
  filterAll.textContent = `历史对话 · ${state.snapshot.counts.total}`
  renderHistory()
  updateTaskPanel()
  renderWorkbenches(nodes)
  const changed = nodes.filter(n => taskLedger.data.items[nodeKey(n)]?.changed)
  document.querySelector('#change-notice').textContent = changed.length ? '对话内容有更新 · ' + changed.length + '（点击查看）' : ''
  document.querySelector('#change-notice').hidden = !changed.length
}

document.querySelector('#change-notice').addEventListener('click',()=>{
  const node = allNodes().find(n=>taskLedger.data.items[nodeKey(n)]?.changed)
  if(node){setFilter('all');activeRootKey=null;selectNode(node)}
})
window.addEventListener('observation-storage-error',()=>{serviceBanner.hidden=false;serviceBanner.textContent='IndexedDB 保存失败，当前修改尚未落盘，请保留输入并重试。'})
function selectNode(node) {
  if(state.filter==='attention')state.focusPlatform=node.platform
  const record = taskLedger.data.items[nodeKey(node)]
  if(record){record.changed=false;taskLedger.persist()}
  state.selectedKey = nodeKey(node)
  state.treeScroll = content.scrollTop
  saveState()
  renderTree()
  treeView.hidden = false
  detailView.hidden = false
  content.classList.add('has-detail')
  content.scrollTop = 0
  void loadDetail(node)
}

async function loadDetail(node) {
  const request = ++detailRequest
  const article = document.querySelector('#detail')
  article.replaceChildren(element('p', 'note', '正在读取会话详情…'))
  try {
    const detail = await window.desktopApi.getDetail(node.platform, node.id)
    if (request !== detailRequest) return
    renderDetail(detail)
    renderTimeline(detail)
    mountTaskPanel(node)
    renderDetailFlow(node, article)
  } catch (error) {
    if (request !== detailRequest) return
    article.replaceChildren(element('p', 'note', `读取详情失败：${error instanceof Error ? error.message : String(error)}`))
  }
}

function renderTimeline(detail) {
  const session = detail.session || {}
  const key = 'timeline:' + session.platform + ':' + session.id
  const old = JSON.parse(observationStore.getItem(key) || '[]')
  const map = new Map((detail.truncated ? old : []).map(e => [e.id,e]))
  for (const event of detail.events || []) if (event.kind === 'message' && !event.noise && !event.synthetic) map.set(event.id,event)
  const events = [...map.values()].sort((a,b) => Number.isFinite(a.ordinal) && Number.isFinite(b.ordinal) ? a.ordinal - b.ordinal : 0)
  observationStore.setItem(key,JSON.stringify(events)).catch(() => {})
  const section = element('section','detail-section timeline')
  section.append(element('h3','','问答时间线'))
  section.append(element('p','note','按已读取的原始消息顺序配对；记录不完整时不会补造问题或结果。'))
  const turns = window.questionTimeline(events)
  let shown = 0
  const list = element('div','timeline-list'), more = element('button','action-button','展开更早的问答')
  more.type = 'button'
  const load = () => {
    const from = Math.max(0,turns.length-shown-20), to = turns.length-shown
    const fragment = document.createDocumentFragment()
    for (const turn of turns.slice(from,to)) {
      const row = element('details','timeline-turn')
      row.append(element('summary','',formatTime(turn.at) + ' · ' + (turn.question || '缺少前置问题').slice(0,90)))
      row.append(messageCard('问题',turn.question || '此片段未提供前置问题','user'))
      if (!turn.answers.length) row.append(element('p','note','尚未读取到回复'))
      for (const answer of turn.answers) row.append(messageCard('回复',answer.text,'assistant'))
      const raw = element('details','raw-record')
      raw.append(element('summary','','原始数据（排查用）'))
      raw.addEventListener('toggle',()=>{if(raw.open && raw.children.length===1)raw.append(element('pre','',JSON.stringify({question:turn.questionRaw ?? null,answers:turn.answers.map(e=>e.raw ?? { unavailable:true })},null,2)))})
      row.append(raw);fragment.append(row)
    }
    list.prepend(fragment);shown+=to-from;more.hidden=shown>=turns.length
  }
  more.addEventListener('click',load);section.append(more,list);load()
  if(!turns.length)section.append(element('p','note','该来源没有提供问答正文。'))
  document.querySelector('#detail').prepend(section)
}

function renderDetailFlow(node, article) {
  if (!Array.isArray(node.flow) || !node.flow.length) return
  const section = element('section', 'detail-section')
  const disclosure = element('details', 'flow-details')
  disclosure.append(element('summary', '', '执行步骤 · ' + node.flow.length))
  for (const step of node.flow) disclosure.append(messageCard(step.label || step.kind || '步骤', step.detail || '', step.mine ? 'user' : 'assistant'))
  section.append(disclosure); article.append(section)
}

function mountTaskPanel(node) {
  currentTaskNode = allNodes().find(item => nodeKey(item) === nodeKey(node)) || node
  const panel = element('section', 'task-panel')
  panel.id = 'task-panel'
  panel.dataset.revision = taskLedger.info(currentTaskNode).revision
  panel.append(element('h3', '', '问题 · 结果 · 我的下一步'))
  panel.append(element('p', 'task-live-status'), element('p', 'task-live-question'), element('p', 'task-live-result'))
  const label = element('label', '', '我的下一步（手动填写，自动保存）')
  label.htmlFor = 'task-note'
  const note = element('textarea', '')
  note.id = 'task-note'; note.maxLength = 2000; note.rows = 2
  note.value = taskLedger.info(currentTaskNode).note
  note.addEventListener('input', async () => {
    taskLedger.setNote(currentTaskNode, note.value)
    branchGraph.paintCards(state.selectedKey)
    try { await observationStore.flush() } catch {}
    panel.querySelector('.task-save-state').textContent = taskLedger.failed || observationStore.failed ? '保存失败，请保留文字后重试。' : '已保存到本机'
  })
  const handle = element('button', 'action-button primary task-handle')
  handle.type = 'button'
  handle.addEventListener('click', () => {
    taskLedger.handle(currentTaskNode, !taskLedger.info(currentTaskNode).handled)
    renderTree()
  })
  const refresh = element('button', 'action-button task-refresh', '有新对话，刷新原文')
  refresh.type = 'button'
  refresh.addEventListener('click', () => { if (currentTaskNode) void loadDetail(currentTaskNode) })
  panel.append(label, note, element('p', 'task-save-state note', '只保存你的事项和处理标记，不修改原对话。'), handle, refresh)
  document.querySelector('#detail').prepend(panel)
  updateTaskPanel()
}

function updateTaskPanel() {
  const panel = document.querySelector('#task-panel')
  if (!panel || !currentTaskNode) return
  currentTaskNode = allNodes().find(n => nodeKey(n) === nodeKey(currentTaskNode)) || currentTaskNode
  const info = taskLedger.info(currentTaskNode)
  panel.querySelector('.task-live-status').textContent = `${statusLabels[currentTaskNode.status] || currentTaskNode.status} · ${info.label}`
  panel.querySelector('.task-live-question').textContent = '问题：' + (currentTaskNode.summary?.user?.text || '暂无可读取的问题原文')
  panel.querySelector('.task-live-result').textContent = '最近回复：' + (currentTaskNode.summary?.assistant?.text || '暂无可读取的回复')
  panel.querySelector('#task-note').placeholder = info.next
  panel.querySelector('.task-handle').textContent = info.handled ? '重新设为待处理' : '标记本次已处理'
  panel.querySelector('.task-handle').disabled = !['completed','waiting','blocked','failed','interrupted'].includes(currentTaskNode.status)
  panel.querySelector('.task-refresh').hidden = panel.dataset.revision === info.revision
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

  const detailNode = allNodes().find(n => nodeKey(n) === nodeKey(detail.session || {}))
  if (detailNode?.orphanReason) article.append(element('p','note','孤儿会话：原父节点 ' + detailNode.originalParentKey))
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


  const events = (detail.events ?? []).filter(event => event.kind === 'message' && !event.noise)
  const section = element('section', 'detail-section')
  const heading = element('h3', '', '历史消息')
  const more = element('button', 'action-button', '加载更早的消息')
  more.type = 'button'
  const list = element('div', 'events')
  let start = events.length
  function loadOlder() {
    const oldHeight = detailView.scrollHeight, oldTop = detailView.scrollTop
    const end = start
    start = Math.max(0, start - 40)
    const fragment = document.createDocumentFragment()
    for (const event of events.slice(start, end)) {
      const row = element('div', 'event ' + (event.role || '') + (event.id === evidenceId ? ' highlight' : ''))
      row.id = 'event-' + event.id
      row.append(element('div', 'event-meta', (event.role === 'user' ? '你' : event.role === 'assistant' ? 'AI' : '记录') + ' · ' + formatTime(event.at)))
      row.append(element('div', '', event.text))
      if (event.truncated) row.append(element('p','note','这条消息过长，当前为截取内容。'))
      fragment.append(row)
    }
    list.prepend(fragment)
    more.hidden = start === 0
    heading.textContent = '历史消息 · 已显示 ' + (events.length - start) + ' / ' + events.length + ' 条已读取消息'
    if (end !== events.length) detailView.scrollTop = oldTop + detailView.scrollHeight - oldHeight
  }
  more.addEventListener('click',loadOlder)
  section.append(heading, more, list)
  article.append(section)
  loadOlder()
  if (!events.length) section.append(element('p','note','该平台暂未提供可读取的历史消息；可查看上方摘要或跳转原应用。'))
  if (detail.truncated || detail.session?.truncated) section.append(element('p','note','本机读取器仅返回了部分记录。更早的内容请在原应用中查看。'))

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
  document.body.classList.toggle('page-mode', Boolean(state.window.pageMode))
  const pageButton = document.querySelector('#page-button')
  pageButton.textContent = state.window.pageMode ? '恢复侧栏' : '展开为页面'
  pageButton.setAttribute('aria-pressed', String(Boolean(state.window.pageMode)))
  pinButton.disabled = Boolean(state.window.pageMode)
  pinButton.classList.toggle('active', state.window.pinned)
  pinButton.textContent = state.window.pinned ? '固' : '钉'
  pinButton.title = state.window.pinned ? '取消固定' : '固定展开'
}

function setFilter(filter) {
  state.filter = filter
  state.focusPlatform=null
  if(filter==='attention'){detailRequest++;detailView.hidden=true;content.classList.remove('has-detail')}
  filterAttention.classList.toggle('active', filter === 'attention')
  filterAll.classList.toggle('active', filter === 'all')
  filterPending.classList.toggle('active', filter === 'pending')
  historyLimit = 30
  historySearch.value = ''
  saveState()
  renderTree()
}

filterAttention.addEventListener('click', () => setFilter('attention'))
filterAll.addEventListener('click', () => setFilter('all'))
filterPending.addEventListener('click', () => setFilter('pending'))
document.querySelector('#back-button').addEventListener('click', () => {
  treeView.hidden = false
  detailRequest += 1
  detailView.hidden = true
  content.classList.remove('has-detail')
  content.scrollTop = state.treeScroll
})
document.querySelector('#collapse-button').addEventListener('click', () => window.desktopApi.collapse())
document.querySelector('#page-button').addEventListener('click', () => window.desktopApi.setPageMode(!state.window.pageMode))
document.querySelector('#quit-button').addEventListener('click', () => window.desktopApi.quit())
pinButton.addEventListener('click', () => window.desktopApi.setPinned(!state.window.pinned))
document.querySelector('#handle').addEventListener('mouseenter', () => window.desktopApi.setExpanded(true))
document.querySelector('#handle').addEventListener('click', () => window.desktopApi.setPinned(true))
document.querySelector('#panel').addEventListener('mouseenter', () => window.desktopApi.setHovered(true))
document.querySelector('#panel').addEventListener('mouseleave', () => window.desktopApi.setHovered(false))
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (state.window.pageMode) window.desktopApi.setPageMode(false)
    else window.desktopApi.collapse()
  }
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

document.querySelector('#activity-baseline').addEventListener('click',()=>{taskLedger.rebaseline(allNodes());renderTree()})
new window.ActivityFeed(observationStore, window.desktopApi, event => {
  const node=allNodes().find(n=>n.platform===event.platform && n.id===event.sessionId)
  if(node){setFilter('all');activeRootKey=null;selectNode(node)}
}, async events=>{if(events.length){planLedger.register(await window.desktopApi.getSnapshot());await planLedger.ingest(events)}})
function renderCompletions(summary){
  const dot=document.querySelector('#completion-dot'),banner=document.querySelector('#completion-banner')
  dot.hidden=!summary.tasks;dot.textContent=summary.tasks
  banner.hidden=!summary.tasks;banner.textContent=summary.platforms+' 个工作台有 '+summary.tasks+' 项任务完成 · 查看结果'
}
window.desktopApi.onCompletions?.(renderCompletions)
window.desktopApi.getCompletions?.().then(renderCompletions)
window.desktopApi.onShowCompletions?.(()=>{setFilter('pending');detailRequest++;detailView.hidden=true;content.classList.remove('has-detail')})
window.desktopApi.onNotificationError?.(message=>{serviceBanner.hidden=false;serviceBanner.textContent=message})
document.querySelector('#completion-banner').addEventListener('click',()=>window.desktopApi.showCompletions())
setFilter(state.filter)
void window.desktopApi.getWindowState().then(windowState => {
  state.window = windowState
  renderWindowState()
})
void window.desktopApi.getSnapshot().then(snapshot => {
  state.snapshot = snapshot
  renderTree()
})

})().catch(error => { const banner = document.querySelector("#service-banner"); banner.hidden = false; banner.textContent = "本机存储加载失败，请重试：" + error.message })
