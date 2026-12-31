const { contextBridge, ipcRenderer } = require('electron')

let eventHandler = null
ipcRenderer.on('hub:event', (_e, msg) => {
  if (eventHandler && msg && typeof msg.topic === 'string') {
    try {
      eventHandler(msg.topic, msg.data)
    } catch (_) {}
  }
})

// 壳层输入框聚焦时单键窗口热键让位：把聚焦状态报给主进程（主进程只认主窗 webContents）
function editableOf(el) {
  if (!el) return false
  const tag = String(el.tagName || '').toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true
}
try {
  document.addEventListener(
    'focusin',
    (e) => ipcRenderer.send('shell:editable', editableOf(e.target)),
    true
  )
  document.addEventListener('focusout', () => ipcRenderer.send('shell:editable', false), true)
} catch (_) {}

contextBridge.exposeInMainWorld('hub', {
  invoke: (channel, payload) => ipcRenderer.invoke('hub:invoke', channel, payload),
  subscribe: async (topics, cb) => {
    eventHandler = cb
    return ipcRenderer.invoke('hub:invoke', 'bus:subscribe', { topics })
  },
})
