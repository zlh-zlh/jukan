import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

const BUILD = 'C:/Users/zlh/WorkBuddy/2026-12-20-21-31-45/jukan-win-build'
const ROOT = path.join(BUILD, 'v2')
const ELECTRON = path.join(BUILD, 'runtime', 'electron-45.5.0', 'electron.exe')
const PORT = 9476
const OUT = 'C:/Users/zlh/WorkBuddy/2026-12-20-21-31-45/jukan-win-build/v2/tests/out/tencent-live'
fs.mkdirSync(OUT, { recursive: true })
const HOME_URL = process.env.TX_URL || 'https://v.qq.com/channel/choice'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jukan2-tx-'))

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
  `jukan://open?platform=tencent&url=${encodeURIComponent(HOME_URL)}`,
], { env: { ...env, JUKAN_HOME: path.join(tmp, 'home') }, stdio: 'ignore' })

const report = { steps: [] }
const log = (k, v) => { report.steps.push({ k, v }); console.log(k, JSON.stringify(v)) }
try {
  let tlist = []
  for (let i = 0; i < 60; i++) {
    try { tlist = await targets() } catch (_) {}
    const tp = tlist.find((t) => t.type === 'page' && /v\.qq\.com/.test(t.url))
    if (tp && tp.title) break
    await wait(500)
  }
  const shell = tlist.find((t) => t.url.includes('jukan://shell/index.html'))
  const sc = new Cdp(shell); await sc.connect(); await sc.send('Runtime.enable'); await sc.send('Page.enable')
  await sc.screenshot(path.join(OUT, '01-shell.png'))
  log('shell', await sc.eval('({ url: location.href, title: document.title })'))

  // 平台页 target
  let vq = (await targets()).filter((t) => t.type === 'page' && /v\.qq\.com/.test(t.url))
  log('targets', vq.map((t) => ({ url: t.url.slice(0, 140), title: t.title.slice(0, 80) })))
  if (!vq.length) throw new Error('没有腾讯视频页面')
  const coverT = vq.find((t) => /\/x\/(cover|page|movie|advplay)\//.test(t.url))
  if (coverT) {
    const vc = new Cdp(coverT); await vc.connect(); await vc.send('Runtime.enable'); await vc.send('Page.enable')
    for (let i = 0; i < 30; i++) {
      const st = await vc.eval('({ ready: document.readyState, text: document.body ? document.body.innerText.slice(0, 120) : "" })')
      if (st.ready === 'complete' && st.text) break
      await wait(500)
    }
    await wait(6000)
    const vt = await vc.eval('document.body ? document.body.innerText.slice(0, 1200) : "(no body)"')
    log('coverText', vt)
    log('coverTitle', await vc.eval('document.title'))
    log('coverUrl', await vc.eval('location.href'))
    log('alien', /外星人|劫走/.test(vt))
    await vc.screenshot(path.join(OUT, '04-cover-target.png'))
    log('coverVideos', await vc.eval(`(() => [...document.querySelectorAll('video')].map(v => ({ src: (v.currentSrc || v.src || '').slice(0, 90), paused: v.paused, rs: v.readyState, w: v.videoWidth, h: v.videoHeight, err: v.error ? v.error.message : '' })))()`))
    throw new Error('__COVER_DONE__')
  }
  const pc = new Cdp(vq[0]); await pc.connect(); await pc.send('Runtime.enable'); await pc.send('Page.enable'); await pc.send('Network.enable')
  await wait(2500)
  await pc.send('Network.setCookie', { name: 'jukan_probe', value: 'yes', domain: '.qq.com', path: '/', secure: true })
  log('platformCookie', await pc.eval(`document.cookie.includes('jukan_probe=yes')`))
  log('platformUA', await pc.eval('navigator.userAgent'))
  const homeText = await pc.eval('document.body ? document.body.innerText.slice(0, 600) : "(no body)"')
  log('homeText', homeText)
  log('homeTitle', await pc.eval('document.title'))
  await pc.screenshot(path.join(OUT, '02-tencent-home.png'))

  // 找视频链接
  const links = await pc.eval(`(() => [...document.querySelectorAll('a[href*="/x/cover/"], a[href*="/x/page/"]')].map(a => ({ href: a.href, text: (a.innerText || a.textContent || '').trim().slice(0, 40) })).filter(x => x.href).slice(0, 8))()`)
  log('videoLinks', links)
  if (links && links.length) {
    const target = links[0]
    // 用真实点击（坐标）更接近用户操作；先尝试直接点元素
    await pc.eval(`(() => { const a = document.querySelector('a[href*="/x/cover/"], a[href*="/x/page/"]'); if (!a) return false; a.click(); return true })()`, { userGesture: true })
    await wait(2500)
    const after = await targets()
    log('targetsAfterClick', after.map((t) => ({ type: t.type, url: t.url.slice(0, 160), title: t.title.slice(0, 80) })))
    const vw = after.find((t) => /\/x\/(cover|page|movie|advplay)\//.test(t.url) && !vq.some((x) => x.id === t.id))
    if (vw) {
      const vc = new Cdp(vw); await vc.connect(); await vc.send('Runtime.enable'); await vc.send('Page.enable')
      await wait(7000)
      const vt = await vc.eval('document.body ? document.body.innerText.slice(0, 800) : "(no body)"')
      log('videoWindowText', vt)
      log('videoWindowTitle', await vc.eval('document.title'))
      log('videoWindowUrl', await vc.eval('location.href'))
      log('videoCookieShared', await vc.eval(`document.cookie.includes('jukan_probe=yes')`))
      log('videoWindowUA', await vc.eval('navigator.userAgent'))
      await vc.screenshot(path.join(OUT, '03-video-window.png'))
      log('videoEls', await vc.eval(`(() => [...document.querySelectorAll('video')].map(v => ({ src: (v.currentSrc || v.src || '').slice(0, 80), paused: v.paused, rs: v.readyState, w: v.videoWidth, h: v.videoHeight, err: v.error ? v.error.message : '' })))()`))
    } else {
      log('videoWinMissing', true)
      await pc.screenshot(path.join(OUT, '03-no-video-window.png'))
    }
  }
} catch (e) {
  report.error = String((e && e.stack) || e)
  console.error('ERROR', report.error)
} finally {
  try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch (_) {}
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2))
  console.log('OUT_DIR', OUT)
}
