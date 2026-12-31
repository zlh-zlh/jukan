import { BrowserWindow } from 'electron'
import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'
import { cascadeRect } from '../../shared/window-bounds.mjs'
import { logger } from '../kernel/logger.mjs'

/**
 * 窗口与会话：主窗、视频窗、SurfaceManager（面板/浮层开合时让平台视图让位）、
 * 焦点归属（决定动作目标）、置顶与老板键、关闭到托盘与窗口几何记忆。
 */
export function createWindows({ preloadShell, onInput, geometry, shouldHideOnClose, iconPath }) {
  let mainWin = null
  let quitting = false
  const videoWins = new Map()
  let resumeToast = null
  let seq = 0
  const surfaces = { panelOpen: false, overlayOpen: false }
  let surfaceListener = null
  let boundVideoGeo = null // { targetId, detach }：只让当前一扇视频窗负责写回几何，避免多窗互相覆盖

  function videoRects() {
    const list = []
    for (const v of videoWins.values()) {
      if (v.win && !v.win.isDestroyed()) {
        try {
          list.push(v.win.getBounds())
        } catch (_) {}
      }
    }
    return list
  }

  function bindVideoGeometry(targetId) {
    if (!geometry) return
    const v = videoWins.get(targetId)
    if (!v || !v.win || v.win.isDestroyed()) return
    if (boundVideoGeo && boundVideoGeo.targetId === targetId) return
    if (boundVideoGeo) {
      try {
        boundVideoGeo.detach()
      } catch (_) {}
      boundVideoGeo = null
    }
    boundVideoGeo = { targetId, detach: geometry.attach('video', v.win) }
  }

  function unbindVideoGeometry(targetId) {
    if (!boundVideoGeo || boundVideoGeo.targetId !== targetId) return
    try {
      boundVideoGeo.detach()
    } catch (_) {}
    boundVideoGeo = null
    const rest = [...videoWins.keys()].filter((id) => id !== targetId)
    if (rest.length) bindVideoGeometry(rest[rest.length - 1])
  }

  // Windows 下 setAlwaysOnTop 的原生状态要过一会才反映到 isAlwaysOnTop()：界面状态以目标值为准
  let topmostWanted = null
  function currentTopmost() {
    if (topmostWanted !== null) return topmostWanted
    return !!(mainWin && !mainWin.isDestroyed() && mainWin.isAlwaysOnTop())
  }
  function emitWindowState() {
    if (!mainWin || mainWin.isDestroyed()) return
    bus.emit(TOPICS.WINDOW_STATE, {
      maximized: mainWin.isMaximized(),
      topmost: currentTopmost(),
      focused: mainWin.isFocused(),
    })
  }
  function blocked() {
    return surfaces.panelOpen || surfaces.overlayOpen
  }
  function emitSurface() {
    bus.emit(TOPICS.SURFACE_CHANGED, { panelOpen: surfaces.panelOpen, overlayOpen: surfaces.overlayOpen, blocked: blocked() })
    if (surfaceListener) surfaceListener(blocked())
  }

  function createMain({ onReady, onLayout }) {
    mainWin = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1000,
      minHeight: 640,
      frame: false,
      show: false,
      backgroundColor: '#0e111a',
      icon: iconPath || undefined,
      title: '聚看',
      webPreferences: {
        preload: preloadShell,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    })
    if (geometry) {
      const g = geometry.get('main')
      if (g) {
        mainWin.setBounds({ x: g.x, y: g.y, width: g.width, height: g.height })
        if (g.maximized) mainWin.maximize()
      }
      geometry.attach('main', mainWin)
    }
    mainWin.on('close', (e) => {
      if (!quitting && shouldHideOnClose && shouldHideOnClose()) {
        e.preventDefault()
        mainWin.hide()
      }
    })
    mainWin.loadURL('jukan://shell/index.html')
    mainWin.webContents.on('before-input-event', (event, input) => {
      if (onInput) onInput(mainWin.webContents, event, input)
    })
    mainWin.once('ready-to-show', () => {
      mainWin.show()
      emitWindowState()
      if (onReady) onReady(mainWin)
    })
    syncFullscreenTracking(mainWin)
    for (const ev of ['resize', 'maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen']) {
      mainWin.on(ev, () => {
        emitWindowState()
        if (onLayout) onLayout()
      })
    }
    mainWin.on('focus', emitWindowState)
    mainWin.on('blur', emitWindowState)
    mainWin.on('closed', () => {
      mainWin = null
    })
    return mainWin
  }

  function openVideo({ platformId, url, partition, preload }) {
    const targetId = `vw:${platformId}:${++seq}`
    const win = new BrowserWindow({
      width: 1180,
      height: 760,
      minWidth: 640,
      minHeight: 480,
      title: '聚看 · 视频',
      icon: iconPath || undefined,
      backgroundColor: '#000000',
      autoHideMenuBar: true,
      webPreferences: {
        partition,
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        autoplayPolicy: 'user-gesture-required',
      },
    })
    if (geometry) {
      const g = geometry.get('video')
      if (g) {
        // 多视频窗：与已有视频窗位置重合时级联错开，避免完全叠在一起
        const r = cascadeRect(g, videoRects())
        win.setBounds({ x: r.x, y: r.y, width: g.width, height: g.height })
        if (g.maximized) win.maximize()
      }
    }
    win.setMenuBarVisibility(false)
    syncFullscreenTracking(win)
    win.webContents.on('before-input-event', (event, input) => {
      if (onInput) onInput(win.webContents, event, input)
    })
    win.loadURL(url).catch((e) => logger.warn('window', `视频窗加载失败: ${(e && e.message) || e}`))
    videoWins.set(targetId, { win, platformId, targetId })
    win.on('focus', () => bindVideoGeometry(targetId))
    win.on('closed', () => {
      unbindVideoGeometry(targetId)
      videoWins.delete(targetId)
    })
    bindVideoGeometry(targetId)
    return { win, targetId }
  }

  function focusedVideoTarget() {
    const fw = BrowserWindow.getFocusedWindow()
    if (!fw || fw === mainWin) return null
    for (const [targetId, v] of videoWins) if (v.win === fw) return targetId
    return null
  }

  function toggleTopmostActive() {
    const fw = BrowserWindow.getFocusedWindow()
    const target = fw && fw !== mainWin ? fw : mainWin
    if (!target || target.isDestroyed()) return false
    const next = target === mainWin ? !currentTopmost() : !target.isAlwaysOnTop()
    if (target === mainWin) topmostWanted = next
    target.setAlwaysOnTop(next)
    emitWindowState()
    return next
  }

  /** 当前聚焦窗口（视频窗优先于主窗）的 BrowserWindow；没有则回退主窗。 */
  function activeWindow() {
    const fw = BrowserWindow.getFocusedWindow()
    if (fw && !fw.isDestroyed()) return fw
    return mainWin && !mainWin.isDestroyed() ? mainWin : null
  }

  const fsWanted = new WeakMap()
  function fullscreenOf(win) {
    return fsWanted.has(win) ? fsWanted.get(win) : win.isFullScreen()
  }
  function syncFullscreenTracking(win) {
    for (const ev of ['enter-full-screen', 'leave-full-screen']) {
      win.on(ev, () => fsWanted.set(win, ev === 'enter-full-screen'))
    }
  }

  /** 视频窗/主窗全屏切换（F11）。 */
  function toggleFullscreenActive() {
    const target = activeWindow()
    if (!target) return false
    const next = !fullscreenOf(target)
    fsWanted.set(target, next)
    target.setFullScreen(next)
    return next
  }

  /** 页面缩放：sourceWc 为按键来源 webContents（优先），否则取当前聚焦窗口；mode = in|out|reset。 */
  function zoomOn(sourceWc, mode) {
    let wc = sourceWc && !sourceWc.isDestroyed() ? sourceWc : null
    if (!wc) {
      const target = activeWindow()
      wc = target ? target.webContents : null
    }
    if (!wc || wc.isDestroyed()) return 1
    let level = wc.getZoomLevel()
    if (mode === 'in') level = Math.min(3, level + 0.5)
    else if (mode === 'out') level = Math.max(-3, level - 0.5)
    else level = 0
    wc.setZoomLevel(level)
    return Math.round(Math.pow(1.2, level) * 100) / 100
  }

  /** 老板键用：记录当前可见窗口（主窗 + 视频窗）。 */
  function collectVisible() {
    const visible = { main: !!(mainWin && !mainWin.isDestroyed() && mainWin.isVisible()), videos: [] }
    for (const [targetId, v] of videoWins) {
      if (v.win && !v.win.isDestroyed() && v.win.isVisible()) visible.videos.push(targetId)
    }
    return visible
  }

  function hideAll() {
    closeResumeToast()
    if (mainWin && !mainWin.isDestroyed()) mainWin.hide()
    for (const v of videoWins.values()) {
      if (v.win && !v.win.isDestroyed()) {
        try {
          v.win.webContents.setAudioMuted(true) // 隐身期间视频窗也不发声
        } catch (_) {}
        v.win.hide()
      }
    }
  }

  function restoreVisible(vis) {
    for (const v of videoWins.values()) {
      if (v.win && !v.win.isDestroyed()) {
        try {
          v.win.webContents.setAudioMuted(false)
        } catch (_) {}
      }
    }
    if (!vis) return
    if (vis.main && mainWin && !mainWin.isDestroyed()) mainWin.show()
    for (const targetId of vis.videos || []) {
      const v = videoWins.get(targetId)
      if (v && v.win && !v.win.isDestroyed()) v.win.show()
    }
  }

  /** 续播提示条：独立小窗（主窗舞台被平台视图盖住，提示条不能放在壳层 DOM 里）。 */
  function closeResumeToast() {
    const w = resumeToast
    resumeToast = null
    if (w && !w.isDestroyed()) {
      try {
        w.__jukanByCode = true // 代码侧关闭（决定/超时/老板键/换提示）不算用户主动关掉，不触发 onClosed
        w.destroy()
      } catch (_) {}
    }
  }

  function showResumeToast({ t = 0, d = 0, title = '', ownerTarget = '', onClosed = null } = {}) {
    closeResumeToast()
    if (!preloadShell) return null
    let owner = mainWin
    const v = ownerTarget ? videoWins.get(ownerTarget) : null
    if (v && v.win && !v.win.isDestroyed()) owner = v.win
    const fw = BrowserWindow.getFocusedWindow()
    if (fw && fw !== mainWin && !fw.isDestroyed()) owner = fw
    const W = 430
    const H = 78
    let x
    let y
    try {
      const b = owner && !owner.isDestroyed() ? owner.getBounds() : { x: 200, y: 200, width: 1280, height: 800 }
      x = Math.round(b.x + (b.width - W) / 2)
      y = Math.round(b.y + b.height - H - 52)
    } catch (_) {}
    const q = `t=${encodeURIComponent(t)}&d=${encodeURIComponent(d)}&title=${encodeURIComponent(String(title || '').slice(0, 70))}`
    try {
      const w = new BrowserWindow({
        width: W,
        height: H,
        x,
        y,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        backgroundColor: '#131a2e',
        icon: iconPath || undefined,
        title: '聚看 · 继续观看',
        webPreferences: {
          preload: preloadShell,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          spellcheck: false,
        },
      })
      w.setMenuBarVisibility(false)
      try {
        w.setAlwaysOnTop(true, 'floating')
      } catch (_) {}
      w.once('ready-to-show', () => {
        if (!w.isDestroyed()) {
          try {
            w.showInactive()
          } catch (_) {}
        }
      })
      w.on('closed', () => {
        if (resumeToast === w) resumeToast = null
        // 用户手动关掉提示条（如 Alt+F4）：清掉待决提示，避免留下悬空 pending
        if (!w.__jukanByCode && typeof onClosed === 'function') {
          try {
            onClosed()
          } catch (_) {}
        }
      })
      w.loadURL(`jukan://shell/resume.html?${q}`).catch(() => {})
      resumeToast = w
      return w
    } catch (e) {
      logger.warn('window', `续播提示窗创建失败: ${(e && e.message) || e}`)
      return null
    }
  }

  return {
    createMain,
    openVideo,
    main() {
      return mainWin
    },
    focusedVideoTarget,
    toggleTopmostActive,
    toggleFullscreenActive,
    isTopmost: currentTopmost,
    setMainTopmost(v) {
      if (!mainWin || mainWin.isDestroyed()) return false
      topmostWanted = !!v
      mainWin.setAlwaysOnTop(topmostWanted)
      emitWindowState()
      return topmostWanted
    },
    zoomOn,
    collectVisible,
    hideAll,
    restoreVisible,
    closeResumeToast,
    showResumeToast,
    setQuitting(v) {
      quitting = !!v
    },
    setPanelOpen(open) {
      surfaces.panelOpen = !!open
      emitSurface()
    },
    setOverlayOpen(open) {
      surfaces.overlayOpen = !!open
      emitSurface()
    },
    onSurfaceChange(fn) {
      surfaceListener = fn
    },
    surfaceState() {
      return { ...surfaces, blocked: blocked() }
    },
  }
}
