/**
 * 图文原图下载（本地能力）：平台包声明 capabilities.gallery 并在 inject/gallery.js 提供 HOOK/EXTRACT。
 * 主进程负责：document-start 给对应平台页面下发采集钩子、点击下载时在主世界执行 EXTRACT、
 * 校验链接后用平台会话（带页面 Referer/UA）拉取图片并按「作者 - 标题 (ID)/001.jpg」落盘。
 * 下载走任务队列（downloads/task-store.mjs 落盘任务表 + downloads/scheduler.mjs 并发调度），
 * 连点或切页不再互相拒绝，失败保留任务可重试。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { app, ipcMain, session, shell } from 'electron'
import { settings } from '../kernel/settings.mjs'
import { logger } from '../kernel/logger.mjs'
import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'
import { normalizeGallery, sniffImageExt, galleryFolderName, galleryFileName } from '../../shared/gallery.mjs'
import { createScheduler } from '../downloads/scheduler.mjs'
import { createTaskStore } from '../downloads/task-store.mjs'

const MAX_IMAGE_BYTES = 60 * 1024 * 1024
const FETCH_TIMEOUT_MS = 30000
const CONCURRENCY = 4
const TASK_CONCURRENCY = 2
const fail = (msg, code = 'EINVAL') => Object.assign(new Error(msg), { code })

export function createGallery({ registry, capabilities, getActive, isHostView = null, log = logger, userAgent = '' } = {}) {
  const tasks = createTaskStore()
  const interrupted = tasks.interruptPending()
  if (interrupted) log.info('gallery', `上次退出遗留 ${interrupted} 个下载任务未完成，已标记为失败可重试`)
  let seq = 0
  const scheduler = createScheduler({ limit: TASK_CONCURRENCY, worker: (id) => runTask(id) })

  function changed() {
    bus.emit(TOPICS.DOWNLOADS_CHANGED, null)
  }

  function toast(text, kind = 'info') {
    bus.emit(TOPICS.TOAST, { text, kind })
  }

  function platformOfSession(ses) {
    if (!ses) return ''
    for (const p of registry.list()) {
      try {
        if (session.fromPartition(p.partition) === ses) return p.id
      } catch (_) {}
    }
    return ''
  }

  // preload 在 document-start 同步取采集钩子（按发送者所属平台分区判定平台包；只发给平台宿主视图）
  ipcMain.on('agent:gallery-hook', (event) => {
    let bundle = null
    try {
      if (!isHostView || isHostView(event.sender)) {
        const pid = platformOfSession(event.sender.session)
        bundle = pid ? capabilities.galleryBundleSync(pid) : null
      }
    } catch (e) {
      log.warn('gallery', `下发图文采集钩子失败: ${(e && e.message) || e}`)
    }
    event.returnValue = bundle
  })

  // 页面悬浮框点击下载：只接受「当前活动平台宿主视图」自己发来的请求（远程页面脚本无法直接调用）
  ipcMain.removeHandler('agent:gallery-download')
  ipcMain.handle('agent:gallery-download', async (event, payload) => {
    const active = (getActive && getActive()) || {}
    if (!active.wc || active.wc.isDestroyed() || event.sender.id !== active.wc.id) {
      return { ok: false, error: { code: 'ENOTARGET', message: '请先切到当前平台的图文页面再下载' } }
    }
    try {
      // 悬浮框选了部分图片：只接受 0–999 的整数序号，其余丢弃（真实范围由 download 对照当前作品校验）
      const raw = payload && typeof payload === 'object' ? payload : null
      let indices
      if (raw && Array.isArray(raw.indices) && raw.indices.length) {
        indices = raw.indices.filter((n) => Number.isInteger(n) && n >= 0 && n < 1000).slice(0, 200)
      }
      const data = await download(indices && indices.length ? { indices } : {})
      return { ok: true, data }
    } catch (e) {
      const msg = String((e && e.message) || e)
      if (!e || e.code !== 'ENOTARGET') log.warn('gallery', `悬浮框下载失败: ${msg}`)
      return { ok: false, error: { code: (e && e.code) || 'EFAIL', message: msg } }
    }
  })

  function defaultDir() {
    return path.join(app.getPath('downloads'), '聚看原图')
  }

  function resolveDir() {
    const raw = String(settings.get('downloadDir') || '').trim()
    if (!raw) return defaultDir()
    try {
      return path.resolve(raw)
    } catch (_) {
      return defaultDir()
    }
  }

  function info() {
    const custom = !!String(settings.get('downloadDir') || '').trim()
    const s = scheduler.stats()
    return { dir: resolveDir(), defaultDir: defaultDir(), custom, busy: s.running > 0 || s.queued > 0, queued: s.queued, running: s.running }
  }

  function originOf(rawUrl) {
    try {
      return new URL(rawUrl).origin
    } catch (_) {
      return ''
    }
  }

  async function extract() {
    const active = (getActive && getActive()) || {}
    const platformId = active.platformId || ''
    const wc = active.wc
    if (!platformId || !wc || wc.isDestroyed()) throw fail('还没有打开可用的平台页面', 'ENOTARGET')
    const p = registry.get(platformId)
    if (!p || !(p.capabilities && p.capabilities.gallery)) throw fail('当前平台不支持图文原图下载', 'ENOTSUP')
    const scripts = await capabilities.galleryOf(platformId)
    if (!scripts.extract) throw fail('该平台缺少图文采集脚本', 'ENOTSUP')
    let raw
    try {
      raw = await wc.executeJavaScript(scripts.extract, true)
    } catch (e) {
      throw fail(`读取页面图文数据失败: ${(e && e.message) || e}`, 'EAGENT')
    }
    let obj = raw
    if (typeof raw === 'string') {
      try {
        obj = JSON.parse(raw)
      } catch (_) {
        obj = null
      }
    }
    const norm = normalizeGallery(obj)
    if (!norm.ok) throw fail(norm.error || '未检测到图文作品数据', 'ENOTARGET')
    return { ...norm, platformId, pageUrl: wc.getURL(), referer: originOf(wc.getURL()) }
  }

  function sessionOf(platform) {
    const p = registry.get(platform)
    try {
      return session.fromPartition((p && p.partition) || `persist:${platform}`)
    } catch (_) {
      return session.defaultSession
    }
  }

  function headersOf(task) {
    const headers = {}
    const ua = task.ua || userAgent
    if (ua) headers['user-agent'] = ua
    if (task.referer) headers.referer = `${task.referer}/`
    return headers
  }

  async function fetchOne(url, index, ses, headers, workDir) {
    let lastErr = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctrl = new AbortController()
      const timer = setTimeout(() => {
        try {
          ctrl.abort()
        } catch (_) {}
      }, FETCH_TIMEOUT_MS)
      try {
        const res = await ses.fetch(url, { headers, redirect: 'follow', signal: ctrl.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = Buffer.from(await res.arrayBuffer())
        if (!buf.length) throw new Error('响应为空')
        if (buf.length > MAX_IMAGE_BYTES) throw new Error('图片超过 60MB 上限')
        const ct = String(res.headers.get('content-type') || '')
        const ext = sniffImageExt(buf, ct, url)
        if (!ext) throw new Error(`不是有效图片（content-type: ${ct || '未知'}）`)
        const name = galleryFileName(index, ext)
        await fsp.writeFile(path.join(workDir, name), buf)
        return { ok: true, file: name, bytes: buf.length }
      } catch (e) {
        lastErr = String((e && e.message) || e)
        if (attempt === 0) await new Promise((r) => setTimeout(r, 350))
      } finally {
        clearTimeout(timer)
      }
    }
    return { ok: false, error: lastErr }
  }

  /** 执行一个已入队的下载任务（由调度器按并发上限调用）。 */
  async function runTask(id) {
    const t = tasks.raw(id)
    if (!t) throw fail('下载任务不存在', 'ENOTARGET')
    const workDir = t.dir
    const ses = sessionOf(t.platform)
    const headers = headersOf(t)
    const total = t.images.length
    tasks.patch(id, { state: 'running', error: '', done: 0 })
    changed()
    try {
      await fsp.mkdir(workDir, { recursive: true })
    } catch (e) {
      const msg = `创建下载目录失败: ${(e && e.message) || e}`
      tasks.patch(id, { state: 'failed', error: msg })
      changed()
      toast('原图下载失败，请查看运行日志', 'error')
      throw fail(msg, 'EIO')
    }
    log.info('gallery', `开始下载图文原图: ${t.platform} ${t.title || '(无标题)'} 共 ${total} 张 → ${workDir}`)
    let next = 0
    let done = 0
    const results = new Array(total)
    const worker = async () => {
      while (next < total) {
        const i = next++
        const pos = Array.isArray(t.slots) && Number.isInteger(t.slots[i]) ? t.slots[i] : i
        const r = await fetchOne(t.images[i], pos, ses, headers, workDir)
        results[i] = r
        if (r && r.ok) {
          done += 1
          tasks.patch(id, { done })
          changed()
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, worker))
    const files = results.filter((r) => r && r.ok).map((r) => r.file)
    const failed = []
    results.forEach((r, i) => {
      if (!r || !r.ok) failed.push({ index: i + 1, error: (r && r.error) || '未知错误' })
    })
    for (const f of failed) log.warn('gallery', `第 ${f.index} 张原图下载失败: ${f.error}`)
    if (files.length === total) {
      tasks.patch(id, { state: 'done', done, error: '' })
      log.info('gallery', `图文原图下载完成: ${files.length} 张 → ${workDir}`)
      toast(`已保存 ${files.length} 张原图到 ${workDir}`, 'ok')
    } else if (files.length > 0) {
      tasks.patch(id, { state: 'failed', done, error: `成功 ${files.length}/${total}，失败 ${failed.length} 张` })
      log.warn('gallery', `图文原图部分完成: 成功 ${files.length}/${total}，失败 ${failed.length}`)
      toast(`已保存 ${files.length}/${total} 张原图，${failed.length} 张失败（详见运行日志）`, 'error')
    } else {
      tasks.patch(id, { state: 'failed', done: 0, error: '全部失败' })
      log.warn('gallery', `图文原图下载全部失败: ${t.title || t.id}`)
      toast('原图下载失败，请查看运行日志', 'error')
    }
    changed()
    return { total, saved: files.length, failed, files, dir: workDir }
  }

  async function download(payload = {}) {
    const extracted = await extract()
    let data = extracted
    let selectedSlots = null
    if (Array.isArray(payload.indices)) {
      const seen = new Set()
      const picked = []
      const slots = []
      for (const raw of payload.indices) {
        const i = Number(raw)
        if (!Number.isInteger(i) || i < 0 || i >= extracted.images.length || seen.has(i)) continue
        seen.add(i)
        picked.push(extracted.images[i])
        slots.push(i)
      }
      if (!picked.length) throw fail('没有选中可下载的图片', 'EINVAL')
      data = { ...extracted, images: picked }
      selectedSlots = slots
    }
    const folder = galleryFolderName(data)
    const workDir = path.join(resolveDir(), folder)
    if (payload && payload.dryRun) {
      log.info('gallery', `解析图文原图: ${data.platformId} ${data.id || '(无ID)'} 共 ${data.images.length} 张`)
      return {
        dryRun: true,
        id: data.id,
        platform: data.platformId,
        title: data.title,
        author: data.author,
        count: data.images.length,
        images: data.images,
        dir: workDir,
      }
    }
    const active = (getActive && getActive()) || {}
    const wc = active.wc
    let ua = userAgent
    try {
      if (wc && !wc.isDestroyed()) ua = wc.getUserAgent() || ua
    } catch (_) {}
    const now = Date.now()
    const id = `g${now.toString(36)}${(++seq).toString(36)}`
    const task = tasks.add({
      id, kind: 'gallery', platform: data.platformId, pageUrl: data.pageUrl || '',
      referer: data.referer || '', ua, title: data.title || '', author: data.author || '',
      total: data.images.length, done: 0, state: 'queued', error: '', dir: workDir,
      images: data.images, slots: selectedSlots || undefined, createdAt: now, updatedAt: now,
    })
    changed()
    log.info('gallery', `下载任务入队: ${data.platformId} ${data.id || '(无ID)'} 共 ${data.images.length} 张 → ${workDir}`)
    toast(`发现 ${data.images.length} 张原图，正在保存…`)
    const r = await scheduler.add(task.id)
    return {
      dryRun: false,
      id: data.id,
      platform: data.platformId,
      title: data.title,
      author: data.author,
      total: r.total,
      saved: r.saved,
      failed: r.failed,
      dir: workDir,
      files: r.files,
      taskId: task.id,
    }
  }

  async function retry(id) {
    const t = tasks.raw(id)
    if (!t) throw fail('下载任务不存在', 'ENOTARGET')
    if (t.state === 'queued' || t.state === 'running') throw fail('该任务还在下载队列里', 'EBUSY')
    if (!t.images.length) throw fail('该任务没有可重试的原图地址', 'ENODATA')
    tasks.patch(id, { state: 'queued', done: 0, error: '' })
    changed()
    log.info('gallery', `重试下载任务: ${t.title || t.id}`)
    const r = await scheduler.add(id)
    return { taskId: id, total: r.total, saved: r.saved, failed: r.failed, dir: r.dir }
  }

  function cancel(id) {
    const t = tasks.raw(id)
    if (!t) throw fail('下载任务不存在', 'ENOTARGET')
    if (t.state !== 'queued' || !scheduler.cancel(id)) throw fail('只有排队中的任务可以取消', 'EBUSY')
    tasks.patch(id, { state: 'cancelled', error: '' })
    changed()
    log.info('gallery', `取消排队任务: ${t.title || t.id}`)
    return { id, state: 'cancelled' }
  }

  function listTasks() {
    const s = scheduler.stats()
    return { tasks: tasks.list(), queued: s.queued, running: s.running, limit: s.limit }
  }

  function clearFinished() {
    const removed = tasks.clearFinished()
    if (removed) changed()
    return { removed }
  }

  async function openDir() {
    const dir = resolveDir()
    try {
      await fsp.mkdir(dir, { recursive: true })
    } catch (e) {
      throw fail(`创建下载目录失败: ${(e && e.message) || e}`, 'EIO')
    }
    const err = await shell.openPath(dir).catch((e) => String((e && e.message) || e))
    if (err) log.warn('gallery', `打开下载目录失败: ${err}`)
    else log.info('gallery', `打开下载目录: ${dir}`)
    return { dir, opened: !err }
  }

  function registerRoutes(router) {
    router.register('gallery:info', () => info())
    router.register('gallery:download', ({ payload }) => download(payload))
    router.register('gallery:openDir', () => openDir())
    router.register('downloads:list', () => listTasks())
    router.register('downloads:retry', ({ payload }) => retry(payload.id))
    router.register('downloads:cancel', ({ payload }) => cancel(payload.id))
    router.register('downloads:clear', () => clearFinished())
  }

  return { info, extract, download, retry, cancel, listTasks, openDir, registerRoutes, dir: resolveDir }
}
