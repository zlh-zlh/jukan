import { createStore } from '../kernel/stores.mjs'
import { dataFile } from '../kernel/paths.mjs'
import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'
import { CATEGORIES, isValidCategory, normalizeCategory, groupFavorites } from '../../shared/favorites.mjs'

/** 全局收藏：永久保留，按标准大类分组；分类自动识别且可手改。 */
export function createFavorites({ canonical, looksLikeVideo, channelOf }) {
  const store = createStore(dataFile('favorites.json'), {
    create: () => ({ schemaVersion: 2, items: {} }),
    migrate: (raw) => {
      const items = raw && raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items) ? raw.items : {}
      const out = {}
      for (const [k, v] of Object.entries(items)) {
        if (!v || typeof v !== 'object' || typeof v.url !== 'string') continue
        out[k] = {
          key: typeof v.key === 'string' ? v.key : k,
          platform: String(v.platform || ''),
          url: v.url,
          title: String(v.title || v.url).slice(0, 160),
          category: isValidCategory(v.category) ? v.category : normalizeCategory({ url: v.url, title: v.title, category: v.category }),
          createdAt: Number(v.createdAt) || Date.now(),
          updatedAt: Number(v.updatedAt) || Date.now(),
        }
      }
      return { schemaVersion: 2, items: out }
    },
  })

  function changed() {
    bus.emit(TOPICS.LIBRARY_CHANGED, null)
  }

  function list() {
    return Object.values(store.read().items)
      .filter((x) => x && typeof x.key === 'string')
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  function groups() {
    return groupFavorites(list())
  }

  function find(key) {
    return store.read().items[key] || null
  }

  function add({ platform, url, title, channel, category }) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      throw Object.assign(new Error('当前页面不是可收藏的视频地址'), { code: 'EINVAL' })
    }
    if (looksLikeVideo && !looksLikeVideo(platform, url)) {
      throw Object.assign(new Error('当前页面不是视频，先打开视频再收藏'), { code: 'ENOTARGET' })
    }
    const key = canonical ? canonical(platform, url) : ''
    if (!key) throw Object.assign(new Error('无法识别当前视频'), { code: 'ENOTARGET' })
    const ch = channel || (channelOf ? channelOf(platform, url) : '')
    const data = store.read()
    const prev = data.items[key]
    const cat = isValidCategory(category) ? category : normalizeCategory({ platform, url, title, channel: ch, category: prev && prev.category })
    const now = Date.now()
    const item = {
      key,
      platform: String(platform || ''),
      url,
      title: String(title || (prev && prev.title) || url).trim().slice(0, 160) || url,
      category: cat,
      createdAt: (prev && prev.createdAt) || now,
      updatedAt: now,
    }
    data.items[key] = item
    store.save()
    changed()
    return { item, added: !prev, category: cat }
  }

  function remove(key) {
    const data = store.read()
    const prev = data.items[key]
    if (!prev) return { removed: false }
    delete data.items[key]
    store.save()
    changed()
    return { removed: true }
  }

  function setCategory(key, category) {
    if (!isValidCategory(category)) throw Object.assign(new Error('分类不存在'), { code: 'EINVAL' })
    const data = store.read()
    const item = data.items[key]
    if (!item) throw Object.assign(new Error('收藏条目不存在'), { code: 'ENOTARGET' })
    item.category = category
    item.updatedAt = Date.now()
    store.save()
    changed()
    return { item }
  }

  function clear() {
    store.read().items = {}
    store.save()
    changed()
    return { ok: true }
  }

  function counts() {
    return { favorites: Object.keys(store.read().items).length }
  }

  return { list, groups, find, add, remove, setCategory, clear, counts, categories: CATEGORIES }
}
