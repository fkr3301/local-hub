import { app, BrowserWindow, clipboard, ipcMain, Menu, screen, shell, Tray, nativeImage, Notification } from 'electron'
import { CompletionTracker } from './completions.mjs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFile, writeFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildObservationTree } from '../lib/observation-tree.mjs'
import { consumeHubStream } from './hub-stream.mjs'
import { displayForPoint, getPanelBounds, interpolateBounds } from './window-layout.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = app.isPackaged ? path.join(process.resourcesPath, 'local-hub') : path.resolve(here, '..')
const smokeTest = process.argv.includes('--smoke-test')
const knownPlatforms = new Set(['codex', 'dsh', 'qoder', 'workbuddy'])
const emptyPlatforms = [
  ['codex', 'Codex'],
  ['dsh', 'DSH'],
  ['qoder', 'Qoder'],
  ['workbuddy', 'WorkBuddy'],
]

let mainWindow = null
const completions=new CompletionTracker()
let completionTimer=null, completionNotice=null, completionEnabled=true
function completionState(){
  const summary=completions.summary()
  mainWindow?.webContents.send('hub:completions',summary)
  tray?.setToolTip(summary.tasks ? '工作观察台 · '+summary.platforms+' 个工作台有 '+summary.tasks+' 项任务完成' : '工作观察台')
  return summary
}
function openCompletions(){
  setPageMode(true);mainWindow?.show();mainWindow?.focus()
  mainWindow?.webContents.send('hub:show-completions')
  completions.acknowledge();completionState()
}
function notifyCompletions(){
  completionTimer=null
  const summary=completions.drain()
  if(!summary?.tasks || !completionEnabled)return
  completionNotice?.close()
  if(Notification.isSupported()){
    completionNotice=new Notification({title:summary.platforms+' 个工作台有任务完成',body:summary.labels.join('、')+'：共 '+summary.tasks+' 项任务已完成，点击查看结果。',icon:path.join(here,'tray-icon.png')})
    completionNotice.on('click',openCompletions)
    completionNotice.on('failed',()=>{mainWindow?.webContents.send('hub:notification-error','系统通知未能显示，请通过侧栏完工数字查看。')})
    completionNotice.show()
  }
}
let tray = null
let activeDisplay = null
let expanded = false
let pinned = false
let pageMode = false
let sidebarPinned = false
let hovered = false
let animationTimer = null
let quitting = false
let pollTimer = null
let streamController = null
let hub = { url: null, token: '', child: null, owned: false, connected: false, error: null, lastSnapshotAt: null }

const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

function emptyTree() {
  return {
    at: Date.now(),
    platforms: emptyPlatforms.map(([id, label]) => ({
      id,
      label,
      sessions: [],
      counts: { total: 0, running: 0, attention: 0 },
      attention: null,
    })),
    counts: { platforms: 4, total: 0, running: 0, attention: 0 },
  }
}

function sendServiceState() {
  mainWindow?.webContents.send('hub:service', {
    connected: hub.connected,
    stale: hub.lastSnapshotAt !== null && !hub.connected,
    error: hub.error,
    lastSnapshotAt: hub.lastSnapshotAt,
    url: hub.url,
  })
}

function sendSnapshot(tree) {
  if(!smokeTest){
    completions.observe(tree);completionState()
    if(completions.pending.size && !completionTimer)completionTimer=setTimeout(notifyCompletions,6000)
  }
  hub.lastSnapshotAt = Date.now()
  mainWindow?.webContents.send('hub:snapshot', tree)
  sendServiceState()
}

async function requestJson(pathname, timeout = 12000) {
  if (hub.url === null) throw new Error('本机观察服务尚未启动')
  const headers = hub.token === '' ? {} : { authorization: `Bearer ${hub.token}` }
  const response = await fetch(new URL(pathname, hub.url), { headers, signal: AbortSignal.timeout(timeout) })
  if (!response.ok) throw new Error(`观察服务返回 HTTP ${response.status}`)
  return await response.json()
}

/** Copy each flat session's step list onto the matching tree node. */
function attachFlow(tree, sessions) {
  const byKey = new Map()
  for (const session of sessions ?? []) byKey.set(`${session.platform}:${session.id}`, session)
  const walk = node => {
    const match = byKey.get(`${node.platform}:${node.id}`)
    if (match !== undefined) node.flow = Array.isArray(match.flow) ? match.flow : []
    for (const child of node.children ?? []) walk(child)
  }
  for (const platform of tree.platforms ?? []) {
    for (const node of platform.sessions ?? []) walk(node)
  }
  return tree
}

async function refreshSnapshot() {
  try {
    const [tree, flat] = await Promise.all([
      requestJson('/api/tree'),
      requestJson('/api/sessions').catch(() => ({ sessions: [] })),
    ])
    attachFlow(tree, flat.sessions)
    hub.connected = true
    hub.error = null
    sendSnapshot(tree)
  } catch (error) {
    hub.connected = false
    hub.error = error instanceof Error ? error.message : String(error)
    sendServiceState()
  }
}

function mergeKnownPlatforms(tree) {
  for (const [id, label] of emptyPlatforms) {
    if (tree.platforms.some(platform => platform.id === id)) continue
    tree.platforms.push({ id, label, sessions: [], counts: { total: 0, running: 0, attention: 0 }, attention: null })
  }
  tree.counts.platforms = tree.platforms.length
  return tree
}

function startPolling() {
  if (pollTimer !== null) return
  pollTimer = setInterval(() => { void refreshSnapshot() }, 5000)
  pollTimer.unref?.()
}

function stopPolling() {
  if (pollTimer === null) return
  clearInterval(pollTimer)
  pollTimer = null
}

function stopStream() {
  streamController?.abort()
  streamController = null
}

async function runStream(url, token, controller) {
  while (!controller.signal.aborted) {
    try {
      await consumeHubStream(url, token, {
        signal: controller.signal,
        onActivity: payload => mainWindow?.webContents.send('hub:activity',payload),
        onSnapshot: payload => {
          const sessions = (payload.sessions ?? [])
          hub.connected = true
          hub.error = null
          stopPolling()
          sendSnapshot(mergeKnownPlatforms(attachFlow(buildObservationTree(sessions), sessions)))
        },
      })
      if (controller.signal.aborted) return
      throw new Error('实时连接已结束')
    } catch (error) {
      if (controller.signal.aborted) return
      hub.connected = false
      hub.error = error instanceof Error ? error.message : String(error)
      sendServiceState()
      startPolling()
      await pause(3000)
    }
  }
}

async function agentConnection(){
  const info=await requestJson('/api/agents/connection')
  const config={url:new URL(info.path,hub.url).href,key:info.key,protocol:info.protocol}
  const file=path.join(app.getPath('userData'),'agent-connection.json')
  await writeFile(file,JSON.stringify(config,null,2));return {config,file}
}
function startStream() {
  if (smokeTest || hub.url === null) return
  void agentConnection().catch(()=>{})
  stopStream()
  const controller = new AbortController()
  streamController = controller
  void runStream(new URL('/api/stream', hub.url), hub.token, controller)
}

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

async function waitForHealth(url, token, child) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`观察服务启动失败（退出码 ${child.exitCode}）`)
    try {
      const response = await fetch(`${url}/api/health`, {
        headers: token === '' ? {} : { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(1000),
      })
      if (response.ok) return
    } catch {
      // The child may still be starting.
    }
    await pause(250)
  }
  throw new Error('观察服务启动超时')
}

async function ensureHub() {
  if (smokeTest) {
    hub = { ...hub, connected: true, error: null }
    sendSnapshot(emptyTree())
    return
  }

  const existingUrl = 'http://127.0.0.1:7801'
  const existingToken = (process.env.LOCAL_HUB_TOKEN ?? '').trim()
  const existingTimeout = 5000
  try {
    const response = await fetch(`${existingUrl}/api/health`, {
      headers: existingToken === '' ? {} : { authorization: `Bearer ${existingToken}` },
      signal: AbortSignal.timeout(existingTimeout),
    })
    if (response.ok) {
      const treeResponse = await fetch(`${existingUrl}/api/tree?nocustom=1`, {
        headers: existingToken === '' ? {} : { authorization: `Bearer ${existingToken}` },
        signal: AbortSignal.timeout(existingTimeout),
      })
      if (!treeResponse.ok) throw new Error('现有观察服务不支持会话树接口')
      const eventsResponse = await fetch(existingUrl+'/api/events', {
        headers: existingToken === '' ? {} : { authorization: 'Bearer '+existingToken },
        signal: AbortSignal.timeout(existingTimeout),
      })
      const connectionResponse=await fetch(existingUrl+'/api/agents/connection',{headers:existingToken===''?{}:{authorization:'Bearer '+existingToken},signal:AbortSignal.timeout(existingTimeout)})
      if(!connectionResponse.ok)throw new Error('现有服务不支持通用接入')
      if(!eventsResponse.ok)throw new Error('现有服务不支持动态补齐接口')
      const eventsPage=await eventsResponse.json()
      if(!Array.isArray(eventsPage.events) || typeof eventsPage.epoch!=='string')throw new Error('动态接口版本不兼容')
      const tree = await treeResponse.json()
      if (!Array.isArray(tree.platforms)) throw new Error('现有观察服务返回的会话树格式无效')
      hub = { ...hub, url: existingUrl, token: existingToken, owned: false, connected: true, error: null }
      sendSnapshot(mergeKnownPlatforms(tree))
      startStream()
      return
    }
  } catch {
    // Start a desktop-owned instance when the usual local service is absent or incompatible.
  }

  const port = await freePort()
  const token = randomUUID()
  const url = `http://127.0.0.1:${port}`
  const child = spawn(process.env.LOCAL_HUB_NODE ?? 'node', [path.join(projectRoot, 'server.mjs')], {
    cwd: projectRoot,
    env: {
      ...process.env,
      LOCAL_HUB_HOST: '127.0.0.1',
      LOCAL_HUB_PORT: String(port),
      LOCAL_HUB_TOKEN: token,
      LOCAL_HUB_SOURCES: path.join(app.getPath('userData'), 'sources.json'),
      LOCAL_HUB_DATA_DIR: path.join(app.getPath('userData'), 'activity'),
      NODE_NO_WARNINGS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  hub = { ...hub, url, token, child, owned: true, connected: false, error: null }
  const logFile = path.join(app.getPath('userData'), 'hub.log')
  child.stdout.on('data', chunk => { void appendFile(logFile, chunk) })
  child.stderr.on('data', chunk => { void appendFile(logFile, chunk) })
  child.on('exit', code => {
    if (hub.child === child && !quitting) {
      hub.connected = false
      hub.error = `观察服务已停止（退出码 ${code}）`
      sendServiceState()
    }
  })
  await waitForHealth(url, token, child)
  hub.connected = true
  await refreshSnapshot()
  startStream()
}

async function stopHub() {
  stopStream()
  stopPolling()
  const child = hub.child
  if (child === null || !hub.owned) return
  if (child.connected) {
    child.send('shutdown')
    await Promise.race([onceExit(child), pause(2500)])
  }
  if (child.exitCode === null) child.kill()
}

function onceExit(child) {
  return new Promise(resolve => child.once('exit', resolve))
}

function currentDisplay() {
  const displays = screen.getAllDisplays()
  return displayForPoint(displays, screen.getCursorScreenPoint(), screen.getPrimaryDisplay().id) ?? screen.getPrimaryDisplay()
}

function applyBounds(animate = true) {
  if (mainWindow === null || activeDisplay === null) return
  const from = mainWindow.getBounds()
  const to = getPanelBounds(activeDisplay.workArea, expanded, { pageMode })
  if (!animate) {
    if (animationTimer !== null) clearInterval(animationTimer)
    animationTimer = null
    applyFinalBounds(to)
    return
  }
  if (animationTimer !== null) clearInterval(animationTimer)
  const startedAt = Date.now()
  const duration = 180
  animationTimer = setInterval(() => {
    const progress = Math.min(1, (Date.now() - startedAt) / duration)
    mainWindow?.setBounds(interpolateBounds(from, to, progress))
    if (progress === 1) {
      applyFinalBounds(to)
      clearInterval(animationTimer)
      animationTimer = null
    }
  }, 16)
}

function applyFinalBounds(bounds) {
  if (mainWindow === null) return
  mainWindow.setBounds(bounds)
  // Windows can round native window sizes up at fractional display scales.
  // Keep both sidebar and page mode above the taskbar. The sidebar deliberately
  // extends offscreen horizontally while collapsed, so only pages clamp width.
  {
    const actual = mainWindow.getBounds()
    const overflowX = pageMode && expanded ? Math.max(0, actual.x + actual.width - (bounds.x + bounds.width)) : 0
    const overflowY = Math.max(0, actual.y + actual.height - (bounds.y + bounds.height))
    if (overflowX || overflowY) mainWindow.setBounds({ ...bounds, width: Math.max(1, bounds.width - overflowX), height: Math.max(1, bounds.height - overflowY) })
  }
}

function sendWindowState() {
  mainWindow?.webContents.send('window:state', { expanded, pinned, pageMode })
}

function setPageMode(value, animate = true) {
  const next = Boolean(value)
  if (next === pageMode) return
  if (next) sidebarPinned = pinned
  pageMode = next
  expanded = true
  pinned = next ? true : sidebarPinned
  mainWindow?.setAlwaysOnTop(!pageMode, 'screen-saver')
  mainWindow?.setSkipTaskbar(!pageMode)
  applyBounds(animate)
  sendWindowState()
  updateTrayMenu()
}

function setExpanded(value, animate = true) {
  expanded = Boolean(value)
  if (!expanded) {
    pinned = false
    pageMode = false
    mainWindow?.setAlwaysOnTop(true, 'screen-saver')
    mainWindow?.setSkipTaskbar(true)
  }
  applyBounds(animate)
  sendWindowState()
}

function setPinned(value) {
  if (pageMode) return
  pinned = Boolean(value)
  if (pinned) expanded = true
  applyBounds()
  sendWindowState()
  updateTrayMenu()
}

function collapseIfIdle() {
  if (!pageMode && !pinned && !hovered) setExpanded(false)
}

function updateTrayMenu() {
  if (tray === null) return
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: pageMode ? '恢复侧栏' : '展开为页面', click: () => setPageMode(!pageMode) },
    { label: expanded ? '收起观察台' : '展开观察台', click: () => setExpanded(!expanded) },
    { label: pinned ? '取消固定' : '固定展开', type: 'checkbox', checked: pinned, click: () => setPinned(!pinned) },
    { label: '查看完工结果', click: openCompletions },
    { label: '完工通知', type:'checkbox', checked:completionEnabled, click:()=>{completionEnabled=!completionEnabled;completions.pending.clear();updateTrayMenu()} },
    { type: 'separator' },
    { label: '退出', click: () => { void quit() } },
  ]))
}

function createTray() {
  const iconPath = path.join(here, 'tray-icon.png')
  const icon = nativeImage.createFromPath(iconPath)
  if (icon.isEmpty()) return
  tray = new Tray(icon)
  tray.setToolTip('工作观察台')
  tray.on('click', () => setExpanded(!expanded))
  updateTrayMenu()
}

async function createWindow() {
  activeDisplay = currentDisplay()
  const bounds = getPanelBounds(activeDisplay.workArea, expanded, { pageMode })
  mainWindow = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: false,
    backgroundColor: '#f7f9fc',
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })
  applyFinalBounds(bounds)
  mainWindow.setAlwaysOnTop(true, 'screen-saver')
  mainWindow.webContents.on('did-create-window', (_event, child) => child.close())
  mainWindow.on('blur', () => {
    hovered = false
    setTimeout(collapseIfIdle, 120)
  })
  mainWindow.on('closed', () => {
    if (animationTimer !== null) clearInterval(animationTimer)
    animationTimer = null
    mainWindow = null
  })
  await mainWindow.loadFile(path.join(here, 'sidebar.html'))
  mainWindow.webContents.on('will-navigate', event => event.preventDefault())
  sendWindowState()
  if (!smokeTest) {
    mainWindow.show()
    mainWindow.moveTop()
    createTray()
    await ensureHub()
  } else {
    sendSnapshot(emptyTree())
    const initial = mainWindow.getBounds()
    setExpanded(true, false)
    const opened = mainWindow.getBounds()
    const renderer = await mainWindow.webContents.executeJavaScript(`(() => ({
      loaded: Boolean(document.querySelector('#app')),
      isolated: Boolean(window.desktopApi) && typeof window.require === 'undefined'
    }))()`)
    const area = activeDisplay.workArea
    setPageMode(true, false)
    const pageBounds = mainWindow.getBounds()
    setPageMode(false, false)
    const restored = mainWindow.getBounds()
    const result = {
      bounds: { area, initial, pageBounds, restored },
      ...renderer,
      handleRightEdge: initial.x + 48 === area.x + area.width,
      panelRightEdge: opened.x + opened.width === area.x + area.width,
      aboveTaskbar: initial.y >= area.y && initial.y + initial.height <= area.y + area.height,
      stableWidth: opened.width === initial.width,
      expandable: opened.x < initial.x,
      pageFillsWorkArea: pageBounds.x === area.x && pageBounds.y === area.y && pageBounds.width === area.width && pageBounds.height === area.height,
      restoresSidebar: restored.x === opened.x && restored.width === opened.width && !pageMode,
    }
    process.stdout.write(`SMOKE_RESULT:${JSON.stringify(result)}\n`)
    if(process.argv.includes('--test-notification')){
      const testNotice=new Notification({title:'工作观察台 · 通知测试',body:'后台完工提醒已接入。这是一条测试通知，不代表任务完成。'})
      testNotice.on('show',()=>process.stdout.write('NOTIFICATION_SHOWN\n'))
      testNotice.on('failed',(_event,error)=>process.stdout.write('NOTIFICATION_FAILED:'+error+'\n'))
      testNotice.show();setTimeout(()=>app.quit(),6000)
    }else app.quit()
  }
}

async function quit() {
  if (quitting) return
  quitting = true
  tray?.destroy()
  tray = null
  await stopHub()
  app.quit()
}

function registerIpc() {
  ipcMain.on('window:set-page-mode', (_event, value) => setPageMode(value))
  ipcMain.on('window:set-expanded', (_event, value) => setExpanded(value))
  ipcMain.on('window:set-pinned', (_event, value) => setPinned(value))
  ipcMain.on('window:collapse', () => setExpanded(false))
  ipcMain.on('window:hover', (_event, value) => {
    hovered = Boolean(value)
    if (hovered) setExpanded(true)
    else collapseIfIdle()
  })
  ipcMain.handle('hub:agent-connection',async()=>{
    const {config,file}=await agentConnection();clipboard.writeText(JSON.stringify(config,null,2))
    return {url:config.url,file}
  })
  ipcMain.handle('hub:completions',()=>completions.summary())
  ipcMain.on('hub:show-completions',openCompletions)
  ipcMain.on('app:quit', () => { void quit() })
  ipcMain.handle('window:state', () => ({ expanded, pinned, pageMode }))
  ipcMain.handle('hub:snapshot', async () => {
    if (smokeTest) return emptyTree()
    const [tree, flat] = await Promise.all([
      requestJson('/api/tree?nocustom=1'),
      requestJson('/api/sessions?nocustom=1').catch(() => ({ sessions: [] })),
    ])
    return attachFlow(tree, flat.sessions)
  })
  ipcMain.handle('hub:events', async (_event, after, epoch) => {
    if(smokeTest)return {events:[],cursor:0,epoch:'smoke',hasMore:false}
    return requestJson(`/api/events?after=${encodeURIComponent(after || 0)}&epoch=${encodeURIComponent(epoch || '')}`)
  })
  ipcMain.handle('hub:detail', async (_event, platform, id) => {
    if (smokeTest) return { session: { platform, id, title: id, status: 'completed', summary: { user: null, assistant: null }, attention: null }, events: [], observation: {}, navigation: { url: null, label: '复制定位信息', note: '演示模式' } }
    return await requestJson(`/api/session?platform=${encodeURIComponent(platform)}&id=${encodeURIComponent(id)}`)
  })
  ipcMain.handle('shell:open-external', async (_event, value) => {
    const url = String(value)
    if (!/^codex:\/\/threads\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(url)) throw new Error('不支持打开该链接')
    await shell.openExternal(url)
  })
  ipcMain.handle('clipboard:write', (_event, value) => clipboard.writeText(String(value)))
}

if (!smokeTest && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    setExpanded(true)
    mainWindow?.show()
    mainWindow?.focus()
  })
  app.on('ready', () => {
    app.setAppUserModelId('com.localhub.observation')
    registerIpc()
    screen.on('display-metrics-changed', () => {
      activeDisplay = currentDisplay()
      applyBounds(false)
    })
    void createWindow()
  })
  app.on('before-quit', () => { void stopHub() })
  app.on('window-all-closed', () => {})
}
