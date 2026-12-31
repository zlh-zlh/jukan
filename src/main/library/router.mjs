import { ipcMain, session } from 'electron'
import { createFavorites } from '../data/favorites.mjs'
import { CATEGORIES, HISTORY_TTL_DAYS } from '../../shared/favorites.mjs'

/** 全局收藏与观看记录路由：收藏永久保留，播放进度按 7 天清理。 */
export function createLibraryRouter({ media, hosts, registry, canonicalKey, looksLikeVideo, logger, app }) {
  const channelOfUrl = (platform, url) => {
    const p = registry.get(platform)
    if (!p || !p.channels || typeof url !== 'string') return ''
    let best = ''
    let bestLen = 0
    for (const [name, u] of Object.entries(p.channels)) {
      if (typeof u !== 'string' || u.length <= bestLen) continue
      const base = u.replace(/\/+$/, '')
      if (url === base || url.startsWith(base + '/') || url.startsWith(base + '?')) {
        best = name
        bestLen = u.length
      }
    }
    return best
  }

  const favorites = createFavorites({ canonical: canonicalKey, looksLikeVideo, channelOf: channelOfUrl })
  const pruned = media.pruneExpired()
  if (pruned) logger.info('library', `已清理 ${pruned} 条超过 ${HISTORY_TTL_DAYS} 天的播放进度`)
  const timer = setInterval(() => media.pruneExpired(), 3600 * 1000)
  if (timer.unref) timer.unref()
  app.on('before-quit', () => clearInterval(timer))

  const payload = () => ({
    favorites: favorites.list(),
    categories: CATEGORIES,
    favoriteCategories: CATEGORIES,
    historyTtlDays: HISTORY_TTL_DAYS,
  })

  const toggle = (p) => {
    const st = hosts.state()
    const platform = (p && p.platform) || st.activeId
    const url = (p && p.url) || st.url
    const title = (p && p.title) || st.title
    if (!platform || !url) throw Object.assign(new Error('先打开一个视频再收藏'), { code: 'ENOTARGET' })
    const key = canonicalKey(platform, url)
    if (!key) throw Object.assign(new Error('当前页面不是可收藏的视频'), { code: 'ENOTARGET' })
    const prev = favorites.find(key)
    if (prev) {
      favorites.remove(key)
      return { action: 'removed', item: prev, key, fav: false }
    }
    const r = favorites.add({
      platform,
      url,
      title,
      channel: channelOfUrl(platform, url),
      category: p && p.category,
    })
    return { action: 'added', item: r.item, category: r.category, key, fav: true }
  }

  function register(router) {
    router.register('library:get', () => ({ history: media.list(), ...payload() }))
    router.register('favorites:list', () => ({ ...payload(), groups: favorites.groups() }))
    router.register('favorites:addCurrent', ({ payload: p }) => toggle(p))
    router.register('favorites:remove', ({ payload: p }) => favorites.remove(p.key))
    router.register('favorites:category', ({ payload: p }) => favorites.setCategory(p.key, p.category))
  }

  /** 页内自绘收藏按钮的 IPC：URL/标题一律取发送者自身（页面脚本无法伪造收藏目标）。 */
  function registerAgent() {
    const urlOf = (event) => {
      let u = ''
      try { u = event.sender.getURL() || '' } catch (_) {}
      if (!u || u === 'about:blank') { try { u = (event.senderFrame && event.senderFrame.url) || u } catch (_) {} }
      return u
    }
    const platformOf = (wc, url) => {
      try {
        for (const p of registry.list()) if (session.fromPartition(p.partition) === wc.session) return p.id
      } catch (_) {}
      try {
        const u = new URL(url || wc.getURL())
        const h = u.hostname.toLowerCase().replace(/^www\./, '')
        for (const p of registry.list()) {
          const ph = new URL(p.home).hostname.toLowerCase().replace(/^www\./, '')
          if (ph && (h === ph || h.endsWith('.' + ph))) return p.id
        }
      } catch (_) {}
      return ''
    }
    const stateOf = (event) => {
      try {
        const wc = event.sender
        const url = urlOf(event)
        const platform = platformOf(wc, url)
        if (!platform || !/^https?:\/\//i.test(url)) return { ok: false, fav: false, can: false, category: '' }
        const can = !!(looksLikeVideo && looksLikeVideo(platform, url))
        const key = canonicalKey(platform, url)
        const item = key ? favorites.find(key) : null
        return { ok: true, fav: !!item, can, category: item ? item.category : '' }
      } catch (_) {
        return { ok: false, fav: false, can: false, category: '' }
      }
    }
    ipcMain.on('agent:favorite-state', (event) => { event.returnValue = stateOf(event) })
    ipcMain.removeHandler('agent:favorite-toggle')
    ipcMain.handle('agent:favorite-toggle', (event) => {
      try {
        const url = urlOf(event)
        const platform = platformOf(event.sender, url)
        if (!platform || !/^https?:\/\//i.test(url)) return { ok: false, error: { code: 'ENOTARGET', message: '当前页面不能收藏' } }
        const data = toggle({ platform, url, title: event.sender.getTitle() })
        return { ok: true, data: { ...data, can: true } }
      } catch (e) {
        return { ok: false, error: { code: (e && e.code) || 'EFAIL', message: String((e && e.message) || e) } }
      }
    })
  }

  return { favorites, channelOfUrl, payload, register, registerAgent, toggle }
}
