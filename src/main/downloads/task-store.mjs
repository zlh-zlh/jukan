/**
 * 下载任务表（对应华为视频 Room 下载任务表）：JSON 原子落盘，只保留最近 MAX_TASKS 条。
 * 任务字段：id / kind / platform / pageUrl / referer / ua / title / author /
 *           total / done / state / error / dir / images / slots / createdAt / updatedAt。
 * slots：选图下载时每张图在原作品中的序号（0 起），用于保持原图文件编号；不选图时为空。
 * state 取 queued | running | done | failed | cancelled；启动时把上次遗留的 queued/running 标为 failed（可重试）。
 */
import { createStore } from '../kernel/stores.mjs'
import { dataFile } from '../kernel/paths.mjs'

export const DOWNLOAD_STATES = Object.freeze(['queued', 'running', 'done', 'failed', 'cancelled'])
const FINISHED = new Set(['done', 'failed', 'cancelled'])
const MAX_TASKS = 40

function clean(t) {
  if (!t || typeof t !== 'object') return null
  const id = String(t.id || '')
  if (!id) return null
  const state = DOWNLOAD_STATES.includes(t.state) ? t.state : 'failed'
  const num = (v) => Math.max(0, Math.round(Number(v) || 0))
  return {
    id,
    kind: String(t.kind || 'gallery'),
    platform: String(t.platform || ''),
    pageUrl: String(t.pageUrl || ''),
    referer: String(t.referer || ''),
    ua: String(t.ua || ''),
    title: String(t.title || ''),
    author: String(t.author || ''),
    total: num(t.total),
    done: Math.min(num(t.total), num(t.done)),
    state,
    error: String(t.error || ''),
    dir: String(t.dir || ''),
    images: Array.isArray(t.images) ? t.images.filter((u) => typeof u === 'string').slice(0, 120) : [],
    slots: Array.isArray(t.slots) ? t.slots.filter((n) => Number.isInteger(n) && n >= 0).slice(0, 120) : [],
    createdAt: Number(t.createdAt) || Date.now(),
    updatedAt: Number(t.updatedAt) || Date.now(),
  }
}

function view(t) {
  const { images, slots, referer, ua, ...rest } = t
  return rest
}

export function createTaskStore({ file = dataFile('downloads.json') } = {}) {
  const store = createStore(file, {
    create: () => ({ tasks: [] }),
    migrate: (raw) => ({
      tasks: (Array.isArray(raw && raw.tasks) ? raw.tasks : [])
        .map(clean)
        .filter(Boolean)
        .slice(-MAX_TASKS),
    }),
  })

  function all() {
    return (store.read().tasks || []).map(clean).filter(Boolean)
  }

  function saveAll(tasks) {
    store.replace({ tasks })
  }

  function list() {
    return all()
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
      .map(view)
  }

  function raw(id) {
    return all().find((t) => t.id === id) || null
  }

  function add(task) {
    const t = clean(task)
    if (!t) throw Object.assign(new Error('下载任务缺少 ID'), { code: 'EINVAL' })
    let tasks = all()
    tasks.push(t)
    if (tasks.length > MAX_TASKS) {
      let drop = tasks.length - MAX_TASKS
      tasks = tasks.filter((x) => {
        if (drop > 0 && FINISHED.has(x.state)) {
          drop -= 1
          return false
        }
        return true
      })
      if (tasks.length > MAX_TASKS) tasks = tasks.slice(-MAX_TASKS)
    }
    saveAll(tasks)
    return t
  }

  function patch(id, fields) {
    const tasks = all()
    const i = tasks.findIndex((t) => t.id === id)
    if (i < 0) return null
    const next = clean({ ...tasks[i], ...fields, updatedAt: Date.now() })
    if (!next) return null
    tasks[i] = next
    saveAll(tasks)
    return next
  }

  /** 启动时把上次退出遗留的排队/进行中任务标为失败，提示可重试。 */
  function interruptPending() {
    const tasks = all()
    let n = 0
    for (const t of tasks) {
      if (t.state !== 'queued' && t.state !== 'running') continue
      t.state = 'failed'
      t.error = '上次退出时未完成'
      t.updatedAt = Date.now()
      n += 1
    }
    if (n) saveAll(tasks)
    return n
  }

  function clearFinished() {
    const tasks = all()
    const keep = tasks.filter((t) => !FINISHED.has(t.state))
    const removed = tasks.length - keep.length
    if (removed) saveAll(keep)
    return removed
  }

  return { list, raw, add, patch, interruptPending, clearFinished }
}
