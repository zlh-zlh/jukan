import { createStore } from '../kernel/stores.mjs'
import { dataFile } from '../kernel/paths.mjs'
import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'
import { HISTORY_TTL_MS } from '../../shared/favorites.mjs'

const LIMIT_HISTORY = 2000

/** 观看记录（续播数据）。纯播放定位：不做待看清单、不做媒体库。 */
export function createMediaCenter({ canonical, looksLikeVideo }) {
  const historyStore = createStore(dataFile('history.json'), {
    create: () => ({ schemaVersion: 2, items: {} }),
    migrate: (raw) => {
      const items = raw && raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items) ? raw.items : {}
      const out = {}
      for (const [k, v] of Object.entries(items)) {
        if (v && typeof v === 'object' && typeof v.url === 'string') out[k] = v
      }
      return { schemaVersion: 2, items: out }
    },
  })

  function changed() {
    bus.emit(TOPICS.LIBRARY_CHANGED, null)
  }

  function list() {
    const cutoff = Date.now() - HISTORY_TTL_MS
    return Object.values(historyStore.read().items)
      .filter((h) => h && typeof h.key === 'string' && (Number(h.updatedAt) || 0) >= cutoff)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  /** 以 7 天为界限落盘清理过期播放进度；收藏数据不受影响。 */
  function pruneExpired(now = Date.now()) {
    const cutoff = now - HISTORY_TTL_MS
    const store = historyStore.read()
    let removed = 0
    for (const [k, v] of Object.entries(store.items)) {
      if (!v || (Number(v.updatedAt) || 0) < cutoff) {
        delete store.items[k]
        removed += 1
      }
    }
    if (removed) {
      historyStore.save()
      changed()
    }
    return removed
  }

  function recordProgress({ platform, url, title, t, d }) {
    try {
      if (!looksLikeVideo(platform, url)) return
      const key = canonical(platform, url)
      if (!key) return
      const total = Math.max(0, Math.round(Number(d) || 0))
      const pos = Math.max(0, Math.round(Number(t) || 0))
      const store = historyStore.read()
      const prev = store.items[key] || {}
      store.items[key] = {
        key,
        platform,
        url,
        title: String(title || prev.title || '').trim().slice(0, 160) || String(url),
        t: pos,
        d: total,
        updatedAt: Date.now(),
      }
      const keys = Object.keys(store.items)
      if (keys.length > LIMIT_HISTORY) {
        keys.sort((a, b) => (store.items[a].updatedAt || 0) - (store.items[b].updatedAt || 0))
        for (const old of keys.slice(0, keys.length - LIMIT_HISTORY)) delete store.items[old]
      }
      historyStore.save()
      changed()
    } catch (_) {}
  }

  function removeHistory(key) {
    const store = historyStore.read()
    if (store.items[key]) {
      delete store.items[key]
      historyStore.save()
      changed()
    }
    return { removed: true }
  }

  function clearHistory() {
    const store = historyStore.read()
    store.items = {}
    historyStore.save()
    changed()
    return { ok: true }
  }

  function find(key) {
    return list().find((x) => x.key === key) || null
  }

  function counts() {
    return { history: Object.keys(historyStore.read().items).length }
  }

  return { list, pruneExpired, recordProgress, removeHistory, clearHistory, find, counts }
}
