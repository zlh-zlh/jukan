const { contextBridge, ipcRenderer } = require('electron')

// 续播提示小窗：只回传用户选了哪个按钮（不再接收其它消息）
contextBridge.exposeInMainWorld('hubResume', {
  choose: (action) => ipcRenderer.send('resume:choose', String(action || '')),
})
