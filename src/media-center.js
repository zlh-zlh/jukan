/**
 * 本地媒体中心（纯 Node，不依赖 electron）：待看清单 / 观看记录 / 下载台账
 *
 * 数据全部落在 ~/.jukan/ 下（与 settings.json、logs 同目录）：
 *   watchlist.json  { items: [{ key, platform, url, title, addedAt }] }
 *   history.json    { items: { <key>: { key, platform, url, title, t, d, updatedAt } } }
 *   downloads.json  { items: [...] }   下载任务台账（运行中的进度由 download-center 更新）
 *
 * 设计要点：
 *  - 写入全部走「定时合并 + 退出前 flush」，轮询进度不会把磁盘打满；
 *  - 单文件原子写（先写 .tmp 再 rename），异常退出也不会留半截 JSON；
 *  - 文件损坏时按空数据启动，不影响软件本身。
 */
'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')

const LIMITS = { watch: 300, history: 400, downloads: 80 }

let baseDir = ''
let loaded = false
let watchlist = []
let history = {} // key -> rec
let downloads = []
const timers = {}
const dirty = { watch: false, history: false, downloads: false }

function init(opts = {}) {
  baseDir = opts.dir || path.join(os.homedir(), '.jukan')
  loaded = true
  for (const k of Object.keys(timers)) {
    clearTimeout(timers[k])
    delete timers[k]
  }
  dirty.watch = dirty.history = dirty.downloads = false

  const w = readJson('watchlist.json')
  watchlist = Array.isArray(w && w.items) ? w.items.filter(validWatch) : []

  const h = readJson('history.json')
  history = {}
  if (h && h.items && typeof h.items === 'object' && !Array.isArray(h.items)) {
    for (const [k, v] of Object.entries(h.items)) {
      if (v && typeof v === 'object' && v.key) history[k] = normalizeHistory(v)
    }
  }

  const d = readJson('downloads.json')
  downloads = Array.isArray(d && d.items) ? d.items.filter((t) => t && t.id) : []
  // 上次退出时还在下载的任务：本次没有对应的 DownloadItem，标成「已中断」。
  // 这里要立刻落盘，否则 downloads.json 里会一直留着 progressing/paused 的僵尸记录，
  // 下次启动再被读出来重复纠正；界面也只把这类任务当结束态处理（可移除，不可继续/暂停）。
  let staleChanged = false
  for (const t of downloads) {
    if (t.state === 'progressing' || t.state === 'paused') {
      t.state = 'interrupted'
      t.paused = false
      t.speed = 0
      t.stale = true
      t.endedAt = t.endedAt || Date.now()
      staleChanged = true
    }
  }
  if (staleChanged) writeJson('downloads.json', { version: 1, items: downloads })
  return getAll()
}

function ensure() {
  if (!loaded) init()
}

function fileOf(name) {
  return path.join(baseDir, name)
}

function readJson(name) {
  try {
    return JSON.parse(fs.readFileSync(fileOf(name), 'utf8'))
  } catch (_) {
    return null
  }
}

function writeJson(name, obj) {
  try {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 })
    const f = fileOf(name)
    const tmp = f + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, f)
  } catch (_) {
    /* 磁盘异常时保留内存态，下次再试 */
  }
}

function scheduleSave(which, delay = 1800) {
  dirty[which] = true
  if (timers[which]) clearTimeout(timers[which])
  timers[which] = setTimeout(() => {
    delete timers[which]
    flush(which)
  }, delay)
}

function flush(which) {
  if (!loaded) return
  const list = which ? [which] : ['watch', 'history', 'downloads']
  for (const k of list) {
    if (!dirty[k]) continue
    if (timers[k]) {
      clearTimeout(timers[k])
      delete timers[k]
    }
    dirty[k] = false
    if (k === 'watch') writeJson('watchlist.json', { version: 1, items: watchlist })
    else if (k === 'history') writeJson('history.json', { version: 1, items: history })
    else writeJson('downloads.json', { version: 1, items: downloads })
  }
}

function flushAll() {
  flush(null)
}

/* ------------------------------------------------ URL 归一：同一部片子的稳定 key */

// 去掉会影响「是不是同一页」的跟踪参数（各家分享链接常带一串）
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'spm', 'from', 'share_source', 'share_medium', 'share_plat', 'share_tag',
  'share_session_id', 'share_token', 'vd_source', 'is_story_h5', 'timestamp',
  'app_platform', 'app_version', 'tt_from', 'refer', 'referer', 'wxshare_count',
])

function canonicalKey(platform, rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl || ''))
  } catch (_) {
    return ''
  }
  if (!/^https?:$/.test(u.protocol)) return ''
  const p = String(platform || '')
  const pathname = u.pathname
  const q = u.searchParams

  if (p === 'tencent') {
    let m = /\/x\/(?:cover|page|movie|advplay)\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)\.html/i.exec(pathname)
    if (m) return `tencent:${m[1]}:${m[2]}`
    if (q.get('vid')) return `tencent:vid:${q.get('vid')}`
    if (q.get('cid')) return `tencent:cid:${q.get('cid')}`
  } else if (p === 'iqiyi') {
    let m = /\/v_([0-9a-z]+)\.html/i.exec(pathname)
    if (m) return `iqiyi:${m[1].toLowerCase()}`
    const v = q.get('v') || q.get('video_id') || q.get('vid')
    if (v) return `iqiyi:${String(v).toLowerCase()}`
  } else if (p === 'youku') {
    let m = /\/v_show\/id_([A-Za-z0-9=]+)/i.exec(pathname)
    if (m) return `youku:${m[1]}`
    const vid = q.get('vid')
    if (vid) return `youku:${vid}`
  } else if (p === 'bili') {
    let m = /\/(BV[0-9A-Za-z]{10})/.exec(pathname)
    if (m) return `bili:${m[1]}`
    m = /\/video\/av(\d+)/i.exec(pathname)
    if (m) return `bili:av${m[1]}`
    m = /\/bangumi\/play\/(ep\d+|ss\d+)/i.exec(pathname)
    if (m) return `bili:${m[1].toLowerCase()}`
    const bvid = q.get('bvid')
    if (bvid) return `bili:${bvid}`
  } else if (p === 'douyin') {
    let m = /\/(?:video|note)\/(\d+)/.exec(pathname)
    if (m) return `douyin:${m[1]}`
    const mid = q.get('modal_id')
    if (mid) return `douyin:${mid}`
  }

  // 兜底：同协议 + 同域名 + 路径 + 去掉跟踪参数后的查询串
  const kept = []
  for (const [k, v] of q.entries()) {
    if (TRACKING_PARAMS.has(k.toLowerCase())) continue
    kept.push([k, v])
  }
  kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const qs = kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
  return `${p}:${u.host.toLowerCase()}${pathname}${qs ? '?' + qs : ''}`
}

/* ------------------------------------------------------------ 待看清单 */

function validWatch(it) {
  return it && typeof it === 'object' && typeof it.key === 'string' && typeof it.url === 'string' && it.platform
}

function watchList() {
  ensure()
  return watchlist.slice().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
}

function isInWatch(platform, rawUrl) {
  ensure()
  const key = canonicalKey(platform, rawUrl)
  return !!key && watchlist.some((x) => x.key === key)
}

function watchAdd({ platform, url, title }) {
  ensure()
  const key = canonicalKey(platform, url)
  if (!key) return { ok: false, error: '无效的视频地址' }
  const hit = watchlist.find((x) => x.key === key)
  if (hit) {
    // 已存在：标题变了就顺手刷新
    const t = cleanTitle(title)
    if (t && t !== hit.title) {
      hit.title = t
      scheduleSave('watch')
    }
    return { ok: true, added: false, existed: true, item: hit }
  }
  const item = {
    key,
    platform,
    url: String(url),
    title: cleanTitle(title) || String(url),
    addedAt: Date.now(),
  }
  watchlist.unshift(item)
  if (watchlist.length > LIMITS.watch) watchlist.length = LIMITS.watch
  scheduleSave('watch', 200)
  return { ok: true, added: true, existed: false, item }
}

function watchToggle({ platform, url, title }) {
  ensure()
  const key = canonicalKey(platform, url)
  if (!key) return { ok: false, error: '无效的视频地址' }
  const i = watchlist.findIndex((x) => x.key === key)
  if (i >= 0) {
    watchlist.splice(i, 1)
    scheduleSave('watch', 200)
    return { ok: true, added: false, removed: true }
  }
  const item = { key, platform, url: String(url), title: cleanTitle(title) || String(url), addedAt: Date.now() }
  watchlist.unshift(item)
  if (watchlist.length > LIMITS.watch) watchlist.length = LIMITS.watch
  scheduleSave('watch', 200)
  return { ok: true, added: true, item }
}

function watchRemove(key) {
  ensure()
  const i = watchlist.findIndex((x) => x.key === key)
  if (i >= 0) {
    watchlist.splice(i, 1)
    scheduleSave('watch', 200)
  }
  return { ok: true }
}

function watchClear() {
  ensure()
  watchlist = []
  scheduleSave('watch', 200)
  return { ok: true }
}

function cleanTitle(t) {
  return String(t || '').replace(/\s+/g, ' ').trim().slice(0, 160)
}

/* ------------------------------------------------------------ 观看记录 */

function normalizeHistory(v) {
  return {
    key: v.key,
    platform: v.platform || '',
    url: String(v.url || ''),
    title: cleanTitle(v.title),
    t: Math.max(0, Number(v.t) || 0),
    d: Math.max(0, Number(v.d) || 0),
    updatedAt: Number(v.updatedAt) || Date.now(),
  }
}

function getHistory(key) {
  ensure()
  return key && history[key] ? { ...history[key] } : null
}

function historyList() {
  ensure()
  return Object.values(history)
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
}

/**
 * 轮询里拿到播放进度时调用。同一 key 的进度只增不减（回看前面不会把「看到哪」倒退）；
 * 看完（距结尾 ≤5 秒）保留记录但进度封顶在结尾前，下次打开由界面自行判断。
 */
function touchHistory({ platform, key, url, title, t, d }) {
  ensure()
  if (!key) return
  const now = Date.now()
  const prev = history[key]
  const cur = Math.max(0, Number(t) || 0)
  const dur = Math.max(0, Number(d) || 0)
  const title2 = cleanTitle(title)
  if (!prev) {
    history[key] = { key, platform, url: String(url || ''), title: title2, t: cur, d: dur, updatedAt: now }
  } else {
    // 回拖到开头重看：若上次位置已接近结尾，允许从头重新记
    const finishedBefore = prev.d > 0 && prev.d - prev.t < 8
    const restart = cur < 5 && finishedBefore && prev.t > 30
    prev.t = restart ? cur : Math.max(prev.t || 0, cur)
    if (dur > 0) prev.d = dur
    if (title2) prev.title = title2
    if (url) prev.url = String(url)
    if (platform) prev.platform = platform
    prev.updatedAt = now
  }
  if (Object.keys(history).length > LIMITS.history) {
    const all = Object.values(history).sort((a, b) => a.updatedAt - b.updatedAt)
    for (const old of all.slice(0, all.length - LIMITS.history)) delete history[old.key]
  }
  scheduleSave('history', 3000)
}

function historyRemove(key) {
  ensure()
  if (history[key]) {
    delete history[key]
    scheduleSave('history', 200)
  }
  return { ok: true }
}

function historyClear() {
  ensure()
  history = {}
  scheduleSave('history', 200)
  return { ok: true }
}

/* ------------------------------------------------------------ 下载台账 */

function downloadUpsert(task) {
  ensure()
  if (!task || !task.id) return
  const copy = { ...task }
  const i = downloads.findIndex((x) => x.id === task.id)
  if (i >= 0) downloads[i] = copy
  else downloads.unshift(copy)
  if (downloads.length > LIMITS.downloads) downloads.length = LIMITS.downloads
  scheduleSave('downloads', 1200)
}

function downloadRemove(id) {
  ensure()
  const i = downloads.findIndex((x) => x.id === id)
  if (i >= 0) {
    downloads.splice(i, 1)
    scheduleSave('downloads', 200)
  }
  return { ok: true }
}

/** 清掉已结束（完成 / 取消 / 失败 / 中断）的记录，保留正在下载和暂停中的 */
function downloadClearEnded() {
  ensure()
  downloads = downloads.filter((t) => t.state === 'progressing' || t.state === 'paused')
  scheduleSave('downloads', 200)
  return { ok: true }
}

/* ------------------------------------------------------------ 汇总 */

function getAll() {
  ensure()
  return {
    watchlist: watchList(),
    history: historyList(),
    downloads: downloads.slice(),
  }
}

function stats() {
  ensure()
  return {
    watch: watchlist.length,
    history: Object.keys(history).length,
    downloads: {
      total: downloads.length,
      active: downloads.filter((t) => t.state === 'progressing' || t.state === 'paused').length,
    },
  }
}

module.exports = {
  init,
  canonicalKey,
  getAll,
  stats,
  // 待看
  watchList,
  isInWatch,
  watchAdd,
  watchToggle,
  watchRemove,
  watchClear,
  // 观看记录
  getHistory,
  historyList,
  touchHistory,
  historyRemove,
  historyClear,
  // 下载台账
  downloadUpsert,
  downloadRemove,
  downloadClearEnded,
  // 落盘
  flush,
  flushAll,
}
