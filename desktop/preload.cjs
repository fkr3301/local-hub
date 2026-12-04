const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopApi', {
  getEvents: (after, epoch) => ipcRenderer.invoke('hub:events',after,epoch),
  onActivity: callback => ipcRenderer.on('hub:activity',(_event,payload)=>callback(payload)),
  getSnapshot: () => ipcRenderer.invoke('hub:snapshot'),
  getDetail: (platform, id) => ipcRenderer.invoke('hub:detail', platform, id),
  getWindowState: () => ipcRenderer.invoke('window:state'),
  setExpanded: value => ipcRenderer.send('window:set-expanded', value),
  setPageMode: value => ipcRenderer.send('window:set-page-mode', value),
  setPinned: value => ipcRenderer.send('window:set-pinned', value),
  collapse: () => ipcRenderer.send('window:collapse'),
  setHovered: value => ipcRenderer.send('window:hover', value),
  quit: () => ipcRenderer.send('app:quit'),
  openExternal: url => ipcRenderer.invoke('shell:open-external', url),
  copyText: text => ipcRenderer.invoke('clipboard:write', text),
  onSnapshot: callback => ipcRenderer.on('hub:snapshot', (_event, payload) => callback(payload)),
  onService: callback => ipcRenderer.on('hub:service', (_event, payload) => callback(payload)),
  onWindowState: callback => ipcRenderer.on('window:state', (_event, payload) => callback(payload)),
})
