import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

const BUILD = 'C:/Users/zlh/WorkBuddy/2026-12-20-21-31-45/jukan-win-build'
const ROOT = path.join(BUILD, 'v2')
const ELECTRON = path.join(BUILD, 'runtime', 'electron-45.5.0', 'electron.exe')
const PORT = 9475
const URL_V = 'https://v.youku.com/v_show/id_XNjQ2ODQ0MDAw.html'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jukan2-live-'))

class Cdp {
  constructor(info) { this.info = info; this.id = 0; this.pending = new Map() }
  connect() {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(this.info.webSocketDebuggerUrl)
      this.ws.addEventListener('message', (ev) => {
        const m = JSON.parse(ev.data)
        if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); p.resolve(m) }
      })
      this.ws.addEventListener('open', res)
      this.ws.addEventListener('error', () => rej(new Error('cdp fail')))
    })
  }
  send(method, params = {}) {
    return new Promise((resolve) => {
      const id = ++this.id
      this.pending.set(id, { resolve })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression, { userGesture = false } = {}) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture })
    if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text || 'eval error')
    return r.result && r.result.result ? r.result.result.value : undefined
  }
  async click(x, y) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
      await wait(60)
    }
  }
  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' })
    if (r.result && r.result.data) fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'))
  }
}

async function targets() {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/list`)
  return r.json()
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.NODE_OPTIONS
const child = spawn(ELECTRON, [
  ROOT,
  `--user-data-dir=${path.join(tmp, 'profile')}`,
  `--remote-debugging-port=${PORT}`,
  '--disable-gpu',
  '--disable-features=CalculateNativeWinOcclusion',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  `jukan://open?url=${encodeURIComponent(URL_V)}`,
], { env: { ...env, JUKAN_HOME: path.join(tmp, 'home') }, stdio: 'ignore' })

const out = { root: tmp, steps: [] }
const log = (k, v) => { out.steps.push({ k, v }); console.log(k, JSON.stringify(v)) }
try {
  let tlist = []
  for (let i = 0; i < 80; i++) {
    try { tlist = await targets() } catch (_) {}
    if (tlist.some((t) => /v\.youku\.com|youku\.com\/v_show/i.test(t.url))) break
    await wait(500)
  }
  const youku = tlist.filter((t) => /v\.youku\.com|youku\.com\/v_show/i.test(t.url))
  log('targets', tlist.map((t) => ({ type: t.type, url: t.url.slice(0, 120), title: t.title.slice(0, 60) })))
  if (!youku.length) throw new Error('未打开优酷视频页')

  const c = new Cdp(youku[0]); await c.connect()
  await c.send('Page.enable'); await c.send('Runtime.enable')
  // 等页面加载 + preload 注入
  let host = null
  for (let i = 0; i < 50; i++) {
    host = await c.eval(`(() => { const e = document.getElementById('jukan-fav-float'); return e ? { fav: e.getAttribute('data-fav'), display: getComputedStyle(e).display, vis: e.getAttribute('data-vis') } : null })()`)
    if (host) break
    await wait(500)
  }
  log('host', host)
  if (!host) {
    log('preload', await c.eval(`({ cfg: typeof window.__jukanFavHost, init: JSON.stringify(window.__jukanFavInit || null), host: typeof window.__jukanFavHost })`))
    throw new Error('优酷视频窗未出现自绘收藏按钮')
  }
  await c.eval('window.dispatchEvent(new Event("pointermove")); true')
  let vis = null
  for (let i = 0; i < 12; i++) {
    vis = await c.eval(`(() => { const e = document.getElementById('jukan-fav-float'); return e ? { vis: e.getAttribute('data-vis'), display: getComputedStyle(e).display, opacity: getComputedStyle(e).opacity } : null })()`)
    if (vis && vis.vis === '1') break
    await wait(300)
  }
  log('visible', vis)
  await c.screenshot(path.join(tmp, 'youku-fav-visible.png'))
  const rect = await c.eval(`(() => { const r = document.getElementById('jukan-fav-float').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
  log('rect', rect)
  await c.click(rect.x, rect.y)
  let after = null
  for (let i = 0; i < 20; i++) {
    after = await c.eval(`(() => { const e = document.getElementById('jukan-fav-float'); return { fav: e.getAttribute('data-fav'), res: document.documentElement.getAttribute('data-jukan-fav-res') } })()`)
    if (after.fav === '1') break
    await wait(300)
  }
  log('afterClick', after)
  await c.screenshot(path.join(tmp, 'youku-fav-clicked.png'))

  // 检查壳层全局收藏
  const shell = tlist.find((t) => t.url.includes('jukan://shell/index.html'))
  if (shell) {
    const sc = new Cdp(shell); await sc.connect()
    const list = await sc.eval('window.hub.invoke("favorites:list")')
    log('favorites', list && list.data ? { ok: list.ok, items: (list.data.favorites || []).map((f) => ({ platform: f.platform, title: f.title, url: f.url, category: f.category })), groups: (list.data.groups || []).map((g) => ({ name: g.name || g.id, count: (g.items || g.favorites || []).length })) } : list)
  }
} catch (e) {
  out.error = String(e && e.message || e)
  console.error('ERROR', out.error)
} finally {
  try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch (_) {}
  fs.writeFileSync(path.join(tmp, 'result.json'), JSON.stringify(out, null, 2))
  console.log('ARTIFACT_DIR', tmp)
}
