// 探针：把抖音网页端放进 WebContentsView，看它认不认我们这套壳，
// 顺便把首页真实导航链接抽出来（频道表要走一手数据，不猜）。
const fs = require('fs')
const { app, BrowserWindow, WebContentsView } = require('electron')

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'

app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu-sandbox')

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1280, height: 860 })
  const view = new WebContentsView({
    webPreferences: { partition: 'persist:douyin', sandbox: true, backgroundThrottling: false },
  })
  win.contentView.addChildView(view)
  view.setBounds({ x: 0, y: 0, width: 1280, height: 860 })
  const wc = view.webContents
  wc.setUserAgent(UA)

  wc.on('did-finish-load', () => console.log('[load]', wc.getURL()))
  wc.on('did-fail-load', (_e, code, desc, url) => console.log('[fail]', code, desc, url))
  wc.loadURL('https://www.douyin.com/?recommend=1')

  await new Promise((r) => setTimeout(r, 16000))

  try {
    const info = await wc.executeJavaScript(`(() => {
      const anchors = [...document.querySelectorAll('a')]
        .map(a => [ (a.textContent || '').trim(), a.getAttribute('href') || '' ])
        .filter(([t, h]) => t && t.length <= 8 && h && !h.startsWith('javascript'))
      const uniq = []
      const seen = new Set()
      for (const [t, h] of anchors) {
        const k = t + '|' + h
        if (seen.has(k)) continue
        seen.add(k); uniq.push([t, h])
      }
      return {
        title: document.title,
        url: location.href,
        vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio,
        hasVideo: !!document.querySelector('video'),
        anchors: uniq.slice(0, 70),
      }
    })()`)
    console.log('[probe]', JSON.stringify(info, null, 1))
  } catch (e) {
    console.log('[probe-err]', e && e.message)
  }

  try {
    fs.writeFileSync('/tmp/dy-probe.png', (await wc.capturePage()).toPNG())
    console.log('[shot] /tmp/dy-probe.png')
  } catch (e) {
    console.log('[shot-err]', e && e.message)
  }

  app.exit(0)
})
