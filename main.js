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
const APP_VERSION = require('./package.json').version
const BOOT_SETTINGS = appSettings.init()
const HW_APPLIED = hwdecode.applyFlags(app.commandLine, BOOT_SETTINGS.hardwareDecode, process.platform)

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
let current = 'tencent'
let tray = null
let reallyQuit = false // 区分「点 × 隐藏到托盘」和「真的要退出」
const views = new Map()
const failed = new Map()
// 预缓存收集：webContents.id → 平台 id，供 preload 上报的图片 URL 归到对应平台
const contentPlatform = new Map()
const COLLECT_PRELOAD = path.join(__dirname, 'src', 'asset-collect-preload.js')
// 设置界面（日志等）覆盖在窗口上时，平台视图是原生层会压住 DOM，需要暂时隐藏当前视图
let settingsOpen = false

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
  if (!win || win.isDestroyed()) {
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
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示聚看', click: showWindow },
      { type: 'separator' },
      {
        label: '退出聚看',
        click: () => {
          reallyQuit = true
          app.quit()
        },
      },
    ]),
  )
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
  logger.info('app', '主窗口已创建', { width: bounds.width, height: bounds.height })
  // 公共增强：三重兜底显示，避免 Linux GPU/合成器异常时窗口开了却不显示。
  let cleanupReveal = null
  cleanupReveal = winstate.revealWhenReady(win, 4000)
  win.once('closed', () => { if (cleanupReveal) cleanupReveal() })
  win.on('resize', () => {
    layout()
  })
  win.on('maximize', () => sendWinState())
  win.on('unmaximize', () => sendWinState())
  // 最小化时收进托盘：设置开启后点最小化不占任务栏，从托盘图标恢复。
  win.on('minimize', () => {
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
    // 启动平台优先级：HUB_START 环境变量（调试）> 设置里的固定平台 > 上次停留的平台 > 腾讯
    const pref = appSettings.get('startPlatform')
    const start = process.env.HUB_START || (pref && pref !== 'last' ? pref : appSettings.get('lastPlatform'))
    if (start && PLATFORMS[start]) current = start
    logger.info('app', '界面加载完成', { start: current, startPref: pref || 'last' })
    // 调试/截图用：启动后自动点开设置界面（HUB_OPEN_SETTINGS=1）
    if (process.env.HUB_OPEN_SETTINGS === '1') {
      setTimeout(() => {
        if (!win || win.isDestroyed()) return
        win.webContents.executeJavaScript("document.querySelector('#settings-btn').click()").catch(() => {})
      }, 600)
    }
    switchPlatform(current)
    pushState()
    if (process.env.HUB_SHOT) scheduleShot()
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

function downloadDir(id) {
  const p = PLATFORMS[id]
  return path.join(app.getPath('pictures'), '聚看', p ? p.name : '其他')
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
  try { wc.setAudioMuted(false) } catch (_) {}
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
      const u = new URL(url)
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
  attachDownloads(id)
  // 素材预缓存：挂该平台 session 的图片旁路采集 + 本地协议；dom-ready 注入上次素材映射。
  try {
    assetCache.attach(session.fromPartition(p.partition), id)
  } catch (e) {
    console.warn('[precache] attach 失败（忽略）:', e && e.message)
  }
  wc.on('dom-ready', () => injectPrecache(wc, id))
  wc.on('dom-ready', () => logger.debug('nav', '页面就绪', { platform: id, url: safeUrl(wc.getURL()) }))
  wc.on('did-finish-load', () => logger.debug('nav', '页面加载完成', { platform: id, url: safeUrl(wc.getURL()) }))

  // 点开视频 → 弹出应用内独立窗口（主窗口留在列表页，关掉窗口即关掉该视频）
  wc.on('will-navigate', (e, url) => {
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
      view.setVisible(id === current && !settingsOpen)
      if (id === current) pushState()
    }
  })

  view.setVisible(false)
  win.contentView.addChildView(view)
  views.set(id, view)
  // 调试：HUB_FAILTEST=1 让首个平台故意加载不存在的域名，用来验证失败页
  const boot = process.env.HUB_FAILTEST === '1' && id === 'tencent' ? 'https://no-such-host.invalid/' : p.home
  wc.loadURL(boot)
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
    if (!failed.has(id) && !settingsOpen) v.setVisible(true)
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
    if (!failed.has(id) && !settingsOpen) v.setVisible(true)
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

ipcMain.handle('boot', () => ({
  platforms: Object.keys(PLATFORMS).map((id) => ({
    id,
    name: PLATFORMS[id].name,
    brand: PLATFORMS[id].brand,
  })),
  current,
}))

ipcMain.on('platform:switch', (_e, id) => switchPlatform(id))

ipcMain.on('nav:back', () => {
  const v = views.get(current)
  if (v && v.webContents.navigationHistory.canGoBack()) v.webContents.navigationHistory.goBack()
})

ipcMain.on('nav:forward', () => {
  const v = views.get(current)
  if (v && v.webContents.navigationHistory.canGoForward()) v.webContents.navigationHistory.goForward()
})

ipcMain.on('nav:reload', () => {
  const v = views.get(current)
  if (v) v.webContents.reload()
})

ipcMain.on('nav:home', () => {
  const v = views.get(current)
  if (v) v.webContents.loadURL(PLATFORMS[current].home)
})

ipcMain.on('win:minimize', () => win && win.minimize())
ipcMain.on('win:maximize', () => {
  if (!win) return
  win.isMaximized() ? win.unmaximize() : win.maximize()
})
ipcMain.on('win:close', () => win && win.close())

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

// 设置界面打开时暂时隐藏平台视图（原生层会压住设置界面 DOM），关闭时按需恢复
ipcMain.on('settings:visible', (e, visible) => {
  if (!isUiSender(e)) return
  settingsOpen = !!visible
  const v = views.get(current)
  if (v && !v.webContents.isDestroyed()) {
    if (settingsOpen) v.setVisible(false)
    else if (!failed.has(current)) v.setVisible(true)
  }
  logger.debug('ui', settingsOpen ? '打开设置界面' : '关闭设置界面')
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
    restartNeeded: s.hardwareDecode !== HW_APPLIED.mode,
    gpu: {
      videoDecode: gpuStatus.video_decode || 'unknown',
      gpuCompositing: gpuStatus.gpu_compositing || 'unknown',
      va: hwdecode.vaStatus(),
    },
    defaultCacheDir: path.join(app.getPath('userData'), 'asset-cache'),
    autostartPath: process.platform === 'linux' ? autostartFile() : '',
    dataDir: path.join(os.homedir(), '.jukan'),
    appDataDir: app.getPath('userData'),
    platformOrder: PLATFORM_ORDER,
  }
}

ipcMain.handle('settings:get', (e) => (isUiSender(e) ? appStatePayload() : null))
ipcMain.handle('settings:update', (e, patch) => {
  if (!isUiSender(e)) return null
  const clean = {}
  if (patch && typeof patch === 'object') {
    if (patch.hardwareDecode !== undefined) clean.hardwareDecode = patch.hardwareDecode
    if (patch.videoPopup !== undefined) clean.videoPopup = !!patch.videoPopup
    if (patch.closeToTray !== undefined) clean.closeToTray = !!patch.closeToTray
    if (patch.minimizeToTray !== undefined) clean.minimizeToTray = !!patch.minimizeToTray
    if (patch.autostart !== undefined) clean.autostart = !!patch.autostart
    if (patch.startPlatform !== undefined) clean.startPlatform = patch.startPlatform
    if (patch.precache !== undefined) clean.precache = !!patch.precache
    if (patch.preventSleep !== undefined) clean.preventSleep = !!patch.preventSleep
  }
  const before = appSettings.getAll()
  appSettings.update(clean)
  if (clean.autostart !== undefined && clean.autostart !== before.autostart) {
    const r = applyAutostart(clean.autostart)
    if (!r.ok) logger.error('ui', '设置开机自启失败', { error: r.error || '' })
  }
  if (clean.preventSleep !== undefined) syncSleepBlocker()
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
  app.relaunch()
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
  app.quit()
} else {
  app.on('second-instance', () => showWindow())
}

app.whenReady().then(async () => {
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
  })
  // 开机自启：以设置为准同步一次（安装路径变化时自动修正 autostart 条目；关掉时清掉残留文件）
  try {
    applyAutostart(!!appSettings.get('autostart'))
  } catch (_) {}
  // 素材预缓存轮转：清旧 preload，把上次 session 提升为本次 preload，再开空 session 采集本次。
  // 目录可在设置里改（appSettings.cacheDir），默认 userData/asset-cache。
  assetCache.rotate({ baseDir: appSettings.get('cacheDir') || undefined })
  // 优酷专属：先恢复 cookie 快照、把 x5sec 统一到 .youku.com，再创建窗口加载页面，
  // 保证验证通过后的状态在彻底杀后台再开时也能带上。失败不影响启动。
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
    const st = await ykKeep.start()
    logger.info('enhance', '优酷验证状态保活', {
      enabled: platformCfg.isOn('sessionKeep', 'youku'),
      restored: st && st.restored,
      promoted: st && st.promoted,
    })
    if (process.env.HUB_YK_DEBUG === '1') console.log('[youku-keep] ready', JSON.stringify(st))
  } catch (e) {
    logger.error('enhance', '优酷保活初始化失败', { error: String(e && e.message) })
    console.warn('[youku-keep] 初始化失败（忽略）:', e && e.message)
  }
  createWindow()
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
  logger.info('app', '聚看退出')
  logger.flushAll()
  console.log('[will-quit]')
})
