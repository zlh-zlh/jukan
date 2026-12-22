const $ = (s) => document.querySelector(s)

const ICONS = {
  tencent: 'tencent.png',
  iqiyi: 'iqiyi.png',
  youku: 'youku.png',
  bili: 'bili.svg',
  douyin: 'douyin.png',
}

const state = {
  platforms: [],
  current: null,
  url: '',
}

// 设置界面 / 日志状态
const LS = {
  open: false,
  state: null,
  lines: [],
  noteTimer: null,
  noteDefault: '',
  appState: null,
  cache: null,
  accounts: null,
  tab: 'general',
  library: { open: false, tab: 'watch', data: null, timer: null, sig: '', noteDefault: '' },
}

init()

async function init() {
  bindChrome()
  bindSettings()
  bindLibrary()
  window.hub.onOpenLibrary(() => {
    if (LS.open) closeSettings()
    openLibrary()
  })
  window.hub.onBoss((s) => {
    if (LS.library.open || LS.open) setNote(s && s.hidden ? '已隐身：按 Ctrl+Alt+H 或点托盘图标恢复' : '窗口已恢复')
  })

  const boot = await window.hub.boot()
  if (!boot) return
  state.platforms = boot.platforms
  state.current = boot.current

  renderBrands()

  window.hub.onState(onState)
  window.hub.onWinState((s) => {
    const b = $('#wmax')
    b.title = s.maximized ? '还原' : '最大化'
    b.classList.toggle('restored', !!s.maximized)
  })
  window.hub.onLogEntry((entry) => appendLogEntry(entry))
}

/* ------------------------------------------------------------ 渲染 */

function curPlatform() {
  return state.platforms.find((p) => p.id === state.current)
}

function renderBrands() {
  const box = $('#brands')
  box.innerHTML = ''
  const cur = state.platforms.find((p) => p.id === state.current)
  // 顶栏强调色跟随当前平台
  if (cur) document.documentElement.style.setProperty('--brand', cur.brand)
  for (const p of state.platforms) {
    const el = document.createElement('div')
    el.className = 'brand' + (p.id === state.current ? ' active' : '')
    el.dataset.id = p.id
    el.style.setProperty('--bc', p.brand)
    el.title = p.name
    const img = document.createElement('img')
    img.src = `../assets/icons/${ICONS[p.id] || p.id + '.png'}`
    img.alt = p.name
    el.appendChild(img)
    el.addEventListener('click', () => {
      if (LS.open) closeSettings()
      if (p.id === state.current) return
      state.current = p.id
      state.url = ''
      renderBrands()
      window.hub.switchPlatform(p.id)
    })
    box.appendChild(el)
  }
}

/* ------------------------------------------------------------ 状态同步 */

function onState(s) {
  if (s.current && s.current !== state.current) {
    state.current = s.current
    renderBrands()
  }
  state.url = s.url || ''
  $('#back').disabled = !s.canGoBack
  $('#forward').disabled = !s.canGoForward
  $('#reload').style.opacity = s.loading ? '0.45' : '1'

  renderFail(s)
}

/**
 * 加载失败页。主进程在检测到主框架加载失败时会把该平台视图隐藏，
 * 这一层才露得出来（WebContentsView 是原生层，压在 DOM 之上）。
 */
function renderFail(s) {
  const box = $('#errpage')
  if (!s.fail) {
    box.hidden = true
    return
  }
  const p = curPlatform()
  box.hidden = false
  $('#err-sub').textContent = [p ? p.name : '', s.fail.desc || 'ERR ' + s.fail.code]
    .filter(Boolean)
    .join(' · ')
}

/* ------------------------------------------------------------ 事件 */

function bindChrome() {
  $('#wmin').addEventListener('click', () => window.hub.minimize())
  $('#wmax').addEventListener('click', () => window.hub.maximize())
  $('#wclose').addEventListener('click', () => window.hub.close())

  $('#back').addEventListener('click', () => window.hub.back())
  $('#forward').addEventListener('click', () => window.hub.forward())
  $('#reload').addEventListener('click', () => window.hub.reload())
  $('#err-retry').addEventListener('click', () => {
    $('#errpage').hidden = true
    window.hub.reload()
  })
  $('#home').addEventListener('click', () => window.hub.home())
}

/* ------------------------------------------------------------ 设置界面 */

function bindSettings() {
  LS.noteDefault = $('#settings-note').textContent

  $('#settings-btn').addEventListener('click', () => {
    if (LS.open) closeSettings()
    else {
      if (LS.library.open) closeLibrary()
      openSettings()
    }
  })
  $('#settings-close').addEventListener('click', closeSettings)

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    if (LS.library.open) closeLibrary()
    else if (LS.open) closeSettings()
  })

  // 左侧分类切换（通用 / 播放 / 缓存 / 账号 / 快捷键 / 日志 / 关于）
  $('#settings-nav').addEventListener('click', (e) => {
    const b = e.target.closest('.nav-item')
    if (b && b.dataset.tab) showSettingsTab(b.dataset.tab)
  })

  // 日志记录设置：改动即保存并立即生效
  $('#log-enabled').addEventListener('change', (e) => patchLogs({ enabled: e.target.checked }))
  $('#log-level').addEventListener('change', (e) => patchLogs({ level: e.target.value }))
  $('#log-capture').addEventListener('change', (e) => patchLogs({ captureConsole: e.target.checked }))
  $('#log-maxfile').addEventListener('change', (e) => patchLogs({ maxFileKB: Number(e.target.value) }))
  $('#log-maxfiles').addEventListener('change', (e) => patchLogs({ maxFiles: Number(e.target.value) }))
  $('#log-retention').addEventListener('change', (e) => patchLogs({ retentionDays: Number(e.target.value) }))
  $('#log-cats').addEventListener('change', (e) => {
    const cat = e.target && e.target.dataset && e.target.dataset.cat
    if (cat) patchLogs({ categories: { [cat]: e.target.checked } })
  })

  // 维护操作
  $('#log-open').addEventListener('click', async () => {
    const r = await window.hub.logsOpenDir()
    if (r && r.ok === false) setNote('无法打开日志目录：' + (r.error || '未知原因'), true)
  })
  $('#log-export').addEventListener('click', async () => {
    const r = await window.hub.logsExport()
    if (!r) return
    if (r.path) {
      setNote('已导出：' + r.path + `（${r.files} 个文件，${fmtBytes(r.bytes)}）`)
      refreshLogPanel(false)
    } else if (r.error) {
      setNote('导出失败：' + r.error, true)
    }
  })
  $('#log-diag').addEventListener('click', async () => {
    const r = await window.hub.logsCopyDiag()
    if (r && r.ok) setNote('诊断信息已复制到剪贴板')
    else setNote('复制失败：' + ((r && r.error) || '未知原因'), true)
  })
  $('#log-clear').addEventListener('click', async () => {
    if (!window.confirm('确定清空全部日志文件？此操作不可撤销。')) return
    const st = await window.hub.logsClear()
    if (st) applyLogState(st)
    const lines = await window.hub.logsTail(200)
    LS.lines = Array.isArray(lines) ? lines.slice(-400) : []
    renderLogView(true)
    setNote('日志已清空')
  })

  // 通用：启动 / 窗口
  $('#start-platform').addEventListener('change', (e) => patchApp({ startPlatform: e.target.value }))
  $('#autostart').addEventListener('change', async (e) => {
    const st = await patchApp({ autostart: e.target.checked })
    if (st) setNote(e.target.checked ? '已开启开机自动启动' : '已关闭开机自动启动')
  })
  $('#minimize-to-tray').addEventListener('change', (e) => patchApp({ minimizeToTray: e.target.checked }))
  $('#start-minimized').addEventListener('change', (e) => patchApp({ startMinimized: e.target.checked }))

  // 播放
  $('#hw-decode').addEventListener('change', (e) => patchApp({ hardwareDecode: e.target.value }))
  $('#prefer-high-perf').addEventListener('change', (e) => patchApp({ preferHighPerfGpu: e.target.checked }))
  $('#disable-gpu').addEventListener('change', async (e) => {
    const st = await patchApp({ disableGpu: e.target.checked })
    if (st) setNote(e.target.checked ? '已关闭显卡加速（硬件解码同步关闭），重启聚看后生效' : '已重新启用显卡加速，重启聚看后生效')
  })
  $('#low-spec-mode').addEventListener('change', (e) => patchApp({ lowSpecMode: e.target.value }))
  $('#video-popup').addEventListener('change', (e) => patchApp({ videoPopup: e.target.checked }))
  $('#prevent-sleep').addEventListener('change', (e) => patchApp({ preventSleep: e.target.checked }))
  $('#app-relaunch').addEventListener('click', () => window.hub.appRelaunch())
  $('#resume-watch').addEventListener('change', (e) => patchApp({ autoResume: e.target.checked }))
  $('#client-jump').addEventListener('change', async (e) => {
    const st = await patchApp({ clientJump: e.target.checked })
    if (st) setNote(e.target.checked ? '已开启：客户端跳转由聚看接管' : '已关闭客户端跳转接管')
  })
  $('#global-hotkeys').addEventListener('change', async (e) => {
    const st = await patchApp({ globalHotkeys: e.target.checked })
    if (st) {
      const bad = Array.isArray(st.globalHotkeysFailed) ? st.globalHotkeysFailed : []
      setNote(e.target.checked ? (bad.length ? '部分热键被占用：' + bad.join('、') : '全局热键已开启') : '全局热键已关闭')
    }
  })
  $('#minibar-open').addEventListener('click', async () => {
    const r = await window.hub.minibarToggle()
    setNote(r && r.ok ? '迷你播放条已显示在屏幕右下角' : '无法打开迷你播放条')
  })
  $('#boss-try').addEventListener('click', async () => {
    const r = await window.hub.bossToggle()
    if (r && r.hidden) setNote('已隐身：按 Ctrl+Alt+H 或点托盘图标恢复')
  })

  // 缓存
  $('#precache').addEventListener('change', (e) => patchApp({ precache: e.target.checked }))

  // 关于：打开数据目录 / 恢复默认设置
  for (const btn of document.querySelectorAll('#settings-content button[data-dir]')) {
    btn.addEventListener('click', async () => {
      const r = await window.hub.appOpenDataDir(btn.dataset.dir)
      if (r && r.ok === false) setNote('无法打开目录：' + (r.error || '未知原因'), true)
    })
  }
  $('#reset-settings').addEventListener('click', async () => {
    if (!window.confirm('确定把设置恢复为默认值？\n会重置通用、播放、缓存开关；不会退出登录，也不会删除缓存、日志，并保留自定义缓存目录、存图/下载目录与上次停留的平台。')) return
    const st = await window.hub.settingsReset()
    if (st) applyAppState(st)
    await refreshLogPanel(true)
    setNote('已恢复默认设置')
  })

  // 账号：集中查看登录状态 / 去登录 / 退出登录
  $('#acct-refresh').addEventListener('click', async () => {
    await refreshAccounts()
    setNote('已刷新登录状态')
  })
  $('#acct-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]')
    if (!btn) return
    const id = btn.dataset.id
    if (btn.dataset.act === 'login') {
      closeSettings()
      window.hub.accountLogin(id)
    } else if (btn.dataset.act === 'logout') {
      const name = (LS.accounts || []).find((a) => a.id === id)
      if (!window.confirm(`确定退出${name ? '「' + name.name + '」' : '该平台'}的登录？\n将清除这个平台的登录状态与站点数据，不影响其他平台。`)) return
      const list = await window.hub.accountLogout(id)
      if (Array.isArray(list)) {
        LS.accounts = list
        renderAccounts()
      }
      setNote('已退出登录')
    }
  })

  // 缓存
  $('#cache-choose').addEventListener('click', async () => {
    const r = await window.hub.cacheChooseDir()
    if (!r || r.canceled) return
    if (r.error) {
      setNote('更改缓存目录失败：' + r.error, true)
      return
    }
    if (r.info) applyCacheInfo(r.info)
    setNote('缓存目录已更改：' + ((r.info && r.info.cacheDir) || ''))
  })
  $('#cache-open').addEventListener('click', async () => {
    const r = await window.hub.cacheOpenDir()
    if (r && r.ok === false) setNote('无法打开缓存目录：' + (r.error || '未知原因'), true)
  })
  $('#save-choose').addEventListener('click', async () => {
    const r = await window.hub.saveChooseDir()
    if (!r || r.canceled) return
    if (r.error) {
      setNote('更改存图与下载目录失败：' + r.error, true)
      return
    }
    await refreshAppSettings()
    setNote('存图与下载目录已改为：' + (r.saveDir || ''))
  })
  $('#save-open').addEventListener('click', async () => {
    const r = await window.hub.saveOpenDir()
    if (r && r.ok === false) setNote('无法打开存图与下载目录：' + (r.error || '未知原因'), true)
  })
  $('#save-reset').addEventListener('click', async () => {
    const st = await patchApp({ saveDir: '' })
    if (st) setNote('已恢复默认存图与下载目录')
  })
  $('#cache-refresh').addEventListener('click', async () => {
    await refreshCache()
    setNote('缓存占用已刷新')
  })
  $('#cache-clear-web').addEventListener('click', async () => {
    if (!window.confirm('确定清理网页缓存？\n会清掉各平台的网页/视频缓存，不会退出登录。')) return
    const info = await window.hub.cacheClearWeb()
    if (info) applyCacheInfo(info)
    setNote('网页缓存已清理')
  })
  $('#cache-clear-pre').addEventListener('click', async () => {
    if (!window.confirm('确定清理素材预缓存？\n下次启动时封面可能先空白一阵，随后会重新采集。')) return
    const info = await window.hub.cacheClearPrecache()
    if (info) applyCacheInfo(info)
    setNote('素材预缓存已清理')
  })
  $('#cache-clear-all').addEventListener('click', async () => {
    if (!window.confirm('确定清理全部缓存（网页缓存 + 素材预缓存）？\n不会影响登录状态与日志。')) return
    const info = await window.hub.cacheClearAll()
    if (info) applyCacheInfo(info)
    setNote('全部缓存已清理')
  })
}

async function openSettings() {
  if (LS.open) return
  LS.open = true
  $('#settings-panel').hidden = false
  try {
    window.hub.settingsVisible(true)
  } catch (_) {}
  showSettingsTab(LS.tab || 'general')
  await Promise.all([refreshLogPanel(true), refreshAppSettings(), refreshCache(), refreshAccounts()])
}

function showSettingsTab(tab) {
  const nav = $('#settings-nav')
  if (!nav) return
  const buttons = [...nav.querySelectorAll('.nav-item')]
  const ok = buttons.some((b) => b.dataset.tab === tab)
  if (!ok) tab = 'general'
  LS.tab = tab
  for (const b of buttons) b.classList.toggle('active', b.dataset.tab === tab)
  for (const p of document.querySelectorAll('#settings-content .pane')) {
    p.hidden = p.dataset.pane !== tab
  }
  const c = $('#settings-content')
  if (c) c.scrollTop = 0
  if (tab === 'logs') refreshLogPanel(false)
}

function closeSettings() {
  if (!LS.open) return
  LS.open = false
  $('#settings-panel').hidden = true
  try {
    window.hub.settingsVisible(false)
  } catch (_) {}
}

async function refreshLogPanel(reloadTail) {
  try {
    const st = await window.hub.logsState()
    if (st) applyLogState(st)
    if (reloadTail) {
      const lines = await window.hub.logsTail(200)
      LS.lines = Array.isArray(lines) ? lines.slice(-400) : []
      renderLogView(true)
    }
  } catch (_) {}
}

async function patchLogs(patch) {
  try {
    const st = await window.hub.logsUpdate(patch)
    if (st) applyLogState(st)
  } catch (_) {}
}

/* ------------------------------------------------------ 应用设置 / 账号 / 缓存 */

async function refreshAppSettings() {
  try {
    const st = await window.hub.settingsGet()
    if (st) applyAppState(st)
  } catch (_) {}
}

async function patchApp(patch) {
  try {
    const st = await window.hub.settingsUpdate(patch)
    if (st) {
      applyAppState(st)
      return st
    }
  } catch (_) {}
  return null
}

async function refreshCache() {
  try {
    const info = await window.hub.cacheInfo()
    if (info) applyCacheInfo(info)
  } catch (_) {}
}

async function refreshAccounts() {
  try {
    const list = await window.hub.accountsList()
    LS.accounts = Array.isArray(list) ? list : []
    renderAccounts()
  } catch (_) {}
}

function applyAppState(st) {
  if (!st) return
  LS.appState = st
  const s = st.settings || {}
  const disableGpu = !!s.disableGpu
  $('#video-popup').checked = s.videoPopup !== false
  $('#close-to-tray').checked = s.closeToTray !== false
  $('#minimize-to-tray').checked = !!s.minimizeToTray
  $('#start-minimized').checked = !!s.startMinimized
  $('#disable-gpu').checked = disableGpu
  // 关闭显卡加速时硬件解码不可选（后端也会强制写成 off，二者互斥）
  const hwSel = $('#hw-decode')
  hwSel.value = disableGpu ? 'off' : s.hardwareDecode || 'auto'
  hwSel.disabled = disableGpu
  hwSel.title = disableGpu ? '已关闭显卡加速，硬件解码同步关闭；先关掉「关闭显卡加速」才能调整' : ''
  // 优先高性能显卡只在 Windows 有意义
  const hpRow = $('#row-high-perf')
  if (hpRow) hpRow.hidden = st.platform !== 'win32'
  const hpEl = $('#prefer-high-perf')
  hpEl.checked = !disableGpu && !!s.preferHighPerfGpu
  hpEl.disabled = disableGpu
  $('#low-spec-mode').value = ['auto', 'on', 'off'].includes(s.lowSpecMode) ? s.lowSpecMode : 'auto'
  $('#autostart').checked = !!s.autostart
  const saveEl = $('#save-path')
  if (saveEl) {
    const isDefault = !!(st.saveDir && st.defaultSaveDir && st.saveDir === st.defaultSaveDir)
    saveEl.textContent = `${st.saveDir || '—'}${isDefault ? '（默认）' : ''} · 按平台分子文件夹存放`
  }
  $('#start-platform').value = s.startPlatform || 'last'
  $('#precache').checked = s.precache !== false
  $('#prevent-sleep').checked = s.preventSleep !== false
  const aDesc = $('#autostart-desc')
  if (aDesc && st.autostartPath) aDesc.title = st.autostartPath

  const g = st.gpu || {}
  const vd = g.videoDecode || 'unknown'
  let txt
  if (vd === 'enabled') txt = '当前：硬件解码已启用'
  else if (vd === 'disabled_software') txt = '当前：软件解码（未启用硬解）'
  else if (vd === 'disabled_off') txt = '当前：硬件解码已关闭'
  else if (vd === 'unavailable_software') txt = '当前：软件解码（环境不支持硬解）'
  else if (vd === 'unavailable_off') txt = '当前：硬解不可用'
  else txt = '当前状态：' + vd
  const va = g.va || {}
  const adapters = Array.isArray(g.adapters) ? g.adapters : []
  if (va.applicable) {
    if (!va.hasLibva) txt += ' · 未检测到 libva'
    else if (!va.drivers || !va.drivers.length) txt += ' · 未检测到 VA 驱动'
    else if (!va.renderNodes || !va.renderNodes.length) txt += ' · 未检测到 /dev/dri 渲染节点'
    else txt += ` · VA-API 就绪（${va.drivers.length} 个驱动）`
  } else if (adapters.length) {
    // Windows：列本机显卡（取自各官方客户端都会采集的 GPU 列表）
    txt += ' · 显卡：' + adapters.map((a) => a.label + (a.active ? '（当前）' : '')).join(' / ')
  }
  const ls = st.lowSpec || {}
  if (ls.gpuDisabled) txt += ' · 显卡加速：已关闭'
  if (ls.low) {
    txt += ' · 低资源模式：已启用' + (ls.reasons && ls.reasons.length ? '（' + ls.reasons.join('、') + '）' : '')
  } else if (ls.mode === 'auto' && ls.cores) {
    txt += ` · 低资源模式：未触发（${ls.cores} 核 / ${ls.memGB}GB）`
  }
  const hwEl = $('#hw-status')
  hwEl.textContent = txt
  hwEl.title = va.applicable && va.drivers && va.drivers.length ? 'VA 驱动：' + va.drivers.join(' / ') : ''
  $('#restart-bar').hidden = !st.restartNeeded
  $('#resume-watch').checked = s.autoResume !== false
  $('#client-jump').checked = s.clientJump !== false
  $('#global-hotkeys').checked = s.globalHotkeys !== false
  const hkEl = $('#hotkey-state')
  if (hkEl) {
    const bad = Array.isArray(st.globalHotkeysFailed) ? st.globalHotkeysFailed : []
    hkEl.textContent = bad.length ? '未注册（被占用）：' + bad.join('、') : ''
  }
  $('#about-line').textContent = `聚看 ${st.version} · Electron ${st.electron} · Chromium ${st.chromium} · ${st.platform}`
}

function applyCacheInfo(info) {
  if (!info) return
  LS.cache = info
  const pre = info.precache || {}
  const sum = (o) => Object.values(o || {}).reduce((a, b) => a + (Number(b) || 0), 0)
  $('#cache-path').textContent = `${info.cacheDir} · ${fmtBytes(pre.bytes)} · ${pre.files || 0} 个文件（上次 ${sum(pre.preload)} 张 / 本次 ${sum(pre.session)} 张）`
  $('#cache-size').textContent = `素材预缓存 ${fmtBytes(pre.bytes)} · 网页缓存 ${fmtBytes((info.web || {}).bytes || 0)} · 日志 ${fmtBytes((info.logs || {}).bytes || 0)} · 合计 ${fmtBytes(info.totalBytes)}`
}

function renderAccounts() {
  const box = $('#acct-list')
  if (!box) return
  const list = Array.isArray(LS.accounts) ? LS.accounts : []
  box.innerHTML = ''
  if (!list.length) {
    const d = document.createElement('div')
    d.className = 'acct-empty'
    d.textContent = '暂无账号信息'
    box.appendChild(d)
    return
  }
  for (const a of list) {
    const row = document.createElement('div')
    row.className = 'acct'
    const img = document.createElement('img')
    img.className = 'acct-icon'
    img.src = `../assets/icons/${ICONS[a.id] || a.id + '.png'}`
    img.alt = a.name
    const name = document.createElement('div')
    name.className = 'acct-name'
    name.textContent = a.name
    const badge = document.createElement('span')
    badge.className = 'acct-status ' + (a.loggedIn ? 'on' : 'off')
    badge.textContent = a.loggedIn ? '已登录' : '未登录'
    const actions = document.createElement('div')
    actions.className = 'acct-actions'
    const loginBtn = document.createElement('button')
    loginBtn.className = 'btn small' + (a.loggedIn ? '' : ' primary')
    loginBtn.dataset.act = 'login'
    loginBtn.dataset.id = a.id
    loginBtn.textContent = a.loggedIn ? '打开页面' : '去登录'
    actions.appendChild(loginBtn)
    if (a.loggedIn) {
      const outBtn = document.createElement('button')
      outBtn.className = 'btn small danger'
      outBtn.dataset.act = 'logout'
      outBtn.dataset.id = a.id
      outBtn.textContent = '退出'
      actions.appendChild(outBtn)
    }
    row.appendChild(img)
    row.appendChild(name)
    row.appendChild(badge)
    row.appendChild(actions)
    box.appendChild(row)
  }
}

/* ------------------------------------------------------------ 设置渲染 */

function applyLogState(st) {
  if (!st || !st.config) return
  LS.state = st
  const cfg = st.config

  $('#log-enabled').checked = !!cfg.enabled
  $('#log-capture').checked = !!cfg.captureConsole
  $('#log-level').value = cfg.level

  // 选项只建一次，避免用户操作时被重建打断
  const levelSel = $('#log-level')
  if (!levelSel.dataset.ready) {
    levelSel.innerHTML = ''
    for (const o of st.levels || []) {
      const opt = document.createElement('option')
      opt.value = o.id
      opt.textContent = o.label
      levelSel.appendChild(opt)
    }
    levelSel.dataset.ready = '1'
    levelSel.value = cfg.level
  }

  fillSelect('#log-maxfile', st.limits.maxFileKB, cfg.maxFileKB, (n) => (n < 1024 ? `${n} KB` : `${n / 1024} MB`))
  fillSelect('#log-maxfiles', st.limits.maxFiles, cfg.maxFiles, (n) => `${n} 个`)
  fillSelect('#log-retention', st.limits.retentionDays, cfg.retentionDays, (n) => `${n} 天`)

  // 分类开关
  const cats = $('#log-cats')
  if (!cats.dataset.ready) {
    cats.innerHTML = ''
    for (const c of st.categories || []) {
      const label = document.createElement('label')
      label.className = 'cat'
      label.title = c.desc || ''
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.dataset.cat = c.id
      const text = document.createElement('div')
      const name = document.createElement('div')
      name.className = 'cat-name'
      name.textContent = c.label
      const desc = document.createElement('div')
      desc.className = 'cat-desc'
      desc.textContent = c.desc || ''
      text.appendChild(name)
      text.appendChild(desc)
      label.appendChild(input)
      label.appendChild(text)
      cats.appendChild(label)
    }
    cats.dataset.ready = '1'
  }
  for (const input of cats.querySelectorAll('input[data-cat]')) {
    input.checked = cfg.categories ? cfg.categories[input.dataset.cat] !== false : true
  }

  // 路径与占用
  const files = st.files || []
  $('#log-path').textContent = `${st.dir} · ${files.length} 个文件 · ${fmtBytes(st.totalBytes)}`
  $('#log-view').classList.toggle('off', !cfg.enabled)
  updateLogMeta()
}

function fillSelect(sel, values, current, labelOf) {
  const el = $(sel)
  if (!el.dataset.ready) {
    el.innerHTML = ''
    for (const v of values || []) {
      const opt = document.createElement('option')
      opt.value = String(v)
      opt.textContent = labelOf(v)
      el.appendChild(opt)
    }
    el.dataset.ready = '1'
  }
  el.value = String(current)
}

function fmtBytes(n) {
  const v = Number(n) || 0
  if (v < 1024) return `${v} B`
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`
  return `${(v / 1024 / 1024).toFixed(2)} MB`
}

function setNote(text, isErr) {
  const el = $('#settings-note')
  if (!el) return
  el.textContent = text
  el.classList.toggle('err', !!isErr)
  if (LS.noteTimer) clearTimeout(LS.noteTimer)
  LS.noteTimer = setTimeout(() => {
    el.textContent = LS.noteDefault
    el.classList.remove('err')
    LS.noteTimer = null
  }, 5000)
}

/* ------------------------------------------------------------ 实时日志 */

function levelOfLine(line) {
  const m = /\[(ERROR|WARN|INFO|DEBUG)\s*\]/.exec(String(line || ''))
  return m ? m[1].toLowerCase() : ''
}

function makeLogLine(line) {
  const div = document.createElement('div')
  const lv = levelOfLine(line)
  div.className = 'log-line' + (lv ? ` lv-${lv}` : '')
  div.textContent = line
  return div
}

function renderLogView(scrollBottom) {
  const box = $('#log-view')
  box.textContent = ''
  if (!LS.lines.length) {
    const empty = document.createElement('div')
    empty.className = 'log-empty'
    empty.textContent = '暂无日志'
    box.appendChild(empty)
  } else {
    for (const line of LS.lines) box.appendChild(makeLogLine(line))
  }
  if (scrollBottom) box.scrollTop = box.scrollHeight
  updateLogMeta()
}

function updateLogMeta() {
  const meta = $('#log-meta')
  if (!meta) return
  const n = LS.lines.length
  meta.textContent = n ? `最近 ${n} 行` : ''
}

function appendLogEntry(entry) {
  if (!LS.open || !entry || !entry.line) return
  const box = $('#log-view')
  const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 24
  if (!LS.lines.length) box.textContent = ''
  LS.lines.push(entry.line)
  if (LS.lines.length > 400) LS.lines.splice(0, LS.lines.length - 400)
  if (box.childElementCount > 420) {
    renderLogView(stick)
    return
  }
  // 先把「暂无日志」占位去掉
  const empty = box.querySelector('.log-empty')
  if (empty) empty.remove()
  box.appendChild(makeLogLine(entry.line))
  if (stick) box.scrollTop = box.scrollHeight
  updateLogMeta()
}

/* ------------------------------------------------------------ 本地中心 */

function libDiv(cls) {
  const d = document.createElement('div')
  if (cls) d.className = cls
  return d
}

function libText(cls, text, title) {
  const d = libDiv(cls)
  d.textContent = text == null ? '' : String(text)
  if (title) d.title = title
  return d
}

function libIcon(platform) {
  const img = document.createElement('img')
  img.className = 'lib-icon'
  img.src = `../assets/icons/${ICONS[platform] || platform + '.png'}`
  img.alt = ''
  return img
}

function libPlatformName(id) {
  const p = state.platforms.find((x) => x.id === id)
  return p ? p.name : id || ''
}

function libEmpty(text) {
  return libText('lib-empty', text)
}

function libButton(cls, label, act, datasets) {
  const b = document.createElement('button')
  b.className = cls
  b.textContent = label
  b.dataset.libact = act
  if (datasets) for (const [k, v] of Object.entries(datasets)) if (v !== undefined && v !== null) b.dataset[k] = String(v)
  return b
}

function fmtDur(sec) {
  let v = Math.max(0, Math.floor(Number(sec) || 0))
  const h = Math.floor(v / 3600)
  const m = Math.floor((v % 3600) / 60)
  const s = v % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

function fmtAgo(ts) {
  const diff = Math.max(0, Date.now() - (Number(ts) || 0))
  const s = Math.floor(diff / 1000)
  if (s < 60) return '刚刚'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d} 天前`
  const dt = new Date(Number(ts) || Date.now())
  return `${dt.getMonth() + 1}-${dt.getDate()}`
}

function libProgress(ratio) {
  const wrap = libDiv('lib-progress')
  const bar = libDiv('lib-bar')
  const r = Math.max(0, Math.min(1, Number(ratio) || 0))
  bar.style.width = `${Math.round(r * 100)}%`
  wrap.appendChild(bar)
  return wrap
}

function bindLibrary() {
  LS.library.noteDefault = $('#library-note').textContent
  $('#library-btn').addEventListener('click', () => {
    if (LS.library.open) closeLibrary()
    else {
      if (LS.open) closeSettings()
      openLibrary()
    }
  })
  $('#library-close').addEventListener('click', closeLibrary)
  $('#lib-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('.lib-tab')
    if (b && b.dataset.tab) showLibraryTab(b.dataset.tab)
  })
  $('#lib-add-current').addEventListener('click', async () => {
    const r = await window.hub.libraryAddCurrent()
    if (r && r.ok) {
      setLibNote(r.added ? '已加入待看清单' : '这部已经在待看清单里了')
      await refreshLibrary()
    } else {
      setLibNote((r && r.error) || '当前页面不是视频页', true)
    }
  })
  $('#lib-clear-watch').addEventListener('click', async () => {
    if (!window.confirm('确定清空待看清单？')) return
    const d = await window.hub.libraryClearWatch()
    if (d) {
      LS.library.data = d
      renderLibrary(true)
    }
    setLibNote('待看清单已清空')
  })
  $('#lib-clear-history').addEventListener('click', async () => {
    if (!window.confirm('确定清空全部观看记录？清空后无法从上次位置续播。')) return
    const d = await window.hub.libraryClearHistory()
    if (d) {
      LS.library.data = d
      renderLibrary(true)
    }
    setLibNote('观看记录已清空')
  })
  $('#lib-clear-downloads').addEventListener('click', async () => {
    const d = await window.hub.libraryClearDownloads()
    if (d) {
      LS.library.data = d
      renderLibrary(true)
    }
    setLibNote('已清除结束的下载记录')
  })
  for (const id of ['#lib-watch-list', '#lib-history-list', '#lib-download-list']) {
    $(id).addEventListener('click', onLibraryListClick)
  }
}

async function openLibrary() {
  if (LS.library.open) return
  LS.library.open = true
  $('#library-panel').hidden = false
  try {
    window.hub.libraryVisible(true)
  } catch (_) {}
  showLibraryTab(LS.library.tab || 'watch')
  await refreshLibrary()
  if (LS.library.timer) clearInterval(LS.library.timer)
  LS.library.timer = setInterval(() => {
    refreshLibrary()
  }, 1000)
}

function closeLibrary() {
  if (!LS.library.open) return
  LS.library.open = false
  $('#library-panel').hidden = true
  if (LS.library.timer) {
    clearInterval(LS.library.timer)
    LS.library.timer = null
  }
  try {
    window.hub.libraryVisible(false)
  } catch (_) {}
}

function showLibraryTab(tab) {
  const nav = $('#lib-tabs')
  if (!nav) return
  const btns = [...nav.querySelectorAll('.lib-tab')]
  if (!btns.some((b) => b.dataset.tab === tab)) tab = 'watch'
  LS.library.tab = tab
  for (const b of btns) b.classList.toggle('active', b.dataset.tab === tab)
  for (const p of document.querySelectorAll('#library-panel .pane')) {
    p.hidden = p.dataset.libpane !== tab
  }
  const c = document.querySelector('#library-panel .lib-content')
  if (c) c.scrollTop = 0
}

function setLibNote(text, isErr) {
  const el = $('#library-note')
  if (!el) return
  el.textContent = text
  el.classList.toggle('err', !!isErr)
  if (LS.library.noteTimer) clearTimeout(LS.library.noteTimer)
  LS.library.noteTimer = setTimeout(() => {
    el.textContent = LS.library.noteDefault
    el.classList.remove('err')
    LS.library.noteTimer = null
  }, 5000)
}

async function refreshLibrary() {
  try {
    const d = await window.hub.libraryGet()
    if (d) {
      LS.library.data = d
      renderLibrary()
    }
  } catch (_) {}
}

function librarySignature(d) {
  const dl = (d.downloads || [])
    .map((t) => `${t.id}:${t.state}:${Math.round((t.receivedBytes || 0) / 1024)}:${Math.round((t.speed || 0) / 2048)}`)
    .join('|')
  return JSON.stringify({
    w: (d.watchlist || []).map((x) => `${x.key}:${x.title}:${x.addedAt}`),
    h: (d.history || []).map((x) => `${x.key}:${Math.floor(x.t || 0)}:${x.title}:${Math.floor((x.updatedAt || 0) / 10000)}`),
    d: dl,
    c: d.current,
  })
}

function renderLibrary(force) {
  const d = LS.library.data
  if (!d) return
  const sig = librarySignature(d)
  if (!force && sig === LS.library.sig) return
  LS.library.sig = sig
  $('#lib-count-watch').textContent = String((d.watchlist || []).length)
  $('#lib-count-history').textContent = String((d.history || []).length)
  $('#lib-count-downloads').textContent = String((d.downloads || []).length)
  renderWatch(d)
  renderHistory(d)
  renderDownloads(d)
}

function renderWatch(d) {
  const box = $('#lib-watch-list')
  if (!box) return
  box.textContent = ''
  const list = d.watchlist || []
  const hist = new Map((d.history || []).map((x) => [x.key, x]))
  if (!list.length) {
    box.appendChild(libEmpty('待看清单还是空的：在视频页点右键「加入待看清单」，或点上面的「把当前页加入待看」'))
    return
  }
  for (const it of list) {
    const rec = hist.get(it.key)
    const row = libDiv('lib-item')
    row.appendChild(libIcon(it.platform))
    const main = libDiv('lib-main')
    main.appendChild(libText('lib-title', it.title || it.url, it.title || it.url))
    let sub = `${libPlatformName(it.platform)} · 加入于 ${fmtAgo(it.addedAt)}`
    if (rec && rec.t >= 5) sub += ` · 上次看到 ${fmtDur(rec.t)}${rec.d > 1 ? ' / ' + fmtDur(rec.d) : ''}`
    main.appendChild(libText('lib-sub', sub))
    if (rec && rec.d > 1) main.appendChild(libProgress(rec.t / rec.d))
    row.appendChild(main)
    const acts = libDiv('lib-actions')
    const canResume = !!(rec && rec.t >= 5)
    acts.appendChild(
      libButton('btn small' + (canResume ? ' primary' : ''), canResume ? '继续看' : '打开', 'open', {
        platform: it.platform,
        url: it.url,
        resume: canResume ? '1' : '',
      }),
    )
    acts.appendChild(libButton('btn small', '移除', 'removeWatch', { key: it.key }))
    row.appendChild(acts)
    box.appendChild(row)
  }
}

function renderHistory(d) {
  const box = $('#lib-history-list')
  if (!box) return
  box.textContent = ''
  const list = d.history || []
  if (!list.length) {
    box.appendChild(libEmpty('还没有观看记录：在聚看里看过视频后，会自动记在这里'))
    return
  }
  for (const it of list) {
    const row = libDiv('lib-item')
    row.appendChild(libIcon(it.platform))
    const main = libDiv('lib-main')
    main.appendChild(libText('lib-title', it.title || it.url, it.title || it.url))
    const dur = it.d > 1 ? ` / ${fmtDur(it.d)}` : ''
    main.appendChild(
      libText('lib-sub', `${libPlatformName(it.platform)} · 看到 ${fmtDur(it.t)}${dur} · ${fmtAgo(it.updatedAt)}`),
    )
    if (it.d > 1) main.appendChild(libProgress(it.t / it.d))
    row.appendChild(main)
    const acts = libDiv('lib-actions')
    acts.appendChild(libButton('btn small primary', '继续看', 'resumeHistory', { platform: it.platform, url: it.url, resume: '1' }))
    acts.appendChild(libButton('btn small', '删除', 'removeHistory', { key: it.key }))
    row.appendChild(acts)
    box.appendChild(row)
  }
}

function dlStateText(t) {
  switch (t.state) {
    case 'progressing':
      return '下载中'
    case 'paused':
      return '已暂停'
    case 'completed':
      return '已完成'
    case 'cancelled':
      return '已取消'
    case 'interrupted':
      return '已中断'
    default:
      return t.state || '未知状态'
  }
}

function renderDownloads(d) {
  const box = $('#lib-download-list')
  if (!box) return
  box.textContent = ''
  const list = d.downloads || []
  if (!list.length) {
    box.appendChild(libEmpty('没有下载记录：网页发起的下载、另存的图片都会出现在这里'))
    return
  }
  for (const t of list) {
    const row = libDiv('lib-item')
    row.appendChild(libIcon(t.platform))
    const main = libDiv('lib-main')
    main.appendChild(libText('lib-title', t.name || '未命名文件', t.savePath || t.name || ''))
    const total = Number(t.totalBytes) || 0
    const got = Number(t.receivedBytes) || 0
    let sub = `${dlStateText(t)} · ${libPlatformName(t.platform)}`
    if (total > 0) sub += ` · ${fmtBytes(got)} / ${fmtBytes(total)}`
    else if (got > 0) sub += ` · ${fmtBytes(got)}`
    if (t.state === 'progressing' && t.speed > 0) sub += ` · ${fmtBytes(t.speed)}/s`
    if (t.state === 'progressing' || t.state === 'paused') {
      const ratio = total > 0 ? got / total : 0
      sub += total > 0 ? ` · ${Math.min(100, Math.floor(ratio * 100))}%` : ''
    }
    main.appendChild(libText('lib-sub', sub))
    if (total > 0 && (t.state === 'progressing' || t.state === 'paused')) {
      main.appendChild(libProgress(got / total))
    }
    row.appendChild(main)
    const acts = libDiv('lib-actions')
    if (t.state === 'progressing') {
      acts.appendChild(libButton('btn small', '暂停', 'dlPause', { id: t.id }))
      acts.appendChild(libButton('btn small danger', '取消', 'dlCancel', { id: t.id }))
    } else if (t.state === 'paused') {
      acts.appendChild(libButton('btn small primary', '继续', 'dlResume', { id: t.id }))
      acts.appendChild(libButton('btn small danger', '取消', 'dlCancel', { id: t.id }))
    } else if (t.state === 'completed') {
      acts.appendChild(libButton('btn small', '打开文件', 'dlOpenFile', { id: t.id }))
      acts.appendChild(libButton('btn small', '文件夹', 'dlOpenDir', { id: t.id }))
      acts.appendChild(libButton('btn small', '移除', 'dlRemove', { id: t.id }))
    } else {
      if (t.savePath) acts.appendChild(libButton('btn small', '文件夹', 'dlOpenDir', { id: t.id }))
      acts.appendChild(libButton('btn small', '移除', 'dlRemove', { id: t.id }))
    }
    if (t.state === 'interrupted') {
      main.appendChild(libText('lib-sub', '上次退出时任务未完成，无法继续；请移除记录后重新下载'))
    }
    row.appendChild(acts)
    box.appendChild(row)
  }
}

async function onLibraryListClick(e) {
  const dlBtn = e.target.closest('button[data-libact^="dl"]')
  if (dlBtn) {
    const map = { dlPause: 'pause', dlResume: 'resume', dlCancel: 'cancel', dlOpenFile: 'openFile', dlOpenDir: 'openDir', dlRemove: 'remove' }
    const action = map[dlBtn.dataset.libact]
    if (!action) return
    const r = await window.hub.downloadAction(dlBtn.dataset.id, action)
    if (r && r.ok === false) setLibNote('操作失败：' + (r.error || '未知原因'), true)
    await refreshLibrary()
    return
  }
  const btn = e.target.closest('button[data-libact]')
  if (!btn) return
  const act = btn.dataset.libact
  if (act === 'open' || act === 'resumeHistory') {
    const item = { platform: btn.dataset.platform, url: btn.dataset.url, resume: btn.dataset.resume === '1' }
    const r = await window.hub.libraryOpen(item)
    if (r && r.ok) closeLibrary()
    else setLibNote((r && r.error) || '打开失败', true)
  } else if (act === 'removeWatch') {
    const d = await window.hub.libraryRemoveWatch(btn.dataset.key)
    if (d) {
      LS.library.data = d
      renderLibrary(true)
    }
    setLibNote('已从待看清单移除')
  } else if (act === 'removeHistory') {
    const d = await window.hub.libraryRemoveHistory(btn.dataset.key)
    if (d) {
      LS.library.data = d
      renderLibrary(true)
    }
    setLibNote('已删除该条记录')
  }
}
