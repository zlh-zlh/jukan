import { createStore } from '../kernel/stores.mjs'
import { dataFile } from '../kernel/paths.mjs'

/**
 * 会话页面恢复：记录上次退出时各平台停留的 http(s) 页面与活动平台。
 * 下次启动时先恢复这些页面（而不是一律回首页），配合预热即点即出。
 */
const store = createStore(dataFile('session.json'), {
  create: () => ({ schemaVersion: 2, activeId: '', savedAt: 0, pages: {} }),
  migrate: (raw) => {
    const pages = raw && raw.pages && typeof raw.pages === 'object' && !Array.isArray(raw.pages) ? raw.pages : {}
    const out = {}
    for (const [id, v] of Object.entries(pages)) {
      if (v && typeof v.url === 'string' && /^https?:\/\//i.test(v.url)) {
        out[id] = { url: v.url.slice(0, 2048), title: String(v.title || '').slice(0, 200) }
      }
    }
    return {
      schemaVersion: 2,
      activeId: typeof raw.activeId === 'string' ? raw.activeId : '',
      savedAt: Number(raw.savedAt) || 0,
      pages: out,
    }
  },
})

export function loadSession() {
  const d = store.read()
  const pages = d.pages && typeof d.pages === 'object' && !Array.isArray(d.pages) ? d.pages : {}
  return { activeId: typeof d.activeId === 'string' ? d.activeId : '', savedAt: Number(d.savedAt) || 0, pages }
}

export function saveSession({ activeId = '', pages = {} } = {}) {
  const out = {}
  for (const [id, v] of Object.entries(pages || {})) {
    if (!v || typeof v.url !== 'string' || !/^https?:\/\//i.test(v.url)) continue
    out[id] = { url: v.url.slice(0, 2048), title: String(v.title || '').slice(0, 200) }
  }
  store.replace({ activeId: String(activeId || ''), savedAt: Date.now(), pages: out })
}

export function clearSession() {
  store.replace({ activeId: '', savedAt: 0, pages: {} })
}
