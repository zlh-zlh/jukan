/**
 * 生成应用图标：深色圆角底 + 四家品牌色的极光渐变 + 白色播放三角。
 * 用法：electron build/make-icon.js <输出路径.png> [尺寸列表]
 */
const { app, BrowserWindow } = require('electron')
const fs = require('fs')

const OUT = process.argv[2] || '/tmp/jukan-icon.png'
const SIZES = (process.argv[3] || '512,256,128,64,48').split(',').map(Number)

const S = 512
// 四家品牌色，取自 src/channels.js
const BRAND = ['#FF5C38', '#00DA5A', '#61F6FF', '#FB7299']
const R = 178 // 圆环半径
const CIRC = 2 * Math.PI * R
const DASH = (CIRC * 78) / 360 // 每段 78°
const GAP = (CIRC * 12) / 360 // 间隙 12°
const STEP = DASH + GAP

const html = () => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;padding:0;background:transparent;width:${S}px;height:${S}px;overflow:hidden}
</style></head><body>
<svg width="${S}" height="${S}" viewBox="0 0 ${S} ${S}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <clipPath id="clip"><rect x="0" y="0" width="${S}" height="${S}" rx="112"/></clipPath>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#232630"/>
      <stop offset="100%" stop-color="#0E0F14"/>
    </linearGradient>
    <radialGradient id="halo" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <g clip-path="url(#clip)">
    <rect x="0" y="0" width="${S}" height="${S}" fill="url(#bg)"/>
    <circle cx="${S / 2}" cy="${S / 2}" r="200" fill="url(#halo)"/>
  </g>

  <!-- 四色圆环：每段 78°，留 12° 间隙，颜色不会互相污染 -->
  <g transform="rotate(-90 ${S / 2} ${S / 2})">
    ${BRAND.map(
      (c, i) => `<circle cx="${S / 2}" cy="${S / 2}" r="${R}" fill="none"
        stroke="${c}" stroke-width="17" stroke-linecap="butt"
        stroke-dasharray="${DASH.toFixed(2)} ${CIRC.toFixed(2)}"
        stroke-dashoffset="${(-STEP * i).toFixed(2)}"/>`,
    ).join('\n    ')}
  </g>

  <!-- 播放三角 -->
  <path d="M206 186 L332 256 L206 326 Z"
        fill="#FFFFFF" stroke="#FFFFFF" stroke-width="40" stroke-linejoin="round"/>

  <rect x="3" y="3" width="${S - 6}" height="${S - 6}" rx="110"
        fill="none" stroke="#FFFFFF" stroke-opacity="0.10" stroke-width="3"/>
</svg></body></html>`

app.commandLine.appendSwitch('no-sandbox')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: S,
    height: S,
    useContentSize: true,
    transparent: true,
    frame: false,
    webPreferences: { offscreen: true },
  })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html()))
  await new Promise((r) => setTimeout(r, 500))
  const shot = await win.webContents.capturePage({ x: 0, y: 0, width: S, height: S })
  win.destroy()

  for (const size of SIZES) {
    const img = size === S ? shot : shot.resize({ width: size, height: size, quality: 'best' })
    const file = size === SIZES[0] ? OUT : OUT.replace(/\.png$/, `-${size}.png`)
    fs.writeFileSync(file, img.toPNG())
    console.log('icon', file, img.getSize().width + 'x' + img.getSize().height)
  }
  app.exit(0)
})
