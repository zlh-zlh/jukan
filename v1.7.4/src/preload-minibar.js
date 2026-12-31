const { contextBridge, ipcRenderer } = require('electron')

// 迷你播放条：只暴露状态查询与四个控制动作
contextBridge.exposeInMainWorld('hubMini', {
  state: () => ipcRenderer.invoke('minibar:get'),
  togglePlay: () => ipcRenderer.invoke('minibar:action', 'togglePlay'),
  toggleMute: () => ipcRenderer.invoke('minibar:action', 'toggleMute'),
  showMain: () => ipcRenderer.invoke('minibar:action', 'showMain'),
  close: () => ipcRenderer.send('minibar:close'),
})
