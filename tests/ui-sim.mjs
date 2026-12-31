/** 临时模拟操作脚本：启动真实应用，模拟点击各入口并截图。用完即删。 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const ELECTRON = path.resolve(ROOT, '..', 'runtime', 'electron-45.5.0', 'electron.exe')
const OUT = path.join(ROOT, 'tests', 'out', 'sim')
fs.mkdirSync(OUT, { recursive: true })
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jukan2-sim-'))
const home = path.join(tmp, 'home')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.NODE_OPTIONS
const child = spawn(ELECTRON, [ROOT, `--user-data-dir=${path.join(tmp, 'profile')}`, '--remote-debugging-port=9422', '--disable-gpu'], {
  env: { ...env, JUKAN_HOME: home, JUKAN_E2E: '1' },
  stdio: 'ignore',
})

async function targets() {
  const r = await fetch('http://127.0.0.1:9422/json')
  return (await r.json()).filter((t) => t.type === 'page')
}
async function waitFor(fn, label, timeout = 30000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    try {
      const v = await fn()
      if (v) return v
    } catch (_) {}
    await wait(300)
  }
  throw new Error('等待超时: ' + label)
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
    await this.send('Runtime.enable')
    await this.send('Log.enable')
    await this.send('Page.enable')
    this.consoleErrors = []
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data)
      if (m.method === 'Runtime.exceptionThrown') this.consoleErrors.push('EXC: ' + (m.params.exceptionDetails.text || ''))
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') this.consoleErrors.push('LOG: ' + JSON.stringify({url:m.params.entry.url,source:m.params.entry.source,line:m.params.entry.lineNumber,text:m.params.entry.text}))
    })
    return this
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve) => {
      this.pending.set(id, { resolve })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true })
    if (r.result && r.result.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300))
    return r.result && r.result.result ? r.result.result.value : undefined
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' })
    if (r.result && r.result.data) {
      const f = path.join(OUT, name)
      fs.writeFileSync(f, Buffer.from(r.result.data, 'base64'))
      return f
    }
    return null
  }
  close() {
    try { this.ws.close() } catch (_) {}
  }
}

const log = (...a) => console.log(...a)
let ok = 0
let bad = 0
const step = (cond, msg, extra = '') => {
  if (cond) { ok += 1; log('  [ok]', msg, extra) } else { bad += 1; log('  [FAIL]', msg, extra) }
}

let shell
try {
  const info = await waitFor(async () => (await targets()).find((t) => /jukan:\/\/shell\/index\.html/.test(t.url)), '壳层页面')
  shell = new Cdp(info)
  await shell.connect()
  await waitFor(async () => (await shell.eval('document.querySelectorAll("#tabs .tab").length')) === 8, '七个平台页签与收藏页签')
  await wait(300) // 预热在后台进行
  const warmTargets = await targets()
  log('  启动 0.3s 时的页面 target 数:', warmTargets.length, '(含壳层)', warmTargets.filter((t) => /^https?:/.test(t.url)).length, '个平台已在后台加载')
  await wait(4500) // 模拟用户花几秒看首页后再操作
  log('\n[场景 1] 启动 → 主窗首屏')
  log('  页签:', await shell.eval('[...document.querySelectorAll("#tabs .tab .tab-name")].map(e=>e.textContent).join(" | ")'))
  log('  顶栏高度:', await shell.eval('Math.round(document.getElementById("topbar").getBoundingClientRect().height) + "px；第二层:" + document.getElementById("app").children[1].id'))
  log('  首页尺寸:', await shell.eval('innerWidth + "x" + innerHeight'))
  await shell.shot('01-first-screen.png')

  log('\n[场景 2] 逐个点击平台页签（观察激活态与顶栏变化）')
  const nTabs = await shell.eval('document.querySelectorAll("#tabs .tab:not(.fav-tab)").length')
  for (let i = 0; i < nTabs; i++) {
    const t0 = Date.now()
    await shell.eval(`document.querySelectorAll("#tabs .tab")[${i}].click(); true`)
    let attachMs = -1
    for (let k = 0; k < 60; k++) {
      const b = await shell.eval('window.hub.invoke("app:boot")')
      if (b && b.ok && b.data.platform && b.data.platform.attached) { attachMs = Date.now() - t0; break }
      await wait(50)
    }
    await wait(300)
    const name = await shell.eval('document.querySelector("#tabs .tab.active .tab-name")?.textContent')
    const showLoading = await shell.eval('!document.getElementById("stageLoading").hidden')
    const setHref = await shell.eval('document.getElementById("q").placeholder')
    log(`  点击 #${i + 1} → 激活: ${name} | 挂载耗时 ${attachMs}ms | 加载卡片可见: ${showLoading} | 搜索占位: ${setHref}`)
    if (i === 1) await shell.shot('02-tab-iqiyi.png')
    if (i === 3) await shell.shot('03-tab-bilibili.png')
    if (i === 6) await shell.shot('04-tab-ysp.png')
  }
  step(await shell.eval('document.querySelector("#tabs .tab.active .tab-name")?.textContent === "央视频"'), '页签逐一点击均切换成功，最后停在央视频')

  log('\n[场景 2.5] 收藏页与全局收藏按钮')
  await shell.eval('document.querySelector(\'#tabs .tab[data-id="favorites"]\').click(); true')
  await wait(500)
  step(await shell.eval('!document.getElementById("favoritesView").hidden && !!document.getElementById("btnFav")'), '收藏页与全局收藏按钮可见')
  await shell.shot('04b-favorites.png')
  await shell.eval('document.querySelector(\'#tabs .tab[data-id="ysp"]\').click(); true')
  await wait(400)

  log('\n[场景 3] 确认旧频道条已移除')
  step(await shell.eval('document.getElementById("channelbar") === null && document.getElementById("channels") === null'), '频道条已整体移除（单层顶栏）')

  log('\n[场景 4] 搜索框输入并点击「搜索」')
  const q = await shell.eval('(() => { const el = document.getElementById("q"); el.focus(); el.value = "庆余年"; el.dispatchEvent(new Event("input", { bubbles: true })); return el.value })()')
  await shell.eval('document.getElementById("btnSearch").click(); true')
  await wait(2500)
  log('  输入框值:', q, '| 加载卡片可见:', await shell.eval('!document.getElementById("stageLoading").hidden'))
  await shell.shot('06-after-search.png')

  log('\n[场景 5] 打开设置面板（schema 生成）')
  await shell.eval('document.getElementById("btnSettings").click(); true')
  await wait(1200)
  const rowCount = await shell.eval('document.querySelectorAll("#panelBody .set-row").length')
  const panelTitle = await shell.eval('document.getElementById("panelTitle").textContent')
  log('  面板标题:', panelTitle, '| 设置行数:', rowCount)
  log('  设置项 key:', await shell.eval('[...document.querySelectorAll("#panelBody .set-row[data-key]")].map(e=>e.dataset.key).join(", ")'))
  await shell.shot('07-settings.png')
  step(panelTitle === '设置' && rowCount >= 11, `设置面板打开，${rowCount} 行（含诊断/缓存/日志区）`)
  const logInfo = await shell.eval(`(() => { const b = document.getElementById('logView'); if (!b) return null; b.scrollIntoView({ block: 'center' }); return { len: b.textContent.length, meta: document.getElementById('logMeta').textContent, head: b.textContent.split('\\n').slice(-3).join(' || ').slice(0, 260) } })()`)
  await wait(300)
  await shell.shot('07b-logs.png')
  log('  运行日志界面:', JSON.stringify(logInfo))
  step(!!logInfo && logInfo.len > 100 && /platform|app|media/.test(logInfo.head), `设置 → 运行日志显示 ${logInfo ? logInfo.len : 0} 字符（${logInfo ? logInfo.meta : ''}）`)

  log('\n[场景 6] 在设置面板里切换「置顶」相关/改一个下拉并保存')
  const changed = await shell.eval(`(async () => {
    const sel = document.querySelector('#panelBody .set-row[data-key="powerMode"] select') || document.querySelector('#panelBody .set-row select')
    if (!sel) return 'no-select'
    const key = sel.closest('.set-row').dataset.key
    const before = sel.value
    const opt = [...sel.options].find(o => o.value !== sel.value)
    sel.value = opt.value
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise(r => setTimeout(r, 600))
    return key + ':' + before + '->' + opt.value
  })()`)
  log('  切换设置:', changed, '| toast:', await shell.eval('[...document.querySelectorAll("#toasts .toast")].map(e=>e.textContent).join(" / ")'))
  await shell.shot('08-settings-changed.png')

  log('\n[场景 7] 诊断快照「查看」')
  await shell.eval('(() => { const b = [...document.querySelectorAll("#panelBody button")].find(x => x.textContent === "查看"); if (b) b.click(); return !!b })()')
  await wait(1200)
  const diagLen = await shell.eval('(document.querySelector("#panelBody pre.diag")?.textContent || "").length')
  log('  诊断文本长度:', diagLen)
  await shell.eval('document.querySelector("#panelBody")?.scrollTo?.(0, 99999); true')
  await wait(300)
  await shell.shot('09-diagnostics.png')
  step(diagLen > 200, `诊断快照渲染成功（${diagLen} 字符）`)

  log('\n[场景 8] 素材缓存信息 + 导航动作（刷新/首页/后退）')
  await shell.eval('window.hub.invoke("nav:reload")')
  await wait(1200)
  await shell.eval('window.hub.invoke("nav:home")')
  await wait(1200)
  await shell.eval('window.hub.invoke("nav:back")')
  await wait(800)

  log('\n[场景 9] 关闭设置面板 → 打开「观看记录」')
  await shell.eval('document.getElementById("btnPanelClose").click(); true')
  await wait(400)
  await shell.eval('document.getElementById("btnLibrary").click(); true')
  await wait(1200)
  const libTitle = await shell.eval('document.getElementById("panelTitle").textContent')
  const libText = await shell.eval('(document.getElementById("panelBody").innerText || "").replace(/\\n+/g, " | ").slice(0, 200)')
  log('  面板标题:', libTitle, '| 内容:', libText)
  await shell.shot('10-library.png')
  step(libTitle === '观看记录', '观看记录面板打开')

  // 面板打开时切平台页签：面板应自动收起，不再盖在平台页面上
  await shell.eval('document.querySelectorAll("#tabs .tab")[0].click(); true')
  await wait(900)
  const panelClosedOnTab = await shell.eval('document.getElementById("panel").hidden')
  log('  切页签后面板 hidden:', panelClosedOnTab)
  step(panelClosedOnTab, '切平台页签时面板自动关闭')

  log('\n[场景 10] 窗口控制：置顶、最大化（点按钮并核对状态）')
  await shell.eval('document.getElementById("btnPanelClose").click(); true')
  await wait(300)
  await shell.eval('document.getElementById("btnTop").click(); true')
  await wait(800)
  log('  置顶按钮 active:', await shell.eval('document.getElementById("btnTop").classList.contains("active")'), '| aria-pressed:', await shell.eval('document.getElementById("btnTop").getAttribute("aria-pressed")'))
  log('  toast:', await shell.eval('[...document.querySelectorAll("#toasts .toast")].map(e=>e.textContent).join(" / ")'))
  await shell.shot('11-topmost.png')
  await shell.eval('document.getElementById("btnTop").click(); true')
  await wait(500)
  await shell.eval('document.getElementById("btnMax").click(); true')
  await wait(900)
  log('  最大化后 innerWidth x innerHeight:', await shell.eval('innerWidth + "x" + innerHeight'), '| 按钮符号:', await shell.eval('document.getElementById("btnMax").textContent'))
  await shell.shot('12-maximized.png')
  await shell.eval('document.getElementById("btnMax").click(); true')
  await wait(700)
  log('  还原后尺寸:', await shell.eval('innerWidth + "x" + innerHeight'))

  log('\n[场景 11] 通过 window.hub 直接查询当前状态（诊断一致性）')
  const diag = await shell.eval('window.hub.invoke("diag:snapshot").then(r => ({ ok: r.ok, ver: r.data.app.version, bootMs: r.data.bootMs, chs: r.data.channels.length, platforms: r.data.platforms?.length, cache: r.data.cache?.used, hotkeys: r.data.hotkeys?.table?.length }))')
  log('  诊断:', JSON.stringify(diag))
  const plats = await shell.eval('window.hub.invoke("app:boot").then(r => r.data.platforms.map(p => p.name + ":" + p.id).join(" | "))')
  log('  平台:', plats)

  log('\n[场景 12] 四个平台视图的 webContents 是否都在（从 /json 列表看）')
  const tg = await targets()
  const urls = tg.map((t) => t.url.replace(/\?.*$/, '').slice(0, 70))
  log('  当前页面 target 数:', urls.length)
  for (const u of urls) log('   -', u)

  log('\n[壳层 console 错误]', shell.consoleErrors.length ? JSON.stringify(shell.consoleErrors, null, 1) : '无')
  step(shell.consoleErrors.length === 0, '壳层页面无 JS 异常/错误日志')

  log('\n[应用日志尾部]')
  const logDir = path.join(home, 'logs')
  if (fs.existsSync(logDir)) {
    const files = fs.readdirSync(logDir)
    log('  日志文件:', files.join(', '))
    const latest = files.map((f) => path.join(logDir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
    if (latest) log(fs.readFileSync(latest, 'utf8').split('\n').slice(-25).join('\n'))
  } else {
    log('  无日志目录:', fs.readdirSync(home).join(', '))
  }

  log(`\n汇总：${ok} 项通过，${bad} 项失败`)
} catch (e) {
  console.error('\n模拟中断:', (e && e.stack) || e)
  bad += 1
} finally {
  try { shell && shell.close() } catch (_) {}
  try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch (_) {}
  setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {} }, 500)
}
process.exit(bad ? 1 : 0)
