import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

const BUILD = 'C:/Users/zlh/WorkBuddy/2026-12-20-21-31-45/jukan-win-build'
const ROOT = path.join(BUILD, 'v2')
const ELECTRON = path.join(BUILD, 'runtime', 'electron-45.5.0', 'electron.exe')
const PORT = 9477
const OUT = path.join(ROOT, 'tests', 'out', 'tencent-login')
fs.mkdirSync(OUT, { recursive: true })
const HOME_URL = 'https://v.qq.com/channel/choice'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jukan2-txlogin-'))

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
    if (r.result && r.result.exceptionDetails) throw new Error((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || r.result.exceptionDetails.text || 'eval error')
    return r.result && r.result.result ? r.result.result.value : undefined
  }
  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' })
    if (r.result && r.result.data) fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'))
  }
}
async function targets() { return (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json() }

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.NODE_OPTIONS
const child = spawn(ELECTRON, [
  ROOT, `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${PORT}`, '--disable-gpu',
  '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  `jukan://open?platform=tencent&url=${encodeURIComponent(HOME_URL)}`,
], { env: { ...env, JUKAN_HOME: path.join(tmp, 'home') }, stdio: 'ignore' })

try {
  let tlist = []
  for (let i = 0; i < 60; i++) {
    try { tlist = await targets() } catch (_) {}
    if (tlist.some((t) => /v\.qq\.com\/channel\/choice/.test(t.url) && t.title)) break
    await wait(500)
  }
  const t = (await targets()).find((x) => /v\.qq\.com/.test(x.url))
  const c = new Cdp(t); await c.connect(); await c.send('Runtime.enable'); await c.send('Page.enable')
  for (let i = 0; i < 20; i++) { await wait(700); if (await c.eval(`!![...document.querySelectorAll('a,button,div,span,li')].find(e => (e.innerText||'').trim()==='登录' && e.getClientRects().length>0)`)) break }
  console.log('LOGIN_NODES', JSON.stringify(await c.eval(`[...document.querySelectorAll('a,button,div,span,li')].filter(e => (e.innerText||'').trim()==='登录').slice(0,4).map(e => ({ tag: e.tagName, cls: String(e.className).slice(0,50), rects: e.getClientRects().length, html: e.outerHTML.slice(0,200) }))`)))
  console.log('UA_PLATFORM', await c.eval('navigator.userAgent'))
  console.log('DOC_COOKIE_LEN', await c.eval('document.cookie.length'))
  // 找登录入口
  const loginEl = await c.eval(`(() => {
    const els = [...document.querySelectorAll('a,button,div,span,li')].filter(e => { const t = (e.innerText || '').trim(); return t === '登录' && e.getClientRects().length > 0 })
    if (!els.length) return null
    const e = els[els.length - 1]
    const r = e.getBoundingClientRect()
    return { tag: e.tagName, cls: String(e.className).slice(0, 60), x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }
  })()`)
  console.log('LOGIN_EL', JSON.stringify(loginEl))
  if (loginEl) {
    // 记录 window.open
    await c.eval(`(() => { window.__opens = []; const raw = window.open; window.open = function(u, ...a) { window.__opens.push(String(u)); return raw.apply(this, [u, ...a]) } })()`)
    for (const type of ['mousePressed', 'mouseReleased']) {
      await c.send('Input.dispatchMouseEvent', { type, x: loginEl.x, y: loginEl.y, button: 'left', clickCount: 1 })
      await wait(60)
    }
    await wait(2500)
    console.log('OPENS1', JSON.stringify(await c.eval('window.__opens || []')))
    await c.screenshot(path.join(OUT, '01-login-popover.png'))
    // 点「立即登录」
    const clickText = async (txt) => c.eval(`(() => { const es = [...document.querySelectorAll('button,div,span,a,p')].filter(e => (e.innerText||'').trim() === ${JSON.stringify(txt)} && e.getClientRects().length > 0); const e = es[es.length-1]; if (!e) return false; e.click(); return true })()`, { userGesture: true })
    console.log('CLICK_IMMEDIATE', await clickText('立即登录'))
    await wait(2000)
    await c.screenshot(path.join(OUT, '02-after-immediate.png'))
    console.log('TEXT2', JSON.stringify((await c.eval('document.body.innerText')).slice(0, 220)))
    // 点「同意并继续」
    console.log('CLICK_AGREE', await clickText('同意并继续'))
    await wait(3500)
    await c.screenshot(path.join(OUT, '03-after-agree.png'))
    console.log('TEXT3', JSON.stringify((await c.eval('document.body.innerText')).slice(0, 260)))
    console.log('OPENS', JSON.stringify(await c.eval('window.__opens || []')))
    console.log('AFTER_CLICK_TEXT', JSON.stringify((await c.eval('document.body.innerText')).slice(0, 500)))
    console.log('IFRAMES', JSON.stringify(await c.eval(`[...document.querySelectorAll('iframe')].map(f => ({ src: String(f.src).slice(0, 120), vis: f.offsetParent !== null })).filter(x => /login|ptlogin|qq\.com|xui|open\.weixin|wx/i.test(x.src) || x.vis)`)))
    console.log('TARGETS', JSON.stringify((await targets()).map((x) => ({ type: x.type, url: x.url.slice(0, 140), title: x.title.slice(0, 40) }))))
    await c.screenshot(path.join(OUT, '01-after-login-click.png'))
    // 关掉可能出现的登录弹窗后，测视频窗 UA / cookie 共享
  }
} catch (e) {
  console.error('ERROR', e && e.stack || e)
} finally {
  try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch (_) {}
  console.log('OUT_DIR', OUT)
}
