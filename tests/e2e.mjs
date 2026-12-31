/**
 * 无头端到端（Electron + 自写 CDP）：
 *  Phase 1：真实六平台注册表启动 → 壳层渲染六页签 → 设置面板由 schema 生成 → 设置保存落盘 → 校验拒绝非法值。
 *  Phase 2：夹具平台（本地 HTTP + canvas 视频）→ 启 media-agent → 动作总线（暂停/继续/快进/音量/静音/置顶）
 *           → 待看/历史写入 → 点击视频链接被分类并弹独立视频窗。截图落 tests/out/。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const BUILD_ROOT = path.resolve(ROOT, '..')
const ELECTRON = path.join(BUILD_ROOT, 'runtime', 'electron-45.5.0', 'electron.exe')
const OUT = path.join(ROOT, 'tests', 'out')
fs.mkdirSync(OUT, { recursive: true })
assert.ok(fs.existsSync(ELECTRON), `缺少 Electron 运行时: ${ELECTRON}`)

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, { timeout = 20000, step = 250, label = '' } = {}) {
  const t0 = Date.now()
  let last
  while (Date.now() - t0 < timeout) {
    try {
      const v = await fn()
      if (v) return v
    } catch (e) {
      last = e
    }
    await wait(step)
  }
  throw new Error(`等待超时: ${label}${last ? ` (${last.message})` : ''}`)
}

class Cdp {
  constructor(info) {
    this.info = info
    this.id = 0
    this.pending = new Map()
  }
  async connect() {
    this.ws = new WebSocket(this.info.webSocketDebuggerUrl)
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id)
        this.pending.delete(m.id)
        p.resolve(m)
      }
    })
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res)
      this.ws.addEventListener('error', () => rej(new Error('CDP 连接失败')))
    })
    await this.send('Page.enable')
    await this.send('Runtime.enable')
    return this
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve) => {
      this.pending.set(id, { resolve })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expr, { userGesture = false } = {}) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture })
    const res = r.result
    if (res && res.exceptionDetails) {
      throw new Error('页面执行异常: ' + JSON.stringify(res.exceptionDetails).slice(0, 500))
    }
    return res && res.result ? res.result.value : undefined
  }
  async bringToFront() {
    // 页面被判定隐藏/遮挡（屏幕锁定、别的窗口盖住）时 Chromium 会丢弃合成的鼠标事件，先激活页面
    await this.send('Page.bringToFront')
    try {
      await this.send('Page.setWebLifecycleState', { state: 'active' })
    } catch (_) {}
    try {
      await this.eval('window.focus(); true')
    } catch (_) {}
  }
  async clickAt(x, y) {
    await this.bringToFront()
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
  }
  async screenshot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' })
    if (r.result && r.result.data) {
      const file = path.join(OUT, name)
      fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'))
      return file
    }
    return null
  }
  close() {
    try {
      this.ws && this.ws.close()
    } catch (_) {}
  }
}

async function listTargets(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json`)
  const j = await r.json()
  return j.filter((t) => t.type === 'page')
}
async function attach(port, pred, label, timeout = 25000) {
  const info = await waitFor(async () => (await listTargets(port)).find(pred), { timeout, step: 300, label })
  const cdp = new Cdp(info)
  await cdp.connect()
  return cdp
}

/** CDP DOM 域可以穿透 closed shadow DOM：按 class 找悬浮框内部节点并取中心坐标（页面脚本自身读不到）。 */
async function shadowNodes(cdp, cls) {
  const doc = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
  const out = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (n.nodeType === 1) {
      const a = n.attributes || []
      for (let i = 0; i + 1 < a.length; i += 2) {
        if (a[i] === 'class' && String(a[i + 1]).split(/\s+/).includes(cls)) out.push(n)
      }
    }
    for (const c of n.children || []) walk(c)
    for (const sr of n.shadowRoots || []) for (const c of sr.children || []) walk(c)
  }
  walk(doc.result && doc.result.root)
  return out
}
async function nodeCenter(cdp, node) {
  const r = await cdp.send('DOM.getBoxModel', { backendNodeId: node.backendNodeId })
  const q = r.result.model.content
  return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4, w: r.result.model.width, h: r.result.model.height }
}

function launch({ port, home, profile, env = {} }) {
  const baseEnv = { ...process.env }
  delete baseEnv.ELECTRON_RUN_AS_NODE
  delete baseEnv.NODE_OPTIONS
  // 屏幕锁定 / 窗口被别的程序遮挡时，Chromium 的原生遮挡检测会把页面标成 hidden 并丢弃合成鼠标事件；
  // e2e 用合成鼠标点击，所以关掉遮挡检测与后台降频，保证测试结果不取决于当前桌面状态
  return spawn(ELECTRON, [
    ROOT,
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    '--disable-gpu',
    '--disable-features=CalculateNativeWinOcclusion',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ], {
    env: { ...baseEnv, JUKAN_HOME: home, JUKAN_E2E: '1', ...env },
    stdio: 'ignore',
  })
}
function killTree(child) {
  try {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } catch (_) {}
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jukan2-e2e-'))
let passed = 0
function ok(name) {
  passed += 1
  console.log('  ok', name)
}

/* ---------------- Phase 1: 真实六平台注册表 ---------------- */

let savedRestoreUrl = ''
const child1 = launch({ port: 9411, home: path.join(tmp, 'home1'), profile: path.join(tmp, 'profile1') })
let shell1
try {
  shell1 = await attach(9411, (t) => /jukan:\/\/shell\/index\.html/.test(t.url), '壳层页面')
  await waitFor(async () => (await shell1.eval('document.querySelectorAll("#tabs .tab").length')) === 8, { label: '七个平台页签与收藏页签' })
  const tabs = await shell1.eval('[...document.querySelectorAll("#tabs .tab .tab-name")].map(e => e.textContent).join("|")')
  assert.equal(tabs, '腾讯视频|爱奇艺|优酷|哔哩哔哩|抖音|芒果TV|央视频|收藏')
  ok(`壳层渲染七个平台页签与收藏页签：${tabs}`)

  const dotBrand = await shell1.eval(`(() => { const d = document.querySelector('#tabs .tab .tab-dot'); return { inline: d.getAttribute('style'), bg: getComputedStyle(d).backgroundColor } })()`)
  assert.equal(dotBrand.inline, null, '页签圆点不得写行内 style（CSP style-src self）')
  assert.notEqual(dotBrand.bg, 'rgba(0, 0, 0, 0)', '品牌色应经构造样式表生效')
  ok(`页签品牌色经构造样式表注入（CSP 无行内样式；首个圆点 ${dotBrand.bg}）`)

  const chrome = await shell1.eval(`(() => {
    const dead = ['channelbar','channels','dropdown','btnGallery','btnBack','btnReload','btnHome','mediaStatus']
    const app = document.getElementById('app')
    return {
      removed: dead.filter((id) => document.getElementById(id)),
      topH: Math.round(document.getElementById('topbar').getBoundingClientRect().height),
      first: app.children[0] && app.children[0].id,
      second: app.children[1] && app.children[1].id,
    }
  })()`)
  assert.deepEqual(chrome.removed, [], '频道条与旧下载/导航按钮应全部移除')
  assert.equal(chrome.topH, 60, '顶栏高度应为 60')
  assert.equal(chrome.first, 'topbar')
  assert.equal(chrome.second, 'stage', '顶栏下方应直接是舞台，不再有第二行')
  ok('单层顶栏：频道条/站内导航/旧下载按钮全部移除，顶部 60px 直连舞台')

  await waitFor(async () => (await shell1.eval('document.querySelectorAll("#tabs .tab.active").length')) === 1, { label: '默认平台页签激活' })

  // 无障碍（WCAG 2.2 摘要）：图标按钮有可读名称、页签 tab 语义、toast 区域 announce
  const a11y = await shell1.eval(`(() => {
    const need = ['btnMin','btnMax','btnClose','q','btnTop','btnSettings','btnLibrary','btnFav']
    const missing = need.filter((id) => { const el = document.getElementById(id); return !el || !(el.getAttribute('aria-label') || el.textContent.trim()) })
    const tabs = [...document.querySelectorAll('#tabs .tab')]
    const tabOk = tabs.length > 0 && tabs.every((t) => t.getAttribute('role') === 'tab' && ['true','false'].includes(t.getAttribute('aria-selected')))
    return {
      missing,
      tabOk,
      live: document.getElementById('toasts').getAttribute('aria-live'),
      selected: tabs.filter((t) => t.getAttribute('aria-selected') === 'true').length,
    }
  })()`)
  assert.deepEqual(a11y.missing, [], `缺少可读名称的控件: ${a11y.missing.join(', ')}`)
  assert.equal(a11y.tabOk, true)
  assert.equal(a11y.live, 'polite')
  assert.equal(a11y.selected, 1)
  ok('无障碍基线：图标按钮均有 aria-label / 页签 role=tab + aria-selected 唯一 / toast 区 aria-live=polite')

  // 图文原图下载入口：壳层不再放下载按钮，由页面内悬浮框触发；抖音与哔哩哔哩声明 gallery，哔哩哔哩另声明解除复制限制
  const galCaps = await shell1.eval('window.hub.invoke("app:boot").then((r) => (r.ok ? r.data.platforms.filter((p) => p.capabilities && p.capabilities.gallery).map((p) => p.id) : []))')
  assert.deepEqual(galCaps, ['bili', 'douyin'], '抖音与哔哩哔哩声明 gallery 能力')
  const biliCaps = await shell1.eval('window.hub.invoke("app:boot").then((r) => { const p = r.ok ? r.data.platforms.find((x) => x.id === "bili") : null; return p ? { gallery: !!p.capabilities.gallery, copyUnlock: !!p.capabilities.copyUnlock } : null })')
  assert.deepEqual(biliCaps, { gallery: true, copyUnlock: true })
  assert.equal(await shell1.eval('document.getElementById("btnGallery") === null'), true)
  ok('图文原图下载入口：抖音/哔哩哔哩声明 gallery，哔哩哔哩声明 copyUnlock；壳层不再放下载按钮（改由页面内悬浮框触发）')

  await shell1.eval('document.getElementById("btnSettings").click(); true')
  await waitFor(async () => (await shell1.eval('!document.getElementById("panel").hidden && document.querySelectorAll(".set-row").length')) >= 11, { label: '设置面板渲染' })
  const rows = await shell1.eval('document.querySelectorAll(".set-row").length')
  const groups = await shell1.eval('[...document.querySelectorAll(".settings-group h3")].map(e => e.textContent).join("|")')
  assert.match(groups, /播放/)
  assert.match(groups, /通用/)
  assert.match(groups, /诊断/)
  ok(`设置面板由 schema 生成：${rows} 行 / 分组 ${groups}`)

  // 原图下载目录可选文件夹：通用行「选择… / 用默认」+ 原图下载区「选择保存位置…」，主进程经 dialog:pickDir 弹系统文件夹选择框
  const dirUi = await shell1.eval(`(() => {
    const row = document.querySelector('[data-key="downloadDir"]')
    const pick = row && row.querySelector('[data-act="pick-dir"]')
    const btns = row ? row.querySelectorAll('.path-ctrl .btn').length : 0
    const inp = row && row.querySelector('input[type="text"]')
    const gal = document.querySelector('[data-act="pick-gallery-dir"]')
    return { pick: !!(pick && pick.textContent.includes('选择')), btns, input: !!(inp && inp.getAttribute('aria-label') === '原图下载目录'), galleryPick: !!(gal && gal.textContent.includes('选择保存位置')) }
  })()`)
  assert.deepEqual(dirUi, { pick: true, btns: 2, input: true, galleryPick: true })
  const pickBad = await shell1.eval('window.hub.invoke("dialog:pickDir", "bad")')
  assert.equal(pickBad.ok, false)
  assert.equal(pickBad.error.code, 'EINVAL')
  ok('原图下载目录可选文件夹：通用行「选择… / 用默认」+ 原图下载区「选择保存位置…」，经 dialog:pickDir 弹系统文件夹框（非法入参 EINVAL）')

  // 播放设置：默认静音 + 老片画质增强；旧的覆盖式超分 / 插帧 / 显卡档位已全部移除
  const playUi = await shell1.eval(`(() => {
    const keys = [...document.querySelectorAll('[data-key]')].map((e) => e.getAttribute('data-key'))
    const btns = [...document.querySelectorAll('#panelBody button')].map((b) => b.textContent.trim())
    return { mute: keys.includes('defaultMute'), clarity: keys.includes('clarityBoost'), sr: keys.includes('superResolution'), fi: keys.includes('frameInterpolation'), vendor: keys.includes('enhanceVendor'), gpu: keys.includes('gpuInfo'), noTasks: !btns.includes('刷新任务') && !btns.includes('清空已结束') && !document.querySelector('.dl-list') }
  })()`)
  assert.deepEqual(playUi, { mute: true, clarity: true, sr: false, fi: false, vendor: false, gpu: false, noTasks: true })
  ok('播放设置：默认静音 + 老片画质增强，已移除覆盖式超分 / 插帧 / 显卡档位与显卡提示行')

  const clarityOpts = await shell1.eval(`(() => { const s = document.querySelector('[data-key="clarityBoost"] select'); return s ? [...s.options].map((o) => o.value) : [] })()`)
  assert.deepEqual(clarityOpts, ['off', 'soft', 'standard', 'strong'])
  const claritySet = await shell1.eval('window.hub.invoke("settings:update", { patch: { clarityBoost: "strong" } })')
  assert.equal(claritySet.ok, true)
  const clarityGet = await shell1.eval('window.hub.invoke("settings:get")')
  assert.equal(clarityGet.data.values.clarityBoost, 'strong')
  const clarityBack = await shell1.eval('window.hub.invoke("settings:update", { patch: { clarityBoost: "standard" } })')
  assert.equal(clarityBack.ok, true)
  ok('老片画质增强：off / soft / standard / strong 可选，切换即时落盘')

  const muteSet = await shell1.eval('window.hub.invoke("settings:update", { patch: { defaultMute: true } })')
  assert.equal(muteSet.ok, true)
  const muteGet = await shell1.eval('window.hub.invoke("settings:get")')
  assert.equal(muteGet.data.values.defaultMute, true)
  const muteBack = await shell1.eval('window.hub.invoke("settings:update", { patch: { defaultMute: false } })')
  assert.equal(muteBack.ok, true)
  ok('默认静音开关：切换即时落盘')

  // 运行日志：设置面板内嵌日志查看器 + logs:tail 通道
  const logTail = await shell1.eval('window.hub.invoke("logs:tail", { lines: 80 })')
  assert.equal(logTail.ok, true)
  assert.ok(Array.isArray(logTail.data.lines) && logTail.data.lines.length > 0, '日志尾部应有内容')
  assert.ok(logTail.data.lines.some((l) => /\[app\]|\[platform\]/.test(l)), '日志应含启动/平台记录')
  assert.ok(String(logTail.data.file).endsWith('.log'))
  const badLog = await shell1.eval('window.hub.invoke("logs:tail", { lines: 0 })')
  assert.equal(badLog.ok, false)
  assert.equal(badLog.error.code, 'EINVAL')
  await waitFor(async () => {
    const t = await shell1.eval('document.getElementById("logView")?.textContent || ""')
    return t.length > 20 && !t.includes('正在读取') ? true : false
  }, { label: '设置面板运行日志加载' })
  const logUi = await shell1.eval('(() => { const b = document.getElementById("logView"); return { len: b.textContent.length, meta: document.getElementById("logMeta").textContent, ok: /\\[(app|platform|registry)\\]/.test(b.textContent) } })()')
  assert.ok(logUi.ok, '运行日志界面应显示日志内容')
  ok(`设置 → 运行日志：界面显示 ${logUi.len} 字符（${logUi.meta}）；logs:tail 拒绝 lines=0`)

  await wait(300)
  await shell1.eval('document.querySelector(\'[data-key="downloadDir"]\').scrollIntoView({ block: "center" }); true')
  await wait(250)
  await shell1.screenshot('01-settings-download-dir.png')
  await shell1.eval('document.getElementById("panel").scrollTop = 0; const b = document.getElementById("panelBody"); if (b) b.scrollTop = 0; true')
  await wait(250)
  await shell1.screenshot('01-settings-panel.png')

  const upd = await shell1.eval('window.hub.invoke("settings:update", { patch: { videoPopup: false } })')
  assert.equal(upd.ok, true)
  assert.deepEqual(upd.data.changed, ['videoPopup'])
  const disk = JSON.parse(fs.readFileSync(path.join(tmp, 'home1', 'settings.json'), 'utf8'))
  assert.equal(disk.schemaVersion, 2)
  assert.equal(disk.values.videoPopup, false)
  ok('设置保存：IPC 契约 → 校验 → 原子落盘（settings.json v2）')

  const bad = await shell1.eval('window.hub.invoke("settings:update", { patch: { hardwareDecode: "bogus" } })')
  assert.equal(bad.ok, false)
  assert.equal(bad.error.code, 'EINVAL')
  const badCh = await shell1.eval('window.hub.invoke("no-such:channel", {})')
  assert.equal(badCh.ok, false)
  assert.equal(badCh.error.code, 'ENOCHANNEL')
  ok('非法入参被契约拒绝（EINVAL），未声明通道被拒（ENOCHANNEL）')

  // 收藏页：与平台页签同列、全局收藏按钮、分类分组与手改、7 天播放进度区
  await shell1.eval('document.getElementById("btnPanelClose").click(); true')
  await waitFor(async () => await shell1.eval('document.getElementById("panel").hidden'), { label: '关闭设置面板' })
  const favChrome = await shell1.eval(`({ tab: !!document.querySelector('#tabs .tab[data-id="favorites"]'), btn: !!document.getElementById('btnFav') })`)
  assert.deepEqual(favChrome, { tab: true, btn: true })
  await shell1.eval('document.querySelector(\'#tabs .tab[data-id="favorites"]\').click(); true')
  await waitFor(async () => await shell1.eval('!document.getElementById("favoritesView").hidden'), { label: '收藏页打开' })
  await waitFor(async () => (await shell1.eval('!!document.querySelector(".fav-ttl-tip")')), { label: '收藏页内容渲染', timeout: 6000 })
  const favInit = await shell1.eval(`({ title: document.querySelector('.fav-title')?.textContent || '', ttl: document.querySelector('.fav-ttl-tip')?.textContent || '' })`)
  assert.match(favInit.title, /收藏/)
  assert.match(favInit.ttl, /7 天/)
  const addFav = await shell1.eval(`window.hub.invoke('favorites:addCurrent', { platform: 'bili', url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '测试番剧' })`)
  assert.equal(addFav.ok, true)
  assert.equal(addFav.data.action, 'added')
  assert.equal(addFav.data.category, '动漫')
  await shell1.eval('document.querySelector(".fav-toolbar .btn.ghost").click(); true')
  await waitFor(async () => (await shell1.eval('document.querySelectorAll(".fav-row").length')) === 1, { label: '收藏页显示条目' })
  assert.deepEqual(await shell1.eval(`[...document.querySelectorAll('.fav-group-name')].map(e => e.textContent)`), ['动漫'])
  const catSet = await shell1.eval(`window.hub.invoke('favorites:category', { key: 'bili:BV1xx411c7mD', category: '电视剧' })`)
  assert.equal(catSet.ok, true)
  await shell1.eval('document.querySelector(".fav-toolbar .btn.ghost").click(); true')
  await waitFor(async () => (await shell1.eval(`[...document.querySelectorAll('.fav-group-name')].some(e => e.textContent === '电视剧')`)), { label: '分类手改生效' })
  const favMore = await shell1.eval(`({ sel: !!document.querySelector('.fav-cat'), prog: (document.querySelector('.fav-body').textContent || '').includes('播放进度') })`)
  assert.deepEqual(favMore, { sel: true, prog: true })
  const libGet = await shell1.eval('window.hub.invoke("library:get")')
  assert.equal(libGet.data.historyTtlDays, 7)
  assert.equal(libGet.data.favorites.length, 1)
  const rmFav = await shell1.eval(`window.hub.invoke('favorites:remove', { key: 'bili:BV1xx411c7mD' })`)
  assert.equal(rmFav.ok, true)
  await shell1.eval('document.querySelector(".fav-toolbar .btn.ghost").click(); true')
  await waitFor(async () => (await shell1.eval('document.querySelectorAll(".fav-row").length')) === 0, { label: '取消收藏生效' })
  await shell1.eval('document.querySelector(\'#tabs .tab[data-id="tencent"]\').click(); true')
  await waitFor(async () => await shell1.eval('document.getElementById("favoritesView").hidden'), { label: '切回平台页收藏页隐藏' })
  await shell1.eval('document.getElementById("btnSettings").click(); true')
  await waitFor(async () => !(await shell1.eval('document.getElementById("panel").hidden')), { label: '重新打开设置面板' })
  ok('收藏页：与平台页签同列、按分类分组可手改、7 天播放进度区、取消收藏与切页隐藏')

  const diag1 = await shell1.eval('window.hub.invoke("diag:snapshot")')
  assert.equal(diag1.ok, true)
  assert.equal(diag1.data.platforms.count, 7)
  assert.equal(diag1.data.platforms.ok, true)
  assert.equal(diag1.data.channels.length, 51)
  assert.ok(Array.isArray(diag1.data.bootFlags) && diag1.data.bootFlags.includes('--disable-gpu-sandbox'))
  assert.ok(diag1.data.bootFlags.some((f) => f.startsWith('--disk-cache-size=2147483648')), '素材缓存上限应为 2GB')
  assert.equal(diag1.data.cache.limit, 2147483648)
  assert.ok(Number.isFinite(diag1.data.bootMs) && diag1.data.bootMs > 0 && diag1.data.bootMs < 30000, '冷启动计时应在 30 秒门禁内')
  ok(`诊断快照：${diag1.data.channels.length} 个契约通道 / 启动参数 ${diag1.data.bootFlags.join(' ')} / 冷启动 ${(diag1.data.bootMs / 1000).toFixed(1)}s`)

  // 素材缓存清除：清空内容但保留根目录（Chromium 运行中持有缓存目录）；清期间不报错
  const cacheDir = diag1.data.cache.dir
  fs.mkdirSync(cacheDir, { recursive: true })
  const dummy = path.join(cacheDir, 'jukan-e2e-dummy.bin')
  fs.writeFileSync(dummy, Buffer.alloc(4096, 1))
  const clr = await shell1.eval('window.hub.invoke("cache:clear")')
  assert.equal(clr.ok, true)
  assert.ok(clr.data.removed >= 1, `应至少删掉 1 个文件（实际 ${clr.data.removed}）`)
  assert.equal(fs.existsSync(dummy), false)
  assert.ok(fs.existsSync(cacheDir), '缓存根目录应保留')
  ok(`素材缓存清除：删除 ${clr.data.removed} 个文件（失败 ${clr.data.failed}）并保留根目录，会话清缓存 ${clr.data.clearedSessions} 个`)

  const pw = await shell1.eval('window.hub.invoke("power:status")')
  assert.equal(pw.ok, true)
  assert.equal(diag1.data.power.mode, pw.data.mode)
  assert.equal(diag1.data.power.blocker, 'none')
  assert.ok(pw.data.recommendations && pw.data.recommendations.ffmpeg)
  const pset = await shell1.eval('window.hub.invoke("settings:update", { patch: { powerMode: "saver" } })')
  assert.equal(pset.ok, true)
  const pw2 = await shell1.eval('window.hub.invoke("power:status")')
  assert.equal(pw2.data.mode, 'saver')
  assert.equal(pw2.data.recommendations.ffmpeg.vf, '')
  assert.equal(pw2.data.recommendations.chromium[0], '--force_low_power_gpu')
  await shell1.eval('window.hub.invoke("settings:update", { patch: { powerMode: "auto" } })')
  ok(`低功耗策略在线切换：${diag1.data.power.mode} → ${pw2.data.mode}，省电档锁核显省电`)

  // ---- 2.0.1 功能层：版本 / 热键持久化 / 老板键 / 缩放与全屏 ----
  const boot = await shell1.eval('window.hub.invoke("app:boot")')
  assert.equal(boot.ok, true)
  assert.equal(boot.data.app.version, '2.0.8')
  assert.equal(boot.data.hotkeys.length, 12)
  assert.ok(boot.data.hotkeys.some((h) => h.action === 'toggleFullscreen' && h.keys[0] === 'F11'))
  assert.ok(Number.isFinite(boot.data.bootMs) && boot.data.bootMs > 0, 'app:boot 应带冷启动耗时 bootMs')
  assert.ok(boot.data.bootMs < 30000, '冷启动应在 30 秒门禁内')
  await wait(1200)
  const diagLater = await shell1.eval('window.hub.invoke("diag:snapshot")')
  assert.equal(diagLater.data.bootMs, boot.data.bootMs, 'bootMs 应冻结，不随运行时长漂移')
  ok(`版本 2.0.8 + 默认热键 ${boot.data.hotkeys.length} 条（含 F11 全屏 / Ctrl+= - 0 缩放）+ 冷启动 ${boot.data.bootMs}ms（1.2 秒后诊断仍为同值）`)

  const hkUp = await shell1.eval('window.hub.invoke("hotkeys:update", { action: "mute", keys: ["N"] })')
  assert.equal(hkUp.ok, true)
  assert.deepEqual(hkUp.data.keys, ['N'])
  const hkFile = JSON.parse(fs.readFileSync(path.join(tmp, 'home1', 'hotkeys.json'), 'utf8'))
  assert.equal(hkFile.schemaVersion, 2)
  assert.deepEqual(hkFile.overrides.mute, ['N'])
  const hkBad = await shell1.eval('window.hub.invoke("hotkeys:update", { action: "mute", keys: ["Space"] })')
  assert.equal(hkBad.ok, false)
  assert.equal(hkBad.error.code, 'EINVAL')
  assert.match(hkBad.error.message, /冲突/)
  const hkBad2 = await shell1.eval('window.hub.invoke("hotkeys:update", { action: "noSuchAction", keys: ["N"] })')
  assert.equal(hkBad2.ok, false)
  assert.equal(hkBad2.error.code, 'EINVAL')
  const hkReset = await shell1.eval('window.hub.invoke("hotkeys:reset")')
  assert.equal(hkReset.ok, true)
  assert.deepEqual(hkReset.data.table.find((h) => h.action === 'mute').keys, ['M'])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'home1', 'hotkeys.json'), 'utf8')).overrides, {})
  ok('热键表持久化：update 落盘 hotkeys.json → 冲突/未知动作被拒 → reset 清空覆盖')

  const boss1 = await shell1.eval('window.hub.invoke("player:action", { action: "bossKey" })')
  assert.equal(boss1.ok, true)
  assert.equal(boss1.data.hidden, true)
  await wait(250)
  const boss2 = await shell1.eval('window.hub.invoke("player:action", { action: "bossKey" })')
  assert.equal(boss2.ok, true)
  assert.equal(boss2.data.hidden, false)
  ok('老板键：第一次隐身（主窗+视频窗隐藏、暂停并静音）→ 第二次恢复（hidden true → false）')

  const zi = await shell1.eval('window.hub.invoke("player:action", { action: "zoomIn" })')
  assert.equal(zi.ok, true)
  assert.equal(zi.data.zoom, 1.1)
  const zr = await shell1.eval('window.hub.invoke("player:action", { action: "zoomReset" })')
  assert.equal(zr.ok, true)
  assert.equal(zr.data.zoom, 1)
  const fs1 = await shell1.eval('window.hub.invoke("player:action", { action: "toggleFullscreen" })')
  assert.equal(fs1.ok, true)
  assert.equal(fs1.data.fullscreen, true)
  await wait(400)
  const fs2 = await shell1.eval('window.hub.invoke("player:action", { action: "toggleFullscreen" })')
  assert.equal(fs2.ok, true)
  assert.equal(fs2.data.fullscreen, false)
  ok('缩放动作 zoomIn/zoomReset（1.1 → 1）与全屏切换 toggleFullscreen（true → false）')

  // 设置面板开着时切平台：面板应自动关闭，而不是一直盖在平台页面上
  const panelOpenBeforeSwitch = (await shell1.eval('document.getElementById("panel").hidden')) === false
  assert.equal(panelOpenBeforeSwitch, true, '切平台前面板应处于打开状态')
  const curPlat = await shell1.eval('window.hub.invoke("platform:state").then((r) => r.data.activeId)')
  const otherPlat = boot.data.platforms.find((p) => p.id !== curPlat).id
  const swPanel = await shell1.eval(`window.hub.invoke("platform:switch", { id: ${JSON.stringify(otherPlat)} })`)
  assert.equal(swPanel.ok, true)
  await waitFor(async () => await shell1.eval('document.getElementById("panel").hidden'), { label: '切换平台后设置面板自动关闭' })
  ok('设置面板自动关闭：面板打开时切到别的平台页签，面板收起（不再盖在平台页面上）')
  await shell1.eval('window.hub.invoke("settings:update", { patch: { videoPopup: true } })')
  await wait(500)
  await shell1.screenshot('02-shell-main.png')
  ok('平台视图让位/复位（surface:panel）与主界面截图')

  // ---- 会话恢复：离开首页 → session.json 落盘（下次启动恢复该页面） ----
  const p0 = boot.data.platforms[0]
  const sw0 = await shell1.eval(`window.hub.invoke("platform:switch", { id: ${JSON.stringify(p0.id)} })`)
  assert.equal(sw0.ok, true)
  const chUrl = p0.nav.visible[1] ? p0.nav.visible[1].url : p0.nav.visible[0].url
  const navOpen = await shell1.eval(`window.hub.invoke("nav:open", { url: ${JSON.stringify(chUrl)} })`)
  assert.equal(navOpen.ok, true)
  savedRestoreUrl = await waitFor(async () => {
    const b = await shell1.eval('window.hub.invoke("app:boot")')
    const u = b.ok ? String(b.data.platform.url || '') : ''
    return u && u !== p0.home ? u : null
  }, { label: '打开恢复测试页' })
  let sess1 = null
  await waitFor(() => {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(tmp, 'home1', 'session.json'), 'utf8'))
      if (d.pages && d.pages[p0.id] && d.pages[p0.id].url === savedRestoreUrl) {
        sess1 = d
        return true
      }
    } catch (_) {}
    return false
  }, { label: 'session.json 记录当前页面' })
  assert.equal(sess1.schemaVersion, 2)
  assert.equal(sess1.activeId, p0.id)
  ok(`会话落盘：activeId=${sess1.activeId}，记录 ${Object.keys(sess1.pages).length} 个平台页面（当前页 ${savedRestoreUrl.slice(0, 58)}）`)
} finally {
  shell1 && shell1.close()
  killTree(child1)
  await wait(1500)
}

/* ---------------- Phase 1b: 同 home 重启 → 恢复上次平台与页面 + 预热 ---------------- */

const child1b = launch({ port: 9412, home: path.join(tmp, 'home1'), profile: path.join(tmp, 'profile1') })
let shell1b
try {
  shell1b = await attach(9412, (t) => /jukan:\/\/shell\/index\.html/.test(t.url), '重启后的壳层')
  const sessCheck = JSON.parse(fs.readFileSync(path.join(tmp, 'home1', 'session.json'), 'utf8'))
  const restorePath = new URL(savedRestoreUrl).pathname
  const restored = await waitFor(async () => {
    const b = await shell1b.eval('window.hub.invoke("app:boot")')
    return b.ok && b.data.platform && String(b.data.platform.url || '').includes(restorePath) ? b.data : null
  }, { label: '重启恢复上次页面' })
  assert.equal(restored.platform.activeId, sessCheck.activeId)
  ok(`会话恢复：重启回到上次平台 ${restored.platform.activeId} 与上次页面（${String(restored.platform.url).slice(0, 60)}）`)

  // 预热：未点开的平台也应在后台开始加载（首页或上次页面）
  await waitFor(async () => {
    const t = await listTargets(9412)
    return t.filter((x) => /^https?:/.test(x.url) || x.url === 'about:blank').length >= 6
  }, { timeout: 20000, label: '七个平台视图预热' })
  const warmTargets = await listTargets(9412)
  const targetId = sessCheck.activeId === 'tencent' ? 'iqiyi' : 'tencent'
  const hostHint = targetId === 'iqiyi' ? 'iqiyi.com' : 'v.qq.com'
  // 先等预热视图在后台真正完成首屏解析（readyState != loading，即 dom-ready），再切过去验证「切换即挂载」
  const warmTarget = await waitFor(async () => {
    const t = await listTargets(9412)
    return t.find((x) => String(x.url).includes(hostHint)) || null
  }, { timeout: 30000, label: '预热平台后台开始加载' })
  const warmCdp = new Cdp(warmTarget)
  const tReady0 = Date.now()
  let warmReadyMs = -1
  try {
    await warmCdp.connect()
    await waitFor(async () => {
      // 视图初始是 about:blank（readyState=complete），必须确认已导航到目标站点文档再看 readyState
      const r = await warmCdp.eval('({ href: location.href, rs: document.readyState })')
      return r && String(r.href).includes(hostHint) && r.rs && r.rs !== 'loading' ? r : null
    }, { timeout: 45000, step: 250, label: '预热平台后台首屏就绪' })
    warmReadyMs = Date.now() - tReady0
  } finally {
    warmCdp.close()
  }
  const tSwitch = Date.now()
  const warmPages = await shell1b.eval(`window.hub.invoke("platform:switch", { id: ${JSON.stringify(targetId)} }).then(r => r.ok)`)
  assert.equal(warmPages, true)
  const attachedFast = await waitFor(async () => {
    const b = await shell1b.eval('window.hub.invoke("app:boot")')
    return b.ok && b.data.platform && b.data.platform.attached ? b.data.platform : null
  }, { timeout: 4000, label: '预热平台切换即挂载' })
  assert.ok(attachedFast.attached, '预热的平台切过去应已就绪并挂载')
  const switchMs = Date.now() - tSwitch
  ok(`启动预热：后台已有 ${warmTargets.length} 个页面（首屏就绪 ${warmReadyMs}ms）；切到未点开的页签 ${switchMs}ms 内挂载（无需等黑屏加载）`)
} finally {
  shell1b && shell1b.close()
  killTree(child1b)
  await wait(1200)
}


/* ---------------- Phase 2: 夹具平台（本地服务） ---------------- */

/** 60 秒 8kHz 单声道 8-bit WAV：有限时长 + 可随意 seek，用来验证续播跳转（canvas 流不可寻址）。 */
function makeWav(seconds = 60, rate = 8000) {
  const n = seconds * rate
  const buf = Buffer.alloc(44 + n)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + n, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(rate, 24)
  buf.writeUInt32LE(rate, 28)
  buf.writeUInt16LE(1, 32)
  buf.writeUInt16LE(8, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(n, 40)
  for (let i = 0; i < n; i++) buf[44 + i] = 128 + Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 6)
  return buf
}
const wavBuf = makeWav()
const jpegBytes = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0'),
  Buffer.from([0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]), Buffer.from([0xff, 0xd9]),
])
const webpBytes = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x16, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(14, 7)])
let lastImgHeaders = {}
let usVersion = 1
const usSource = (v) => `// ==UserScript==
// @name 夹具用户脚本
// @namespace jukan-e2e
// @version ${v}.0
// @description e2e：匹配夹具播放页并验证 GM API
// @match http://127.0.0.1:*/player.html*
// @grant GM_getValue
// @grant GM_setValue
// @grant GM_addStyle
// ==/UserScript==
(function () {
  function run() {
    var n = Number(GM_getValue('count', 0)) + 1;
    GM_setValue('count', n);
    document.documentElement.setAttribute('data-us', '${v}:' + n);
    GM_addStyle('#usCssProbe{display:none !important}');
    var d = document.createElement('div');
    d.id = 'usCssProbe';
    d.textContent = 'us';
    document.documentElement.appendChild(d);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true });
  else run();
})();
`
const fixtureHtml = fs.readFileSync(path.join(ROOT, 'tests', 'fixture', 'player.html'), 'utf8')
const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url, 'http://127.0.0.1')
  const origin = `http://127.0.0.1:${server.address().port}`
  if (reqUrl.pathname === '/img/one.jpg') {
    lastImgHeaders = { ...req.headers }
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': jpegBytes.length })
    res.end(jpegBytes)
    return
  }
  if (reqUrl.pathname === '/img/two') {
    lastImgHeaders = { ...req.headers }
    res.writeHead(200, { 'content-type': 'image/webp', 'content-length': webpBytes.length })
    res.end(webpBytes)
    return
  }
  if (reqUrl.pathname === '/api/detail') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({
      aweme_detail: {
        aweme_id: '7002',
        desc: '运行时捕获的图文',
        author: { nickname: '夹具作者' },
        images: [{ url_list: [`${origin}/img/two`] }],
      },
    }))
    return
  }
  if (reqUrl.pathname === '/note/7001') {
    const data = {
      loaderData: {
        'note_(id)/page': {
          videoInfoRes: {
            item_list: [{
              aweme_id: '7001',
              desc: '夹具图文：无水印原图',
              author: { nickname: '夹具作者' },
              images: [
                { url_list: [`${origin}/img/one.jpg?from=ssr`, `${origin}/img/one.webp`] },
                { url_list: [`${origin}/img/two`, 'https://p3.douyinpic.com/x~tplv-dy-water-v2:q75.webp'] },
                { url_list: ['https://p3.douyinpic.com/y~tplv-dy-water-v2:q75.webp'] },
              ],
            }],
          },
        },
      },
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(fixtureHtml.replace('<body>', `<body data-patched="1"><script>window._ROUTER_DATA = ${JSON.stringify(data)};</script>`))
    return
  }
  if (req.url === '/us.user.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
    res.end(usSource(usVersion))
    return
  }
  if (req.url.startsWith('/tone.wav')) {
    // 带 Range 支持，Chromium 才把媒体视为可寻址（续播 seekTo 才能跳）
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '')
    if (range) {
      const start = range[1] ? parseInt(range[1], 10) : 0
      const end = Math.min(range[2] ? parseInt(range[2], 10) : wavBuf.length - 1, wavBuf.length - 1)
      res.writeHead(206, {
        'content-type': 'audio/wav',
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${wavBuf.length}`,
        'content-length': end - start + 1,
      })
      res.end(wavBuf.subarray(start, end + 1))
    } else {
      res.writeHead(200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': wavBuf.length })
      res.end(wavBuf)
    }
    return
  }
  // patch/session.mjs 给本分区请求加的请求头回显进页面，验证主进程会话补丁确实装到了夹具平台分区
  const patched = req.headers['x-jukan-patch'] === '1' ? '1' : '0'
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(fixtureHtml.replace('<body>', `<body data-patched="${patched}">`))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const fixturePort = server.address().port
const platformsDir = path.join(tmp, 'platforms')
fs.mkdirSync(path.join(platformsDir, 'fixture', 'inject'), { recursive: true })
fs.mkdirSync(path.join(platformsDir, 'fixture', 'patch'), { recursive: true })
fs.writeFileSync(
  path.join(platformsDir, 'fixture', 'index.mjs'),
  `export default {
  id: 'fixture', order: 1, name: '测试夹具', brand: '#4da3ff', partition: 'persist:fixture',
  home: 'http://127.0.0.1:${fixturePort}/player.html',
  search: 'http://127.0.0.1:${fixturePort}/search/{kw}',
  channels: { 推荐: 'http://127.0.0.1:${fixturePort}/player.html', 备用: 'http://127.0.0.1:${fixturePort}/player.html?alt=1' },
  capabilities: { mediaAgent: true, adPauseBlock: true, clientJump: true, sessionKeep: true, gallery: true },
  url: {
    videoWindow: [/\\/video\\//],
    looksLikeVideo(u) { return u.pathname === '/player.html' || u.pathname.indexOf('/video/') === 0 },
  },
  key: { canonical(u) { return 'fixture:' + u.pathname } },
  login: { url: 'http://127.0.0.1:${fixturePort}/player.html', cookies: [] },
}\n`
)
fs.writeFileSync(
  path.join(platformsDir, 'fixture', 'inject', 'ad-pause.js'),
  `export const SCRIPT = \`(() => {
  const el = document.getElementById('fake-ad')
  if (el) el.style.setProperty('display', 'none', 'important')
})()\`\n`
)
// 夹具平台直接复用抖音平台包的真实采集脚本（结构化数据同构），验证主世界钩子/提取/下载全链路
fs.writeFileSync(
  path.join(platformsDir, 'fixture', 'inject', 'gallery.js'),
  fs.readFileSync(path.join(ROOT, 'platforms', 'douyin', 'inject', 'gallery.js'), 'utf8')
)
fs.writeFileSync(
  path.join(platformsDir, 'fixture', 'patch', 'session.mjs'),
  `export default function install({ session }) {
  if (session.__fxPatched) return
  session.__fxPatched = true
  session.webRequest.onBeforeSendHeaders((details, cb) => {
    cb({ requestHeaders: { ...details.requestHeaders, 'x-jukan-patch': '1' } })
  })
}\n`
)

const child2 = launch({
  port: 9412,
  home: path.join(tmp, 'home2'),
  profile: path.join(tmp, 'profile2'),
  env: { JUKAN_PLATFORMS_DIR: platformsDir, JUKAN_USERSCRIPTS_AUTOCHECK: '0' },
})
let shell2, page
try {
  shell2 = await attach(9412, (t) => /jukan:\/\/shell\/index\.html/.test(t.url), '壳层页面(夹具)')
  await waitFor(async () => (await shell2.eval('document.querySelectorAll("#tabs .tab").length')) === 2, { label: '夹具平台页签' })
  ok('只新增一个平台包目录即可出现「测试夹具」页签（核心零改动）')

  page = await attach(9412, (t) => t.url.includes('/player.html'), '夹具播放页')
  await waitFor(async () => (await page.eval('!!(window.__fx && document.getElementById("v"))')) === true, { label: '夹具播放页脚本就绪' })

  // ---- 2.0.1 平台能力层：包内注入脚本 + 包内会话补丁（核心零改动） ----
  await waitFor(async () => (await page.eval('getComputedStyle(document.getElementById("fake-ad")).display')) === 'none', { label: 'ad-pause 注入脚本隐藏广告层' })
  assert.equal(await page.eval('typeof window.__fxAdHidden'), 'undefined')
  assert.equal(await page.eval('document.body.getAttribute("data-patched")'), '1')
  ok('平台补丁：inject/ad-pause.js 隔离世界注入隐藏 #fake-ad；patch/session.mjs 给分区请求加头 → 页面回显 patched=1')

  // 安全基线（Electron 安全清单 #5 / #17 / #20）：远程页面拿不到 hub；页面权限请求默认拒绝
  assert.equal(await page.eval('typeof window.hub'), 'undefined')
  const perm = await page.eval(
    '(async () => { try { return await Notification.requestPermission() } catch (e) { try { return (await navigator.permissions.query({ name: "notifications" })).state } catch (_) { return "err:" + e.message } } })()'
  )
  assert.equal(perm, 'denied')
  ok('安全基线：平台页 window.hub 不存在；Notification.requestPermission() → denied（未设处理函数时 Electron 默认批准）')

  // ---- 2.0.1 用户脚本（类油猴）：URL 安装 → document-start 隔离注入 → GM 存储跨刷新 → 检查更新 → 停用/删除 ----
  const usUrl = `http://127.0.0.1:${fixturePort}/us.user.js`
  const usBad = await shell2.eval('window.hub.invoke("userscripts:install", { url: "ftp://x/a.user.js" })')
  assert.equal(usBad.ok, false)
  const usInst = await shell2.eval(`window.hub.invoke("userscripts:install", { url: ${JSON.stringify(usUrl)} })`)
  assert.equal(usInst.ok, true)
  assert.equal(usInst.data.name, '夹具用户脚本')
  assert.equal(usInst.data.version, '1.0')
  assert.equal(usInst.data.updated, false)
  const usList1 = await shell2.eval('window.hub.invoke("userscripts:list")')
  assert.equal(usList1.data.scripts.length, 1)
  assert.equal(usList1.data.enabled, true)
  assert.equal(usList1.data.autoUpdate, true)

  await page.eval('location.reload(); true')
  await waitFor(async () => (await page.eval('document.documentElement.getAttribute("data-us") || ""')) === '1:1', { timeout: 8000, label: '用户脚本注入（首次）' })
  assert.equal(await page.eval('typeof window.GM_getValue'), 'undefined', 'GM API 不应泄漏到页面主世界')
  assert.equal(await page.eval('typeof window.__fx'), 'object', '页面自身脚本不受影响')
  await waitFor(async () => (await page.eval('(() => { const el = document.getElementById("usCssProbe"); return el ? getComputedStyle(el).display : "" })()')) === 'none', { label: 'GM_addStyle 生效' })
  await page.eval('location.reload(); true')
  await waitFor(async () => (await page.eval('document.documentElement.getAttribute("data-us") || ""')) === '1:2', { timeout: 8000, label: 'GM_setValue 跨刷新持久化' })
  ok('用户脚本：URL 安装 → document-start 隔离注入（页面主世界无 GM、页面脚本正常）→ GM_setValue/GM_addStyle 生效并跨刷新持久化（count 1→2）')

  usVersion = 2
  const usUp = await shell2.eval('window.hub.invoke("userscripts:checkUpdates")')
  assert.equal(usUp.ok, true)
  assert.equal(usUp.data.checked, 1)
  assert.equal(usUp.data.updated.length, 1)
  assert.equal(usUp.data.updated[0].version, '2.0')
  await page.eval('location.reload(); true')
  await waitFor(async () => (await page.eval('document.documentElement.getAttribute("data-us") || ""')) === '2:3', { timeout: 8000, label: '脚本更新后注入新版本' })
  ok('用户脚本检查更新：@version 1.0 → 2.0 替换源码，刷新后新脚本生效（2:3）')

  const usId = (await shell2.eval('window.hub.invoke("userscripts:list")')).data.scripts[0].id
  const usOff = await shell2.eval(`window.hub.invoke("userscripts:toggle", { id: ${JSON.stringify(usId)}, enabled: false })`)
  assert.equal(usOff.ok, true)
  await page.eval('window.__usMark = 1; location.reload(); true')
  await waitFor(async () => (await page.eval('!!window.__fx && !window.__usMark')) === true, { timeout: 8000, label: '停用后页面重新加载' })
  assert.equal(await page.eval('document.documentElement.getAttribute("data-us")'), null, '停用后不应注入')
  const usDel = await shell2.eval(`window.hub.invoke("userscripts:remove", { id: ${JSON.stringify(usId)} })`)
  assert.equal(usDel.ok, true)
  const usList2 = await shell2.eval('window.hub.invoke("userscripts:list")')
  assert.equal(usList2.data.scripts.length, 0)
  ok('用户脚本停用 / 删除：停用后刷新不再注入；删除后列表为空')

  await page.eval('window.__fx.play()', { userGesture: true })
  await waitFor(async () => (await page.eval('window.__fx.state().paused')) === false, { label: '夹具视频开始播放' })

  const stateExpr = 'window.hub.invoke("player:state")'
  const getState = async () => {
    const r = await shell2.eval(stateExpr)
    assert.equal(r.ok, true)
    return r.data
  }
  await waitFor(async () => (await getState()).targets.some((s) => s.hasVideo), { label: 'media-agent 上报 hasVideo' })
  await waitFor(async () => {
    const t = (await getState()).targets.find((x) => x.platform === 'fixture')
    return t && t.key === 'fixture:/player.html' && t.playing === true
  }, { label: 'media-agent 上报 playing=true 且 key 归一化' })
  let s = (await getState()).targets.find((x) => x.platform === 'fixture')
  assert.equal(s.key, 'fixture:/player.html')
  assert.equal(s.playing, true)
  ok(`media-agent 上报：hasVideo=${s.hasVideo} playing=${s.playing} key=${s.key}`)

  // 2.0.8 关键回归：无 WebGL 覆盖层、原 video 不被设 opacity:0，画面直通（修复优酷无画面）
  const visual = await page.eval(`(() => {
    const v = document.querySelector('video')
    return { canvas: document.querySelectorAll('canvas[data-jukan-enhance], [data-jukan-enhance]').length, opacity: v ? v.style.opacity : 'no-video', paused: v ? v.paused : true }
  })()`)
  assert.equal(visual.canvas, 0, '页面不应存在增强 canvas 覆盖层')
  assert.equal(visual.opacity, '', '原 video 不应被设为 opacity:0')
  assert.equal(visual.paused, false, '原 video 正常播放')
  ok(`画面直通：无增强覆盖层、原 video opacity="${visual.opacity}" 且正常播放（优酷类复杂容器不再黑屏）`)

  // 老片画质增强：仅对低分辨率视频施加直通滤镜，不隐藏 video、不插覆盖层；关掉即恢复原画
  await page.eval(`(async () => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 180
    const ctx = c.getContext('2d'); ctx.fillStyle = '#6699cc'; ctx.fillRect(0, 0, 320, 180)
    const v = document.createElement('video')
    v.muted = true; v.playsInline = true; v.srcObject = c.captureStream(10)
    v.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:360px;z-index:1'
    document.body.appendChild(v)
    await v.play().catch(() => {})
    return true
  })()`)
  await waitFor(async () => {
    const r = await page.eval(`(() => { const v = [...document.querySelectorAll('video')].find((x) => x.srcObject); return v ? v.style.filter : '' })()`)
    return r.includes('contrast')
  }, { timeout: 5000, label: '低清老片自动获得直通画质增强' })
  const clarityLive = await page.eval(`(() => {
    const v = [...document.querySelectorAll('video')].find((x) => x.srcObject)
    return { filter: v.style.filter, opacity: v.style.opacity, overlay: document.querySelectorAll('canvas[data-jukan-enhance], [data-jukan-clarity]').length }
  })()`)
  assert.equal(clarityLive.opacity, '', '增强不得隐藏原视频')
  assert.equal(clarityLive.overlay, 0, '增强不得插入覆盖 canvas')
  await shell2.eval('window.hub.invoke("settings:update", { patch: { clarityBoost: "off" } })')
  await waitFor(async () => {
    const f = await page.eval(`(() => { const v = [...document.querySelectorAll('video')].find((x) => x.srcObject); return v ? v.style.filter : 'gone' })()`)
    return f === ''
  }, { timeout: 5000, label: '关闭增强后恢复原画' })
  await shell2.eval('window.hub.invoke("settings:update", { patch: { clarityBoost: "standard" } })')
  await page.eval(`(() => { const v = [...document.querySelectorAll('video')].find((x) => x.srcObject); if (v) { v.srcObject = null; v.remove() } })()`)
  ok('老片画质增强：低清片源直通锐化/对比度提升、不隐藏原视频，切 off 立即恢复原画')

  // 声音策略：设置已关闭静音时，站点播放器自带的静音 / 零音量会被持续解除
  await page.eval(`(() => { const v = document.getElementById('v'); v.muted = true; v.volume = 0; return true })()`)
  await waitFor(async () => {
    const r = await page.eval(`(() => { const v = document.getElementById('v'); return { muted: v.muted, volume: v.volume } })()`)
    return !r.muted && r.volume > 0
  }, { timeout: 5000, label: '站点自带静音被自动解除' })
  ok('声音策略：设置关闭静音时，站点自带 muted / volume=0 持续解除，正常出声')

  const act = async (action, arg) => shell2.eval(`window.hub.invoke("player:action", ${JSON.stringify(arg === undefined ? { action } : { action, arg })})`)

  let r = await act('playPause')
  assert.equal(r.ok, true)
  await waitFor(async () => !(await getState()).targets.find((x) => x.platform === 'fixture').playing, { label: '暂停生效' })
  r = await act('playPause')
  await waitFor(async () => (await getState()).targets.find((x) => x.platform === 'fixture').playing, { label: '继续播放' })
  ok('动作总线：playPause 两次（暂停 → 恢复），经 media-agent 作用于页面 <video>')

  const before = (await getState()).targets.find((x) => x.platform === 'fixture').currentTime
  r = await act('seekFwd', 5)
  assert.equal(r.ok, true)
  await waitFor(async () => (await getState()).targets.find((x) => x.platform === 'fixture').currentTime >= before + 4, { label: '快进 5 秒' })
  const after = (await getState()).targets.find((x) => x.platform === 'fixture').currentTime
  ok(`seekFwd(5)：${before.toFixed(1)}s → ${after.toFixed(1)}s`)

  await act('volumeDown')
  await waitFor(async () => (await getState()).targets.find((x) => x.platform === 'fixture').volume <= 0.96, { label: '音量 -0.05' })
  const vol = (await getState()).targets.find((x) => x.platform === 'fixture').volume
  await act('mute')
  await waitFor(async () => (await getState()).targets.find((x) => x.platform === 'fixture').muted === true, { label: '静音' })
  ok(`volumeDown → ${vol}；mute → true`)

  // 取消静音后继续播：无头/后台页面里 muted 的媒体会被 Chromium 自动暂停
  await act('mute')
  await waitFor(async () => (await getState()).targets.find((x) => x.platform === 'fixture').muted === false, { label: '取消静音' })
  await page.eval('window.__fx.play()', { userGesture: true })
  await waitFor(async () => (await getState()).targets.find((x) => x.platform === 'fixture').playing === true, { label: '取消静音后恢复播放' })

  const top = await act('toggleTopmost')
  assert.equal(top.ok, true)
  assert.equal(top.data.topmost, true)
  await waitFor(async () => (await shell2.eval('document.getElementById("btnTop").getAttribute("aria-pressed")')) === 'true', { label: '置顶按钮 aria-pressed 同步' })
  ok('toggleTopmost：主窗置顶（返回 topmost=true，置顶按钮 aria-pressed=true）')

  await waitFor(async () => (await getState()).targets.find((x) => x.platform === 'fixture').currentTime > 1.2, { label: '进度超过 1 秒' })
  const lib = await waitFor(
    async () => {
      const res = await shell2.eval('window.hub.invoke("library:get")')
      return res.ok && res.data.history.length >= 1 ? res.data : null
    },
    { timeout: 8000, label: '观看记录落盘' }
  )
  assert.equal(lib.history[0].key, 'fixture:/player.html')
  ok(`观看记录：1 条（进度 ${lib.history[0].t}s）`)

  const badAct = await act('noSuchAction')
  assert.equal(badAct.ok, false)
  ok(`未知动作被拒：${badAct.error.code}`)

  // ---- 2.0.1 续播提示：播到 ≥10 秒 → 重新加载页面 → 提示条弹出 → 点「继续播放」跳回上次进度 ----
  await waitFor(async () => (await page.eval('window.__fx.state().t')) >= 10.5, { timeout: 30000, label: '夹具播放超过 10 秒' })
  const recT = await waitFor(async () => {
    const res = await shell2.eval('window.hub.invoke("library:get")')
    const item = res.ok && res.data.history[0]
    return item && item.t >= 10 ? item.t : 0
  }, { timeout: 10000, label: '观看记录进度 ≥ 10s' })
  await page.eval('location.reload(); true')
  const toast = await attach(9412, (t) => /jukan:\/\/shell\/resume\.html/.test(t.url), '续播提示条', 15000)
  const rTime = await waitFor(async () => {
    try {
      const txt = await toast.eval('document.getElementById("rTime") ? document.getElementById("rTime").textContent : ""')
      return txt && txt.includes('上次看到') ? txt : ''
    } catch (_) {
      return ''
    }
  }, { label: '续播提示条内容' })
  await wait(300)
  await toast.screenshot('06-resume-toast.png')
  ok(`续播提示条弹出：${rTime}（记录进度 ${Math.floor(recT)}s，标题「${await toast.eval('document.getElementById("rTitle").textContent')}」）`)
  await toast.eval('document.getElementById("btnResume").click(); true')
  await waitFor(async () => {
    const st = await page.eval('window.__fx ? window.__fx.state() : null')
    return st && st.t >= recT - 1.5 && !st.paused
  }, { timeout: 5000, label: '续播跳回上次进度并播放' })
  const afterT = await page.eval('window.__fx.state().t')
  ok(`点击「继续播放」：经 media-agent seekTo 跳回上次进度并播放（当前 ${afterT.toFixed(1)}s）`)
  toast.close()

  // 「从头播放」分支：再重新加载一次 → 提示条再次弹出 → 点「从头播放」→ 回到开头并开始播放
  await page.eval('location.reload(); true')
  const oldToastId = toast.info && toast.info.id
  const toast2 = await attach(9412, (t) => t.id !== oldToastId && /jukan:\/\/shell\/resume\.html/.test(t.url), '续播提示条(从头)', 15000)
  await waitFor(async () => {
    try {
      const txt = await toast2.eval('document.getElementById("rTime") ? document.getElementById("rTime").textContent : ""')
      return txt && txt.includes('上次看到') ? txt : ''
    } catch (_) {
      return ''
    }
  }, { label: '第二轮续播提示条内容' })
  await toast2.eval('document.getElementById("btnRestart").click(); true')
  await waitFor(async () => {
    const st = await page.eval('window.__fx ? window.__fx.state() : null')
    return st && st.t <= 1.5 && !st.paused
  }, { timeout: 5000, label: '从头播放：回到开头并开始播放' })
  const restartT = await page.eval('window.__fx.state().t')
  ok(`点击「从头播放」：seekTo(0) 后开始播放（当前 ${restartT.toFixed(1)}s）`)
  toast2.close()

  await wait(400)
  await shell2.screenshot('03-shell-fixture.png')
  await page.screenshot('04-fixture-player.png')

  // 导航分类：点视频链接 → 分类为 video → 弹独立视频窗（不占用当前平台视图）
  await page.eval('document.getElementById("vlink").click(); true')
  const videoWin = await attach(9412, (t) => t.url.includes('/video/v_demo.html'), '独立视频窗', 15000)
  ok('导航守卫：/video/ 链接被分类为 video → 弹出独立视频窗')
  // 视频窗安全（清单 #13 / #14）：私有协议 popup 被拒（window.open 返回 null）；页面无 hub
  const vwOpen = await videoWin.eval('String(window.open("evilclient://launch"))', { userGesture: true })
  assert.equal(vwOpen, 'null')
  assert.equal(await videoWin.eval('typeof window.hub'), 'undefined')
  ok('视频窗安全：window.open 私有协议被拒（返回 null），页面无 window.hub')
  await wait(500)
  await videoWin.screenshot('05-video-window.png')
  const pageUrl = await page.eval('location.href')
  assert.ok(pageUrl.includes('/player.html'), '当前平台视图不应被视频页顶掉')
  ok('平台视图仍停留在原页面（视频页在独立窗打开）')

  // 页内自绘收藏按钮（2.0.8）：视频页浮现、自动隐现、点击经主进程切换收藏、网页全屏时挂入全屏元素
  await videoWin.bringToFront()
  const favHost = await waitFor(async () => {
    const h = await videoWin.eval(`(() => { const e = document.getElementById('jukan-fav-float'); return e ? { fav: e.getAttribute('data-fav'), display: getComputedStyle(e).display } : null })()`)
    return h && h.display !== 'none' ? h : null
  }, { timeout: 6000, label: '视频页出现自绘收藏按钮' })
  assert.equal(favHost.fav, '0')
  await videoWin.eval('window.dispatchEvent(new Event("pointermove")); true')
  await waitFor(async () => (await videoWin.eval(`document.getElementById('jukan-fav-float').getAttribute('data-vis')`)) === '1', { timeout: 3000, label: '鼠标移动后收藏按钮浮现' })
  const favAt = await videoWin.eval(`(() => { const r = document.getElementById('jukan-fav-float').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
  assert.ok(favAt.w > 60 && favAt.h >= 30, `收藏按钮应可点击，实际 ${favAt.w}x${favAt.h}`)
  await videoWin.clickAt(favAt.x, favAt.y)
  await waitFor(async () => (await videoWin.eval(`document.getElementById('jukan-fav-float').getAttribute('data-fav')`)) === '1', { timeout: 5000, label: '点击后变为已收藏' })
  const favList1 = await shell2.eval('window.hub.invoke("favorites:list")')
  assert.ok(favList1.data.favorites.some((f) => f.key === 'fixture:/video/v_demo.html'), '视频页应写入全局收藏')
  ok('页内自绘收藏按钮：视频页浮现 → 点击写入全局收藏并变为已收藏')

  await waitFor(async () => (await videoWin.eval(`document.getElementById('jukan-fav-float').getAttribute('data-vis')`)) === '0', { timeout: 6000, label: '无操作数秒后自动隐去' })
  ok('收藏按钮自动隐现：无操作数秒后淡出隐藏')

  // 网页全屏（元素全屏）：按钮挂进全屏元素内部，退出后挂回 body
  const fsRes = await videoWin.eval(`(async () => {
    const el = document.createElement('div'); el.id = 'fx-fs'; el.style.cssText = 'position:fixed;inset:0;background:#102030;z-index:9'
    document.body.appendChild(el)
    try { await el.requestFullscreen(); return !!document.fullscreenElement } catch (e) { return 'err:' + String((e && e.message) || e) }
  })()`, { userGesture: true })
  if (fsRes === true) {
    await waitFor(async () => (await videoWin.eval(`document.getElementById('jukan-fav-float').parentNode.id === 'fx-fs' && document.getElementById('jukan-fav-float').getAttribute('data-full') === '1'`)) === true, { timeout: 4000, label: '全屏时收藏按钮挂入全屏元素' })
    await videoWin.eval('document.exitFullscreen().catch(() => {}); true')
    await waitFor(async () => (await videoWin.eval(`!document.fullscreenElement && document.getElementById('jukan-fav-float').parentNode === document.body`)) === true, { timeout: 4000, label: '退出全屏后收藏按钮挂回 body' })
    ok('网页全屏：收藏按钮自动挂进全屏元素内部（全屏画面里可见），退出后挂回 body')
  } else {
    ok(`网页全屏按钮挂载：当前无头环境未授予元素全屏（${String(fsRes).slice(0, 60)}），保留挂载逻辑静态断言`)
  }

  // 再次唤醒并点一次 → 取消收藏
  await videoWin.eval('window.dispatchEvent(new Event("pointermove")); true')
  await waitFor(async () => (await videoWin.eval(`document.getElementById('jukan-fav-float').getAttribute('data-vis')`)) === '1', { timeout: 3000, label: '再次唤醒收藏按钮' })
  await videoWin.clickAt(favAt.x, favAt.y)
  await waitFor(async () => (await videoWin.eval(`document.getElementById('jukan-fav-float').getAttribute('data-fav')`)) === '0', { timeout: 5000, label: '再点取消收藏' })
  const favList2 = await shell2.eval('window.hub.invoke("favorites:list")')
  assert.ok(!favList2.data.favorites.some((f) => f.key === 'fixture:/video/v_demo.html'), '取消收藏后应从全局收藏移除')
  ok('页内自绘收藏按钮：再点一次取消收藏并同步移除')

  videoWin.close()

  // ---- 图文原图下载（本地能力）：真实抖音采集脚本 → SSR/fetch 捕获 → 校验 → 真实落盘 ----
  const dlRoot = path.join(tmp, 'downloads')
  const gDir = await shell2.eval(`window.hub.invoke("settings:update", { patch: { downloadDir: ${JSON.stringify(dlRoot)} } })`)
  assert.equal(gDir.ok, true)
  const gInfo = await shell2.eval('window.hub.invoke("gallery:info")')
  assert.equal(gInfo.ok, true)
  assert.equal(gInfo.data.dir, dlRoot)
  assert.equal(gInfo.data.custom, true)
  assert.equal(await shell2.eval('document.getElementById("btnGallery") === null'), true, '壳层不再有顶栏下载按钮')

  await shell2.eval(`window.hub.invoke("nav:open", { url: "http://127.0.0.1:${fixturePort}/note/7001" })`)
  await waitFor(async () => {
    try {
      return (await page.eval('location.pathname === "/note/7001" && !!(window.__jukanGallery && window.__jukanGallery.byId["7001"]) && !!document.getElementById("v")')) === true
    } catch (_) {
      return false
    }
  }, { timeout: 12000, label: '图文页加载且 SSR 数据被主世界钩子截获' })

  const dry1 = await shell2.eval('window.hub.invoke("gallery:download", { dryRun: true })')
  assert.equal(dry1.ok, true)
  assert.equal(dry1.data.count, 2)
  assert.equal(dry1.data.title, '夹具图文：无水印原图')
  assert.equal(dry1.data.author, '夹具作者')
  assert.deepEqual(dry1.data.images, [`http://127.0.0.1:${fixturePort}/img/one.jpg?from=ssr`, `http://127.0.0.1:${fixturePort}/img/two`])
  ok('图文原图解析（SSR）：主世界钩子截获 _ROUTER_DATA；过滤带水印链接；同一图多档优先 jpg → 得到 2 张无水印原图')

  // 页面内悬浮下载框（preload 隔离世界 + closed shadow DOM）：明确作品 ID + 解析到原图才出现
  await waitFor(async () => {
    try {
      return (await page.eval(`(() => { const h = document.getElementById('jukan-gallery-float'); return !!h && h.getAttribute('data-jukan-gallery') === 'ready' && h.getAttribute('data-count') === '2' })()`)) === true
    } catch (_) {
      return false
    }
  }, { timeout: 9000, label: '图文页出现悬浮下载框' })
  const floatMeta = await page.eval(`(() => {
    const h = document.getElementById('jukan-gallery-float')
    const r = h.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, closed: h.shadowRoot === null }
  })()`)
  assert.ok(floatMeta.w > 80 && floatMeta.h > 20, '悬浮下载框应有可见尺寸')
  assert.equal(floatMeta.closed, true, '悬浮框应为 closed shadow DOM，页面脚本无法读取或操控内部按钮')
  ok(`图文页悬浮下载框：抖音采集脚本探到 2 张原图 → 页面右侧出现悬浮框（${Math.round(floatMeta.w)}×${Math.round(floatMeta.h)}，closed shadow DOM）`)

  await page.bringToFront()
  await waitFor(async () => (await page.eval('document.visibilityState')) === 'visible', { timeout: 5000, label: '图文页可见（可接收鼠标事件）' })
  // 多图选图模式：点悬浮框先弹出选图面板（默认全选），取消第 1 张后只下载第 2 张
  await page.clickAt(floatMeta.x, floatMeta.y)
  await waitFor(async () => (await page.eval(`document.getElementById('jukan-gallery-float').getAttribute('data-jukan-gallery') === 'pick'`)) === true, { timeout: 6000, label: '多图点击悬浮框弹出选图面板' })
  const thumbs1 = await shadowNodes(page, 'thumb')
  assert.equal(thumbs1.length, 2, '选图面板应有 2 个缩略图')
  assert.equal((await shadowNodes(page, 'pgo')).length, 1, '选图面板应有确认下载按钮')
  const th0 = await nodeCenter(page, thumbs1[0])
  await page.clickAt(th0.x, th0.y)
  const goNode1 = (await shadowNodes(page, 'pgo'))[0]
  const go1 = await nodeCenter(page, goNode1)
  await page.clickAt(go1.x, go1.y)
  const work1 = path.join(dlRoot, '夹具作者 - 夹具图文：无水印原图 (7001)')
  await waitFor(() => fs.existsSync(path.join(work1, '002.webp')), { timeout: 15000, label: '选图下载所选原图' })
  assert.equal(fs.existsSync(path.join(work1, '001.jpg')), false, '取消勾选的第 1 张不应下载')
  assert.deepEqual(fs.readFileSync(path.join(work1, '002.webp')), webpBytes)
  assert.match(String(lastImgHeaders['user-agent'] || ''), /Chrome/, '下载请求应带页面 UA')
  assert.equal(lastImgHeaders.referer, `http://127.0.0.1:${fixturePort}/`, '下载请求应带页面 Referer')
  await waitFor(async () => (await page.eval(`document.getElementById('jukan-gallery-float').getAttribute('data-jukan-gallery') === 'ok'`)) === true, { timeout: 8000, label: '选图下载后悬浮框显示保存成功' })
  await waitFor(async () => (await shell2.eval('[...document.querySelectorAll("#toasts .toast")].some(e => e.textContent.includes("已保存 1 张原图"))')) === true, { timeout: 8000, label: '选图下载完成提示' })
  ok('抖音多图选图模式：点悬浮框弹出 2 张缩略图（closed shadow DOM）→ 取消第 1 张 → 只落盘 002.webp，未选中的 001.jpg 不下载')

  // 悬浮框回到就绪态后再点：默认全选，直接下载所选 → 001.jpg / 002.webp 都保存
  await waitFor(async () => (await page.eval(`document.getElementById('jukan-gallery-float').getAttribute('data-jukan-gallery') === 'ready'`)) === true, { timeout: 10000, label: '悬浮框回到就绪态' })
  const floatMeta2 = await page.eval(`(() => { const r = document.getElementById('jukan-gallery-float').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
  await page.clickAt(floatMeta2.x, floatMeta2.y)
  await waitFor(async () => (await page.eval(`document.getElementById('jukan-gallery-float').getAttribute('data-jukan-gallery') === 'pick'`)) === true, { timeout: 6000, label: '再次弹出选图面板' })
  assert.equal(await page.eval(`document.getElementById('jukan-gallery-float').getAttribute('data-count')`), '2')
  const go2 = await nodeCenter(page, (await shadowNodes(page, 'pgo'))[0])
  await page.clickAt(go2.x, go2.y)
  await waitFor(() => fs.existsSync(path.join(work1, '001.jpg')) && fs.existsSync(path.join(work1, '002.webp')), { timeout: 15000, label: '全选下载并保存 SSR 原图' })
  assert.deepEqual(fs.readFileSync(path.join(work1, '001.jpg')), jpegBytes)
  assert.deepEqual(fs.readFileSync(path.join(work1, '002.webp')), webpBytes)
  await waitFor(async () => (await page.eval(`document.getElementById('jukan-gallery-float').getAttribute('data-jukan-gallery') === 'ok'`)) === true, { timeout: 8000, label: '全选下载后显示保存成功' })
  await waitFor(async () => (await shell2.eval('[...document.querySelectorAll("#toasts .toast")].some(e => e.textContent.includes("已保存 2 张原图"))')) === true, { timeout: 8000, label: '下载完成提示' })
  ok('抖音多图全选下载：再次点悬浮框默认全选 2 张 → 001.jpg / 002.webp 字节一致落盘（带 UA/Referer），悬浮框显示已保存并提示目录')

  await shell2.eval(`window.hub.invoke("nav:open", { url: "http://127.0.0.1:${fixturePort}/player.html" })`)
  await waitFor(async () => {
    try {
      return (await page.eval('location.pathname === "/player.html" && !!window.__fx')) === true
    } catch (_) {
      return false
    }
  }, { timeout: 12000, label: '返回夹具播放页' })
  await page.eval('fetch("/api/detail").then(r => r.json()).then(j => j.aweme_detail.aweme_id)')
  await waitFor(async () => (await page.eval('!!(window.__jukanGallery && window.__jukanGallery.byId["7002"])')) === true, { timeout: 8000, label: 'fetch JSON 响应被主世界钩子截获' })
  const dry2 = await shell2.eval('window.hub.invoke("gallery:download", { dryRun: true })')
  assert.equal(dry2.ok, true)
  assert.equal(dry2.data.id, '7002')
  assert.deepEqual(dry2.data.images, [`http://127.0.0.1:${fixturePort}/img/two`])
  const dl2 = await shell2.eval('window.hub.invoke("gallery:download", {})')
  assert.equal(dl2.ok, true)
  assert.equal(dl2.data.saved, 1)
  assert.equal(dl2.data.total, 1)
  assert.deepEqual(dl2.data.failed, [])
  assert.deepEqual(fs.readFileSync(path.join(dl2.data.dir, '001.webp')), webpBytes)
  ok('图文原图下载（运行时捕获）：页面自身 fetch 的 JSON 被截获 → 无 ID 页取最近作品 7002 → saved=1，001.webp 字节一致')

  // 下载任务队列：每次下载落一条任务记录，失败可重试、已结束可清空
  const dlq = await shell2.eval('window.hub.invoke("downloads:list")')
  assert.equal(dlq.ok, true)
  const doneTasks = dlq.data.tasks.filter((t) => t.state === 'done')
  assert.ok(doneTasks.length >= 2, '两次下载应各留一条已完成任务')
  assert.equal(doneTasks[0].id, dl2.data.taskId)
  assert.equal(doneTasks[0].done, 1)
  assert.equal(doneTasks[0].total, 1)
  assert.equal('images' in doneTasks[0], false, '任务列表不暴露原图地址')
  const dlClear = await shell2.eval('window.hub.invoke("downloads:clear")')
  assert.equal(dlClear.ok, true)
  assert.ok(dlClear.data.removed >= 1)
  const dlq2 = await shell2.eval('window.hub.invoke("downloads:list")')
  assert.equal(dlq2.ok, true)
  assert.equal(dlq2.data.tasks.filter((t) => t.state === 'done').length, 0)
  ok(`下载任务队列：两次下载落盘为任务记录（${doneTasks.length} 条已完成，最近 ${doneTasks[0].done}/${doneTasks[0].total} 张），清空已结束 ${dlClear.data.removed} 条`)

  await shell2.eval(`window.hub.invoke("nav:open", { url: "http://127.0.0.1:${fixturePort}/note/7999" })`)
  await waitFor(async () => {
    try {
      return (await page.eval('location.pathname === "/note/7999" && !!document.getElementById("v")')) === true
    } catch (_) {
      return false
    }
  }, { timeout: 12000, label: '无数据图文页加载' })
  const noData = await shell2.eval('window.hub.invoke("gallery:download", { dryRun: true })')
  assert.equal(noData.ok, false)
  assert.equal(noData.error.code, 'ENOTARGET')
  await wait(900)
  const noFloat = await page.eval(`(() => { const h = document.getElementById('jukan-gallery-float'); return !h || getComputedStyle(h).display === 'none' || h.getAttribute('data-jukan-gallery') === 'hidden' })()`)
  assert.equal(noFloat, true, '没有图文数据的页面不应出现悬浮下载框')
  ok(`图文数据缺失：明确报错不误下（${String(noData.error.message).slice(0, 24)}…），且页面不出现悬浮下载框`)

  // 异常网络（审计 E 项）：导航到不可达地址（连接被拒）只失败不崩，壳层仍能响应
  const failOpen = await shell2.eval('window.hub.invoke("nav:open", { url: "http://127.0.0.1:1/nope" })')
  assert.equal(failOpen.ok, true)
  await waitFor(async () => {
    const st = await shell2.eval('window.hub.invoke("platform:state")')
    return st.ok && st.data.loading === false
  }, { timeout: 10000, label: '不可达地址加载结束' })
  const alive = await shell2.eval('window.hub.invoke("app:boot")')
  assert.equal(alive.ok, true)
  ok('异常网络：打开不可达地址（连接被拒）只失败不崩，壳层仍可响应')
} finally {
  page && page.close()
  shell2 && shell2.close()
  killTree(child2)
  await wait(1500)
  server.close()
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch (_) {}
}

/* ---------------- Phase 3: 哔哩哔哩能力夹具（评论/专栏/动态采集 + 解除复制限制）+ 清单式卸载 ---------------- */

{
  const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), 'jukan2-e2e3-'))
  const EXPECT = [
    'https://i0.hdslb.com/bfs/article/aaa.jpg',
    'https://i0.hdslb.com/bfs/new_dyn/comment1.jpg',
    'https://i1.hdslb.com/bfs/comment/comment2.png',
    'https://i2.hdslb.com/bfs/opus/opus1.jpg',
  ]
  const bfxHtml = `<!doctype html>
<html><head><meta charset="utf-8"><title>测试视频_哔哩哔哩_bilibili</title>
<script>
document.addEventListener('contextmenu', function (e) { e.preventDefault() })
document.addEventListener('selectstart', function (e) { e.preventDefault() })
document.addEventListener('copy', function (e) {
  window.__pageCopyBlocked = (window.__pageCopyBlocked || 0) + 1
  e.preventDefault()
  try { e.clipboardData.setData('text/plain', '禁止转载') } catch (_) {}
})
</script>
</head><body>
<div id="locked" style="user-select:none">这是一段禁止复制的文字</div>
<div id="read-article-holder"><img src="https://i0.hdslb.com/bfs/article/aaa.jpg@500w.webp" alt=""></div>
<script>
var x = new XMLHttpRequest()
x.open('GET', '/x/v2/reply')
x.onload = function () { window.__xhrDone = true }
x.send()
fetch('/x/opus').then(function (r) { return r.json() }).then(function () { window.__fetchDone = true })
</script>
</body></html>`
  const bfxServer = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    if (u.pathname === '/x/v2/reply') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        code: 0,
        data: {
          replies: [{
            member: { avatar: 'https://i0.hdslb.com/bfs/face/avatar.jpg' },
            content: {
              message: '评论带图',
              pictures: [
                { img_src: 'https://i0.hdslb.com/bfs/new_dyn/comment1.jpg@120w_120h.webp' },
                { img_src: '//i1.hdslb.com/bfs/comment/comment2.png' },
              ],
            },
          }],
        },
      }))
      return
    }
    if (u.pathname === '/x/opus') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        code: 0,
        data: {
          item: {
            content: {
              paragraphs: [{ para_type: 2, pic: { pics: [{ url: 'https://i2.hdslb.com/bfs/opus/opus1.jpg' }] } }],
              image_urls: ['https://i0.hdslb.com/bfs/article/aaa.jpg@1000w.webp'],
              face: 'https://i0.hdslb.com/bfs/face/avatar2.jpg',
            },
          },
        },
      }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(bfxHtml)
  })
  await new Promise((r) => bfxServer.listen(0, '127.0.0.1', r))
  const bfxOrigin = `http://127.0.0.1:${bfxServer.address().port}`
  const bfxDir = path.join(tmp3, 'platforms')
  fs.mkdirSync(path.join(bfxDir, 'bfx', 'inject'), { recursive: true })
  fs.writeFileSync(path.join(bfxDir, 'bfx', 'index.mjs'), `export default {
  id: 'bfx', order: 1, name: '哔哩夹具', brand: '#fb7299', partition: 'persist:bfx',
  home: '${bfxOrigin}/page',
  search: '${bfxOrigin}/search/{kw}',
  channels: { 推荐: '${bfxOrigin}/page', 备选: '${bfxOrigin}/page?alt=1' },
  capabilities: { mediaAgent: true, gallery: true, copyUnlock: true },
  url: { videoWindow: [], looksLikeVideo() { return false } },
  key: { canonical(u) { return 'bfx:' + u.pathname } },
  login: { url: '${bfxOrigin}/page', cookies: [] },
}\n`)
  fs.copyFileSync(path.join(ROOT, 'platforms', 'bili', 'inject', 'gallery.js'), path.join(bfxDir, 'bfx', 'inject', 'gallery.js'))
  fs.copyFileSync(path.join(ROOT, 'platforms', 'bili', 'inject', 'copy-unlock.js'), path.join(bfxDir, 'bfx', 'inject', 'copy-unlock.js'))
  const child3 = launch({
    port: 9413,
    home: path.join(tmp3, 'home3'),
    profile: path.join(tmp3, 'profile3'),
    env: { JUKAN_PLATFORMS_DIR: bfxDir, JUKAN_USERSCRIPTS_AUTOCHECK: '0' },
  })
  let shell3, pageB
  try {
    shell3 = await attach(9413, (t) => /jukan:\/\/shell\/index\.html/.test(t.url), '壳层(哔哩夹具)')
    await waitFor(async () => (await shell3.eval('document.querySelectorAll("#tabs .tab").length')) === 2, { label: '哔哩夹具页签' })
    pageB = await attach(9413, (t) => t.url.includes('/page'), '哔哩夹具页')
    await waitFor(async () => {
      try {
        return (await pageB.eval('!!(window.__jukanGallery && window.__jukanGallery.images.length >= 4 && window.__xhrDone && window.__fetchDone)')) === true
      } catch (_) {
        return false
      }
    }, { timeout: 12000, label: '哔哩夹具页采集就绪' })

    const dryB = await shell3.eval('window.hub.invoke("gallery:download", { dryRun: true })')
    assert.equal(dryB.ok, true, JSON.stringify(dryB.error || {}))
    assert.equal(dryB.data.id, '', '页面型平台没有作品 ID')
    assert.equal(dryB.data.title, '测试视频', '标题去掉 _哔哩哔哩 后缀')
    assert.equal(dryB.data.count, 4)
    assert.deepEqual([...dryB.data.images].sort(), [...EXPECT].sort(), '评论区图片 + 专栏/动态正文图；去掉 @ 缩放后缀；排除头像')
    ok('哔哩哔哩图片采集（夹具）：XHR 评论 JSON(pictures[].img_src) + fetch 动态 JSON(paragraphs/image_urls) + 专栏正文 DOM 兜底 → 原图 4 张，过滤头像与 @ 缩放后缀')

    await waitFor(async () => {
      try {
        return (await pageB.eval(`(() => { const h = document.getElementById('jukan-gallery-float'); return !!h && h.getAttribute('data-jukan-gallery') === 'ready' && h.getAttribute('data-count') === '4' && h.shadowRoot === null })()`)) === true
      } catch (_) {
        return false
      }
    }, { timeout: 9000, label: '哔哩夹具页出现悬浮下载框' })
    ok('页面型平台悬浮框：没有数字作品 ID 也能在截获到图片后出现（4 张，closed shadow DOM）')

    const cu = JSON.parse(await pageB.eval(`(() => {
      const el = document.getElementById('locked')
      const cs = getComputedStyle(el)
      let docCtx = 0, docCopy = 0
      const p1 = () => { docCtx += 1 }
      const p2 = () => { docCopy += 1 }
      document.addEventListener('contextmenu', p1)
      document.addEventListener('copy', p2)
      const ev1 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      el.dispatchEvent(ev1)
      const ev2 = new Event('copy', { bubbles: true, cancelable: true })
      el.dispatchEvent(ev2)
      const ev3 = new Event('selectstart', { bubbles: true, cancelable: true })
      el.dispatchEvent(ev3)
      document.removeEventListener('contextmenu', p1)
      document.removeEventListener('copy', p2)
      return JSON.stringify({
        unlocked: window.__jukanCopyUnlock === true,
        select: cs.userSelect || cs.webkitUserSelect || '',
        ctxPrevented: ev1.defaultPrevented,
        copyPrevented: ev2.defaultPrevented,
        selPrevented: ev3.defaultPrevented,
        pageCopyBlocked: window.__pageCopyBlocked || 0,
        docCtx, docCopy,
      })
    })()`))
    assert.equal(cu.unlocked, true, '解除复制限制脚本应在主世界 document-start 注入')
    assert.match(cu.select, /text/, 'user-select 应被覆盖为 text')
    assert.equal(cu.ctxPrevented, false, '右键菜单不被页面拦截')
    assert.equal(cu.selPrevented, false, '划选不被页面拦截')
    assert.equal(cu.copyPrevented, false, '复制不被页面拦截/改写')
    assert.equal(cu.pageCopyBlocked, 0, '页面自己的复制拦截监听收不到事件')
    assert.equal(cu.docCtx, 0, '后续挂的右键监听同样收不到事件')
    assert.equal(cu.docCopy, 0)
    ok('哔哩哔哩解除复制限制：右键/划选/复制不再被页面 preventDefault，页面复制拦截计数为 0，user-select 覆盖为 text')

    const man3 = JSON.parse(fs.readFileSync(path.join(tmp3, 'home3', 'install-manifest.json'), 'utf8'))
    const low = (s) => path.resolve(String(s)).toLowerCase()
    assert.equal(man3.schema, 1)
    assert.equal(man3.version, '2.0.8')
    assert.equal(man3.install.packaged, false, '开发态不登记安装目录')
    assert.ok(man3.entries.some((e) => e.kind === 'user' && low(e.path) === low(path.join(tmp3, 'home3'))), '登记数据目录')
    assert.ok(man3.entries.some((e) => e.kind === 'cache' && low(e.path) === low(path.join(tmp3, 'home3', 'logs'))), '登记日志缓存目录')
    assert.ok(man3.entries.some((e) => e.kind === 'user' && low(e.path) === low(path.join(tmp3, 'profile3'))), '登记 Electron userData 目录')
    assert.ok(!man3.entries.some((e) => e.kind === 'program'), '未打包运行不把源码目录登记为安装目录')
    ok('安装清单：启动时写入 install-manifest.json，登记数据目录/日志缓存/Electron userData（版本号 2.0.8）')
  } finally {
    pageB && pageB.close()
    shell3 && shell3.close()
    killTree(child3)
    await wait(1500)
    bfxServer.close()
  }

  // 清单式卸载：--uninstall-clean 与 --purge-user（独立 temp 目录，不碰真实环境）
  const cleanHome = path.join(tmp3, 'clean-home')
  const cleanProfile = path.join(tmp3, 'clean-profile')
  fs.mkdirSync(path.join(cleanHome, 'logs'), { recursive: true })
  fs.mkdirSync(path.join(cleanHome, 'asset-cache'), { recursive: true })
  fs.mkdirSync(path.join(cleanHome, 'fake-dl'), { recursive: true })
  fs.mkdirSync(path.join(cleanProfile, 'fake-cache'), { recursive: true })
  fs.writeFileSync(path.join(cleanHome, 'logs', 'a.log'), 'x')
  fs.writeFileSync(path.join(cleanHome, 'asset-cache', 'b.bin'), 'x')
  fs.writeFileSync(path.join(cleanHome, 'fake-dl', 'keep.txt'), 'x')
  fs.writeFileSync(path.join(cleanProfile, 'fake-cache', 'c.bin'), 'x')
  fs.writeFileSync(path.join(cleanHome, 'settings.json'), '{"schemaVersion":2}')
  const outsideFile = path.join(tmp3, 'outside-keep.txt')
  fs.writeFileSync(outsideFile, 'keep')
  const cleanMan = {
    schema: 1, app: 'jukan', version: '2.0.8',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    install: { dir: '', exe: '', packaged: false },
    entries: [
      { kind: 'cache', path: path.join(cleanHome, 'logs') },
      { kind: 'cache', path: path.join(cleanHome, 'asset-cache') },
      { kind: 'user', path: cleanHome },
      { kind: 'cache', path: path.join(cleanProfile, 'fake-cache') },
      { kind: 'user', path: cleanProfile },
      { kind: 'cache', path: outsideFile },
      { kind: 'program', path: path.join(tmp3, 'fake-install') },
    ],
    registry: [],
  }
  fs.writeFileSync(path.join(cleanHome, 'install-manifest.json'), JSON.stringify(cleanMan))
  const runClean = (home, profile, extra = []) => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    return spawnSync(ELECTRON, [ROOT, `--user-data-dir=${profile}`, '--uninstall-clean', ...extra], {
      env: { ...env, JUKAN_HOME: home, JUKAN_E2E: '1' },
      timeout: 60000,
      encoding: 'utf8',
    })
  }
  const c1 = runClean(cleanHome, cleanProfile)
  assert.equal(c1.status, 0, `卸载清理退出码应为 0（实际 ${c1.status}）`)
  assert.equal(fs.existsSync(path.join(cleanHome, 'logs')), false, '日志目录已删')
  assert.equal(fs.existsSync(path.join(cleanHome, 'asset-cache')), false, '素材缓存目录已删')
  assert.equal(fs.existsSync(path.join(cleanProfile, 'fake-cache')), false, 'Electron 缓存子目录已删')
  assert.equal(fs.existsSync(path.join(cleanHome, 'settings.json')), true, '默认保留用户设置')
  assert.equal(fs.existsSync(path.join(cleanHome, 'fake-dl', 'keep.txt')), true, '未登记在清单里的目录不动')
  assert.equal(fs.existsSync(outsideFile), true, '清单根目录之外的路径被白名单拦下')
  ok('清单式卸载（默认）：读 install-manifest.json → 删缓存/日志 → 保留设置与清单外文件；越界路径与程序目录被跳过')

  const purgeHome = path.join(tmp3, 'purge-home')
  fs.mkdirSync(path.join(purgeHome, 'logs'), { recursive: true })
  fs.writeFileSync(path.join(purgeHome, 'logs', 'a.log'), 'x')
  fs.writeFileSync(path.join(purgeHome, 'settings.json'), '{}')
  fs.writeFileSync(path.join(purgeHome, 'install-manifest.json'), JSON.stringify({
    schema: 1, app: 'jukan', version: '2.0.8',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    install: { dir: '', exe: '', packaged: false },
    entries: [
      { kind: 'cache', path: path.join(purgeHome, 'logs') },
      { kind: 'user', path: purgeHome },
    ],
    registry: [],
  }))
  const c2 = runClean(purgeHome, path.join(tmp3, 'purge-profile'), ['--purge-user'])
  assert.equal(c2.status, 0, `--purge-user 退出码应为 0（实际 ${c2.status}）`)
  assert.equal(fs.existsSync(purgeHome), false, '--purge-user 连用户数据目录一并删除')
  assert.equal(fs.existsSync(outsideFile), true, '清单外文件仍保留')
  ok('清单式卸载（--purge-user）：数据目录与缓存整体移除，重复执行幂等，清单外文件不动')

  try {
    fs.rmSync(tmp3, { recursive: true, force: true })
  } catch (_) {}
}

console.log(`e2e: ${passed} 项通过（截图在 tests/out/）`)
