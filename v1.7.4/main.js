/**
 * 五合一视频外壳 —— 主进程
 *
 * 架构：一个无边框 BrowserWindow 承载 UI（顶栏 56px），
 * 下方叠加五个 WebContentsView（每平台一个，独立持久分区；切到某平台时重新加载一次）。
 *
 * 关键决策：
 *  - 不自己实现播放器。各家的网页播放器原样跑，广告/VIP/弹幕/清晰度全部由各家自己处理。
 *  - 各平台独立 partition，登录态互不污染（各家会员本来就互相独立）。
 *  - UA 伪装成 Chrome，避免站点对 Electron 做降级（爱奇艺会探 DRM）。
 */

const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  shell,
  Menu,
  dialog,
  session,
  clipboard,
  Notification,
  Tray,
  nativeImage,
  powerSaveBlocker,
  screen,
  globalShortcut,
} = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const https = require('https')
const { PLATFORMS } = require('./src/channels.js')
// 公共增强：窗口状态持久化（只加稳定性，不改平台行为）
const winstate = require('./src/winstate.js')
// 爱奇艺专属增强：请求修正 / cookie 保活 / 视频快照。其余四个平台不引用、不受影响。
const iqiyiPatch = require('./src/iqiyi-patch.js')
// 平台优化配置中心：每个平台一个文件夹，点到哪个平台就启用哪个文件夹的配置。
// 抖音文件夹带一个实际生效的下载增强模块（boost.js），其余平台为台账/候选。
const platformCfg = require('./platforms/index.js')
const douyinBoost = require('./platforms/douyin/boost.js')
// 素材预缓存：上次打开过的图片存进软件内部，下次启动先顶上；每次启动轮转清理上一轮。
// 公共增强，只挂在五个 platform partition 的 session 上，不改各平台的页面/播放逻辑。
const assetCache = require('./src/asset-cache.js')
// 优酷专属：验证状态保活（x5sec 跨子域长期保留 + cookie 快照），只在 platforms/youku 里生效。
const youkuSessionKeep = require('./platforms/youku/session-keep.js')
// 日志收集模块：本地日志文件 + 设置界面可调（开关/级别/分类/文件保留）。
const logger = require('./src/logger.js')
// 应用设置（播放 / 窗口 / 缓存位置）与硬件解码启动开关：必须在 app ready 之前决定。
const appSettings = require('./src/app-settings.js')
const hwdecode = require('./src/hwdecode.js')
// 本地媒体中心：待看清单 / 观看记录（可续播） / 下载台账，只存本机 ~/.jukan/
const mediaCenter = require('./src/media-center.js')
const downloadCenter = require('./src/download-center.js')
const clientJump = require('./src/client-jump.js')
// 启动性能档位：冷启动/老 x86 机器的低资源识别与 Chromium 开关
const perfMode = require('./src/perf-mode.js')
mediaCenter.init({ dir: path.join(os.homedir(), '.jukan') })
const APP_VERSION = require('./package.json').version
// 启动计时起点：用来在日志里量化「冷启动哪一步慢」
const BOOT_TS = Date.now()
const BOOT_SETTINGS = appSettings.init()
const BOOT_HIGH_PERF = !!BOOT_SETTINGS.preferHighPerfGpu
const BOOT_DISABLE_GPU = !!BOOT_SETTINGS.disableGpu
const BOOT_PERF = perfMode.detect(BOOT_SETTINGS, process.env)
// 关闭显卡加速：老 Intel/AMD 核显或驱动异常时的兜底（重启生效）。必须在 ready 前调用。
if (BOOT_DISABLE_GPU) {
  try {
    app.disableHardwareAcceleration()
  } catch (_) {}
}
const PERF_FLAGS = perfMode.applyFlags(app.commandLine, process.platform, BOOT_PERF)
// 关闭显卡加速时硬解一并按 off 处理（两者互斥，设置层已保证，这里再兜一层底）
const EFFECTIVE_HW = BOOT_DISABLE_GPU ? 'off' : BOOT_SETTINGS.hardwareDecode
const HW_APPLIED = hwdecode.applyFlags(app.commandLine, EFFECTIVE_HW, process.platform, {
  preferHighPerfGpu: BOOT_HIGH_PERF && !BOOT_DISABLE_GPU,
})
assetCache.setLowSpec(BOOT_PERF.low)

const TOP_BAR = 56
// UA 跟着当前系统走：站点会按平台下发不同的播放器内核，
// 在 Windows 上顶着 Linux UA 容易被打到「不支持的浏览器」分支。
const CHROME_VER = '156.0.0.0'
const UA =
  process.platform === 'win32'
    ? `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VER} Safari/537.36`
    : process.platform === 'darwin'
      ? `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VER} Safari/537.36`
      : `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VER} Safari/537.36`
// 预缓存回源请求（session.fetch）沿用同一 UA，避免个别 CDN 对 Electron 默认 UA 降权
assetCache.setUserAgent(UA)

let win = null
let uiReady = false
// 启动阶段状态：首窗是否已经建好、建窗前有没有人要求把窗口叫回来、有没有第二次启动带来的参数
let bootDone = false
let pendingShow = false
let pendingSecondArgs = null
let ykReadyPromise = null
let gpuCapturePromise = null
let firstViewLoaded = false
let current = 'tencent'
let tray = null
let reallyQuit = false // 区分「点 × 隐藏到托盘」和「真的要退出」
const views = new Map()
const failed = new Map()
// 预缓存收集：webContents.id → 平台 id，供 preload 上报的图片 URL 归到对应平台
const contentPlatform = new Map()
const COLLECT_PRELOAD = path.join(__dirname, 'src', 'asset-collect-preload.js')
// 设置界面（日志等）/ 本地中心覆盖在窗口上时，平台视图是原生层会压住 DOM，需要暂时隐藏当前视图
let settingsOpen = false
let libraryOpen = false
let pendingOpenLibrary = false
// 老板键（隐身）：隐藏全部窗口 + 暂停播放 + 静音，恢复时还原
let bossHidden = false
let bossPrev = { visible: [], playing: [], muted: [] }
// 迷你播放条（桌面悬浮控制条）
let miniBar = null
const MINIBAR_W = 372
const MINIBAR_H = 58
// 所有登记过 watchMedia 的页面（平台视图 / 独立视频窗口 / 其子窗口），id -> webContents
const trackedWcs = new Map()
// 轮询得到的最近播放状态：wcId -> { wcId, platform, url, key, title, t, d, paused, muted, at }
const trackedStates = new Map()
// 因「最小化到后台停播」被我们静音的 webContents id：恢复窗口时只解除这些，不动用户自己按的静音
const bgMutedWcs = new Set()
let mediaPollTimer = null
let mediaPolling = false
let globalHotkeyIssues = []

// 日志模块尽早初始化：接管 console.* 并开始收集启动期信息，失败也不影响启动。
try {
  logger.init({
    userData: app.getPath('userData'),
    version: APP_VERSION,
    onEntry: (entry) => {
      try {
        if (win && !win.isDestroyed() && uiReady) win.webContents.send('logs:entry', entry)
      } catch (_) {}
    },
  })
} catch (_) {}

/** 日志里只保留 origin + pathname，不把可能带签名/token 的 query 落盘 */
function safeUrl(u) {
  try {
    const x = new URL(String(u))
    return x.origin + x.pathname
  } catch (_) {
    return String(u || '').slice(0, 200)
  }
}

/** 把窗口叫回前台（托盘点击 / 二次启动） */
function showWindow() {
  if (bossHidden) restoreFromBoss().catch(() => {})
  if (!win || win.isDestroyed()) {
    // 启动还没建好首窗时，不要再建一个：记下来等首窗自己出来再显示，
    // 否则「启动过程中再点一次图标」会变成两个主窗口。
    if (!bootDone) {
      pendingShow = true
      return
    }
    createWindow()
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function ensureTray() {
  if (tray || !app.isReady()) return
  let icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icons', 'jukan-tray.png'))
  if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icons', 'jukan-256.png'))
  if (process.platform === 'darwin') icon = icon.resize({ width: 18, height: 18 })
  tray = new Tray(icon)
  tray.setToolTip('聚看 · 后台运行中')
  tray.setContextMenu(buildTrayMenu())
  tray.on('click', showWindow)
  tray.on('double-click', showWindow)
  logger.debug('app', '托盘已创建')
}

/* ---------------------------------------------------- 通用：自启 / 防休眠 / 热键 */

const PLATFORM_ORDER = ['tencent', 'iqiyi', 'youku', 'bili', 'douyin']

/** 开机自启：Linux 写 XDG autostart 条目；Windows/macOS 用系统登录项 */
function autostartFile() {
  return path.join(os.homedir(), '.config', 'autostart', 'jukan.desktop')
}

function applyAutostart(on) {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    try {
      // 每次启动都写一遍 Run 键/登录项没必要：状态没变就跳过，少一次注册表写入
      if (typeof app.getLoginItemSettings === 'function') {
        const cur = app.getLoginItemSettings()
        if (cur && !!cur.openAtLogin === !!on) return { ok: true, unchanged: true }
      }
      app.setLoginItemSettings({ openAtLogin: !!on })
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  }
  try {
    const f = autostartFile()
    if (on) {
      const launcher = '/usr/bin/jukan'
      const exec = fs.existsSync(launcher)
        ? launcher
        : `"${process.execPath}" "${app.getAppPath()}"`
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(
        f,
        [
          '[Desktop Entry]',
          'Type=Application',
          'Name=聚看',
          'Comment=聚看 Jukan —— 五家视频一站看',
          `Exec=${exec}`,
          'Icon=jukan',
          'Terminal=false',
          'X-GNOME-Autostart-enabled=true',
          '',
        ].join('\n'),
        { mode: 0o644 },
      )
    } else {
      try {
        fs.unlinkSync(f)
      } catch (_) {}
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

// 播放时阻止息屏/睡眠：只要任何一个页面里有视频在播，就持有 prevent-display-sleep；
// 全部暂停或页面销毁后立刻释放。开关关掉时同步释放。
const playingWcs = new Set()
let sleepBlockerId = -1

function syncSleepBlocker() {
  try {
    const want = !!appSettings.get('preventSleep') && playingWcs.size > 0
    if (want) {
      if (sleepBlockerId < 0 || !powerSaveBlocker.isStarted(sleepBlockerId)) {
        sleepBlockerId = powerSaveBlocker.start('prevent-display-sleep')
        logger.debug('app', '阻止息屏已开启', { playing: playingWcs.size })
      }
    } else if (sleepBlockerId >= 0) {
      try {
        powerSaveBlocker.stop(sleepBlockerId)
      } catch (_) {}
      sleepBlockerId = -1
      logger.debug('app', '阻止息屏已释放')
    }
  } catch (_) {}
}

function watchMedia(wc) {
  if (!wc || wc.isDestroyed()) return
  const id = wc.id
  trackedWcs.set(id, wc)
  try {
    wc.on('media-started-playing', () => {
      playingWcs.add(id)
      syncSleepBlocker()
    })
    wc.on('media-paused', () => {
      playingWcs.delete(id)
      syncSleepBlocker()
    })
    wc.once('destroyed', () => {
      playingWcs.delete(id)
      trackedWcs.delete(id)
      trackedStates.delete(id)
      syncSleepBlocker()
    })
  } catch (_) {}
}

/** Alt+1…5 切换平台（主窗口与平台页面都生效，返回 true 表示已处理） */
function handleAppShortcut(e, input) {
  if (!input || input.type !== 'keyDown') return false
  const mod = process.platform === 'darwin' ? input.meta : input.control
  if (mod && input.shift && String(input.key || '').toLowerCase() === 's') return false // 留给存图
  if (input.alt && !mod && /^[1-5]$/.test(String(input.key || ''))) {
    const id = PLATFORM_ORDER[Number(input.key) - 1]
    if (id && PLATFORMS[id]) {
      e.preventDefault()
      switchPlatform(id)
      return true
    }
  }
  return false
}

/* ---------------------------------------------------------------- 窗口 */

function createWindow() {
  // 已有主窗口时绝不再建第二个：二次启动 / 托盘点击只把原窗口叫回前台
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return
  }
  // 公共增强：还原上次窗口几何（首启仍是 1440x900），min 约束不变。
  const bounds = winstate.initialBounds({ width: 1440, height: 900, minWidth: 960, minHeight: 600 })
  win = new BrowserWindow({
    ...bounds,
    minWidth: 960,
    minHeight: 600,
    frame: false,
    show: false,
    backgroundColor: '#17181A',
    // Windows 用 .ico，任务栏和窗口图标才清晰；Linux 用 png
    icon: path.join(
      __dirname,
      'assets',
      'icons',
      process.platform === 'win32' ? 'jukan.ico' : 'jukan-256.png',
    ),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  win.loadFile(path.join(__dirname, 'ui/index.html'))
  bootDone = true
  logger.info('app', '主窗口已创建', { width: bounds.width, height: bounds.height, sinceStartMs: Date.now() - BOOT_TS })
  // 启动即收进托盘（拍自官方客户端的「开机自启静默到托盘」）：不弹主窗口，点托盘图标叫回
  // 建窗前有人点过图标（pendingShow）就不静默，按正常显示走。
  const wantsShow = pendingShow
  pendingShow = false
  const startHidden =
    !wantsShow &&
    !!appSettings.get('startMinimized') &&
    !process.argv.includes('--show') &&
    !process.env.HUB_SHOT &&
    process.env.HUB_OPEN_SETTINGS !== '1'
  // 公共增强：三重兜底显示，避免 Linux GPU/合成器异常时窗口开了却不显示。
  let cleanupReveal = null
  if (startHidden) {
    ensureTray()
    try { assetCache.setActive(false) } catch (_) {}
    console.log('[win-start-hidden]')
  } else {
    cleanupReveal = winstate.revealWhenReady(win, 4000)
    win.once('closed', () => { if (cleanupReveal) cleanupReveal() })
  }
  win.on('resize', () => {
    layout()
  })
  // 隐藏到托盘/最小化时暂停后台素材预取，减少后台磁盘读写；回到前台解除后台停播时加的静音
  win.on('show', () => {
    try { assetCache.setActive(true) } catch (_) {}
    releaseBackgroundMute(mainViewWcs())
  })
  win.on('hide', () => {
    try { assetCache.setActive(false) } catch (_) {}
  })
  win.on('restore', () => {
    releaseBackgroundMute(mainViewWcs())
  })
  win.on('maximize', () => sendWinState())
  win.on('unmaximize', () => sendWinState())
  // 最小化到后台：主界面里正在播的视频（抖音等）直接停掉，不留在后台续播出声
  win.on('minimize', () => {
    const wcs = mainViewWcs()
    pauseForBackground(wcs)
    logger.info('ui', '最小化到后台，停止主界面播放', { views: wcs.length })
    // 设置开启「最小化到托盘」时顺手收进托盘，不占任务栏
    if (!appSettings.get('minimizeToTray')) return
    ensureTray()
    try {
      win.hide()
    } catch (_) {}
    console.log('[win-minimized-to-tray]')
  })
  // 点 × 不是退出，而是收进托盘 —— 视频继续在后台播放。
  // 只有托盘菜单「退出」或系统关机才走 reallyQuit。
  win.on('close', (e) => {
    // 关窗路径先落盘几何：窗口随后可能被销毁，那时 getBounds 已失效
    winstate.save(win)
    if (reallyQuit || !win || win.isDestroyed()) return
    // 设置里关掉「关闭时收进托盘」：点 × 直接退出（走正常退出流程）
    if (!appSettings.get('closeToTray')) {
      reallyQuit = true
      return
    }
    e.preventDefault()
    ensureTray()
    win.hide()
    console.log('[win-hidden-to-tray]')
    // 通知一次即可，告诉用户去哪儿把窗口叫回来
    if (Notification.isSupported()) {
      new Notification({ title: '聚看', body: '已收进托盘，视频继续播放。点托盘图标或再次打开聚看即可恢复。' }).show()
    }
  })
  win.on('closed', () => {
    console.log('[win-closed]')
    win = null
  })
  win.on('unresponsive', () => console.log('[win-unresponsive]'))
  win.webContents.on('render-process-gone', (_e, d) =>
    console.log('[win-render-gone]', JSON.stringify(d))
  )

  win.webContents.on('before-input-event', (e, input) => handleAppShortcut(e, input))
  win.webContents.on('did-finish-load', () => {
    uiReady = true
    // UI 就绪后再拉首个平台，避免视图先于窗口出现
    // 启动平台优先级：命令行 --platform=（Windows 跳转列表）> HUB_START（调试）> 设置里的固定平台 > 上次停留的平台 > 腾讯
    const pref = appSettings.get('startPlatform')
    const cliPlat = cliValue(process.argv, '--platform')
    const start =
      (cliPlat && PLATFORMS[cliPlat] ? cliPlat : '') ||
      process.env.HUB_START ||
      (pref && pref !== 'last' ? pref : appSettings.get('lastPlatform'))
    if (start && PLATFORMS[start]) current = start
    logger.info('app', '界面加载完成', { start: current, startPref: pref || 'last', sinceStartMs: Date.now() - BOOT_TS })
    // 调试/截图用：启动后自动点开设置界面（HUB_OPEN_SETTINGS=1）
    if (process.env.HUB_OPEN_SETTINGS === '1') {
      setTimeout(() => {
        if (!win || win.isDestroyed()) return
        win.webContents.executeJavaScript("document.querySelector('#settings-btn').click()").catch(() => {})
      }, 600)
    }
    switchPlatform(current)
    pushState()
    // 启动期间如果又点了一次软件（第二次启动带参数），等界面和首个平台就绪后再执行
    if (pendingSecondArgs) {
      const args = pendingSecondArgs
      pendingSecondArgs = null
      handleSecondArgs(args)
    }
    if (process.env.HUB_SHOT) scheduleShot()
    // 跳转列表 / 托盘「待看与下载…」：启动后直接把本地中心打开
    if (pendingOpenLibrary || cliHas(process.argv, '--open-library')) {
      pendingOpenLibrary = false
      setTimeout(() => {
        if (win && !win.isDestroyed()) {
          try { win.webContents.send('ui:open-library') } catch (_) {}
        }
      }, 650)
    }
    // --minibar：启动时直接亮出迷你播放条（调试/快捷方式用）
    if (cliHas(process.argv, '--minibar')) setTimeout(() => toggleMinibar(true), 900)
    // 通过协议关联外部拉起：argv 里带 tencentvideo:// 之类的地址
    const schemeArg = process.argv.find((a) => clientJump.isClientSchemeUrl(a))
    if (schemeArg) setTimeout(() => handleClientJump(current, schemeArg), 1000)
  })
}

/**
 * 调试用截图：不依赖屏幕合成与窗口可见性，分别抓 UI 层和当前页面层。
 * 用法：HUB_SHOT=/tmp/x.png HUB_SHOT_DELAY=15000 electron .
 */
function scheduleShot() {
  const base = process.env.HUB_SHOT
  const delay = Number(process.env.HUB_SHOT_DELAY || 15000)
  setTimeout(async () => {
    // 两段分别 try：视图被隐藏时 capturePage 可能抛错，不能连累 UI 截图
    const v = views.get(current)
    if (v) {
      try {
        const p = base.replace(/\.png$/, '-page.png')
        fs.writeFileSync(p, (await v.webContents.capturePage()).toPNG())
        console.log('[shot] page', p, '| url=', v.webContents.getURL())
      } catch (e) {
        console.log('[shot-page-err]', e && e.message)
      }
    }
    try {
      if (win && !win.isDestroyed()) {
        fs.writeFileSync(base, (await win.webContents.capturePage()).toPNG())
        console.log('[shot] ui', base)
      }
    } catch (e) {
      console.log('[shot-ui-err]', e && e.message)
    }

    // HUB_DUMP=1：不靠像素，直接把顶栏结构读回来，确认五家图标
    if (process.env.HUB_DUMP === '1') {
      try {
        const d = await win.webContents.executeJavaScript(`(() => ({
          current: document.querySelector('#brands .brand.active')?.getAttribute('data-id'),
          brands: [...document.querySelectorAll('#brands .brand')].map(b => b.getAttribute('data-id')),
          title: document.title,
        }))()`)
        console.log('[dump]', JSON.stringify(d))
      } catch (e) {
        console.log('[dump-err]', e && e.message)
      }
    }
  }, delay)
}

function sendWinState() {
  if (!win || win.isDestroyed()) return
  win.webContents.send('win:state', { maximized: win.isMaximized() })
}

/* ------------------------------------------------------- 素材预缓存注入 */

// 页面 dom-ready 时注入：把命中上次预缓存的 <img> 先指向本地文件，
// 本地缺失时脚本会 onerror 还原原地址。没有预缓存时不注入，零开销。
function injectPrecache(wc, id) {
  if (!wc || wc.isDestroyed()) return
  injectClientGuard(wc, id)
  if (!appSettings.get('precache')) return
  try {
    // 新页面开始加载：恢复素材采集（设置里「清理素材预缓存」后暂停，下一次加载自动恢复）
    assetCache.resume()
    const js = assetCache.buildScript(id)
    if (!js) return
    if (process.env.HUB_PRECACHE_DEBUG === '1') console.log('[precache] inject', id, js.length)
    wc.executeJavaScript(js, false).catch(() => {})
  } catch (_) {
    /* 页面已销毁 / 正在导航，忽略 */
  }
}

// 记录该 webContents 属于哪个平台，并挂上只读收集 preload 的上报入口（IPC 在下面统一注册）。
function registerCollect(wc, id) {
  if (!wc) return
  try {
    contentPlatform.set(wc.id, id)
    wc.once('destroyed', () => contentPlatform.delete(wc.id))
  } catch (_) {}
}

/* ------------------------------------------------------- 存图 / 下载 */

// 为什么不用浏览器扩展：
// Electron 只能加载「解包目录」形态的扩展（.crx 不行），而且支持面很窄 ——
// chrome.downloads、chrome.declarativeNetRequest 这些根本不在支持列表里，
// 靠它们做「右键存图 / 批量下载」的插件搬过来会直接哑火。
// 存图这件事主进程两行就能做，而且五家平台一套逻辑。

const pendingSaves = []

// 存图 / 下载根目录：默认「图片\聚看」，可在设置里改（取自优酷 downloadPath/screenshotPath、B站 defaultDownloadPath）
function defaultSaveRoot() {
  try {
    return path.join(app.getPath('pictures'), '聚看')
  } catch (_) {
    // 个别机器/受限账户取不到「图片」已知文件夹时别让设置页整个报错，退回用户目录下的 Pictures
    return path.join(os.homedir(), 'Pictures', '聚看')
  }
}

function saveRootDir() {
  try {
    const custom = appSettings.get('saveDir')
    if (custom) return custom
  } catch (_) {}
  return defaultSaveRoot()
}

function downloadDir(id) {
  const p = PLATFORMS[id]
  return path.join(saveRootDir(), p ? p.name : '其他')
}

function safeName(name) {
  return String(name || 'file')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .slice(0, 120)
}

function nameFromUrl(url, fallback = 'image') {
  try {
    const base = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '')
    if (base && /\.[a-z0-9]{2,5}$/i.test(base)) return safeName(base)
  } catch (_) {
    /* 非法 URL 走兜底名 */
  }
  return `${fallback}-${Date.now()}.jpg`
}

function uniquePath(dir, name) {
  const ext = path.extname(name)
  const stem = path.basename(name, ext)
  let p = path.join(dir, name)
  let i = 1
  while (fs.existsSync(p)) p = path.join(dir, `${stem}(${i++})${ext}`)
  return p
}

// 提示走系统通知：我们的 UI 层在平台视图下面，自己画的 toast 会被页面盖住
function notify(text) {
  console.log('[notify]', text)
  try {
    if (Notification.isSupported()) new Notification({ title: '聚看', body: text, silent: true }).show()
  } catch (_) {
    /* 没有通知服务就只留日志 */
  }
}

function attachDownloads(id) {
  const p = PLATFORMS[id]
  if (!p) return
  const ses = session.fromPartition(p.partition)
  if (ses.__jukanDownloads) return
  ses.__jukanDownloads = true
  ses.on('will-download', (_e, item) => {
    logger.debug('media', '开始下载', { platform: id, url: safeUrl(item.getURL()) })
    let target = null
    const pending = pendingSaves.shift()
    if (pending && Date.now() - pending.at < 20000) target = pending.path
    if (!target) {
      try {
        const dir = downloadDir(id)
        fs.mkdirSync(dir, { recursive: true })
        target = uniquePath(dir, safeName(item.getFilename() || nameFromUrl(item.getURL())))
      } catch (_) {
        /* 落盘目录建不出来就让 Electron 用默认目录 */
      }
    }
    if (target) item.setSavePath(target)
    // 下载台账：进度/暂停/继续/取消/打开文件由本地中心统一管
    try {
      downloadCenter.start(id, item, { savePath: target || '', name: item.getFilename() || (target ? path.basename(target) : '') })
    } catch (e) {
      console.warn('[download-center] 登记失败（忽略）:', e && e.message)
    }
    item.once('done', (_ev, state) => {
      console.log('[download]', state, target)
      logger.info('media', '下载结束', { platform: id, state, name: path.basename(target || '') })
      notify(
        state === 'completed'
          ? `已保存 ${path.basename(target || '')}`
          : state === 'cancelled'
            ? '已取消保存'
            : '保存失败',
      )
    })
  })
}

/* ------------------------------------ 抖音后台增强：探测函数（Node 协议栈） */
// 借鉴抖音 dy-bridge-main.js 的「换第二个网络栈复刻」：Electron 的下载走 Chromium 栈，
// 这里用 Node 自带 http/https 栈探测，能区分「URL 真失效」与「Chromium 栈被拦」。
// 只读响应头 + 前 512 字节就断开，不把整张图拉下来。任何异常都返回 error 让 boost 判定。
function boostProbe({ url, referer, timeout = 6000 }) {
  return new Promise((resolve) => {
    let done = false
    const finish = (val) => { if (!done) { done = true; resolve(val) } }
    let u
    try { u = new URL(url) } catch (_) { return finish({ error: 'bad-url' }) }
    const lib = u.protocol === 'http:' ? http : https
    const headers = {
      'User-Agent': UA,
      Accept: 'image/avif,image/webp,image/apng,image/*,video/*,*/*;q=0.8',
      Range: 'bytes=0-511',
    }
    if (referer) headers.Referer = referer
    let req
    try {
      req = lib.request(
        u,
        { headers, timeout, method: 'GET', rejectUnauthorized: false },
        (res) => {
          const status = res.statusCode || 0
          const ct = res.headers['content-type'] || ''
          let bytes = 0
          let sample = ''
          res.on('data', (chunk) => {
            bytes += chunk.length
            if (sample.length < 512) sample += chunk.toString('utf8', 0, 512)
            if (bytes >= 512) { res.destroy(); finish({ status, contentType: ct, bytes, sample }) }
          })
          res.on('end', () => finish({ status, contentType: ct, bytes, sample }))
          res.on('error', (e) => finish({ status, contentType: ct, bytes, error: String(e && e.message) }))
          // 有些 CDN 只给响应头不给正文，超时也按已拿到的头判定
          if (!ct && status < 400) setTimeout(() => finish({ status, contentType: ct, bytes }), Math.min(timeout, 1500))
        },
      )
    } catch (_) {
      return finish({ error: 'request-threw' })
    }
    req.on('timeout', () => { req.destroy(); finish({ error: 'timeout' }) })
    req.on('error', (e) => finish({ error: String(e && e.message) }))
    req.end()
  })
}

// 诊断日志（默认关，由 config.json 的 diagnosticLog 控制）→ 并入统一日志（平台增强分类）
function boostLog(line) {
  try {
    logger.info('enhance', String(line))
  } catch (_) {}
}

// 抖音专享：把存图 URL 先过一遍 boost.resolve，拿到可用组合（或放行原 URL）。
// 只有当前平台是抖音、且对应开关打开时才探测；其余平台原样返回。
async function resolveDouyinImage(url, ctx) {
  if (current !== 'douyin') return { url, referer: null, skipped: true }
  if (!platformCfg.isOn('preflightProbe', 'douyin')) return { url, referer: null, skipped: true }
  const useGradient = platformCfg.isOn('refererGradient', 'douyin')
  const useBackup = platformCfg.isOn('backupUrlFallback', 'douyin')
  const useCache = platformCfg.isOn('longCacheQuery', 'douyin')
  try {
    const r = await douyinBoost.resolve(url, ctx || {}, boostProbe, {
      timeout: 4500,
      tryBackup: useBackup,
      longCache: useCache,
      // gradient 关闭时只试第一个（空 Referer）变体
      singleReferer: !useGradient,
    })
    const diag = douyinBoost.logLine(r.reason, { url, picked: r.url, referer: r.referer, tried: (r.tried || []).length })
    console.log('[douyin-boost]', diag)
    if (platformCfg.isOn('diagnosticLog', 'douyin')) boostLog(diag)
    if (r.usable) return { url: r.url, referer: r.referer, skipped: false }
    // 探测失败 → 放行原 URL，走原来的 downloadURL 流程（不比 1.4.0 差）
    return { url, referer: null, skipped: false, failedReason: r.reason }
  } catch (e) {
    console.warn('[douyin-boost] 探测异常，放行原 URL:', e && e.message)
    return { url, referer: null, skipped: true }
  }
}

// 一次性 Referer 注入：探测选出非主站 Referer 时，临时给该图床 host 加请求头，
// 8 秒后自动移除。作用域限定到 host，且只在这 8 秒内——不会长期污染 session。
function injectRefererOnce(ses, url, referer) {
  if (!ses || !referer || !ses.webRequest) return
  try {
    const host = new URL(url).host
    const pattern = `*://${host}/*`
    const fn = (details, callback) => {
      callback({ requestHeaders: [...(details.requestHeaders || []), { name: 'Referer', value: referer }] })
    }
    ses.webRequest.onBeforeSendHeaders({ urls: [pattern] }, fn)
    setTimeout(() => {
      try { ses.webRequest.onBeforeSendHeaders(null, fn) } catch (_) {}
    }, 8000)
  } catch (_) {}
}

async function saveMediaAs(id, url) {
  const v = views.get(id)
  if (!v || !url) return
  try {
    logger.debug('media', '图片另存为', { platform: id, host: new URL(url).host })
  } catch (_) {}

  // data: URL 走 downloadURL 会被拒，直接解码写盘
  if (/^data:/i.test(url)) {
    try {
      const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(url)
      if (!m) throw new Error('bad data url')
      const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8')
      const sub = (m[1] || 'image/jpeg').split('/')[1] || 'jpg'
      const ext = '.' + sub.replace('jpeg', 'jpg').replace('svg+xml', 'svg')
      const dir = downloadDir(id)
      fs.mkdirSync(dir, { recursive: true })
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: '保存图片',
        defaultPath: uniquePath(dir, `image-${Date.now()}${ext}`),
      })
      if (canceled || !filePath) return
      fs.writeFileSync(filePath, buf)
      notify(`已保存 ${path.basename(filePath)}`)
    } catch (e) {
      notify('保存失败：' + (e && e.message))
    }
    return
  }

  const dir = downloadDir(id)
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (_) {
    /* 目录建不出来时让用户自己挑位置 */
  }
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '保存图片',
    defaultPath: uniquePath(dir, nameFromUrl(url)),
    filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'] }],
  })
  if (canceled || !filePath) return

  // 抖音：存图前按 platforms/douyin/config.json 的开关做探测 + Referer 梯度 + 备份图床回退。
  // 非抖音平台、开关关闭、探测失败都会拿到原 URL，走下面这条原样的下载路径。
  let finalUrl = url
  let referer = null
  if (id === 'douyin') {
    const pageUrl = v.webContents.getURL()
    const r = await resolveDouyinImage(url, { pageUrl })
    finalUrl = r.url || url
    referer = r.referer
  }
  if (referer) injectRefererOnce(session.fromPartition(PLATFORMS[id].partition), finalUrl, referer)
  pendingSaves.push({ path: filePath, at: Date.now() })
  v.webContents.downloadURL(finalUrl)
}

/* ------------------------------------ 爱奇艺专属：保存当前播放画面（快照） */

// 借鉴官方 player.js 的 save-snapshot-image。只给爱奇艺视图用。
// 优先从 <video> 抓原始帧（清晰、无播放器 UI），取不到（跨域 iframe）时
// 回退到 webContents.capturePage()（当前视图截图）。
async function saveVideoSnapshot(id, wc) {
  const dir = downloadDir(id)
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (_) {}
  const def = path.join(dir, `画面-${Date.now()}.png`)
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '保存当前播放画面',
    defaultPath: def,
    filters: [{ name: '图片', extensions: ['png'] }],
  })
  if (canceled || !filePath) return

  let dataUrl = ''
  try {
    dataUrl = await wc.executeJavaScript(iqiyiPatch.snapshotScript())
  } catch (_) {}

  try {
    if (dataUrl && /^data:image\/png;base64,/.test(dataUrl)) {
      fs.writeFileSync(filePath, Buffer.from(dataUrl.split(',')[1], 'base64'))
    } else {
      const img = await wc.capturePage()
      fs.writeFileSync(filePath, img.toPNG())
    }
    try {
      downloadCenter.recordLocalDone({
        platform: id,
        name: path.basename(filePath),
        savePath: filePath,
        bytes: fs.statSync(filePath).size,
      })
    } catch (_) {}
    notify(`已保存画面 ${path.basename(filePath)}`)
  } catch (e) {
    notify('保存画面失败：' + (e && e.message))
  }
}

/* ------------------------------------------------------------ 图集批量存图 */

// 用户诉求：抖音「图文」帖（一组图片轮播）官方下载会把作者名/图标烤进图里，
// 拿来当壁纸不好看。网页里的 <img> 原图本身是干净的，批量存这些即可。
// 抖音的 class 都是混淆随机名（XTdkxrLI 之类），不能硬编码，改用结构判定：
//  1. 找到右键点命中的那张图；
//  2. 从它往上找 10 层祖先，取「包含图片最多、且都在 douyinpic.com」的那个容器；
//  3. 只留 naturalWidth/Height 和命中图一致的（同一图集尺寸统一），去掉头像/图标。
const ALBUM_FN_SRC = `
  window.__jukanAlbum = (x, y) => {
    // 用 includes 而不是正则：这段代码会被塞进模板字符串再注入页面，
    // 正则里的反斜杠会在这个过程里被吃掉，导致匹配失效（实测踩过）。
    const isPic = (el) => {
      if (!el || el.tagName !== 'IMG') return false
      const s = el.currentSrc || el.src || ''
      return s.includes('douyinpic') || s.includes('byteimg') || s.includes('ixigua')
    }
    // 抖音卡片上盖着悬浮层，stack 里第一张图常常是角标/头像，不是要存的那张。
    // 统一走「包含该点且显示面积最大」的图片，和 __jukanHit 的判断保持一致。
    let hit = null
    let hitArea = 0
    for (const el of document.images) {
      if (!isPic(el)) continue
      const r = el.getBoundingClientRect()
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue
      const area = r.width * r.height
      if (area > hitArea) { hitArea = area; hit = el }
    }
    if (!hit) {
      const stack = document.elementsFromPoint(x, y) || []
      hit = stack.find(isPic)
    }
    if (!hit) return []
    const urlOf = (el) => el.currentSrc || el.src || ''
    // 从命中图往上找「图集容器」：包含多张同尺寸 douyinpic 图的最小祖先。
    // 命中图本身可能是信息流封面（尺寸和图集原图不同），不能拿它的尺寸当筛选条件；
    // 改成在每个祖先里按尺寸分组，取数量最多的那一组。
    let best = [urlOf(hit)]
    let p = hit.parentElement
    for (let i = 0; i < 12 && p; i++, p = p.parentElement) {
      const all = [...p.querySelectorAll('img')].filter(isPic)
      const bySize = new Map()
      for (const el of all) {
        const k = (el.naturalWidth || 0) + 'x' + (el.naturalHeight || 0)
        if (!bySize.has(k)) bySize.set(k, [])
        bySize.get(k).push(el)
      }
      let group = []
      for (const g of bySize.values()) if (g.length > group.length) group = g
      if (group.length > best.length) best = group.map(urlOf)
      if (group.length >= 2) break
    }
    return [...new Set(best.filter((u) => /^https:/.test(u)))].slice(0, 60)
  }
`

function albumImagesAt(wc, x, y) {
  const js = `(() => {
    if (!window.__jukanAlbum) {${ALBUM_FN_SRC}}
    return window.__jukanAlbum(${Number(x) || 0}, ${Number(y) || 0})
  })()`
  return wc.executeJavaScript(js).catch(() => [])
}

// 静默下载一组图到一个子目录，不逐张弹保存框
async function saveAlbum(id, urls) {
  const v = views.get(id)
  if (!v || !urls || !urls.length) return
  const base = downloadDir(id)
  const dir = path.join(base, `图集-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`)
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (e) {
    notify('建目录失败：' + (e && e.message))
    return
  }
  let n = 0
  for (const url of urls) {
    pendingSaves.push({ path: uniquePath(dir, nameFromUrl(url, `image-${++n}`)), at: Date.now() })
    v.webContents.downloadURL(url)
    await new Promise((r) => setTimeout(r, 120)) // 拉开间隔，will-download 的队列才不会错配
  }
  notify(`图集 ${urls.length} 张已开始下载 → ${dir}`)
}

/* ------------------------------------------------------- 取图：点位命中 */

// 在页面里按坐标找出「这里到底是什么图」，返回图片地址（找不到就给空串）。
// 实测（抖音首页，2026-12 验证）：右键落在卡片上时 Electron 给的是
// mediaType='none' / srcURL=''，因为最上层是个 div 覆盖层，<img> 被压在下面；
// 而 elementsFromPoint 的栈里能拿到那张 <img>，用它的地址就对了。
// 同一栈里可能有好几张（角标、头像、封面），取面积最大的那张 —— 用户想存的基本都是它。
// 这段会被装进页面成为 window.__jukanHit，右键和 Ctrl+Shift+S 共用同一套判定。
const HIT_FN_SRC = `
  window.__jukanHit = (x, y) => {
    const stack = document.elementsFromPoint(x, y) || []
    const imgs = stack.filter((el) => el && el.tagName === 'IMG')
    const sized = imgs.map((el) => {
      const r = el.getBoundingClientRect()
      return { el, area: Math.max(0, r.width) * Math.max(0, r.height) }
    })
    const big = sized.filter((o) => o.area >= 2500).sort((a, b) => b.area - a.area)
    const order = big.length ? big.map((o) => o.el) : imgs
    for (const el of order) {
      const src = el.currentSrc || el.src || ''
      if (src) return src
    }
    // 栈里一张都没有：再退回「所有包含这个点的图里最大的一张」
    // （有些站点给 <img> 设了 pointer-events:none，它就进不了命中栈）
    let best = ''
    let bestArea = 0
    for (const el of document.images) {
      const src = el.currentSrc || el.src || ''
      if (!/^(https?|data):/.test(src)) continue
      const r = el.getBoundingClientRect()
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue
      const area = r.width * r.height
      if (area > bestArea) { bestArea = area; best = src }
    }
    return best
  }
`

function hitImageAt(wc, x, y) {
  const js = `(() => {
    if (!window.__jukanHit) {${HIT_FN_SRC}}
    return window.__jukanHit(${Number(x) || 0}, ${Number(y) || 0}) || ''
  })()`
  return wc.executeJavaScript(js).catch(() => '')
}

/* ------------------------------------------- 切平台时停掉上一个平台的播放 */

// 用户诉求：在 B站看着视频、点到腾讯视频后，B站那边要停下来。
// 播放器常常不在主文档里（腾讯/爱奇艺/优酷都在 iframe 里），
// 而 iframe 可能是跨域的、contentDocument 取不到，所以走 framesInSubtree
// 在每个 frame 自己的上下文里执行 pause。
const PAUSE_MEDIA_JS = `(() => {
  let n = 0
  const root = (doc) => {
    try {
      for (const el of doc.querySelectorAll('video,audio')) {
        try { if (!el.paused) { el.pause(); n++ } } catch (_) {}
      }
    } catch (_) {}
  }
  root(document)
  return n
})()`

function pauseMediaIn(wc) {
  if (!wc || wc.isDestroyed()) return
  let frames = []
  try { frames = wc.mainFrame.framesInSubtree } catch (_) {}
  if (!frames || !frames.length) frames = [wc.mainFrame]
  for (const f of frames) {
    try {
      f.executeJavaScript(PAUSE_MEDIA_JS).catch(() => {})
    } catch (_) {
      /* 帧已经销毁 / 正在导航，忽略 */
    }
  }
  // 双保险：某些站点自己接管了 pause，或者播放器藏在取不到的插件里，
  // 至少保证后台不出声（切回来时再解除）。
  try { wc.setAudioMuted(true) } catch (_) {}
}

function unmute(wc) {
  if (!wc || wc.isDestroyed()) return
  bgMutedWcs.delete(wc.id)
  try { wc.setAudioMuted(false) } catch (_) {}
}

/* -------------------------------------------- 最小化到后台：直接停止播放 */

// 用户诉求：抖音这类页面在主窗口里自动播放，最小化到后台后要直接停下来，
// 不能留在后台继续播/继续出声。恢复窗口不自动续播，由用户自己点播放。
function mainViewWcs() {
  const arr = []
  for (const v of views.values()) {
    if (v && v.webContents && !v.webContents.isDestroyed()) arr.push(v.webContents)
  }
  return arr
}

/**
 * 把给定页面的音视频停下来：
 *  1) 先立刻静音兜底（页面若自己把视频又拉起来，至少不出声）；
 *  2) 再逐个 frame 暂停 video/audio（播放器可能在跨域 iframe 里，主文档取不到）；
 *  3) 约 500ms 后再补一次 pause，防站点在 visibilitychange 里自动续播。
 */
function pauseForBackground(wcs) {
  for (const wc of wcs) {
    if (!wc || wc.isDestroyed()) continue
    try {
      if (!wc.isAudioMuted()) {
        wc.setAudioMuted(true)
        bgMutedWcs.add(wc.id)
        logger.debug('ui', '后台停播：已静音', { wcId: wc.id })
      }
    } catch (_) {}
    const pass = () => {
      if (wc.isDestroyed()) return
      let frames = []
      try { frames = wc.mainFrame.framesInSubtree } catch (_) {}
      if (!frames || !frames.length) {
        try { frames = [wc.mainFrame] } catch (_) { frames = [] }
      }
      for (const f of frames) {
        try {
          f.executeJavaScript(PAUSE_ALL_JS).catch(() => {})
        } catch (_) {}
      }
    }
    pass()
    const t = setTimeout(pass, 500)
    if (t.unref) t.unref()
  }
}

/** 恢复前台时解除我们自己加的静音（视频保持暂停，不自动续播） */
function releaseBackgroundMute(wcs) {
  for (const wc of wcs) {
    if (!wc || wc.isDestroyed()) continue
    if (bgMutedWcs.delete(wc.id)) {
      try { wc.setAudioMuted(false) } catch (_) {}
      logger.debug('ui', '后台停播：已解除静音', { wcId: wc.id })
    }
  }
}

/* ---------------------------------------------------------------- 视图 */

/* ------------------------------------------------------------ 视频独立窗口 */

/**
 * 各平台「视频播放页」URL 规则：点到这些地址时不再占用主窗口视图，
 * 而是像各家桌面客户端那样弹出一个应用内独立窗口；关掉窗口即结束该视频。
 */
const VIDEO_URL_RULES = {
  tencent: /^https?:\/\/(?:v|m)\.qq\.com\/x\/(?:cover|page|advplay|movie)\//i,
  // 爱奇艺首页/频道卡片多数外链是 /tvg/to_page_url?...（302 到 /v_xxx.html），两种都算视频页
  iqiyi: /^https?:\/\/(?:www\.)?iqiyi\.com\/(?:v_|tvg\/to_page_url)/i,
  // 优酷改版后视频卡片用 https://v.youku.com/video?vid=... / ?s=...；旧版 v_show/id_... 一并保留
  youku: /^https?:\/\/v\.youku\.com\/(?:video(?:\/|\?|$)|v_show\/id_)/i,
  bili: /^https?:\/\/(?:www\.|m\.)?bilibili\.com\/(?:video\/(?:BV|av)|bangumi\/play\/)/i,
  // 抖音是短视频平台：点开视频就在当前界面里播（站内弹层/内页），不弹独立窗口
}

function isVideoUrl(id, url) {
  if (!appSettings.get('videoPopup')) return false
  const re = VIDEO_URL_RULES[id]
  if (!re) return false
  try {
    return re.test(new URL(url).toString())
  } catch (_) {
    return false
  }
}

const videoWindows = new Set()

/** 应用内独立视频窗口：共享该平台 partition / UA，关窗即销毁该视频 */
function openVideoWindow(id, url) {
  const p = PLATFORMS[id]
  if (!p) return null
  const w = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 760,
    minHeight: 520,
    autoHideMenuBar: true,
    backgroundColor: '#17181A',
    title: p.name + ' · 聚看',
    webPreferences: {
      partition: p.partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: COLLECT_PRELOAD,
    },
  })
  const wc = w.webContents
  registerCollect(wc, id)
  watchMedia(wc)
  wc.on('dom-ready', () => injectPrecache(wc, id))
  hookResumeCheck(wc, id)
  // 独立视频窗口也要能加待看 / 刷新 / 开发者工具
  wc.on('context-menu', () => {
    const tpl = []
    const info = watchInfo(id, wc)
    if (info) {
      const inList = mediaCenter.isInWatch(id, wc.getURL())
      tpl.push({ label: inList ? '从待看清单移除' : '加入待看清单', click: () => toggleWatchFrom(id, wc) })
      tpl.push({ type: 'separator' })
    }
    tpl.push({ label: '刷新', click: () => { try { wc.reload() } catch (_) {} } })
    tpl.push({ label: '开发者工具', click: () => { try { wc.openDevTools({ mode: 'detach' }) } catch (_) {} } })
    Menu.buildFromTemplate(tpl).popup({ window: w })
  })
  try {
    wc.setUserAgent(UA)
    wc.setWindowOpenHandler(makeWindowOpenHandler(wc, id))
    wc.on('did-create-window', (child) => {
      try {
        child.webContents.setUserAgent(UA)
        child.webContents.setWindowOpenHandler(makeWindowOpenHandler(child.webContents, id))
        registerCollect(child.webContents, id)
        watchMedia(child.webContents)
        child.webContents.on('dom-ready', () => injectPrecache(child.webContents, id))
      } catch (_) {
        /* 子窗口已销毁时忽略 */
      }
    })
  } catch (_) {
    /* 窗口已销毁时忽略 */
  }
  w.on('page-title-updated', (_e, title) => {
    if (title) {
      try {
        w.setTitle(title)
      } catch (_) {
        /* 窗口已销毁时忽略 */
      }
    }
  })
  // 独立视频窗最小化到后台同样停播；恢复后不自动续播，解除我们加的静音
  w.on('minimize', () => {
    pauseForBackground([wc])
    logger.info('ui', '视频窗口最小化，停止播放', { platform: id })
  })
  w.on('restore', () => releaseBackgroundMute([wc]))
  w.on('show', () => releaseBackgroundMute([wc]))
  videoWindows.add(w)
  w.on('closed', () => {
    videoWindows.delete(w)
    logger.debug('nav', '独立视频窗口已关闭', { platform: id })
  })
  logger.info('nav', '打开独立视频窗口', { platform: id, url: safeUrl(url) })
  w.loadURL(url)
  return w
}

/**
 * 取可注册域名（最后两段），用来判断某个链接是否仍属于该平台自己。
 * 例：vip.video.qq.com / film.qq.com / v.qq.com → qq.com
 *     passport.iqiyi.com / www.iqiyi.com → iqiyi.com
 */
function siteKey(hostname) {
  const parts = String(hostname || '').toLowerCase().split('.').filter(Boolean)
  if (parts.length <= 2) return parts.join('.')
  const last2 = parts.slice(-2).join('.')
  if (/^(com|net|org|gov|edu)\.(cn|hk|tw|mo)$/.test(last2)) return parts.slice(-3).join('.')
  return last2
}

/**
 * 所有平台视图/子窗口共用的 window.open 分流：
 *  - 同站链接：就在当前视图里打开（原行为）；
 *  - 同平台其它域名（腾讯 VIP 页 vip.video.qq.com、film.qq.com 等）：
 *      在应用自己的新窗口里打开，不再丢给系统浏览器；
 *  - 真外部链接：交系统浏览器。
 */
function makeWindowOpenHandler(wc, id) {
  const p = PLATFORMS[id]
  return ({ url }) => {
    try {
      if (clientJump.isClientSchemeUrl(url)) {
        handleClientJump(id, url)
        return { action: 'deny' }
      }
      const u = new URL(url)
      if (u.hostname === 'jukan.invalid' && u.pathname === '/client-jump') {
        handleClientJump(id, u.searchParams.get('u') || '')
        return { action: 'deny' }
      }
      if (!/^https?:$/.test(u.protocol)) return { action: 'deny' }
      const home = new URL(p.home)
      const baseHost = home.hostname.replace(/^www\./, '')
      if (u.hostname === home.hostname || u.hostname.endsWith('.' + baseHost)) {
        // 站内视频页 → 应用内独立视频窗口；其余站内页保持当前视图内打开
        if (isVideoUrl(id, u.toString())) openVideoWindow(id, u.toString())
        else {
          logger.debug('nav', '站内链接在当前视图打开', { platform: id, url: safeUrl(url) })
          wc.loadURL(url)
        }
        return { action: 'deny' }
      }
      if (siteKey(u.hostname) === siteKey(home.hostname)) {
        logger.debug('nav', '同平台其它域名 → 应用内新窗口', { platform: id, url: safeUrl(url) })
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 1180,
            height: 780,
            minWidth: 760,
            minHeight: 520,
            autoHideMenuBar: true,
            backgroundColor: '#17181A',
            webPreferences: {
              partition: p.partition,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              preload: COLLECT_PRELOAD,
            },
          },
        }
      }
      logger.debug('nav', '外部链接交给系统浏览器', { platform: id, url: safeUrl(url) })
      shell.openExternal(url)
    } catch (_) {
      /* 非法 URL 忽略 */
    }
    return { action: 'deny' }
  }
}

function getView(id) {
  if (views.has(id)) return views.get(id)
  const p = PLATFORMS[id]
  if (!p) return null
  logger.info('nav', '创建平台视图', { platform: id })

  const view = new WebContentsView({
    webPreferences: {
      partition: p.partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'user-gesture-required',
      preload: COLLECT_PRELOAD,
    },
  })
  const wc = view.webContents
  wc.setUserAgent(UA)
  registerCollect(wc, id)
  watchMedia(wc)
  hookResumeCheck(wc, id)
  attachDownloads(id)
  // 素材预缓存：挂该平台 session 的图片旁路采集 + 本地协议；dom-ready 注入上次素材映射。
  try {
    assetCache.attach(session.fromPartition(p.partition), id)
  } catch (e) {
    console.warn('[precache] attach 失败（忽略）:', e && e.message)
  }
  wc.on('dom-ready', () => injectPrecache(wc, id))
  wc.on('dom-ready', () => logger.debug('nav', '页面就绪', { platform: id, url: safeUrl(wc.getURL()) }))
  wc.on('did-finish-load', () => {
    logger.debug('nav', '页面加载完成', { platform: id, url: safeUrl(wc.getURL()) })
    if (id === current && !firstViewLoaded && uiReady) {
      firstViewLoaded = true
      logger.info('nav', '首屏页面加载完成', { platform: id, url: safeUrl(wc.getURL()), sinceStartMs: Date.now() - BOOT_TS })
      // 首屏稳定后再开媒体状态轮询，不跟冷启动抢主线程
      startMediaPoller()
    }
  })

  // 点开视频 → 弹出应用内独立窗口（主窗口留在列表页，关掉窗口即关掉该视频）
  wc.on('will-navigate', (e, url) => {
    if (clientJump.isClientSchemeUrl(url)) {
      e.preventDefault()
      handleClientJump(id, url)
      return
    }
    if (!isVideoUrl(id, url)) return
    e.preventDefault()
    openVideoWindow(id, url)
  })

  // 爱奇艺专属增强：只给 iqiyi 自己的 session 装请求修正与 cookie 保活。
  // 其他四个平台的 session 既不注册拦截也不动 cookie，行为完全不变。
  if (id === 'iqiyi') {
    const iqiyiSes = session.fromPartition(p.partition) // p = PLATFORMS[id]，此处 id 恒为 'iqiyi'
    const promoteCookie = iqiyiPatch.installCookieKeepAlive(iqiyiSes)
    iqiyiPatch.installRequestPatch(iqiyiSes)
    logger.debug('enhance', '爱奇艺补丁已安装', { promoteCookie: !!promoteCookie })
    if (promoteCookie) {
      // 页面稳定后再把会话 cookie 提成持久项，减少重登
      wc.on('dom-ready', () => setTimeout(() => promoteCookie(), 800))
    }
  }

  // 右键菜单：实测「页面自己 preventDefault('contextmenu') 之后，这个事件就不发了」
  // （对照测试：正常页 1 次、拦截页 0 次），所以下面还留了一条 Ctrl+Shift+S 的兜底。
  wc.on('context-menu', async (_e, params) => {
    // 抖音这类卡片：命中的是覆盖层，params.srcURL 是空的 —— 按坐标回页面里现找一次
    let imgUrl = params.mediaType === 'image' ? params.srcURL || '' : ''
    if (!imgUrl) imgUrl = await hitImageAt(wc, params.x, params.y)
    const tpl = []
    // 本地待看清单：只在视频页出现
    const wInfo = watchInfo(id, wc)
    if (wInfo) {
      const inList = mediaCenter.isInWatch(id, wc.getURL())
      tpl.push({ label: inList ? '从待看清单移除' : '加入待看清单', click: () => toggleWatchFrom(id, wc) })
      tpl.push({ type: 'separator' })
    }
    // 爱奇艺专属：保存当前播放画面（借鉴官方客户端 save-snapshot-image）
    if (id === 'iqiyi') {
      tpl.push({ label: '保存当前播放画面…', click: () => saveVideoSnapshot(id, wc) })
      tpl.push({ type: 'separator' })
    }
    if (imgUrl) {
      tpl.push({ label: '图片另存为…', click: () => saveMediaAs(id, imgUrl) })
      // 只有抖音的图文帖才提供「存整组」——其他站点一次存几十张没意义
      if (id === 'douyin') {
        tpl.push({
          label: '保存这组图片（无水印原图）…',
          click: async () => {
            const urls = await albumImagesAt(wc, params.x, params.y)
            if (urls.length > 1) saveAlbum(id, urls)
            else saveMediaAs(id, imgUrl) // 只有一张就按单张存
          },
        })
      }
      tpl.push({ label: '复制图片地址', click: () => clipboard.writeText(imgUrl) })
      tpl.push({ type: 'separator' })
    }
    if (params.linkURL) {
      tpl.push({ label: '复制链接地址', click: () => clipboard.writeText(params.linkURL) })
      tpl.push({ label: '在浏览器中打开', click: () => shell.openExternal(params.linkURL) })
      tpl.push({ type: 'separator' })
    }
    if (params.isEditable) {
      tpl.push(
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
        { type: 'separator' },
      )
    } else if (params.selectionText) {
      tpl.push({ label: '复制', role: 'copy' }, { type: 'separator' })
    }
    tpl.push({ label: '刷新', click: () => wc.reload() })
    tpl.push({ label: '开发者工具', click: () => wc.openDevTools({ mode: 'detach' }) })
    Menu.buildFromTemplate(tpl).popup({ window: win })
  })

  // 兜底：万一某个站点把右键彻底吃掉，鼠标指向图片时按 Ctrl+Shift+S 也能存。
  // 这里只记「鼠标最后停在哪」，取图仍然交给 __jukanHit 现算，逻辑和右键完全一致。
  wc.on('dom-ready', () => {
    const vRule = appSettings.get('videoPopup') ? VIDEO_URL_RULES[id] : null
    const vRuleExpr = vRule ? `new RegExp(${JSON.stringify(vRule.source)}, ${JSON.stringify(vRule.flags)})` : 'null'
    wc.executeJavaScript(`(() => {
      if (window.__jukanHook) return
      window.__jukanHook = true
      ${HIT_FN_SRC}
      const note = (e) => {
        if (e && typeof e.clientX === 'number') window.__jukanPos = [e.clientX, e.clientY]
      }
      document.addEventListener('mousemove', note, true)
      document.addEventListener('contextmenu', note, true)
      // 点视频链接：不让当前列表页跳走，转成 window.open，由主进程开应用内独立视频窗口。
      // 注意两个实测差异：
      //  - 抖音的卡片不是 <a>，而是带 href/target 属性的 <div>（closest('a[href]') 抓不到）；
      //  - B站/爱奇艺/优酷的卡片带 target="_blank"，不能跳过它们（否则会走默认新窗口或站内跳转）。
      // 统一用 closest('a[href], [href]') 取最近带 href 的节点，并阻止页面自己的点击跳转。
      const VR = ${vRuleExpr}
      if (VR) {
        document.addEventListener('click', (e) => {
          if (e.defaultPrevented || e.button !== 0) return
          const el = e.target
          const node = el && el.closest ? el.closest('a[href], [href]') : null
          if (!node) return
          const raw = node.getAttribute ? node.getAttribute('href') : ''
          if (!raw || raw.charAt(0) === '#') return
          let u
          try { u = new URL(raw, location.href) } catch (_) { return }
          if (!/^https?:$/.test(u.protocol) || !VR.test(u.href)) return
          e.preventDefault()
          e.stopPropagation()
          window.open(u.href, '_blank')
        }, true)
      }
    })()`).catch(() => {})
  })

  wc.on('before-input-event', (e, input) => {
    if (handleAppShortcut(e, input)) return
    if (input.type !== 'keyDown' || !input.key) return
    const mod = process.platform === 'darwin' ? input.meta : input.control
    if (!mod || !input.shift || input.key.toLowerCase() !== 's') return
    e.preventDefault()
    wc.executeJavaScript(`(() => {
      const p = window.__jukanPos
      return (p && window.__jukanHit) ? (window.__jukanHit(p[0], p[1]) || '') : ''
    })()`)
      .then((u) => (u ? saveMediaAs(id, u) : notify('先把鼠标移到图片上，再按 Ctrl+Shift+S')))
      .catch(() => {})
  })
  wc.setWindowOpenHandler(makeWindowOpenHandler(wc, id))
  // 同平台链接（如腾讯视频 VIP 开通页）在应用自己的新窗口里打开：
  // 子窗口沿用同一 partition 与 UA，登录态/会员态都带着；后续再 popup 也走同一套分流。
  wc.on('did-create-window', (child) => {
    const cwc = child.webContents
    try {
      cwc.setUserAgent(UA)
      cwc.setWindowOpenHandler(makeWindowOpenHandler(cwc, id))
      registerCollect(cwc, id)
      watchMedia(cwc)
      hookResumeCheck(cwc, id)
      cwc.on('dom-ready', () => injectPrecache(cwc, id))
    } catch (_) {
      /* 子窗口已销毁时忽略 */
    }
  })

  const notify = () => {
    if (id === current) pushState()
  }
  wc.on('did-navigate', notify)
  wc.on('did-navigate-in-page', notify)
  wc.on('page-title-updated', notify)
  wc.on('did-start-loading', notify)
  wc.on('did-stop-loading', notify)

  // 主框架加载失败（DNS 失败、连不上、超时）。
  // -3 = ERR_ABORTED，是正常跳转把上一跳打断，不能当失败处理。
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return
    failed.set(id, { code, desc: desc || '', url: url || '' })
    logger.error('error', '页面加载失败', { platform: id, code, desc: desc || '', url: safeUrl(url) })
    // WebContentsView 是原生层，会压住 DOM。隐藏它，UI 层的失败页才露得出来。
    view.setVisible(false)
    if (id === current) pushState()
  })
  // 一旦重新开始导航，就清掉失败态并把视图放回来
  wc.on('did-start-navigation', (_e, url, isInPlace, isMainFrame) => {
    if (!isMainFrame) return
    if (failed.delete(id)) {
      view.setVisible(id === current && !overlaysOpen())
      if (id === current) pushState()
    }
  })

  view.setVisible(false)
  win.contentView.addChildView(view)
  views.set(id, view)
  // 调试：HUB_FAILTEST=1 让首个平台故意加载不存在的域名，用来验证失败页
  const boot = process.env.HUB_FAILTEST === '1' && id === 'tencent' ? 'https://no-such-host.invalid/' : p.home
  // 优酷：等 cookie 快照恢复完再发首次请求。启动时这段恢复与首窗并行跑，不挡窗口显示。
  if (id === 'youku' && ykReadyPromise) {
    ykReadyPromise.finally(() => {
      try {
        if (!wc.isDestroyed()) wc.loadURL(boot)
      } catch (_) {}
    })
  } else {
    wc.loadURL(boot)
  }
  return view
}

function layout() {
  if (!win || win.isDestroyed()) return
  const [w, h] = win.getContentSize()
  const b = { x: 0, y: TOP_BAR, width: w, height: Math.max(0, h - TOP_BAR) }
  for (const v of views.values()) v.setBounds(b)
}

function switchPlatform(id) {
  if (!PLATFORMS[id]) return
  // 点到哪个平台，就激活那个文件夹的优化配置（读 platforms/<id>/config.json）。
  // 改配置后重新切一次即生效；读取失败会自动降级为全关，不影响切换本身。
  const activeCfg = platformCfg.activate(id)
  if (activeCfg && activeCfg._error) {
    console.warn('[platforms] 配置读取失败，已全部关闭:', id, activeCfg._error)
  }
  if (id === current && views.has(id)) {
    // 已在当前平台：按「切过去即重新加载」重进一次，等于手动刷新。
    // 用 reload 而非销毁视图：保留登录态，也不反复创建 WebContentsView。
    const v = views.get(id)
    logger.info('nav', '重新加载当前平台', { platform: id })
    if (!failed.has(id) && !overlaysOpen()) v.setVisible(true)
    reloadView(id)
    layout()
    pushState()
    return
  }
  const initialLoad = id === current && !views.has(id)
  const from = current
  const prev = views.get(current)
  if (prev) {
    pauseMediaIn(prev.webContents) // 离开的这一家：音视频都停掉
    prev.setVisible(false)
  }
  current = id
  if (appSettings.get('lastPlatform') !== id) appSettings.update({ lastPlatform: id })
  if (initialLoad) logger.info('nav', '加载初始平台', { platform: id })
  else logger.info('nav', '切换平台', { from, to: id })
  const existed = views.has(id) // 之前访问过？旧视图里留着上次的页面状态
  const v = getView(id)
  if (v) {
    unmute(v.webContents)
    // 切到即加载：旧视图重新拉一次，丢掉上次停留的页面；
    // 首次创建的视图 getView 里已 loadURL，不必再 reload 造成双加载。
    if (existed) reloadView(id)
    // 该平台处于加载失败态时保持隐藏，让失败页显示；设置界面盖在上面时也先不显示
    if (!failed.has(id) && !overlaysOpen()) v.setVisible(true)
    layout()
  }
  pushState()
}

/**
 * 统一的「切到即重新加载」。
 * 用 reload() 而不是销毁重建 WebContentsView：
 *  - 效果同样是丢弃旧 DOM / 播放器状态、从网络重新拉页面，满足「去掉旧的重新加载」；
 *  - 但保留 partition 里的登录 cookie 与 sessionStorage，不会反复触发平台风控/重登；
 *  - 也不必反复向 session 注册 will-download / webRequest 监听（避免累积）。
 * 加载失败态由 did-start-navigation 自动清掉，无需在这里处理。
 */
function reloadView(id) {
  const v = views.get(id)
  if (!v || v.webContents.isDestroyed()) return
  try {
    v.webContents.reload()
  } catch (_) {
    /* 正在导航中 reload 可能抛错，忽略 */
  }
}

function pushState() {
  if (!win || win.isDestroyed() || !uiReady) return
  const v = views.get(current)
  const wc = v ? v.webContents : null
  win.webContents.send('app:state', {
    current,
    title: wc ? wc.getTitle() : '',
    url: wc ? wc.getURL() : '',
    loading: wc ? wc.isLoading() : false,
    canGoBack: wc ? wc.navigationHistory.canGoBack() : false,
    canGoForward: wc ? wc.navigationHistory.canGoForward() : false,
    maximized: win.isMaximized(),
    fail: failed.get(current) || null,
  })
}

/* =========================================== 本地中心：待看 / 记录 / 续播 / 下载 / 迷你条 */

function cliValue(argv, name) {
  const p = name + '='
  const hit = (argv || []).find((a) => typeof a === 'string' && a.startsWith(p))
  return hit ? hit.slice(p.length) : ''
}

function cliHas(argv, name) {
  return (argv || []).includes(name)
}

function cleanTitleText(t) {
  return String(t || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
}

// 各平台「这是一个具体视频页」的判定（比 videoPopup 的规则宽：不改设置也允许加待看）
const WATCH_PAGE_RULES = {
  tencent: /^https?:\/\/(?:v|m)\.qq\.com\/x\/(?:cover|page|advplay|movie)\//i,
  iqiyi: /^https?:\/\/(?:www\.)?iqiyi\.com\/(?:v_|tvg\/to_page_url)/i,
  youku: /^https?:\/\/v\.youku\.com\/(?:video(?:\/|\?|$)|v_show\/id_)/i,
  bili: /^https?:\/\/(?:www\.|m\.)?bilibili\.com\/(?:video\/(?:BV|av)|bangumi\/play\/)/i,
  douyin: /^https?:\/\/(?:www\.)?douyin\.com\/(?:video|note)\/\d+/i,
}

function looksLikeVideo(id, url) {
  if (!url) return false
  const re = WATCH_PAGE_RULES[id]
  if (re && re.test(url)) return true
  try {
    const u = new URL(url)
    if (id === 'douyin') return u.searchParams.has('modal_id')
    if (id === 'tencent') return u.searchParams.has('vid') || u.searchParams.has('cid')
    if (id === 'youku') return u.searchParams.has('vid')
    if (id === 'iqiyi') return /\/v_[0-9a-z]+\.html/i.test(u.pathname)
  } catch (_) {}
  return false
}

function watchInfo(id, wc) {
  if (!wc || wc.isDestroyed() || !PLATFORMS[id]) return null
  try {
    const url = wc.getURL()
    if (!looksLikeVideo(id, url)) return null
    const title = cleanTitleText(wc.getTitle()) || `${PLATFORMS[id].name} 视频`
    return { platform: id, url, title }
  } catch (_) {
    return null
  }
}

function addWatchFrom(id, wc) {
  const info = watchInfo(id, wc)
  if (!info) {
    notify('当前页面不是视频页，点开具体视频后再加入待看')
    return { ok: false, error: '当前页面不是视频页' }
  }
  const r = mediaCenter.watchAdd(info)
  if (r.ok) {
    if (r.added) notify(`已加入待看清单：${info.title.slice(0, 22)}`)
    else notify('这部已经在待看清单里了')
    logger.info('ui', '加入待看清单', { platform: id, title: info.title.slice(0, 40) })
  }
  return r
}

function toggleWatchFrom(id, wc) {
  const info = watchInfo(id, wc)
  if (!info) {
    notify('当前页面不是视频页')
    return { ok: false }
  }
  const r = mediaCenter.watchToggle(info)
  if (r.ok) {
    notify(r.added ? `已加入待看清单：${info.title.slice(0, 22)}` : '已从待看清单移除')
    logger.info('ui', r.added ? '加入待看清单' : '移出待看清单', { platform: id, title: info.title.slice(0, 40) })
  }
  return r
}

/* ------------------------------------------- 播放状态轮询（记录 / 迷你条 / 媒体键共用） */

const MEDIA_STATE_JS = `(() => {
  try {
    const vs = [...document.querySelectorAll('video')]
    if (!vs.length) return null
    let best = null
    for (const v of vs) {
      const d = Number(v.duration) || 0
      const t = Number(v.currentTime) || 0
      const cand = { t, d, paused: !!v.paused, muted: !!v.muted }
      if (!best) { best = cand; continue }
      if (best.paused && !cand.paused) best = cand
      else if (best.paused === cand.paused && cand.d > best.d) best = cand
    }
    return best
  } catch (_) { return null }
})()`

async function readMediaState(wc) {
  let frames = []
  try { frames = wc.mainFrame.framesInSubtree } catch (_) {}
  if (!frames || !frames.length) frames = [wc.mainFrame]
  // 个别页面 iframe 特别多：只查前 16 个（主页面优先），避免一次轮询跨几十个 frame 执行脚本
  if (frames.length > 16) frames = frames.slice(0, 16)
  let best = null
  for (const f of frames) {
    let st = null
    try { st = await f.executeJavaScript(MEDIA_STATE_JS, false) } catch (_) {}
    if (!st || typeof st !== 'object') continue
    if (!best) { best = st; continue }
    const bp = !!best.paused
    const sp = !!st.paused
    if (bp && !sp) best = st
    else if (bp === sp && (Number(st.d) || 0) > (Number(best.d) || 0)) best = st
  }
  return best
}

/** 这个页面对用户可见吗？切走/被覆盖/隐藏的页面不轮询，省掉后台 executeJavaScript 与主进程唤醒 */
function isPollableWc(wcId) {
  const v = views.get(current)
  if (v && !v.webContents.isDestroyed() && v.webContents.id === wcId) {
    if (overlaysOpen()) return false
    // 主窗收进托盘/最小化后：正在后台播放的继续轮询（要记进度、迷你条要显示），
    // 已经停着的就不再每 5 秒空转，省掉主进程唤醒与页面脚本执行。
    const shown = !!(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized())
    return shown || playingWcs.has(wcId)
  }
  for (const w of videoWindows) {
    if (!w || w.isDestroyed() || !w.isVisible() || w.isMinimized()) continue
    if (w.webContents && w.webContents.id === wcId) return true
  }
  return false
}

async function pollMediaOnce() {
  if (mediaPolling) return
  if (bossHidden) return
  mediaPolling = true
  try {
    for (const [wcId, wc] of [...trackedWcs]) {
      if (!wc || wc.isDestroyed()) {
        trackedWcs.delete(wcId)
        trackedStates.delete(wcId)
        continue
      }
      if (!isPollableWc(wcId)) continue
      let url = ''
      try { url = wc.getURL() } catch (_) {}
      if (!/^https?:/i.test(url)) continue
      const platform = contentPlatform.get(wcId)
      if (!platform || !PLATFORMS[platform]) continue
      const st = await readMediaState(wc)
      if (!st) continue
      const t = Number(st.t) || 0
      const d = Number(st.d) || 0
      if (!(d > 1) && !(t > 0)) continue
      let title = ''
      try { title = wc.getTitle() || '' } catch (_) {}
      title = cleanTitleText(title)
      const key = mediaCenter.canonicalKey(platform, url)
      trackedStates.set(wcId, {
        wcId,
        platform,
        url,
        key,
        title,
        t,
        d,
        paused: !!st.paused,
        muted: !!st.muted,
        at: Date.now(),
      })
      // 只有具体视频页才记观看记录（首页/频道页的预览片不记，免得污染记录和续播提示）
      if (key && looksLikeVideo(platform, url) && d > 5 && t >= 3 && t < d - 1) {
        mediaCenter.touchHistory({ platform, key, url, title, t, d })
      }
    }
  } catch (_) {
  } finally {
    mediaPolling = false
  }
}

function startMediaPoller() {
  if (mediaPollTimer) return
  // 低资源模式轮询更稀；首轮也要等一个周期后再跑，冷启动头几秒不插一脚
  const intervalMs = BOOT_PERF.low ? 8000 : 5000
  mediaPollTimer = setInterval(() => { pollMediaOnce().catch(() => {}) }, intervalMs)
}

function freshMediaEntries() {
  const now = Date.now()
  const out = []
  for (const e of trackedStates.values()) {
    if (!e || now - e.at > 20000) continue
    const wc = trackedWcs.get(e.wcId)
    if (!wc || wc.isDestroyed()) continue
    out.push(e)
  }
  return out
}

function wcOnScreen(wcId) {
  const v = views.get(current)
  if (v && !v.webContents.isDestroyed() && v.webContents.id === wcId) return true
  for (const w of videoWindows) {
    if (w.isDestroyed() || !w.isVisible()) continue
    if (w.webContents && w.webContents.id === wcId) return true
  }
  return false
}

function activeMedia() {
  const list = freshMediaEntries()
  if (!list.length) return null
  const rank = (e) => (e.paused ? 0 : 4) + (wcOnScreen(e.wcId) ? 2 : 0)
  list.sort((a, b) => rank(b) - rank(a) || b.at - a.at)
  const top = list[0]
  // 只有后台隐藏视图里停着的旧视频时，不算「当前播放」
  if (top.paused && !wcOnScreen(top.wcId)) return null
  return top
}

/* ------------------------------------------------------------ 本地中心面板 */

let libraryOverlayOpen = false

function openLibraryPanel() {
  showWindow()
  if (!win || win.isDestroyed()) return
  if (uiReady) {
    try { win.webContents.send('ui:open-library') } catch (_) {}
  } else pendingOpenLibrary = true
}

function libraryPayload() {
  const base = mediaCenter.getAll()
  const v = views.get(current)
  let url = ''
  let title = ''
  try {
    if (v && !v.webContents.isDestroyed()) {
      url = v.webContents.getURL()
      title = v.webContents.getTitle()
    }
  } catch (_) {}
  return {
    ...base,
    current: {
      id: current,
      url,
      title,
      canAdd: looksLikeVideo(current, url),
      inWatch: mediaCenter.isInWatch(current, url),
    },
  }
}

/** 从待看 / 记录里点开的条目：视频页进独立窗口（按设置），其余在当前视图里打开 */
function openLibraryItem(item) {
  const id = item && item.platform
  const url = item && item.url
  if (!id || !PLATFORMS[id] || !/^https?:\/\//i.test(String(url || ''))) {
    return { ok: false, error: '条目地址无效' }
  }
  if (item.resume) {
    const key = mediaCenter.canonicalKey(id, url)
    if (key) autoResumeOnce.add(key)
  }
  logger.info('ui', '从本地中心打开', { platform: id, url: safeUrl(url), resume: !!item.resume })
  if (
    appSettings.get('videoPopup') &&
    looksLikeVideo(id, url) &&
    VIDEO_URL_RULES[id] &&
    VIDEO_URL_RULES[id].test(url)
  ) {
    openVideoWindow(id, url)
    return { ok: true, via: 'window' }
  }
  if (id !== current) switchPlatform(id)
  const v = views.get(id)
  if (!v || v.webContents.isDestroyed()) return { ok: false, error: '页面不可用' }
  failed.delete(id)
  if (!overlaysOpen()) v.setVisible(true)
  try { v.webContents.loadURL(url) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
  layout()
  pushState()
  return { ok: true, via: 'view' }
}

/* ------------------------------------------- 续播：本地记录 → 提示 → 跳进度 */

const autoResumeOnce = new Set()
const toastWindows = new Map() // toastId -> { w, wcId, t, timer }
let resumeToastSeq = 0

function closeToast(toastId) {
  const entry = toastWindows.get(toastId)
  if (!entry) return
  toastWindows.delete(toastId)
  if (entry.timer) clearTimeout(entry.timer)
  try {
    if (entry.w && !entry.w.isDestroyed()) entry.w.destroy()
  } catch (_) {}
}

async function waitForVideo(wc, tries = 3, gap = 1400) {
  for (let i = 0; i < tries; i++) {
    if (!wc || wc.isDestroyed()) return false
    let frames = []
    try { frames = wc.mainFrame.framesInSubtree } catch (_) {}
    if (!frames || !frames.length) frames = [wc.mainFrame]
    for (const f of frames) {
      try {
        const ok = await f.executeJavaScript(
          `(() => { try { return [...document.querySelectorAll('video')].some((v) => isFinite(v.duration) && v.duration > 1) } catch (_) { return false } })()`,
          false,
        )
        if (ok) return true
      } catch (_) {}
    }
    await new Promise((r) => setTimeout(r, gap))
  }
  return false
}

async function seekWcTo(wc, seconds) {
  const target = Math.max(0, Number(seconds) || 0)
  for (let i = 0; i < 18; i++) {
    if (!wc || wc.isDestroyed()) return false
    let frames = []
    try { frames = wc.mainFrame.framesInSubtree } catch (_) {}
    if (!frames || !frames.length) frames = [wc.mainFrame]
    for (const f of frames) {
      try {
        const ok = await f.executeJavaScript(
          `(() => {
            try {
              const vs = [...document.querySelectorAll('video')]
              const v = vs.find((x) => isFinite(x.duration) && x.duration > 1) || vs[0]
              if (!v) return false
              const d = isFinite(v.duration) ? v.duration : 0
              const go = d > 0 ? Math.min(${target}, Math.max(0, d - 2)) : ${target}
              if (go > 0) v.currentTime = go
              const p = v.play()
              if (p && p.catch) p.catch(() => {})
              return true
            } catch (_) { return false }
          })()`,
          true,
        )
        if (ok) return true
      } catch (_) {}
    }
    await new Promise((r) => setTimeout(r, 450))
  }
  return false
}

function showResumeToast(wc, id, rec) {
  if (!win || win.isDestroyed()) return
  const toastId = ++resumeToastSeq
  const owner = (() => {
    try { return BrowserWindow.fromWebContents(wc) || win } catch (_) { return win }
  })()
  const w = new BrowserWindow({
    width: 392,
    height: 92,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#1b1c1f',
    title: '聚看 · 继续观看',
    webPreferences: {
      preload: path.join(__dirname, 'src', 'preload-resume.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  try { w.setAlwaysOnTop(true, 'floating') } catch (_) {}
  const wcId = wc.id
  const entry = { w, wcId, t: rec.t, timer: null }
  toastWindows.set(toastId, entry)
  w.loadFile(path.join(__dirname, 'ui', 'resume.html'), {
    query: {
      t: String(Math.floor(rec.t)),
      title: cleanTitleText(rec.title || '').slice(0, 70),
    },
  })
  w.once('ready-to-show', () => {
    if (w.isDestroyed()) return
    try {
      if (owner && !owner.isDestroyed()) {
        const b = owner.getBounds()
        w.setPosition(Math.round(b.x + (b.width - 392) / 2), Math.round(b.y + b.height - 92 - 26))
      }
    } catch (_) {}
    try { w.showInactive() } catch (_) {}
  })
  entry.timer = setTimeout(() => closeToast(toastId), 16000)
  try {
    wc.once('destroyed', () => closeToast(toastId))
  } catch (_) {}
  logger.info('ui', '提示续播', { platform: id, t: Math.floor(rec.t), title: (rec.title || '').slice(0, 40) })
}

async function scheduleResumeCheck(wc, id) {
  let url = ''
  try { url = wc.getURL() } catch (_) {}
  // 不是具体视频页就不查观看记录（首页/频道页每加载一次都白算一遍）
  if (!looksLikeVideo(id, url)) return
  const key = mediaCenter.canonicalKey(id, url)
  if (!key) return
  const rec = mediaCenter.getHistory(key)
  if (autoResumeOnce.has(key)) {
    autoResumeOnce.delete(key)
    if (rec && rec.t >= 6) {
      setTimeout(() => { seekWcTo(wc, rec.t).catch(() => {}) }, 2200)
    }
    return
  }
  if (!appSettings.get('autoResume')) return
  if (!rec || rec.t < 15) return
  if (rec.d > 0 && rec.d - rec.t < 8) return
  setTimeout(async () => {
    if (!wc || wc.isDestroyed()) return
    let now = ''
    try { now = wc.getURL() } catch (_) {}
    if (mediaCenter.canonicalKey(id, now) !== key) return
    const ok = await waitForVideo(wc, 3, 1400)
    if (!ok || wc.isDestroyed()) return
    if (mediaCenter.canonicalKey(id, wc.getURL()) !== key) return
    showResumeToast(wc, id, rec)
  }, 1800)
}

function hookResumeCheck(wc, id) {
  if (!wc || wc.isDestroyed()) return
  wc.on('did-finish-load', () => {
    scheduleResumeCheck(wc, id).catch(() => {})
  })
}

/* ------------------------------------------------------------ 迷你播放条 */

function isMiniBarSender(e) {
  return !!(miniBar && !miniBar.isDestroyed() && e && e.sender && e.sender.id === miniBar.webContents.id)
}

function toggleMinibar(force) {
  if (bossHidden && force) return null
  if (miniBar && !miniBar.isDestroyed()) {
    if (force === false) {
      try { miniBar.hide() } catch (_) {}
    } else if (miniBar.isVisible() && force !== true) {
      try { miniBar.hide() } catch (_) {}
    } else {
      try { miniBar.showInactive() } catch (_) {}
    }
    return miniBar
  }
  let wa = { x: 0, y: 0, width: 1280, height: 720 }
  try { wa = screen.getPrimaryDisplay().workArea } catch (_) {}
  const w = new BrowserWindow({
    width: MINIBAR_W,
    height: MINIBAR_H,
    x: Math.round(wa.x + wa.width - MINIBAR_W - 16),
    y: Math.round(wa.y + wa.height - MINIBAR_H - 16),
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#1b1c1f',
    title: '聚看 · 迷你播放条',
    webPreferences: {
      preload: path.join(__dirname, 'src', 'preload-minibar.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  miniBar = w
  try { w.setAlwaysOnTop(true, 'floating') } catch (_) {}
  w.loadFile(path.join(__dirname, 'ui', 'minibar.html'))
  w.once('ready-to-show', () => {
    if (miniBar === w && !w.isDestroyed()) {
      try { w.showInactive() } catch (_) {}
    }
  })
  w.on('closed', () => {
    if (miniBar === w) miniBar = null
  })
  logger.info('ui', '打开迷你播放条')
  return w
}

function miniBarState() {
  const e = activeMedia()
  const hasMedia = !!e
  let muted = false
  let wc = null
  if (e) {
    wc = trackedWcs.get(e.wcId) || null
    if (wc && !wc.isDestroyed()) {
      try { muted = wc.isAudioMuted() } catch (_) {}
    }
  }
  const p = e ? PLATFORMS[e.platform] : null
  return {
    hasMedia,
    platform: e ? e.platform : '',
    platformName: p ? p.name : '',
    title: e ? e.title || '' : '',
    t: e ? e.t : 0,
    d: e ? e.d : 0,
    paused: e ? !!e.paused : true,
    muted,
  }
}

/* ------------------------------------------------------------ 播放控制 */

const PAUSE_ALL_JS = `(() => {
  let n = 0
  try {
    for (const v of document.querySelectorAll('video,audio')) {
      try { if (!v.paused) { v.pause(); n++ } } catch (_) {}
    }
  } catch (_) {}
  return n
})()`

const PLAY_ANY_JS = `(() => {
  try {
    const vs = [...document.querySelectorAll('video')]
    const v = vs.filter((x) => x.currentTime > 0 || (isFinite(x.duration) && x.duration > 1)).sort((a, b) => (b.duration || 0) - (a.duration || 0))[0]
    if (!v) return 'none'
    const p = v.play()
    if (p && p.catch) p.catch(() => {})
    return 'played'
  } catch (_) { return 'error' }
})()`

async function pauseAllMedia() {
  for (const [, wc] of trackedWcs) {
    if (!wc || wc.isDestroyed()) continue
    let frames = []
    try { frames = wc.mainFrame.framesInSubtree } catch (_) {}
    if (!frames || !frames.length) frames = [wc.mainFrame]
    for (const f of frames) {
      try { await f.executeJavaScript(PAUSE_ALL_JS, true) } catch (_) {}
    }
  }
}

async function playMediaIn(wc) {
  if (!wc || wc.isDestroyed()) return false
  let frames = []
  try { frames = wc.mainFrame.framesInSubtree } catch (_) {}
  if (!frames || !frames.length) frames = [wc.mainFrame]
  for (const f of frames) {
    try {
      const r = await f.executeJavaScript(PLAY_ANY_JS, true)
      if (r === 'played') return true
    } catch (_) {}
  }
  return false
}

async function togglePlayback() {
  const active = activeMedia()
  if (active && !active.paused) {
    await pauseAllMedia()
    return 'paused'
  }
  let wc = active ? trackedWcs.get(active.wcId) : null
  if (!wc || wc.isDestroyed()) {
    const v = views.get(current)
    wc = v ? v.webContents : null
  }
  if (!wc || wc.isDestroyed()) return 'none'
  const played = await playMediaIn(wc)
  return played ? 'played' : 'none'
}

function toggleMuteActive() {
  const active = activeMedia()
  let wc = active ? trackedWcs.get(active.wcId) : null
  if (!wc || wc.isDestroyed()) {
    const v = views.get(current)
    wc = v ? v.webContents : null
  }
  if (!wc || wc.isDestroyed()) return false
  try {
    const next = !wc.isAudioMuted()
    wc.setAudioMuted(next)
    return next
  } catch (_) {
    return false
  }
}

/* ------------------------------------------------------------ 老板键（隐身） */

function appWindows() {
  const arr = []
  if (win && !win.isDestroyed()) arr.push(win)
  for (const w of videoWindows) if (!w.isDestroyed()) arr.push(w)
  if (miniBar && !miniBar.isDestroyed()) arr.push(miniBar)
  return arr
}

async function restoreFromBoss() {
  if (!bossHidden) return
  bossHidden = false
  const prev = bossPrev
  bossPrev = { visible: [], playing: [], muted: [] }
  for (const id of prev.muted) {
    const wc = trackedWcs.get(id)
    if (wc && !wc.isDestroyed()) {
      try { wc.setAudioMuted(false) } catch (_) {}
    }
  }
  for (const w of prev.visible) {
    if (w && !w.isDestroyed()) {
      try { w.show() } catch (_) {}
    }
  }
  for (const id of prev.playing) {
    const wc = trackedWcs.get(id)
    if (wc && !wc.isDestroyed()) playMediaIn(wc).catch(() => {})
  }
  if (tray) { try { tray.setToolTip('聚看 · 后台运行中') } catch (_) {} }
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('app:boss', { hidden: false }) } catch (_) {}
  }
  logger.info('ui', '老板键：已恢复')
}

async function toggleBoss() {
  if (!bossHidden) {
    bossPrev = {
      visible: appWindows().filter((w) => { try { return w.isVisible() } catch (_) { return false } }),
      playing: freshMediaEntries().filter((e) => !e.paused).map((e) => e.wcId),
      muted: [],
    }
    for (const [id, wc] of trackedWcs) {
      if (!wc || wc.isDestroyed()) continue
      try {
        if (!wc.isAudioMuted()) {
          bossPrev.muted.push(id)
          wc.setAudioMuted(true)
        }
      } catch (_) {}
    }
    await pauseAllMedia()
    for (const w of bossPrev.visible) {
      try { w.hide() } catch (_) {}
    }
    bossHidden = true
    if (tray) { try { tray.setToolTip('聚看 · 隐身中（Ctrl+Alt+H 恢复）') } catch (_) {} }
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('app:boss', { hidden: true }) } catch (_) {}
    }
    logger.info('ui', '老板键：已隐身', { windows: bossPrev.visible.length })
  } else {
    await restoreFromBoss()
  }
  return { hidden: bossHidden }
}

/* ------------------------------------------------------------ 全局热键 / 跳转列表 */

const GLOBAL_SHORTCUTS = [
  { accel: 'CommandOrControl+Alt+H', label: '老板键', run: () => toggleBoss() },
  { accel: 'CommandOrControl+Alt+M', label: '迷你播放条', run: () => toggleMinibar() },
  { accel: 'MediaPlayPause', label: '媒体播放键', run: () => togglePlayback() },
]

function syncGlobalShortcuts() {
  try { globalShortcut.unregisterAll() } catch (_) {}
  globalHotkeyIssues = []
  if (!appSettings.get('globalHotkeys')) {
    logger.info('app', '全局热键已关闭')
    return
  }
  for (const item of GLOBAL_SHORTCUTS) {
    try {
      const ok = globalShortcut.register(item.accel, () => {
        Promise.resolve(item.run()).catch(() => {})
      })
      if (!ok) globalHotkeyIssues.push(item.label)
    } catch (_) {
      globalHotkeyIssues.push(item.label)
    }
  }
  logger.info('app', '全局热键注册完成', { failed: globalHotkeyIssues.join('、') || '无' })
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '显示聚看', click: showWindow },
    { label: '待看 · 记录 · 下载…', click: () => openLibraryPanel() },
    { label: '迷你播放条', click: () => toggleMinibar() },
    { label: '播放 / 暂停', click: () => { togglePlayback().catch(() => {}) } },
    { label: '老板键（隐身 / 恢复）', click: () => { toggleBoss().catch(() => {}) } },
    { type: 'separator' },
    {
      label: '退出聚看',
      click: () => {
        reallyQuit = true
        app.quit()
      },
    },
  ])
}

function setupJumpList() {
  if (process.platform !== 'win32') return
  try {
    const iconFile = path.join(__dirname, 'assets', 'icons', 'jukan.ico')
    const platformTasks = PLATFORM_ORDER.map((id) => ({
      type: 'task',
      title: `打开${PLATFORMS[id].name}`,
      description: `聚看 · ${PLATFORMS[id].name}`,
      program: process.execPath,
      args: `--platform=${id}`,
      iconPath: iconFile,
      iconIndex: 0,
    }))
    app.setJumpList([
      { type: 'custom', name: '平台', items: platformTasks },
      {
        type: 'tasks',
        items: [
          {
            type: 'task',
            title: '待看与下载',
            description: '打开聚看本地中心',
            program: process.execPath,
            args: '--open-library',
            iconPath: iconFile,
            iconIndex: 0,
          },
        ],
      },
    ])
    logger.debug('app', 'Windows 跳转列表已设置')
  } catch (e) {
    logger.error('app', '设置跳转列表失败', { error: String((e && e.message) || e) })
  }
}

/* ------------------------------------------- 客户端跳转接管（页面 → 聚看） */

function injectClientGuard(wc, id) {
  if (!wc || wc.isDestroyed()) return
  if (!appSettings.get('clientJump')) return
  const script = clientJump.PAGE_SCRIPT
  if (!script) return
  try { wc.executeJavaScript(script, false).catch(() => {}) } catch (_) {}
}

/** 把任意入口拿到的私有协议地址，翻回网页并在聚看里打开；翻不出来也拦住，不放去拉起官方客户端 */
function handleClientJump(fallbackPlatform, raw) {
  const rawStr = String(raw || '').trim()
  const t = clientJump.translateClientUrl(rawStr, fallbackPlatform)
  if (!t || !PLATFORMS[t.platform] || !/^https?:\/\//i.test(t.url || '')) {
    logger.info('ui', '拦截客户端跳转（无对应网页地址）', { platform: fallbackPlatform, scheme: rawStr.slice(0, 32) })
    return true
  }
  logger.info('ui', '客户端跳转改由聚看打开', { from: fallbackPlatform, to: t.platform, url: safeUrl(t.url) })
  openClientTarget(t.platform, t.url)
  return true
}

function openClientTarget(platform, url) {
  if (!PLATFORMS[platform] || !/^https?:\/\//i.test(String(url || ''))) return false
  if (
    appSettings.get('videoPopup') &&
    looksLikeVideo(platform, url) &&
    VIDEO_URL_RULES[platform] &&
    VIDEO_URL_RULES[platform].test(url)
  ) {
    openVideoWindow(platform, url)
    return true
  }
  if (platform !== current) switchPlatform(platform)
  const v = views.get(platform)
  if (v && !v.webContents.isDestroyed()) {
    failed.delete(platform)
    if (!overlaysOpen()) v.setVisible(true)
    try { v.webContents.loadURL(url) } catch (_) {}
    layout()
    pushState()
  }
  return true
}

function registerClientProtocols(on) {
  try {
    const r = clientJump.registerProtocols(app, !!on)
    if (r && r.skipped) return
    logger.info('app', on ? '接管客户端协议' : '释放客户端协议', {
      platform: process.platform,
      changed: r.changed,
      unchanged: r.kept,
      error: r.error || '',
    })
  } catch (e) {
    logger.error('app', '注册客户端协议失败', { error: String((e && e.message) || e) })
  }
}

/* ------------------------------------------- 本地中心 / 续播 / 下载 / 迷你条 IPC */

ipcMain.handle('library:get', (e) => (isUiSender(e) ? libraryPayload() : null))
ipcMain.handle('library:addCurrent', (e) => {
  if (!isUiSender(e)) return null
  const v = views.get(current)
  if (!v || v.webContents.isDestroyed()) return { ok: false, error: '当前没有打开的页面' }
  return addWatchFrom(current, v.webContents)
})
ipcMain.handle('library:open', (e, item) => (isUiSender(e) ? openLibraryItem(item) : null))
ipcMain.handle('library:removeWatch', (e, key) => {
  if (!isUiSender(e)) return null
  mediaCenter.watchRemove(String(key || ''))
  return libraryPayload()
})
ipcMain.handle('library:clearWatch', (e) => {
  if (!isUiSender(e)) return null
  mediaCenter.watchClear()
  logger.info('ui', '清空待看清单')
  return libraryPayload()
})
ipcMain.handle('library:removeHistory', (e, key) => {
  if (!isUiSender(e)) return null
  mediaCenter.historyRemove(String(key || ''))
  return libraryPayload()
})
ipcMain.handle('library:clearHistory', (e) => {
  if (!isUiSender(e)) return null
  mediaCenter.historyClear()
  logger.info('ui', '清空观看记录')
  return libraryPayload()
})
ipcMain.handle('library:clearDownloads', (e) => {
  if (!isUiSender(e)) return null
  mediaCenter.downloadClearEnded()
  return libraryPayload()
})

ipcMain.handle('downloads:action', async (e, payload) => {
  if (!isUiSender(e)) return null
  const id = payload && payload.id
  const action = payload && payload.action
  if (!id || !action) return { ok: false, error: '参数不完整' }
  const task = mediaCenter.getAll().downloads.find((t) => t.id === id)
  if (!task) return { ok: false, error: '任务不存在' }
  if (action === 'pause') return downloadCenter.pause(id)
  if (action === 'resume') return downloadCenter.resume(id)
  if (action === 'cancel') return downloadCenter.cancel(id)
  if (action === 'remove') {
    if (downloadCenter.isLive(id)) return { ok: false, error: '任务还在进行中，先取消再移除' }
    mediaCenter.downloadRemove(id)
    return { ok: true }
  }
  if (action === 'openFile') {
    if (!task.savePath) return { ok: false, error: '没有保存路径' }
    try {
      if (!fs.existsSync(task.savePath)) return { ok: false, error: '文件已被移动或删除' }
      const err = await shell.openPath(task.savePath)
      return err ? { ok: false, error: String(err) } : { ok: true }
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) }
    }
  }
  if (action === 'openDir') {
    try {
      if (task.savePath && fs.existsSync(task.savePath)) {
        shell.showItemInFolder(task.savePath)
        return { ok: true }
      }
      const dir = task.savePath ? path.dirname(task.savePath) : downloadDir(task.platform)
      fs.mkdirSync(dir, { recursive: true })
      const err = await shell.openPath(dir)
      return err ? { ok: false, error: String(err) } : { ok: true }
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) }
    }
  }
  return { ok: false, error: '未知操作' }
})

ipcMain.handle('minibar:toggle', (e) => {
  if (!isUiSender(e)) return null
  const w = toggleMinibar(true)
  return { ok: !!w }
})

ipcMain.handle('app:bossToggle', async (e) => {
  if (!isUiSender(e)) return null
  return toggleBoss()
})

ipcMain.handle('minibar:get', (e) => (isMiniBarSender(e) ? miniBarState() : null))

ipcMain.handle('minibar:action', async (e, action) => {
  if (!isMiniBarSender(e)) return null
  if (action === 'togglePlay') {
    const result = await togglePlayback()
    return { ok: true, result, state: miniBarState() }
  }
  if (action === 'toggleMute') {
    toggleMuteActive()
    return { ok: true, state: miniBarState() }
  }
  if (action === 'showMain') {
    showWindow()
    return { ok: true }
  }
  return { ok: false }
})

ipcMain.on('minibar:close', (e) => {
  if (!isMiniBarSender(e)) return
  try { miniBar.close() } catch (_) {}
})

ipcMain.on('resume:choose', (e, action) => {
  let toastId = null
  for (const [tid, t] of toastWindows) {
    if (t.w && !t.w.isDestroyed() && t.w.webContents.id === e.sender.id) {
      toastId = tid
      break
    }
  }
  if (!toastId) return
  const entry = toastWindows.get(toastId)
  const wc = trackedWcs.get(entry.wcId)
  const t = entry.t
  closeToast(toastId)
  if (action === 'continue' && wc && !wc.isDestroyed()) {
    seekWcTo(wc, t).catch(() => {})
    logger.info('ui', '续播：继续观看', { t: Math.floor(t) })
  }
})

/* ---------------------------------------------------------------- IPC */

// 素材预缓存：只读 preload 上报页面里成功显示的图片 URL → 主进程用该平台 session 回源采集。
// 只接受我们创建的视图/子窗口（contentPlatform 里有登记的 sender），其它来源一律忽略。
ipcMain.on('precache:seen', (e, urls) => {
  try {
    if (!appSettings.get('precache')) return
    const id = contentPlatform.get(e.sender.id)
    if (!id || !Array.isArray(urls)) return
    assetCache.report(id, urls, { ses: e.sender.session })
  } catch (_) {}
})

ipcMain.handle('boot', (e) => {
  if (!isUiSender(e)) return null
  return {
    platforms: Object.keys(PLATFORMS).map((id) => ({
      id,
      name: PLATFORMS[id].name,
      brand: PLATFORMS[id].brand,
    })),
    current,
  }
})

// 以下窗口/导航 IPC 只有主窗口 UI 能发（平台视图与子窗口的只读 preload 没有这些通道）
ipcMain.on('platform:switch', (e, id) => {
  if (!isUiSender(e)) return
  switchPlatform(id)
})

ipcMain.on('nav:back', (e) => {
  if (!isUiSender(e)) return
  const v = views.get(current)
  if (v && v.webContents.navigationHistory.canGoBack()) v.webContents.navigationHistory.goBack()
})

ipcMain.on('nav:forward', (e) => {
  if (!isUiSender(e)) return
  const v = views.get(current)
  if (v && v.webContents.navigationHistory.canGoForward()) v.webContents.navigationHistory.goForward()
})

ipcMain.on('nav:reload', (e) => {
  if (!isUiSender(e)) return
  const v = views.get(current)
  if (v) v.webContents.reload()
})

ipcMain.on('nav:home', (e) => {
  if (!isUiSender(e)) return
  const v = views.get(current)
  if (v) v.webContents.loadURL(PLATFORMS[current].home)
})

ipcMain.on('win:minimize', (e) => {
  if (!isUiSender(e)) return
  if (win) win.minimize()
})
ipcMain.on('win:maximize', (e) => {
  if (!isUiSender(e) || !win) return
  win.isMaximized() ? win.unmaximize() : win.maximize()
})
ipcMain.on('win:close', (e) => {
  if (!isUiSender(e)) return
  if (win) win.close()
})

/* ------------------------------------------------------------ 日志与设置界面 */

// 日志相关 IPC 只接受主窗口 UI 发来的请求（平台视图用的是只读 preload，没有这条通道）
function isUiSender(e) {
  return !!(win && !win.isDestroyed() && e && e.sender && e.sender.id === win.webContents.id)
}

ipcMain.handle('logs:state', (e) => (isUiSender(e) ? logger.getState() : null))
ipcMain.handle('logs:update', (e, patch) => (isUiSender(e) ? logger.updateConfig(patch) : null))
ipcMain.handle('logs:tail', (e, n) => (isUiSender(e) ? logger.tail(n) : []))
ipcMain.handle('logs:clear', (e) => {
  if (!isUiSender(e)) return null
  return logger.clear()
})
ipcMain.handle('logs:openDir', async (e) => {
  if (!isUiSender(e)) return { ok: false }
  try {
    const err = await shell.openPath(logger.dirPath())
    if (err) return { ok: false, error: String(err) }
    logger.info('ui', '打开日志目录')
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String(err && err.message) }
  }
})
ipcMain.handle('logs:export', async (e) => {
  if (!isUiSender(e)) return null
  try {
    const d = new Date()
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出日志',
      defaultPath: path.join(app.getPath('documents'), `聚看日志-${stamp}.txt`),
      filters: [{ name: '文本文件', extensions: ['txt', 'log'] }],
    })
    if (canceled || !filePath) return { canceled: true }
    const r = logger.exportTo(filePath)
    logger.info('ui', '导出日志', { files: r.files, bytes: r.bytes })
    return { path: filePath, ...r }
  } catch (err) {
    logger.error('ui', '导出日志失败', { error: String(err && err.message) })
    return { error: String(err && err.message) }
  }
})
ipcMain.handle('logs:copyDiag', (e) => {
  if (!isUiSender(e)) return { ok: false }
  try {
    let extra = {}
    try {
      const s = assetCache.stats()
      extra = {
        currentPlatform: current,
        views: [...views.keys()],
        videoWindows: videoWindows.size,
        cachePreload: s.preload,
        cacheSession: s.session,
        cacheQueue: s.queue,
      }
    } catch (_) {}
    clipboard.writeText(logger.diagnostics(extra))
    logger.info('ui', '复制诊断信息')
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String(err && err.message) }
  }
})

// 设置界面 / 本地中心打开时暂时隐藏平台视图（原生层会压住 DOM），关闭时按需恢复
function overlaysOpen() {
  return settingsOpen || libraryOpen
}

function syncOverlayVisibility() {
  if (!win || win.isDestroyed()) return
  const v = views.get(current)
  if (!v || v.webContents.isDestroyed()) return
  if (overlaysOpen()) v.setVisible(false)
  else if (!failed.has(current)) {
    v.setVisible(true)
    layout()
  }
}

ipcMain.on('settings:visible', (e, visible) => {
  if (!isUiSender(e)) return
  settingsOpen = !!visible
  syncOverlayVisibility()
  logger.debug('ui', settingsOpen ? '打开设置界面' : '关闭设置界面')
})

ipcMain.on('library:visible', (e, visible) => {
  if (!isUiSender(e)) return
  libraryOpen = !!visible
  syncOverlayVisibility()
  logger.debug('ui', libraryOpen ? '打开本地中心' : '关闭本地中心')
})

/* ------------------------------------------------------------ 应用设置 / 缓存 / 账号 */

const WEB_CACHE_NAMES = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'GrShaderCache',
  'ShaderCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
]

// 各平台「去登录」跳转地址：能直达登录页的用登录页，其余回平台首页用站内登录入口
const LOGIN_URLS = {
  tencent: PLATFORMS.tencent.home,
  iqiyi: PLATFORMS.iqiyi.home,
  youku: PLATFORMS.youku.home,
  bili: 'https://passport.bilibili.com/login',
  douyin: PLATFORMS.douyin.home,
}

// 登录态判断：该平台 partition 里出现这些 cookie 之一即视为已登录
const LOGIN_COOKIES = {
  tencent: ['v_vuserid', 'v_vusession', 'v_t_access_token', 'vuserid'],
  iqiyi: ['P00001', 'P00003', 'QC005'],
  youku: ['__aysid'],
  bili: ['SESSDATA', 'DedeUserID'],
  douyin: ['sessionid', 'sessionid_ss', 'sid_guard'],
}

function walkSize(dir) {
  let bytes = 0
  let files = 0
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()
    let ents = []
    try {
      ents = fs.readdirSync(cur, { withFileTypes: true })
    } catch (_) {
      continue
    }
    for (const e of ents) {
      const p = path.join(cur, e.name)
      if (e.isDirectory()) stack.push(p)
      else if (e.isFile()) {
        try {
          bytes += fs.statSync(p).size
          files++
        } catch (_) {}
      }
    }
  }
  return { bytes, files }
}

/** 网页/播放器缓存目录（Chromium HTTP 缓存、代码缓存、GPU 缓存等；不含 cookies/登录态） */
function webCacheDirs() {
  const ud = app.getPath('userData')
  const out = WEB_CACHE_NAMES.map((n) => path.join(ud, n))
  for (const p of Object.values(PLATFORMS)) {
    const pn = String(p.partition || '').replace(/^persist:/, '')
    if (!pn) continue
    for (const n of WEB_CACHE_NAMES) out.push(path.join(ud, 'Partitions', pn, n))
  }
  return out
}

function cacheInfo() {
  const defaultDir = path.join(app.getPath('userData'), 'asset-cache')
  let pre = { dir: '', bytes: 0, files: 0 }
  let st = { preload: {}, session: {} }
  try {
    pre = assetCache.dirInfo()
    st = assetCache.stats()
  } catch (_) {}
  let webBytes = 0
  let webDirs = 0
  for (const d of webCacheDirs()) {
    try {
      if (!fs.existsSync(d)) continue
      webBytes += walkSize(d).bytes
      webDirs++
    } catch (_) {}
  }
  let logsBytes = 0
  try {
    logsBytes = logger.getState().totalBytes || 0
  } catch (_) {}
  return {
    cacheDir: pre.dir || defaultDir,
    defaultCacheDir: defaultDir,
    precache: { bytes: pre.bytes || 0, files: pre.files || 0, preload: st.preload || {}, session: st.session || {} },
    web: { bytes: webBytes, dirs: webDirs },
    logs: { bytes: logsBytes },
    totalBytes: (pre.bytes || 0) + webBytes + logsBytes,
  }
}

async function clearWebCache() {
  const list = [session.defaultSession]
  for (const p of Object.values(PLATFORMS)) {
    try {
      list.push(session.fromPartition(p.partition))
    } catch (_) {}
  }
  for (const ses of list) {
    try {
      await ses.clearCache()
    } catch (_) {}
    try {
      await ses.clearCodeCaches({})
    } catch (_) {}
  }
  // 官方 API 清完后磁盘上可能还留着旧缓存文件，再把缓存目录本身删掉（只删缓存，不动 cookies/登录数据）
  for (const d of webCacheDirs()) {
    try {
      if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true })
    } catch (_) {}
  }
  return cacheInfo()
}

async function accountList() {
  const out = []
  for (const p of Object.values(PLATFORMS)) {
    let loggedIn = false
    try {
      const cookies = await session.fromPartition(p.partition).cookies.get({})
      const names = new Set(cookies.map((c) => c.name))
      loggedIn = (LOGIN_COOKIES[p.id] || []).some((n) => names.has(n))
    } catch (_) {}
    out.push({ id: p.id, name: p.name, brand: p.brand, loggedIn, loginUrl: LOGIN_URLS[p.id] || p.home })
  }
  return out
}

function appStatePayload() {
  const s = appSettings.getAll()
  let gpuStatus = {}
  try {
    gpuStatus = app.getGPUFeatureStatus() || {}
  } catch (_) {}
  return {
    settings: s,
    version: APP_VERSION,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    platform: process.platform,
    appliedHardwareDecode: HW_APPLIED.mode,
    restartNeeded:
      (BOOT_DISABLE_GPU ? 'off' : s.hardwareDecode) !== HW_APPLIED.mode ||
      (!!s.preferHighPerfGpu && !s.disableGpu) !== BOOT_HIGH_PERF ||
      !!s.disableGpu !== BOOT_DISABLE_GPU ||
      (s.lowSpecMode || 'auto') !== BOOT_PERF.mode,
    lowSpec: {
      mode: BOOT_PERF.mode,
      low: BOOT_PERF.low,
      cores: BOOT_PERF.cores,
      memGB: BOOT_PERF.memGB,
      reasons: BOOT_PERF.reasons.slice(),
      flags: PERF_FLAGS.slice(),
      gpuDisabled: BOOT_DISABLE_GPU,
    },
    gpu: {
      videoDecode: gpuStatus.video_decode || 'unknown',
      gpuCompositing: gpuStatus.gpu_compositing || 'unknown',
      adapters: hwdecode.winGpuStatus().adapters || [],
      va: hwdecode.vaStatus(),
    },
    defaultSaveDir: defaultSaveRoot(),
    saveDir: saveRootDir(),
    defaultCacheDir: path.join(app.getPath('userData'), 'asset-cache'),
    autostartPath: process.platform === 'linux' ? autostartFile() : '',
    dataDir: path.join(os.homedir(), '.jukan'),
    appDataDir: app.getPath('userData'),
    platformOrder: PLATFORM_ORDER,
    globalHotkeysFailed: globalHotkeyIssues.slice(),
  }
}

ipcMain.handle('settings:get', async (e) => {
  if (!isUiSender(e)) return null
  // 显卡列表改成「打开设置页时才采」：冷启动完全不碰 GPU 进程的信息收集，
  // 老核显/老驱动机器上那一步可能拖几百毫秒甚至更久。结果会缓存，之后再开设置页秒回。
  if (process.platform === 'win32' && !(hwdecode.winGpuStatus().adapters || []).length) {
    if (!gpuCapturePromise) {
      const t = Date.now()
      gpuCapturePromise = hwdecode
        .captureWinGpu(app)
        .catch(() => null)
        .then((g) => {
          logger.debug('enhance', '显卡列表采集完成', { costMs: Date.now() - t, onDemand: true })
          gpuCapturePromise = null
          return g
        })
    }
    try { await gpuCapturePromise } catch (_) {}
  }
  return appStatePayload()
})
ipcMain.handle('settings:update', (e, patch) => {
  if (!isUiSender(e)) return null
  const clean = {}
  if (patch && typeof patch === 'object') {
    if (patch.hardwareDecode !== undefined) clean.hardwareDecode = patch.hardwareDecode
    if (patch.preferHighPerfGpu !== undefined) clean.preferHighPerfGpu = !!patch.preferHighPerfGpu
    if (patch.disableGpu !== undefined) clean.disableGpu = !!patch.disableGpu
    if (patch.lowSpecMode !== undefined && ['auto', 'on', 'off'].includes(patch.lowSpecMode)) {
      clean.lowSpecMode = patch.lowSpecMode
    }
    if (patch.videoPopup !== undefined) clean.videoPopup = !!patch.videoPopup
    if (patch.closeToTray !== undefined) clean.closeToTray = !!patch.closeToTray
    if (patch.minimizeToTray !== undefined) clean.minimizeToTray = !!patch.minimizeToTray
    if (patch.startMinimized !== undefined) clean.startMinimized = !!patch.startMinimized
    if (patch.autostart !== undefined) clean.autostart = !!patch.autostart
    if (patch.startPlatform !== undefined) clean.startPlatform = patch.startPlatform
    if (patch.precache !== undefined) clean.precache = !!patch.precache
    if (patch.preventSleep !== undefined) clean.preventSleep = !!patch.preventSleep
    if (patch.autoResume !== undefined) clean.autoResume = !!patch.autoResume
    if (patch.globalHotkeys !== undefined) clean.globalHotkeys = !!patch.globalHotkeys
    if (patch.clientJump !== undefined) clean.clientJump = !!patch.clientJump
    if (patch.saveDir !== undefined && typeof patch.saveDir === 'string') clean.saveDir = patch.saveDir
  }
  const before = appSettings.getAll()
  appSettings.update(clean)
  if (clean.autostart !== undefined && clean.autostart !== before.autostart) {
    const r = applyAutostart(clean.autostart)
    if (!r.ok) logger.error('ui', '设置开机自启失败', { error: r.error || '' })
  }
  if (clean.preventSleep !== undefined) syncSleepBlocker()
  if (clean.globalHotkeys !== undefined && clean.globalHotkeys !== before.globalHotkeys) syncGlobalShortcuts()
  if (clean.clientJump !== undefined && clean.clientJump !== before.clientJump) {
    registerClientProtocols(clean.clientJump)
    logger.info('ui', clean.clientJump ? '已接管客户端跳转' : '已取消客户端跳转接管')
  }
  if (clean.precache !== undefined) {
    // 关闭后立即停止当前轮采集（已有缓存保留）；重新打开即刻恢复
    try {
      if (clean.precache && assetCache.resume) assetCache.resume()
      else if (!clean.precache && assetCache.pause) assetCache.pause()
    } catch (_) {}
  }
  logger.info('ui', '应用设置已更新', { keys: Object.keys(clean) })
  return appStatePayload()
})
ipcMain.handle('settings:reset', (e) => {
  if (!isUiSender(e)) return null
  appSettings.reset()
  const r = applyAutostart(false)
  if (!r.ok) logger.error('ui', '重置开机自启失败', { error: r.error || '' })
  try {
    if (assetCache.resume) assetCache.resume()
  } catch (_) {}
  syncSleepBlocker()
  syncGlobalShortcuts()
  registerClientProtocols(!!appSettings.get('clientJump'))
  logger.info('ui', '已恢复默认设置')
  return appStatePayload()
})
ipcMain.handle('app:openDataDir', async (e, which) => {
  if (!isUiSender(e)) return { ok: false }
  try {
    let dir = path.join(os.homedir(), '.jukan')
    if (which === 'config') dir = app.getPath('userData')
    else if (which === 'cache') dir = assetCache.dir() || path.join(app.getPath('userData'), 'asset-cache')
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch (_) {}
    const err = await shell.openPath(dir)
    if (err) return { ok: false, error: String(err) }
    logger.info('ui', '打开数据目录', { which: String(which || 'jukan'), dir })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
})
ipcMain.on('app:relaunch', (e) => {
  if (!isUiSender(e)) return
  logger.info('ui', '重启聚看以应用设置')
  logger.flushAll()
  reallyQuit = true
  // --show：从设置页点「立即重启」时强制把主窗口显示出来（即使开了启动时收进托盘）
  app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--show').concat('--show') })
  app.quit()
})

ipcMain.handle('cache:info', (e) => (isUiSender(e) ? cacheInfo() : null))
ipcMain.handle('cache:clearWeb', async (e) => {
  if (!isUiSender(e)) return null
  const info = await clearWebCache()
  logger.info('cache', '清理网页缓存', { webBytes: info.web.bytes })
  return info
})
ipcMain.handle('cache:clearPrecache', (e) => {
  if (!isUiSender(e)) return null
  try {
    assetCache.clear()
  } catch (_) {}
  logger.info('cache', '清理素材预缓存')
  return cacheInfo()
})
ipcMain.handle('cache:clearAll', async (e) => {
  if (!isUiSender(e)) return null
  try {
    assetCache.clear()
  } catch (_) {}
  const info = await clearWebCache()
  logger.info('cache', '清理全部缓存', { webBytes: info.web.bytes })
  return info
})
ipcMain.handle('cache:chooseDir', async (e) => {
  if (!isUiSender(e)) return null
  const defaultDir = path.join(app.getPath('userData'), 'asset-cache')
  const cur = assetCache.dir() || defaultDir
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '选择素材预缓存目录',
      defaultPath: cur,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (canceled || !filePaths || !filePaths[0]) return { canceled: true }
    const picked = path.resolve(filePaths[0])
    const r = assetCache.relocate(picked)
    if (!r.ok) return { error: r.error || '迁移失败' }
    appSettings.update({ cacheDir: picked === defaultDir ? '' : picked })
    logger.info('cache', '更改预缓存目录', { dir: picked })
    return { ok: true, info: cacheInfo() }
  } catch (err) {
    return { error: String((err && err.message) || err) }
  }
})
ipcMain.handle('save:chooseDir', async (e) => {
  if (!isUiSender(e)) return null
  const cur = saveRootDir()
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '选择存图与下载目录',
      defaultPath: cur,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (canceled || !filePaths || !filePaths[0]) return { canceled: true }
    const picked = path.resolve(filePaths[0])
    appSettings.update({ saveDir: picked === defaultSaveRoot() ? '' : picked })
    try {
      fs.mkdirSync(picked, { recursive: true })
    } catch (_) {}
    logger.info('ui', '更改存图与下载目录', { dir: picked })
    return { ok: true, saveDir: picked }
  } catch (err) {
    return { error: String((err && err.message) || err) }
  }
})
ipcMain.handle('save:openDir', async (e) => {
  if (!isUiSender(e)) return { ok: false }
  try {
    const d = saveRootDir()
    try {
      fs.mkdirSync(d, { recursive: true })
    } catch (_) {}
    const err = await shell.openPath(d)
    if (err) return { ok: false, error: String(err) }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
})
ipcMain.handle('cache:openDir', async (e) => {
  if (!isUiSender(e)) return { ok: false }
  try {
    const d = assetCache.dir() || path.join(app.getPath('userData'), 'asset-cache')
    try {
      fs.mkdirSync(d, { recursive: true })
    } catch (_) {}
    const err = await shell.openPath(d)
    if (err) return { ok: false, error: String(err) }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
})

ipcMain.handle('accounts:list', async (e) => (isUiSender(e) ? accountList() : []))
ipcMain.on('account:login', (e, id) => {
  if (!isUiSender(e) || !PLATFORMS[id]) return
  const url = LOGIN_URLS[id] || PLATFORMS[id].home
  settingsOpen = false
  if (id !== current) switchPlatform(id)
  const v = views.get(id)
  if (v && !v.webContents.isDestroyed()) {
    failed.delete(id)
    v.setVisible(true)
    v.webContents.loadURL(url)
    layout()
    pushState()
  }
  logger.info('ui', '打开平台登录入口', { platform: id, url: safeUrl(url) })
})
ipcMain.handle('accounts:logout', async (e, id) => {
  if (!isUiSender(e) || !PLATFORMS[id]) return null
  try {
    const ses = session.fromPartition(PLATFORMS[id].partition)
    await ses.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'websql', 'filesystem'],
    })
    try {
      await ses.clearCache()
    } catch (_) {}
  } catch (_) {}
  if (id === 'youku') {
    try {
      if (global.__ykKeep && typeof global.__ykKeep.forget === 'function') global.__ykKeep.forget()
    } catch (_) {}
  }
  if (id === current) {
    try {
      reloadView(id)
    } catch (_) {}
  }
  logger.info('ui', '退出平台登录', { platform: id })
  return await accountList()
})

/* ---------------------------------------------------------------- 生命周期 */

// 单实例：窗口收进托盘后，再从启动器/命令行打开一次，应该把原窗口叫回来，
// 而不是再起一个进程（否则两套登录态、两路音频同时响）。
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  // 拿不到锁说明已有实例在跑：立刻退出，别再继续执行 whenReady 建出第二个窗口
  app.exit(0)
}

/** 处理第二次启动带来的参数（只在已启动好的实例里执行） */
function handleSecondArgs(list) {
  const schemeArg = list.find((a) => clientJump.isClientSchemeUrl(a))
  if (schemeArg) {
    showWindow()
    handleClientJump(current, schemeArg)
    return
  }
  const pid = cliValue(list, '--platform')
  if (pid && PLATFORMS[pid] && pid !== current) {
    showWindow()
    switchPlatform(pid)
    return
  }
  if (cliHas(list, '--open-library')) {
    openLibraryPanel()
    return
  }
  showWindow()
}

if (gotLock) {
  app.on('second-instance', (_e, argv) => {
    const list = Array.isArray(argv) ? argv : []
    // 首窗或界面还没就绪（正在启动）：先记下来，等界面和首个平台就绪后再处理，
    // 不在这里另建窗口，否则「启动时又点了一下图标」会出现两个主窗口。
    if (!bootDone || !uiReady) {
      pendingShow = true
      pendingSecondArgs = list
      return
    }
    handleSecondArgs(list)
  })
}

app.whenReady().then(async () => {
  if (!gotLock) return
  // Windows 任务栏要靠 AppUserModelID 才能正确归组并显示我们的图标，
  // 否则会挂在 electron.exe 名下、图标显示成默认原子
  if (process.platform === 'win32') app.setAppUserModelId('com.jukan.app')
  logger.info('app', '聚看启动', {
    version: APP_VERSION,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    system: `${process.platform} ${process.arch}`,
    logs: logger.dirPath(),
    toReadyMs: Date.now() - BOOT_TS,
    cores: BOOT_PERF.cores,
    memGB: BOOT_PERF.memGB,
    lowSpec: BOOT_PERF.low,
    lowSpecReasons: BOOT_PERF.reasons,
    perfFlags: PERF_FLAGS,
    gpuDisabled: BOOT_DISABLE_GPU,
  })

  // ① 先把窗口建出来：让界面立刻开始加载和显示。其余启动准备都放到首窗之后并行做。
  createWindow()
  // 素材预取在首屏稳定后才启动（队列照收，冷启动头 8~12 秒不抢网络/磁盘）
  assetCache.hold(BOOT_PERF.low ? 12000 : 8000)
  // 兜底：首屏若加载失败/超时，也要有媒体轮询（正常会在首屏加载完成后立刻启动）
  setTimeout(() => {
    try { startMediaPoller() } catch (_) {}
  }, BOOT_PERF.low ? 14000 : 9000)

  // ② 素材预缓存轮转：旧 preload 改名到 .trash-*（毫秒级），后台异步删；session 提升为 preload。
  //    （平台视图要等界面加载完成才创建，这里先做完即可）
  const tRotate = Date.now()
  assetCache.rotate({ baseDir: appSettings.get('cacheDir') || undefined })
  const rotateMs = Date.now() - tRotate

  // ④ 优酷专属保活：恢复 cookie 快照 / 统一 x5sec。这里不再 await（以前在冷启动时它单独
  //    就能耗掉约 1 秒，而且挡在建窗前面）；只有真要加载优酷视图时（getView 里）才等它。
  const tYk = Date.now()
  let ykMs = 0
  try {
    const ykKeep = youkuSessionKeep.createKeeper({
      ses: session.fromPartition(PLATFORMS.youku.partition),
      userData: app.getPath('userData'),
      isEnabled: () => platformCfg.isOn('sessionKeep', 'youku'),
      log: (m) => {
        if (process.env.HUB_YK_DEBUG === '1') console.log('[youku-keep]', m)
        logger.debug('enhance', '优酷保活: ' + m)
      },
    })
    global.__ykKeep = ykKeep
    ykReadyPromise = ykKeep
      .start()
      .then((st) => {
        ykMs = Date.now() - tYk
        logger.info('enhance', '优酷验证状态保活', {
          enabled: platformCfg.isOn('sessionKeep', 'youku'),
          restored: st && st.restored,
          promoted: st && st.promoted,
          costMs: ykMs,
        })
        if (process.env.HUB_YK_DEBUG === '1') console.log('[youku-keep] ready', JSON.stringify(st))
        return st
      })
      .catch((e) => {
        logger.error('enhance', '优酷保活初始化失败', { error: String(e && e.message) })
        console.warn('[youku-keep] 初始化失败（忽略）:', e && e.message)
        return null
      })
  } catch (e) {
    logger.error('enhance', '优酷保活初始化失败', { error: String(e && e.message) })
  }

  // ⑤ 显卡列表改成打开设置页时再采（见 settings:get），冷启动完全不碰 GPU 进程。

  // ⑥ 系统集成全部错峰到首屏之后：开机自启/协议接管/全局热键 2.2~3.5 秒后再做，
  //    Windows 跳转列表（要调 Shell COM）再往后放，避免和首屏加载抢主线程/系统资源。
  const tSys = Date.now()
  const sysDelay = BOOT_PERF.low ? 3500 : 2200
  const jumpDelay = BOOT_PERF.low ? 9000 : 5500
  setTimeout(() => {
    try {
      applyAutostart(!!appSettings.get('autostart'))
    } catch (_) {}
    try {
      registerClientProtocols(!!appSettings.get('clientJump'))
    } catch (_) {}
    try {
      syncGlobalShortcuts()
    } catch (_) {}
    logger.info('app', '系统集成就绪', {
      sysMs: Date.now() - tSys,
      sinceStartMs: Date.now() - BOOT_TS,
    })
  }, sysDelay)
  setTimeout(() => {
    try {
      setupJumpList()
    } catch (_) {}
    logger.info('app', '启动准备完成', {
      rotateMs,
      lowSpec: BOOT_PERF.low,
      jumpDelay,
      sinceStartMs: Date.now() - BOOT_TS,
    })
  }, jumpDelay)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else showWindow()
  })
})

app.on('window-all-closed', () => {
  // 隐藏到托盘不算「所有窗口关闭」；真走到这里说明是正常退出流程
  if (reallyQuit && process.platform !== 'darwin') app.quit()
})

/* ------------------------------------------------------------ 崩溃诊断 */
process.on('uncaughtException', (err) => {
  console.log('[uncaught]', err && err.stack ? err.stack : err)
})
process.on('unhandledRejection', (r) => {
  console.log('[unhandledRejection]', r && r.stack ? r.stack : r)
})
app.on('child-process-gone', (_e, d) => {
  console.log('[child-gone]', JSON.stringify({ type: d.type, reason: d.reason, exit: d.exitCode, name: d.name, svc: d.serviceName }))
})
app.on('render-process-gone', (_e, _wc, d) => {
  console.log('[render-gone]', JSON.stringify({ reason: d.reason, exit: d.exitCode }))
})
app.on('before-quit', () => console.log('[before-quit]'))
app.on('will-quit', () => {
  // 退出前把本次采集的 manifest 落盘（素材文件本身在响应结束时已写入）
  try {
    assetCache.flushAll()
    const s = assetCache.stats()
    logger.info('cache', '退出前刷新预缓存', { preload: s.preload, session: s.session, queue: s.queue })
  } catch (_) {}
  // 优酷 cookie 快照同步兜底落盘 + 请求 Chromium 刷 cookie 库
  try {
    if (global.__ykKeep) global.__ykKeep.flushSync()
  } catch (_) {}
  try { if (mediaPollTimer) clearInterval(mediaPollTimer) } catch (_) {}
  try { for (const tid of [...toastWindows.keys()]) closeToast(tid) } catch (_) {}
  try { mediaCenter.flushAll() } catch (_) {}
  try { globalShortcut.unregisterAll() } catch (_) {}
  logger.info('app', '聚看退出')
  logger.flushAll()
  console.log('[will-quit]')
})
