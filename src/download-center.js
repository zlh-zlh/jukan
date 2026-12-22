/**
 * 下载任务管理（运行态）
 *
 * 只包装各平台 session 的 will-download 给出的 DownloadItem：
 *   - 记录任务台账（经 media-center 持久化）：进度、速度、状态、落盘路径
 *   - 提供暂停 / 继续 / 取消，供「本地中心 → 下载」面板调用
 * 真正的落盘位置、重名处理仍由 main.js 的 attachDownloads 决定，这里不重复管。
 */
'use strict'

const path = require('path')
const mediaCenter = require('./media-center.js')

const live = new Map() // taskId -> { item, task, lastBytes, lastAt, speed }
let seq = 0

function safeLabel(name) {
  return String(name || '未命名文件').replace(/[\\/:*?"<>|\r\n\t]/g, '_').slice(0, 120)
}

/**
 * @param {string} platform 平台 id
 * @param {Electron.DownloadItem} item
 * @param {{savePath?: string, name?: string}} opts
 */
function start(platform, item, opts = {}) {
  const id = `dl-${Date.now().toString(36)}-${++seq}`
  const savePath = opts.savePath || ''
  const task = {
    id,
    platform,
    name: safeLabel(opts.name || (savePath ? path.basename(savePath) : '') || item.getFilename() || '未命名文件'),
    url: item.getURL(),
    totalBytes: item.getTotalBytes() || 0,
    receivedBytes: item.getReceivedBytes() || 0,
    state: 'progressing',
    paused: false,
    speed: 0,
    savePath,
    startedAt: Date.now(),
    endedAt: 0,
  }
  const entry = { item, task, lastBytes: task.receivedBytes, lastAt: Date.now(), speed: 0 }
  live.set(id, entry)

  const sync = () => {
    try {
      task.totalBytes = item.getTotalBytes() || task.totalBytes
      task.receivedBytes = item.getReceivedBytes() || task.receivedBytes
      if (item.isPaused()) {
        task.state = 'paused'
        task.paused = true
        task.speed = 0
      } else {
        task.state = 'progressing'
        task.paused = false
        const now = Date.now()
        const dt = now - entry.lastAt
        if (dt >= 400) {
          const db = Math.max(0, task.receivedBytes - entry.lastBytes)
          entry.speed = Math.round(db / (dt / 1000))
          entry.lastBytes = task.receivedBytes
          entry.lastAt = now
        }
        task.speed = entry.speed
      }
      mediaCenter.downloadUpsert(task)
    } catch (_) {}
  }

  item.on('updated', (_e, state) => {
    if (state === 'interrupted' && !item.isPaused()) {
      task.state = 'interrupted'
      task.paused = false
      task.speed = 0
      try {
        task.receivedBytes = item.getReceivedBytes() || task.receivedBytes
        task.totalBytes = item.getTotalBytes() || task.totalBytes
      } catch (_) {}
      mediaCenter.downloadUpsert(task)
    } else {
      sync()
    }
  })
  item.once('done', (_e, state) => {
    task.state = state || 'completed'
    task.paused = false
    task.speed = 0
    task.endedAt = Date.now()
    try {
      task.receivedBytes = item.getReceivedBytes() || task.receivedBytes
      task.totalBytes = item.getTotalBytes() || task.totalBytes
    } catch (_) {}
    live.delete(id)
    mediaCenter.downloadUpsert(task)
  })
  mediaCenter.downloadUpsert(task)
  return task
}

function pause(id) {
  const e = live.get(id)
  if (!e) return { ok: false, error: '任务已结束，无法暂停' }
  try {
    e.item.pause()
    e.task.state = 'paused'
    e.task.paused = true
    e.task.speed = 0
    mediaCenter.downloadUpsert(e.task)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
}

function resume(id) {
  const e = live.get(id)
  if (!e) return { ok: false, error: '任务已结束，无法继续' }
  try {
    if (typeof e.item.canResume === 'function' && !e.item.canResume()) {
      return { ok: false, error: '该下载不支持断点续传，请重新下载' }
    }
    e.item.resume()
    e.task.state = 'progressing'
    e.task.paused = false
    mediaCenter.downloadUpsert(e.task)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
}

function cancel(id) {
  const e = live.get(id)
  if (!e) return { ok: false, error: '任务已结束，无法取消' }
  try {
    e.item.cancel()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
}

/** 记录一条不经 DownloadItem 的本机动作（如爱奇艺画面快照直接写盘） */
function recordLocalDone({ platform, name, savePath, bytes }) {
  const id = `local-${Date.now().toString(36)}-${++seq}`
  mediaCenter.downloadUpsert({
    id,
    platform,
    name: safeLabel(name),
    url: '',
    totalBytes: Number(bytes) || 0,
    receivedBytes: Number(bytes) || 0,
    state: 'completed',
    paused: false,
    speed: 0,
    savePath: savePath || '',
    startedAt: Date.now(),
    endedAt: Date.now(),
  })
}

function isLive(id) {
  return live.has(id)
}

module.exports = { start, pause, resume, cancel, recordLocalDone, isLive }
