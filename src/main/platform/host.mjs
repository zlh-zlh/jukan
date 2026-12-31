import { WebContentsView, shell } from 'electron'
import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'
import { logger } from '../kernel/logger.mjs'
import { classify } from './navigation.mjs'
import { HEADER_H } from '../../shared/layout.mjs'

/**
 * 每平台一个宿主（懒创建）。负责：视图/分区/UA、注入 preload、导航守卫与链接分类、
 * 切平台时暂停上一个平台的播放并让位、以及 SurfaceManager 的让位开关。
 */
const SAFE_SCHEMES = /^(?:https?|about|data|blob|javascript):/i

export function createHostManager({ registry, getMainWindow, preload, getUserAgent, videoPopup, openVideo, onInput, onTarget, onDomReady }) {
  const hosts = new Map()
  let activeId = null
  let blocked = false

  function bounds() {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return { x: 0, y: HEADER_H, width: 0, height: 0 }
    const [w, h] = win.getContentSize()
    return { x: 0, y: HEADER_H, width: Math.max(0, w), height: Math.max(0, h - HEADER_H) }
  }
  function attach(h) {
    const win = getMainWindow()
    if (!win || win.isDestroyed() || h.attached || blocked) return
    try {
      win.contentView.addChildView(h.view)
      h.attached = true
      h.view.setBounds(bounds())
    } catch (e) {
      logger.warn('platform', `attach ${h.id} 失败: ${e.message}`)
    }
  }
  function detach(h) {
    if (!h.attached) return
    const win = getMainWindow()
    try {
      if (win && !win.isDestroyed()) win.contentView.removeChildView(h.view)
    } catch (_) {}
    h.attached = false
  }

  function blockPrivateScheme(platformId, event, url) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url) || SAFE_SCHEMES.test(url)) return
    // 自定义私有协议（xxx://，客户端跳转链接）一律拦下，绝不交给系统拉起官方客户端
    event.preventDefault()
    logger.info('security', `${platformId} 拦截非 http 导航: ${url.slice(0, 80)}`)
  }

  function guard(wc, platformId) {
    wc.setWindowOpenHandler(({ url }) => {
      const c = classify(platformId, url, { videoPopup: videoPopup() })
      if (c.kind === 'video') openVideo(platformId, url)
      else if (c.kind === 'external') shell.openExternal(url).catch(() => {})
      return { action: 'deny' }
    })
    wc.on('will-navigate', (event, url) => {
      blockPrivateScheme(platformId, event, url)
      if (event.defaultPrevented || !/^https?:/i.test(url)) return
      if (url === wc.getURL()) return
      const c = classify(platformId, url, { videoPopup: videoPopup() })
      if (c.kind === 'video') {
        event.preventDefault()
        openVideo(platformId, url)
      }
    })
    wc.on('will-redirect', (event, url) => {
      blockPrivateScheme(platformId, event, url)
    })
    wc.on('dom-ready', () => {
      if (onDomReady) {
        try {
          Promise.resolve(onDomReady(platformId, wc)).catch(() => {})
        } catch (_) {}
      }
    })
    wc.on('before-input-event', (event, input) => {
      if (onInput) onInput(wc, event, input)
    })
    const emit = () => bus.emit(TOPICS.PLATFORM_STATE, state())
    for (const ev of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-fail-load']) wc.on(ev, emit)
    // 运行细节日志：页面导航/加载完成/失败/渲染进程异常（供设置 → 运行日志查看）
    wc.on('did-navigate', (_e, url) => logger.info('platform', `${platformId} 打开页面: ${String(url).slice(0, 200)}`))
    wc.on('did-navigate-in-page', (_e, url) => logger.debug('platform', `${platformId} 页内跳转: ${String(url).slice(0, 200)}`))
    wc.on('did-finish-load', () => logger.info('platform', `${platformId} 加载完成: ${(wc.getTitle() || '').slice(0, 80)} | ${String(wc.getURL()).slice(0, 180)}`))
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (!isMainFrame) return
      if (code === -3) logger.info('platform', `${platformId} 上一次导航被新请求取代`)
      else logger.warn('platform', `${platformId} 加载失败 ${code} ${desc}: ${String(url).slice(0, 180)}`)
    })
    wc.on('render-process-gone', (_e, d) => logger.error('platform', `${platformId} 渲染进程退出: ${d.reason || 'unknown'} (exit ${d.exitCode})`))
    wc.on('unresponsive', () => logger.warn('platform', `${platformId} 页面无响应`))
    wc.on('responsive', () => logger.info('platform', `${platformId} 页面恢复响应`))
  }

  function ensure(id) {
    const p = registry.get(id)
    if (!p) throw Object.assign(new Error('未知平台'), { code: 'ENOTSUP' })
    if (hosts.has(id)) return hosts.get(id)
    const view = new WebContentsView({
      webPreferences: {
        partition: p.partition,
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        autoplayPolicy: 'user-gesture-required',
      },
    })
    const wc = view.webContents
    try {
      wc.setUserAgent(getUserAgent())
    } catch (_) {}
    view.setBackgroundColor('#17181a')
    const h = { id, platform: p, view, wc, loaded: false, ready: false, attached: false, committed: false, commitTimer: null, targetId: `view:${id}` }
    hosts.set(id, h)
    guard(wc, id)
    // 预热/后台视图静音，避免没打开的页签出声；切到活动平台时 activate 会解除
    try {
      wc.setAudioMuted(activeId !== id)
    } catch (_) {}
    // 首次可绘制（dom-ready）才算就绪：就绪前不挂到舞台上，避免露出黑底
    wc.once('dom-ready', () => markReady(h))
    // 兜底：部分站点（如爱奇艺）资源挂起会让 dom-ready 迟到很久，但文档已解析完成；did-finish-load 同理
    wc.on('did-finish-load', () => markReady(h))
    // 兜底：部分站点（如爱奇艺）资源/脚本挂起会让 dom-ready 迟到很久；文档已提交就是真页面，最多等 1.2s 先挂上渐进显示
    wc.on('did-navigate', () => {
      h.committed = true
      if (h.ready || h.commitTimer) return
      h.commitTimer = setTimeout(() => { h.commitTimer = null; markReady(h) }, 1200)
      if (h.commitTimer.unref) h.commitTimer.unref()
    })
    // 连接被拒/DNS 失败等：Chromium 错误页也是"有内容"，直接挂上，别让加载卡片一直转
    wc.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      markReady(h)
    })
    wc.once('destroyed', () => {
      if (h.commitTimer) { clearTimeout(h.commitTimer); h.commitTimer = null }
      hosts.delete(id)
    })
    if (onTarget) onTarget({ targetId: h.targetId, platform: id, wc })
    emit()
    return h
  }

  function markReady(h) {
    if (h.commitTimer) { clearTimeout(h.commitTimer); h.commitTimer = null }
    if (h.ready) return
    h.ready = true
    if (activeId === h.id) {
      attach(h)
    } else {
      // 后台就绪的预热视图：暂停可能自启的预览播放，静音留在后台
      try {
        h.wc.send('agent:cmd', { id: 0, cmd: 'pause' })
        h.wc.setAudioMuted(true)
      } catch (_) {}
    }
    emit()
  }

  // 连续点击/切换时上一次导航会被新请求取消（ERR_ABORTED / -3），属正常现象，不当作加载失败告警
  function navError(prefix, e) {
    const msg = (e && e.message) || String(e || '')
    if (/ERR_ABORTED|\(-3\)/.test(msg)) return logger.info('platform', `${prefix}: 上一次导航被新请求取代`)
    logger.warn('platform', `${prefix}: ${msg}`)
  }

  function loadHome(h) {
    h.loaded = true
    h.wc.loadURL(h.platform.home).catch((e) => navError(`${h.id} 首页加载失败`, e))
  }

  // 上次关闭时保存的页面（由 app 装配层校验归属后注入）；首次加载优先用它，没有才用首页
  const restorePages = new Map()
  function loadInitial(h) {
    const saved = restorePages.get(h.id)
    if (!saved) return loadHome(h)
    h.loaded = true
    h.wc.loadURL(saved).catch((e) => navError(`${h.id} 恢复页面失败`, e))
  }

  function state() {
    const h = activeId ? hosts.get(activeId) : null
    const wc = h && !h.wc.isDestroyed() ? h.wc : null
    let canGoBack = false
    try {
      if (wc) canGoBack = wc.navigationHistory.canGoBack()
    } catch (_) {}
    return {
      activeId,
      url: wc ? wc.getURL() : '',
      title: wc ? wc.getTitle() : '',
      loading: wc ? wc.isLoading() : false,
      attached: !!(h && h.attached),
      ready: !!(h && h.ready),
      blocked,
      canGoBack,
    }
  }

  function pauseHost(h) {
    if (!h || h.wc.isDestroyed()) return
    try {
      h.wc.setAudioMuted(true)
      h.wc.send('agent:cmd', { id: 0, cmd: 'pause' })
    } catch (_) {}
  }

  function activate(id) {
    if (!registry.get(id)) throw Object.assign(new Error('未知平台'), { code: 'ENOTSUP' })
    if (activeId === id) return state()
    const prev = activeId ? hosts.get(activeId) : null
    if (prev) {
      pauseHost(prev)
      detach(prev)
    }
    const h = ensure(id)
    activeId = id
    try {
      h.wc.setAudioMuted(false)
    } catch (_) {}
    if (!h.loaded) loadInitial(h)
    // 预热阶段已就绪的视图立即显示；否则等 dom-ready / did-fail-load 回调再挂载，期间壳层显示加载卡片
    if (h.ready) attach(h)
    bus.emit(TOPICS.PLATFORM_ACTIVATED, state())
    emit()
    return state()
  }

  /** 切到收藏页等非平台视图：暂停并摘除当前平台视图，不销毁宿主与登录态。 */
  function deactivate() {
    if (!activeId) return state()
    const prev = hosts.get(activeId)
    if (prev) {
      pauseHost(prev)
      detach(prev)
    }
    activeId = null
    bus.emit(TOPICS.PLATFORM_ACTIVATED, state())
    emit()
    return state()
  }

  function activeHost() {
    return activeId ? hosts.get(activeId) : null
  }
  function activeWc() {
    const h = activeHost()
    return h && !h.wc.isDestroyed() ? h.wc : null
  }
  function requireActive() {
    const h = activeHost()
    if (!h) throw Object.assign(new Error('还没有打开的平台页面'), { code: 'ENOTARGET' })
    return h
  }

  function emit() {
    bus.emit(TOPICS.PLATFORM_STATE, state())
  }

  return {
    activate,
    deactivate,
    ensure,
    /** 预热：后台创建并开始加载平台首页（不挂载、静音），用户点页签时可直接出画面。 */
    warm(id) {
      if (!registry.get(id)) return false
      const h = ensure(id)
      if (!h.loaded) {
        try {
          h.wc.setAudioMuted(true)
        } catch (_) {}
        loadInitial(h)
      }
      return true
    },
    /** 注入上次关闭时各平台停留的页面（仅 http(s)、归属由装配层校验）。 */
    setRestorePages(map) {
      restorePages.clear()
      for (const [id, url] of Object.entries(map || {})) {
        if (typeof url === 'string' && /^https?:\/\//i.test(url)) restorePages.set(id, url)
      }
      return restorePages.size
    },
    /** 各平台当前页面快照（用于关闭时保存会话）。 */
    pages() {
      const out = {}
      for (const [id, h] of hosts) {
        try {
          if (h.wc.isDestroyed()) continue
          const url = h.wc.getURL()
          if (!/^https?:\/\//i.test(url)) continue
          out[id] = { url, title: h.wc.getTitle() || '' }
        } catch (_) {}
      }
      return out
    },
    state,
    activeHost,
    activeWc,
    /** 该 webContents 是否属于某个平台宿主视图（区别于独立视频窗等其它窗口）。 */
    hasWebContents(wc) {
      if (!wc) return false
      for (const h of hosts.values()) if (h.wc === wc) return true
      return false
    },
    activeTargetId() {
      return activeId ? `view:${activeId}` : null
    },
    setBlocked(b) {
      blocked = !!b
      if (blocked) {
        for (const h of hosts.values()) detach(h)
      } else {
        const h = activeHost()
        if (h && h.ready) attach(h)
      }
      emit()
    },
    /** 老板键隐身：静音所有平台视图（隐藏期间不发声）。 */
    setAllMuted(muted) {
      for (const h of hosts.values()) {
        try {
          if (!h.wc.isDestroyed()) h.wc.setAudioMuted(!!muted)
        } catch (_) {}
      }
    },
    /** 老板键恢复：只解除当前活动视图的静音，非活动视图保持静音。 */
    restoreAudio() {
      for (const [id, h] of hosts) {
        try {
          if (!h.wc.isDestroyed()) h.wc.setAudioMuted(id !== activeId)
        } catch (_) {}
      }
    },
    layout() {
      if (blocked) return
      for (const h of hosts.values()) if (h.attached) h.view.setBounds(bounds())
    },
    back() {
      const wc = activeWc()
      if (wc && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
      return state()
    },
    reload() {
      const wc = activeWc()
      if (wc) wc.reload()
      return state()
    },
    home() {
      const h = requireActive()
      loadHome(h)
      return state()
    },
    openUrl(raw) {
      const url = String(raw || '')
      if (!/^https?:\/\//i.test(url)) throw Object.assign(new Error('只允许 http(s) 地址'), { code: 'EINVAL' })
      const h = requireActive()
      h.loaded = true
      h.wc.loadURL(url).catch((e) => navError(`打开失败 ${url}`, e))
      return state()
    },
    search(query) {
      const h = requireActive()
      const url = h.platform.search.replace('{kw}', encodeURIComponent(String(query)))
      h.loaded = true
      h.wc.loadURL(url).catch((e) => navError('搜索失败', e))
      return state()
    },
  }
}
