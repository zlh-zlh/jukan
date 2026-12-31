import { app, ipcMain, session, shell, dialog, webContents } from 'electron'
import { VERSION, preloadPath, assetsDir, claritySource, favoriteSource } from './kernel/paths.mjs'
import { bus } from './kernel/bus.mjs'
import { createRouter } from './kernel/ipc.mjs'
import { createPowerManager } from './kernel/power.mjs'
import { settings } from './kernel/settings.mjs'
import { logger } from './kernel/logger.mjs'
import { hardenSession } from './kernel/security.mjs'
import { TOPICS } from '../shared/topics.mjs'
import { SETTINGS_SCHEMA, SETTINGS_GROUPS } from '../shared/settings-schema.mjs'
import { fmtClock } from '../shared/resume.mjs'
import { registry } from './platform/registry.mjs'
import { canonicalKey, looksLikeVideo, isVideoUrl, classify } from './platform/navigation.mjs'
import { resolveDeepLink } from './platform/deeplink.mjs'
import { createCapabilities } from './platform/capabilities.mjs'
import { createHostManager } from './platform/host.mjs'
import { createSessions } from './player/session.mjs'
import { createPlayerRouter } from './player/router.mjs'
import { createResumePrompt } from './player/resume.mjs'
import { attachMediaLog } from './player/media-log.mjs'
import { attachPlayStates } from './player/states.mjs'
import { createLinkRouter } from './links.mjs'
import { createWindows } from './windows/manager.mjs'
import { createHotkeyManager } from './windows/hotkeys.mjs'
import { createMediaCenter } from './data/media-center.mjs'
import { createLibraryRouter } from './library/router.mjs'
import { createGeometry } from './windows/geometry.mjs'
import { createTray } from './windows/tray.mjs'
import { registerShellProtocol, platformIconFile } from './windows/shell-protocol.mjs'
import { createAssetCache } from './data/asset-cache.mjs'
import { loadSession, saveSession } from './data/session-store.mjs'
import { createUserscripts } from './userscripts/manager.mjs'
import { createGallery } from './gallery/manager.mjs'

const UA =
  process.platform === 'win32'
    ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
    : process.platform === 'darwin'
      ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
      : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'

function publicPlatform(p) {
  return {
    id: p.id,
    order: p.order,
    name: p.name,
    brand: p.brand,
    home: p.home,
    search: p.search,
    partition: p.partition,
    channels: p.channels,
    nav: p.nav,
    cookies: (p.login && p.login.cookies) || [],
    capabilities: p.capabilities || {},
    icon: platformIconFile(p.id),
  }
}

/** 非 http(s) 的私有协议（含自定义 scheme）一律拦下，绝不交给系统拉起外部程序。 */
function blockPrivateScheme(event, url, tag) {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url) || /^(?:https?|about|data|blob|javascript):/i.test(url)) return
  event.preventDefault()
  logger.info('security', `${tag} 拦截非 http 导航: ${url.slice(0, 80)}`)
}

export async function start({ bootFlags = [] } = {}) {
  try {
    app.setAppUserModelId('com.jukan.app')
  } catch (_) {}
  registerShellProtocol()
  const router = createRouter()
  const capabilities = createCapabilities({ registry, log: logger })
  await capabilities.primeGallery()
  const userscripts = createUserscripts({ getMainWindow: () => windows.main() })
  hardenSession(session.defaultSession, logger)
  for (const p of registry.list()) {
    const ses = session.fromPartition(p.partition)
    hardenSession(ses, logger)
    if (p.capabilities && p.capabilities.sessionKeep) {
      await capabilities.attachSession(p.id, ses)
    }
  }
  const geometry = createGeometry()
  const windows = createWindows({
    preloadShell: preloadPath('shell-preload.js'),
    onInput: (wc, event, input) => handleInput(wc, event, input),
    geometry,
    iconPath: assetsDir('icons', 'jukan.ico'),
    shouldHideOnClose: () => !!settings.get('closeToTray'),
  })
  const sessions = createSessions({
    resolveKey: (platform, url) => (looksLikeVideo(platform, url) ? canonicalKey(platform, url) : ''),
  })
  const media = createMediaCenter({ canonical: canonicalKey, looksLikeVideo })
  const resume = createResumePrompt({ media, sessions, logger })
  attachMediaLog(logger)
  const playStates = attachPlayStates({ log: logger })
  const cache = createAssetCache({
    sessions: [session.defaultSession, ...registry.ids().map((id) => session.fromPartition('persist:' + id))],
  })
  const power = createPowerManager({
    settings,
    sessions,
    getMainWindow: () => windows.main(),
    logger,
    onPauseAll: () => {
      for (const t of sessions.snapshot().targets) {
        if (t.playing) sessions.command(t.targetId, 'pause').catch(() => {})
      }
    },
  })

  function openVideoWindow(platformId, url) {
    const p = registry.get(platformId)
    if (!p) return
    const { win, targetId } = windows.openVideo({
      platformId,
      url,
      partition: p.partition,
      preload: preloadPath('media-agent-preload.js'),
    })
    const wc = win.webContents
    logger.info('window', `打开独立视频窗: ${platformId} ${String(url).slice(0, 140)}`)
    // 独立视频窗同样要限住新窗口与私有协议（安全清单 #13/#14）：弹窗只允许视频页（再开一扇视频窗）或交系统浏览器
    wc.setWindowOpenHandler(({ url }) => {
      try {
        const c = classify(platformId, url, { videoPopup: true })
        if (c.kind === 'video') openVideoWindow(platformId, url)
        else if (c.kind === 'external' && /^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {})
      } catch (_) {}
      return { action: 'deny' }
    })
    const guardNav = (event, url) => blockPrivateScheme(event, url, `${platformId}(视频窗)`)
    wc.on('will-navigate', guardNav)
    wc.on('will-redirect', guardNav)
    wc.on('dom-ready', () => {
      capabilities.injectPage(platformId, wc).catch(() => {})
    })
    sessions.register({ targetId, platform: platformId, wc })
  }

  const hosts = createHostManager({
    registry,
    getMainWindow: () => windows.main(),
    preload: preloadPath('media-agent-preload.js'),
    getUserAgent: () => UA,
    videoPopup: () => !!settings.get('videoPopup'),
    openVideo: (platformId, url) => openVideoWindow(platformId, url),
    onInput: (wc, event, input) => handleInput(wc, event, input),
    onTarget: ({ targetId, platform, wc }) => sessions.register({ targetId, platform, wc }),
    onDomReady: (platformId, wc) => capabilities.injectPage(platformId, wc),
  })
  const library = createLibraryRouter({ media, hosts, registry, canonicalKey, looksLikeVideo, logger, app })
  library.register(router)
  library.registerAgent()
  const gallery = createGallery({
    registry, capabilities, logger, userAgent: UA,
    getActive: () => ({ platformId: hosts.state().activeId, wc: hosts.activeWc() }),
    isHostView: (wc) => hosts.hasWebContents(wc),
  })

  /* ---------- 会话页面恢复：退出时保存各平台停留的页面，下次启动直接恢复 ---------- */
  const savedSession = loadSession()
  const restorePages = {}
  for (const [pid, page] of Object.entries(savedSession.pages)) {
    if (!registry.get(pid) || !page || typeof page.url !== 'string' || !/^https?:\/\//i.test(page.url)) continue
    const r = resolveDeepLink({ url: page.url, platform: pid })
    if (r && r.platform === pid) restorePages[pid] = page.url
  }
  hosts.setRestorePages(restorePages)
  let sessionTimer = null
  function snapshotSession() {
    const clean = {}
    for (const [pid, page] of Object.entries(hosts.pages())) {
      if (!registry.get(pid)) continue
      const r = resolveDeepLink({ url: page.url, platform: pid })
      if (r && r.platform === pid) clean[pid] = page
    }
    return { activeId: hosts.state().activeId || '', pages: clean }
  }
  function saveSessionNow() {
    if (sessionTimer) {
      clearTimeout(sessionTimer)
      sessionTimer = null
    }
    try {
      saveSession(snapshotSession())
    } catch (e) {
      logger.warn('app', `会话保存失败: ${(e && e.message) || e}`)
    }
  }
  function scheduleSessionSave() {
    if (sessionTimer) return
    sessionTimer = setTimeout(saveSessionNow, 1500)
    if (sessionTimer.unref) sessionTimer.unref()
  }
  bus.on(TOPICS.PLATFORM_STATE, scheduleSessionSave)
  bus.on(TOPICS.PLATFORM_ACTIVATED, scheduleSessionSave)

  /** 老板键完整还原：记录可见窗口与播放中的目标 → 暂停 + 全静音 + 隐藏全部窗口；再按恢复窗口并续播。 */
  let bossSnap = null
  async function toggleBoss() {
    if (!bossSnap) {
      const playing = sessions.snapshot().targets.filter((t) => t.playing).map((t) => t.targetId)
      bossSnap = { visible: windows.collectVisible(), playing }
      for (const tid of playing) sessions.command(tid, 'pause').catch(() => {})
      hosts.setAllMuted(true)
      windows.hideAll()
      logger.info('window', '老板键：已隐身', { windows: 1 + bossSnap.visible.videos.length, playing: playing.length })
      return true
    }
    const prev = bossSnap
    bossSnap = null
    windows.restoreVisible(prev.visible)
    hosts.restoreAudio()
    for (const tid of prev.playing) sessions.command(tid, 'play').catch(() => {})
    logger.info('window', '老板键：已恢复', { playing: prev.playing.length })
    return false
  }

  const player = createPlayerRouter({
    sessions,
    windows: {
      focusedVideoTarget: windows.focusedVideoTarget,
      activeViewTarget: () => hosts.activeTargetId(),
      toggleTopmostActive: windows.toggleTopmostActive,
      toggleFullscreenActive: windows.toggleFullscreenActive,
      zoomOn: windows.zoomOn,
      bossToggle: toggleBoss,
    },
  })

  function toast(text, kind = 'info') {
    bus.emit(TOPICS.TOAST, { text, kind })
  }

  async function runAction(action, arg, source) {
    try {
      const r = await player.exec(action, arg, source)
      if (r && r.toast) toast(r.toast)
      if (action !== 'seekFwd' && action !== 'seekBack') logger.info('player', `动作 ${action}${arg !== undefined && arg !== '' ? ' ' + arg : ''}${r && r.ok === false ? ' → 未生效' : ''}`)
      return r
    } catch (e) {
      const msg = (e && e.message) || '操作失败'
      if (e && e.code !== 'ENOMEDIA') {
        logger.warn('player', `动作 ${action} 失败: ${msg}`)
        toast(msg, 'error')
      }
      throw e
    }
  }

  // 壳层（主窗 DOM）聚焦时也要能触发窗口热键；壳层里有输入框聚焦时由 shell-preload 上报，单键热键让位
  let shellEditable = false
  const isMainShell = (wc) => {
    const mw = windows.main()
    return !!(mw && !mw.isDestroyed() && wc && wc.id === mw.webContents.id)
  }
  const hotkeys = createHotkeyManager({
    settings,
    isEditable: (wc) => {
      if (isMainShell(wc)) return shellEditable
      const st = sessions.stateForWc(wc.id)
      return !!(st && st.editable)
    },
    onAction: (action, arg) => {
      runAction(action, arg).catch(() => {})
    },
  })

  function handleInput(wc, event, input) {
    // 平台视图/视频窗必须有会话；主窗壳层没有会话也允许（F11、缩放、播控等窗口热键）
    if (!isMainShell(wc) && !sessions.stateForWc(wc.id)) return
    const hit = hotkeys.match(wc, input)
    if (!hit) return
    event.preventDefault()
    runAction(hit.action, hit.arg, wc).catch(() => {})
  }

  function emitWindowState() {
    const w = windows.main()
    if (!w || w.isDestroyed()) return
    bus.emit(TOPICS.WINDOW_STATE, { maximized: w.isMaximized(), topmost: windows.isTopmost(), focused: w.isFocused() })
  }

  function focusMain() {
    const w = windows.main()
    if (!w || w.isDestroyed()) return
    if (w.isMinimized()) w.restore()
    w.show()
    w.focus()
  }

  /** 深链入口（jukan://open|search|settings|resume...）：门禁、去抖与动作分发在 links.mjs。 */
  const links = createLinkRouter({ hosts, windows, media, registry, openVideo: openVideoWindow, settings, toast, log: logger })
  function deepLink(link) {
    focusMain()
    return links.handle(link)
  }

  let resumeTimer = null
  function clearResumeTimer() {
    if (resumeTimer) {
      clearTimeout(resumeTimer)
      resumeTimer = null
    }
  }
  bus.on(TOPICS.RESUME_OFFER, (offer) => {
    const w = windows.showResumeToast({
      ...offer,
      ownerTarget: offer.targetId,
      onClosed: () => {
        clearResumeTimer()
        resume.dismiss()
      },
    })
    if (!w) {
      resume.dismiss()
      return
    }
    clearResumeTimer()
    resumeTimer = setTimeout(() => {
      resumeTimer = null
      resume.dismiss()
      windows.closeResumeToast()
    }, 12000)
    if (resumeTimer.unref) resumeTimer.unref()
  })

  bus.onAny((topic, payload) => router.broadcast(topic, payload))
  bus.on(TOPICS.SETTINGS_CHANGED, ({ changed }) => {
    if (changed.includes('globalHotkeys')) hotkeys.registerGlobal()
    if (changed.some((k) => k === 'defaultMute' || k === 'clarityBoost')) {
      const cfg = { defaultMute: !!settings.get('defaultMute'), clarityBoost: settings.get('clarityBoost') }
      for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed()) wc.send('agent:play-config', cfg)
    }
    power.evaluate()
  })
  windows.onSurfaceChange((blocked) => hosts.setBlocked(blocked))

  const lastHist = new Map()
  setInterval(() => power.evaluate(), 3000).unref()
  bus.on(TOPICS.MEDIA_STATE, (st) => {
    power.evaluate()
    if (!st.key || !st.playing || st.currentTime < 1) return
    const now = Date.now()
    if (now - (lastHist.get(st.targetId) || 0) < 5000) return
    lastHist.set(st.targetId, now)
    media.recordProgress({ platform: st.platform, url: st.url, title: st.title, t: st.currentTime, d: st.duration })
  })
  bus.on(TOPICS.MEDIA_ENDED, (st) => {
    if (!st.key) return
    lastHist.delete(st.targetId)
    media.recordProgress({ platform: st.platform, url: st.url, title: st.title, t: st.duration || st.currentTime, d: st.duration })
  })

  // 安全清单 #17：只接受壳层页面（jukan://shell/*）发来的 IPC；远程平台页/视频窗没有 hub，也不允许冒充
  ipcMain.handle('hub:invoke', (event, channel, payload) => {
    let fromShell = false
    try {
      fromShell = !!(event.senderFrame && String(event.senderFrame.url || '').startsWith('jukan://shell/'))
    } catch (_) {}
    if (!fromShell) {
      logger.warn('security', `拒绝非壳层来源的 IPC 调用: ${String(channel).slice(0, 40)}`)
      return { ok: false, error: { code: 'EPERM', message: '调用来源不受信任' } }
    }
    return router.dispatch(event.sender, channel, payload)
  })
  ipcMain.on('agent:state', (event, payload) => sessions.handleState(event.sender, payload))
  ipcMain.on('agent:result', (event, msg) => sessions.handleResult(event.sender, msg))
  ipcMain.on('play:config-sync', (event) => { event.returnValue = { defaultMute: !!settings.get('defaultMute'), clarityBoost: settings.get('clarityBoost'), claritySource: claritySource(), favoriteSource: favoriteSource() } })
  // 壳层输入框聚焦/失焦（只认主窗 webContents）：决定单键窗口热键是否让位
  ipcMain.on('shell:editable', (event, val) => {
    if (isMainShell(event.sender)) shellEditable = !!val
  })

  const settingsPayload = () => ({ schema: SETTINGS_SCHEMA, groups: SETTINGS_GROUPS, values: settings.all() })
  // 冷启动耗时：以壳层首次取 app:boot 的时刻为准并冻结，诊断快照不再随运行时长漂移
  let bootMsFixed = null
  const bootMs = () => (bootMsFixed ??= Math.round(process.uptime() * 1000))

  router.register('app:boot', () => ({
    app: { version: VERSION, electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    bootMs: bootMs(),
    platforms: registry.list().map(publicPlatform),
    settings: settingsPayload(),
    hotkeys: hotkeys.table().map((h) => ({ action: h.action, label: h.label, keys: h.keys, scope: h.scope || 'window', arg: h.arg })),
    platform: hosts.state(),
    ...library.payload(),
    surface: windows.surfaceState(),
    bootFlags,
  }))
  router.register('bus:subscribe', ({ sender, payload }) => ({ topics: router.subscribe(sender, payload.topics) }))

  router.register('settings:get', () => settingsPayload())
  router.register('settings:update', ({ payload }) => {
    const r = settings.update(payload.patch)
    logger.info('settings', `设置已更新: ${Object.keys(payload.patch || {}).join(', ')}`)
    return r
  })
  router.register('settings:reset', () => settings.reset())

  router.register('platform:switch', ({ payload }) => {
    if (payload.id === 'favorites') {
      logger.info('platform', '切换到收藏页')
      return hosts.deactivate()
    }
    logger.info('platform', `切换平台: ${payload.id}`)
    const st = hosts.activate(payload.id)
    settings.setInternal('lastPlatform', payload.id)
    return st
  })
  router.register('platform:state', () => hosts.state())

  router.register('nav:back', () => hosts.back())
  router.register('nav:reload', () => hosts.reload())
  router.register('nav:home', () => hosts.home())
  router.register('nav:open', ({ payload }) => hosts.openUrl(payload.url))
  router.register('nav:search', ({ payload }) => hosts.search(payload.query))

  router.register('surface:panel', ({ payload }) => {
    windows.setPanelOpen(payload.open)
    return windows.surfaceState()
  })
  router.register('surface:overlay', ({ payload }) => {
    windows.setOverlayOpen(payload.open)
    return windows.surfaceState()
  })

  router.register('window:minimize', () => {
    windows.main()?.minimize()
    return null
  })
  router.register('window:maximize', () => {
    const w = windows.main()
    if (!w) return { maximized: false }
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
    emitWindowState()
    return { maximized: w.isMaximized() }
  })
  router.register('window:close', () => {
    windows.main()?.close()
    return null
  })
  router.register('window:setTopmost', ({ payload }) => {
    const topmost = windows.setMainTopmost(payload.topmost)
    emitWindowState()
    return { topmost }
  })

  router.register('player:action', async ({ payload }) => {
    const r = await player.exec(payload.action, payload.arg)
    if (r && r.toast) toast(r.toast)
    return r
  })
  router.register('player:state', () => ({ activeTargetId: player.targetId(), ...sessions.snapshot(), states: playStates.snapshot() }))

  router.register('hotkeys:update', ({ payload }) => {
    const keys = hotkeys.update(payload.action, payload.keys)
    hotkeys.registerGlobal()
    return { action: payload.action, keys, conflicts: hotkeys.conflicts }
  })
  router.register('hotkeys:reset', () => {
    const table = hotkeys.reset()
    hotkeys.registerGlobal()
    return { table, conflicts: hotkeys.conflicts }
  })

  router.register('resume:decide', async ({ payload }) => {
    const r = await resume.decide(payload.accept)
    clearResumeTimer()
    windows.closeResumeToast()
    if (r.accepted && r.t > 0) toast(`已回到上次进度 ${fmtClock(r.t)}`)
    return r
  })

  router.register('library:get', () => ({ history: media.list(), ...library.payload() }))
  router.register('library:open', ({ payload }) => {
    const item = media.find(payload.key)
    if (!item) throw Object.assign(new Error('条目不存在'), { code: 'ENOTARGET' })
    if (isVideoUrl(item.platform, item.url) && settings.get('videoPopup')) openVideoWindow(item.platform, item.url)
    else {
      hosts.activate(item.platform)
      hosts.openUrl(item.url)
    }
    return { opened: true }
  })
  router.register('library:removeHistory', ({ payload }) => media.removeHistory(payload.key))
  router.register('library:clearHistory', () => media.clearHistory())

  router.register('power:status', () => power.snapshot())
  router.register('cache:stats', () => cache.stats())
  router.register('cache:clear', async () => cache.clear())

  router.register('logs:tail', ({ payload }) => {
    const lines = logger.tailLines((payload && payload.lines) || 200)
    return { file: logger.filePath(), dir: logger.dir(), lines, count: lines.length }
  })
  router.register('logs:openDir', async () => {
    const dir = logger.dir()
    const err = await shell.openPath(dir).catch((e) => String((e && e.message) || e))
    if (err) logger.warn('app', `打开日志目录失败: ${err}`)
    return { dir, opened: !err }
  })
  router.register('dialog:pickDir', async ({ payload }) => {
    const opts = { title: (payload && payload.title) || '选择文件夹', properties: ['openDirectory', 'createDirectory'] }
    if (payload && payload.defaultPath) opts.defaultPath = payload.defaultPath
    const w = windows.main()
    const r = w && !w.isDestroyed() ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
    const dir = r && !r.canceled && Array.isArray(r.filePaths) ? String(r.filePaths[0] || '') : ''
    return { canceled: !dir, dir }
  })
  userscripts.registerRoutes(router)
  gallery.registerRoutes(router)
  router.register('diag:snapshot', () => ({
    app: { version: VERSION, electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    bootMs: bootMs(),
    bootFlags,
    power: power.snapshot(),
    cache: cache.stats(),
    platforms: registry.selfCheck(),
    hotkeys: { table: hotkeys.table(), conflicts: hotkeys.conflicts, global: hotkeys.registeredGlobal() },
    settings: settings.all(),
    stores: media.counts(),
    channels: router.registered(),
    logs: logger.tail(12),
  }))

  hotkeys.registerGlobal()

  const tray = createTray({
    iconPath: assetsDir('icons', 'jukan-tray.png'),
    onShow: () => focusMain(),
    onTogglePlay: () => runAction('playPause').catch(() => {}),
    onQuit: () => {
      windows.setQuitting(true)
      app.quit()
    },
    logger,
  })
  app.on('before-quit', () => {
    saveSessionNow()
    windows.setQuitting(true)
    tray.destroy()
  })

  let booted = false
  windows.createMain({
    onReady: (mainWindow) => {
      if (mainWindow) {
        mainWindow.on('minimize', () => power.evaluate())
        mainWindow.on('restore', () => power.evaluate())
        mainWindow.on('enter-full-screen', () => power.evaluate())
        mainWindow.on('leave-full-screen', () => power.evaluate())
      }
      if (booted) return
      booted = true
      const startId = settings.get('startPlatform')
      const last = savedSession.activeId || settings.get('lastPlatform')
      const id = startId !== 'last' && registry.get(startId) ? startId : registry.get(last) ? last : registry.ids()[0]
      if (id) {
        try {
          hosts.activate(id)
          settings.setInternal('lastPlatform', id)
        } catch (e) {
          logger.error('app', `启动平台失败: ${(e && e.message) || e}`)
        }
      }
      // 预热其余平台：后台并行加载首页，首次点页签不再黑屏干等；每 120ms 起一个，错开启动与网络峰值
      let warmStep = 0
      for (const pid of registry.ids()) {
        if (pid === id) continue
        warmStep += 1
        const timer = setTimeout(() => {
          try {
            hosts.warm(pid)
          } catch (_) {}
        }, 120 * warmStep)
        if (timer.unref) timer.unref()
      }
    },
    onLayout: () => hosts.layout(),
  })

  logger.info('app', `主进程装配完成: ${router.registered().length} 个通道，${registry.list().length} 个平台`)
  return { router, windows, hosts, sessions, player, media, hotkeys, power, tray, cache, geometry, capabilities, resume, focusMain, deepLink }
}
