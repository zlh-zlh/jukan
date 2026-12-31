/**
 * 聚看品牌与图标套件生成器（零外部依赖，使用 Electron 自带 Chromium 精确光栅化 SVG）。
 * 用法：node scripts/build-icons.mjs
 * 产出：
 *   assets/brand/{logo.svg, glyph.svg, tray.svg}
 *   assets/icons/jukan.ico（16–256 多分辨率）、jukan.icns、各尺寸 PNG、托盘专用 PNG
 *   build/icon.ico、build/icon.png（供未来打包配置使用；脚本不触碰 pack/）
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1e294d"/><stop offset="0.55" stop-color="#131a33"/><stop offset="1" stop-color="#0b1022"/></linearGradient>
    <linearGradient id="c1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2de2f2"/><stop offset="1" stop-color="#0284c7"/></linearGradient>
    <linearGradient id="c2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b794ff"/><stop offset="1" stop-color="#5b21b6"/></linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#38bdf8" stop-opacity="0.7"/><stop offset="1" stop-color="#a855f7" stop-opacity="0.6"/></linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#38bdf8" stop-opacity="0.22"/><stop offset="1" stop-color="#38bdf8" stop-opacity="0"/></radialGradient>
    <filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="16" stdDeviation="24" flood-color="#040814" flood-opacity="0.6"/></filter>
  </defs>
  <rect x="32" y="32" width="960" height="960" rx="232" fill="url(#bg)"/>
  <rect x="32" y="32" width="960" height="960" rx="232" fill="url(#glow)"/>
  <rect x="38" y="38" width="948" height="948" rx="226" fill="none" stroke="#ffffff" stroke-opacity="0.13" stroke-width="6"/>
  <g filter="url(#sh)">
    <g transform="rotate(-13 370 512)"><rect x="196" y="296" width="348" height="432" rx="104" fill="url(#c1)"/></g>
    <g transform="rotate(13 654 512)"><rect x="480" y="296" width="348" height="432" rx="104" fill="url(#c2)"/></g>
    <rect x="252" y="288" width="520" height="448" rx="118" fill="#101830" stroke="url(#rim)" stroke-width="6"/>
    <path d="M464 412 C464 391 487 381 503 392 L640 494 C655 505 655 527 640 538 L503 640 C487 651 464 641 464 620 Z" fill="#f8fafc"/>
  </g>
</svg>`

const GLYPH_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="c1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2de2f2"/><stop offset="1" stop-color="#0284c7"/></linearGradient>
    <linearGradient id="c2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b794ff"/><stop offset="1" stop-color="#5b21b6"/></linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#38bdf8" stop-opacity="0.85"/><stop offset="1" stop-color="#a855f7" stop-opacity="0.75"/></linearGradient>
  </defs>
  <g transform="rotate(-13 370 512)"><rect x="150" y="272" width="376" height="480" rx="112" fill="url(#c1)"/></g>
  <g transform="rotate(13 654 512)"><rect x="498" y="272" width="376" height="480" rx="112" fill="url(#c2)"/></g>
  <rect x="236" y="264" width="552" height="496" rx="128" fill="#131c36" stroke="url(#rim)" stroke-width="12"/>
  <path d="M468 400 C468 376 494 365 512 378 L662 494 C678 506 678 528 662 540 L512 656 C494 669 468 658 468 634 Z" fill="#f8fafc"/>
</svg>`

// 托盘小图标：深色底 + 高对比渐变描边 + 大三角，16×16 下依然清晰，深浅任务栏均可见
const TRAY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <defs>
    <linearGradient id="tr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22d3ee"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient>
  </defs>
  <rect x="3" y="3" width="58" height="58" rx="16" fill="#101830" stroke="url(#tr)" stroke-width="4"/>
  <path d="M24 20.5 C24 18.6 26.1 17.6 27.7 18.5 L44 30.5 C45.5 31.6 45.5 32.4 44 33.5 L27.7 45.5 C26.1 46.4 24 45.4 24 43.5 Z" fill="#ffffff"/>
</svg>`

function buildIco(entries) {
  const header = Buffer.alloc(6 + entries.length * 16)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  let offset = header.length
  const parts = [header]
  entries.forEach(({ size, data }, i) => {
    const o = 6 + i * 16
    header.writeUInt8(size >= 256 ? 0 : size, o)
    header.writeUInt8(size >= 256 ? 0 : size, o + 1)
    header.writeUInt16LE(1, o + 4)
    header.writeUInt16LE(32, o + 6)
    header.writeUInt32LE(data.length, o + 8)
    header.writeUInt32LE(offset, o + 12)
    offset += data.length
    parts.push(data)
  })
  return Buffer.concat(parts)
}

function buildIcns(entries) {
  const chunks = []
  for (const { type, data } of entries) {
    const head = Buffer.alloc(8)
    head.write(type, 0, 'ascii')
    head.writeUInt32BE(8 + data.length, 4)
    chunks.push(head, data)
  }
  const body = Buffer.concat(chunks)
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'ascii')
  head.writeUInt32BE(8 + body.length, 4)
  return Buffer.concat([head, body])
}

async function renderInElectron() {
  const { app, BrowserWindow } = await import('electron')
  app.disableHardwareAcceleration()
  await app.whenReady()
  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 1024,
    useContentSize: true,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true },
  })
  const brandDir = path.join(ROOT, 'assets', 'brand')
  const iconsDir = path.join(ROOT, 'assets', 'icons')
  const buildDir = path.join(ROOT, 'build')
  fs.mkdirSync(brandDir, { recursive: true })
  fs.mkdirSync(iconsDir, { recursive: true })
  fs.mkdirSync(buildDir, { recursive: true })

  fs.writeFileSync(path.join(brandDir, 'logo.svg'), LOGO_SVG)
  fs.writeFileSync(path.join(brandDir, 'glyph.svg'), GLYPH_SVG)
  fs.writeFileSync(path.join(brandDir, 'tray.svg'), TRAY_SVG)

  async function renderPng(svg, size) {
    const base = Number(svg.match(/viewBox="0 0 (\d+) (\d+)"/)[1])
    const scale = size / base
    const html = `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;width:1024px;height:1024px"><div style="width:${base}px;height:${base}px;transform:scale(${scale});transform-origin:0 0">${svg}</div></body></html>`
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    await new Promise((r) => setTimeout(r, 90))
    return (await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size })).toPNG()
  }

  for (const size of [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024]) {
    const png = await renderPng(LOGO_SVG, size)
    fs.writeFileSync(path.join(iconsDir, `icon-${size}.png`), png)
  }
  fs.copyFileSync(path.join(iconsDir, 'icon-256.png'), path.join(iconsDir, 'jukan-256.png'))
  fs.copyFileSync(path.join(iconsDir, 'icon-1024.png'), path.join(brandDir, 'app-icon-1024.png'))
  fs.copyFileSync(path.join(iconsDir, 'icon-512.png'), path.join(brandDir, 'app-icon-512.png'))

  const icoSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
  const ico = buildIco(icoSizes.map((size) => ({ size, data: fs.readFileSync(path.join(iconsDir, `icon-${size}.png`)) })))
  fs.writeFileSync(path.join(iconsDir, 'jukan.ico'), ico)
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico)
  fs.copyFileSync(path.join(iconsDir, 'icon-512.png'), path.join(buildDir, 'icon.png'))

  const icnsTypes = [['icp4', 16], ['icp5', 32], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024]]
  const icns = buildIcns(icnsTypes.map(([type, size]) => ({ type, data: fs.readFileSync(path.join(iconsDir, `icon-${size}.png`)) })))
  fs.writeFileSync(path.join(iconsDir, 'jukan.icns'), icns)

  for (const size of [16, 20, 24, 32, 48]) {
    const png = await renderPng(TRAY_SVG, size)
    fs.writeFileSync(path.join(iconsDir, `jukan-tray-${size}.png`), png)
    if (size === 32) fs.writeFileSync(path.join(iconsDir, 'jukan-tray.png'), png)
  }

  // 顶栏/加载页用的透明底图形 SVG 副本（壳层协议直接可访问的目录）
  const shellAssets = path.join(ROOT, 'src', 'renderer', 'shell', 'brand')
  fs.mkdirSync(shellAssets, { recursive: true })
  fs.writeFileSync(path.join(shellAssets, 'logo.svg'), LOGO_SVG)
  fs.writeFileSync(path.join(shellAssets, 'glyph.svg'), GLYPH_SVG)

  console.log('icons built:', icoSizes.length, 'ICO sizes + ICNS + tray sizes in', iconsDir)
  win.destroy()
  app.exit(0)
}

if (process.versions.electron) {
  renderInElectron().catch((err) => {
    console.error('icon render failed:', err)
    process.exit(1)
  })
} else {
  const localElectron = path.resolve(ROOT, '..', 'runtime', 'electron-45.5.0', 'electron.exe')
  const exe = fs.existsSync(localElectron) ? localElectron : 'electron'
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const r = spawnSync(exe, [fileURLToPath(import.meta.url)], { env, stdio: 'inherit', windowsHide: true })
  process.exit(r.status === 0 ? 0 : 1)
}
