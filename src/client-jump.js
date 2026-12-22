/**
 * 客户端跳转接管
 *
 * 背景（作者要求）：五家网页里到处是「打开客户端 / 下载客户端 / APP 内打开」，跳的往往是
 * qqlive:// iqiyi:// youku:// bilibili:// snssdk1128:// 这类私有协议，系统装过官方客户端就会把它拉起来。
 * 聚看要做的：把这些跳转全部截下来，翻译回对应的网页视频地址，留在聚看自己的窗口里打开；
 * 同时把系统里这些协议关联到聚看，就算从外部点链接也落到聚看，而不是官方客户端。
 *
 * 模块职责：
 *   - translateClientUrl(raw, fallbackPlatform)：把私有协议翻成 https 网页地址（纯函数，便于自测）
 *   - isClientSchemeUrl(raw)：是否私有协议链接
 *   - registerProtocols(on)：注册 / 注销系统协议关联
 *       · Windows：写 HKCU（覆盖官方客户端在 HKLM 的注册）
 *       · Linux：写 ~/.local/share/applications/jukan-url-handlers.desktop + ~/.config/mimeapps.list
 *   - PAGE_SCRIPT：注入页面的守卫脚本（藏掉客户端跳转入口 + 拦截点击）
 */
'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

// 五家客户端用到的 URL Scheme（含常见别名）
const CLIENT_SCHEMES = [
  'tencentvideo',
  'qqlive',
  'iqiyi',
  'qiyi',
  'youku',
  'bilibili',
  'douyin',
  'snssdk1128',
  'aweme',
]

const SCHEME_RE = /^(tencentvideo|qqlive|iqiyi|qiyi|youku|bilibili|douyin|snssdk1128|aweme):/i

const SCHEME_PLATFORM = {
  tencentvideo: 'tencent',
  qqlive: 'tencent',
  iqiyi: 'iqiyi',
  qiyi: 'iqiyi',
  youku: 'youku',
  bilibili: 'bili',
  douyin: 'douyin',
  snssdk1128: 'douyin',
  aweme: 'douyin',
}

function isClientSchemeUrl(raw) {
  return SCHEME_RE.test(String(raw || '').trim())
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s)
  } catch (_) {
    return s
  }
}

/**
 * 私有协议 → 网页地址。
 * @returns {{platform: string, url: string, scheme: string} | null} 翻不出来返回 null（调用方仍要拦住，不能放去拉起官方客户端）
 */
function translateClientUrl(raw, fallbackPlatform = '') {
  const s = String(raw || '').trim()
  const m = SCHEME_RE.exec(s)
  if (!m) return null
  const scheme = m[1].toLowerCase()
  const platform = SCHEME_PLATFORM[scheme] || fallbackPlatform || ''
  const rest = s.slice(s.indexOf(':') + 1).replace(/^\/\//, '')
  const decoded = safeDecode(s)

  // 1) 把协议体当 URL 解析，取 query（要先于「内嵌 URL」判断：腾讯的 cover 链接常带 ?vid=）
  //    协议里直接夹着 http(s) 地址的情况放在后面兜底（例如 tencentvideo://https://v.qq.com/...）
  let params
  try {
    params = new URL(s.replace(/^[a-z0-9+.-]+:\/\//i, 'https://')).searchParams
  } catch (_) {
    params = new URLSearchParams('')
  }
  let extraParams = null
  const get = (...keys) => {
    for (const k of keys) {
      const v = params.get(k)
      if (v) return v
    }
    // 有些协议把参数直接写在协议体里而不是 ?query（如 youku://vid=XXX）：再按查询串解析一次
    if (!extraParams && /^[a-z0-9_.-]+=/i.test(rest)) {
      try {
        extraParams = new URLSearchParams(rest)
      } catch (_) {
        extraParams = new URLSearchParams('')
      }
    }
    if (extraParams) {
      for (const k of keys) {
        const v = extraParams.get(k)
        if (v) return v
      }
    }
    return ''
  }

  if (platform === 'bili') {
    let x = /(BV[0-9A-Za-z]{10})/.exec(decoded)
    if (x) return { platform, url: `https://www.bilibili.com/video/${x[1]}`, scheme }
    x = /(?:video\/av|aid=|\/av)(\d+)/i.exec(decoded)
    if (x) return { platform, url: `https://www.bilibili.com/video/av${x[1]}`, scheme }
    x = /(?:bangumi\/play\/|season\/)(ep\d+|ss\d+)/i.exec(decoded)
    if (x) return { platform, url: `https://www.bilibili.com/bangumi/play/${x[1]}`, scheme }
    const ep = get('episode_id')
    if (ep) return { platform, url: `https://www.bilibili.com/bangumi/play/ep${ep}`, scheme }
    const aid = get('avid', 'aid')
    if (aid) return { platform, url: `https://www.bilibili.com/video/av${aid}`, scheme }
    const bvid = get('bvid')
    if (bvid) return { platform, url: `https://www.bilibili.com/video/${bvid}`, scheme }
  }

  if (platform === 'youku') {
    const vid = get('vid', 'videoId', 'video_id', 'id')
    if (vid) return { platform, url: `https://v.youku.com/video?vid=${encodeURIComponent(vid)}`, scheme }
    const x = /(v_show\/id_[A-Za-z0-9=]+)/.exec(decoded)
    if (x) return { platform, url: `https://v.youku.com/${x[1]}.html`, scheme }
  }

  if (platform === 'tencent') {
    const vid = get('vid', 'video_id')
    let cid = get('cid', 'cover_id')
    if (!cid) {
      const cm = /\/x\/cover\/([A-Za-z0-9]+)(?:\.html|\/|$)/i.exec(decoded)
      if (cm) cid = cm[1]
    }
    if (cid && vid) return { platform, url: `https://v.qq.com/x/cover/${cid}/${vid}.html`, scheme }
    const x = /(v\.qq\.com\/x\/(?:cover|page|movie|advplay)\/[^?#\s]+)/i.exec(decoded)
    if (x) return { platform, url: `https://${x[1]}`, scheme }
    if (vid) return { platform, url: `https://v.qq.com/x/page/${vid}.html`, scheme }
    if (cid) return { platform, url: `https://v.qq.com/x/cover/${cid}.html`, scheme }
    const x2 = /(m\.v\.qq\.com\/[^?#\s]+)/i.exec(decoded)
    if (x2) return { platform, url: `https://${x2[1]}`, scheme }
  }

  if (platform === 'iqiyi') {
    const x = /(v_[0-9a-z]+)\.html/i.exec(decoded) || /\/(v_[0-9a-z]+)(?:[/?#]|$)/i.exec(decoded)
    if (x) return { platform, url: `https://www.iqiyi.com/${x[1].toLowerCase()}.html`, scheme }
    const vid = get('vid', 'video_id', 'v')
    if (vid && /^v_[0-9a-z]+$/i.test(vid)) return { platform, url: `https://www.iqiyi.com/${vid.toLowerCase()}.html`, scheme }
  }

  if (platform === 'douyin') {
    const x = /(?:video|note|aweme\/detail|detail|share\/video)\/(\d{6,})/.exec(decoded)
    if (x) return { platform, url: `https://www.douyin.com/video/${x[1]}`, scheme }
    const mid = get('modal_id', 'aweme_id', 'item_id', 'vid')
    if (mid && /^\d{6,}$/.test(mid)) return { platform, url: `https://www.douyin.com/video/${mid}`, scheme }
  }

  // 2) 协议里直接夹着 http(s) 地址
  const inline = /(https?:\/\/[^\s"'<>]+)/i.exec(decoded)
  if (inline) return { platform, url: inline[1], scheme }

  // 3) 协议体本身长得像域名路径，直接补 https
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(rest)) {
    return { platform, url: `https://${rest}`, scheme }
  }
  return null
}

/* ------------------------------------------------------------ 系统协议注册 */

const LINUX_DESKTOP_ID = 'jukan-url-handlers.desktop'

function desktopExecQuote(s) {
  // Desktop Entry 规范：Exec 里双引号内的 \ " ` $ 需要反斜杠转义
  const esc = String(s).replace(/([\\"`$])/g, (m) => '\\\\' + m)
  return '"' + esc + '"'
}

function refreshDesktopDb(dir) {
  try {
    spawnSync('update-desktop-database', ['-q', dir], { timeout: 3000, stdio: 'ignore' })
  } catch (_) {}
}

/**
 * 只改 ~/.config/mimeapps.list 的 [Default Applications] 段：
 *  - on：把这 9 个 x-scheme-handler 的默认程序改成聚看专用桌面项；
 *  - off：只移除指向聚看桌面项的条目，不动用户/其他客户端原本的关联。
 * 其它段（[Added Associations] 等）与其它类型（http、视频等）原样保留。
 */
function updateMimeApps(file, schemes, on, restore) {
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (_) {}
  const hadFile = !!text
  const lines = text ? text.replace(/\r\n/g, '\n').split('\n') : []
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  const schemeSet = new Set(schemes.map((s) => String(s).toLowerCase()))
  const keyRe = /^\s*x-scheme-handler\/([a-z0-9.+-]+)\s*=\s*(.*?)\s*$/i
  let start = lines.findIndex((ln) => ln.trim() === '[Default Applications]')
  if (start < 0) {
    if (!on && !(restore && Object.keys(restore).length)) {
      return { ok: true, changed: false, added: 0, removed: 0 }
    }
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push('[Default Applications]')
    start = lines.length - 1
  }
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[.+\]\s*$/.test(lines[i])) {
      end = i
      break
    }
  }
  const before = lines.slice(start + 1, end)
  let removed = 0
  const after = before.filter((ln) => {
    const m = keyRe.exec(ln)
    if (!m) return true
    const sc = m[1].toLowerCase()
    if (!schemeSet.has(sc)) return true
    if (on) {
      removed++
      return false
    }
    if (m[2] === LINUX_DESKTOP_ID) {
      removed++
      return false
    }
    return true
  })
  if (on) {
    for (const sc of schemes) after.push(`x-scheme-handler/${sc}=${LINUX_DESKTOP_ID}`)
  } else if (restore) {
    // 恢复接管前这些协议原本的默认程序（只恢复之前不是聚看自己的映射）
    const present = new Set(after.map((ln) => (keyRe.exec(ln) || ['', ''])[1].toLowerCase()))
    for (const [sc, handler] of Object.entries(restore)) {
      if (handler && handler !== LINUX_DESKTOP_ID && !present.has(sc)) {
        after.push(`x-scheme-handler/${sc}=${handler}`)
      }
    }
  }
  lines.splice(start + 1, end - start - 1, ...after)
  const nextText = lines.join('\n') + '\n'
  const prevText = hadFile ? text.replace(/\r\n/g, '\n') : ''
  if (nextText === prevText) return { ok: true, changed: false, added: 0, removed: 0 }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, nextText, { mode: 0o644 })
  } catch (_) {
    return { ok: false, changed: false, added: 0, removed: 0 }
  }
  return { ok: true, changed: true, added: on ? schemes.length : 0, removed }
}

/** 读取 [Default Applications] 里这些协议当前指向的其它程序（跳过聚看自己），用于关闭接管时恢复 */
function readMimeDefaults(file, schemes) {
  const out = {}
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (_) {
    return out
  }
  const schemeSet = new Set(schemes.map((s) => String(s).toLowerCase()))
  const keyRe = /^\s*x-scheme-handler\/([a-z0-9.+-]+)\s*=\s*(.*?)\s*$/i
  let inSec = false
  for (const ln of text.replace(/\r\n/g, '\n').split('\n')) {
    const t = ln.trim()
    if (/^\[.+\]$/.test(t)) {
      inSec = t === '[Default Applications]'
      continue
    }
    if (!inSec) continue
    const m = keyRe.exec(ln)
    if (!m) continue
    const sc = m[1].toLowerCase()
    if (!schemeSet.has(sc)) continue
    const target = m[2]
    if (target && target !== LINUX_DESKTOP_ID) out[sc] = target
  }
  return out
}

function registerProtocolsLinux(app, on) {
  const home = os.homedir()
  const appsDir = path.join(home, '.local', 'share', 'applications')
  const desktopFile = path.join(appsDir, LINUX_DESKTOP_ID)
  const mimeFile = path.join(home, '.config', 'mimeapps.list')
  const backupFile = path.join(home, '.config', 'jukan-url-handlers.backup.json')

  if (!on) {
    let removedFile = false
    try {
      if (fs.existsSync(desktopFile)) {
        fs.unlinkSync(desktopFile)
        removedFile = true
      }
    } catch (_) {}
    let restore = null
    try {
      const saved = JSON.parse(fs.readFileSync(backupFile, 'utf8'))
      if (saved && typeof saved === 'object') restore = saved
    } catch (_) {}
    const r = updateMimeApps(mimeFile, CLIENT_SCHEMES, false, restore)
    try {
      if (fs.existsSync(backupFile)) fs.unlinkSync(backupFile)
    } catch (_) {}
    if (removedFile || r.changed) refreshDesktopDb(appsDir)
    return { ok: r.ok, changed: (removedFile ? 1 : 0) + r.removed, kept: 0 }
  }

  // 记下接管前这些协议原本指向的程序（只在第一次接管前记录，重复接管不覆盖）
  let backup = {}
  try {
    const saved = JSON.parse(fs.readFileSync(backupFile, 'utf8'))
    if (saved && typeof saved === 'object') backup = saved
  } catch (_) {}
  const cur = readMimeDefaults(mimeFile, CLIENT_SCHEMES)
  let backupDirty = false
  for (const [sc, handler] of Object.entries(cur)) {
    if (!(sc in backup)) {
      backup[sc] = handler
      backupDirty = true
    }
  }
  if (backupDirty) {
    try {
      fs.mkdirSync(path.dirname(backupFile), { recursive: true, mode: 0o700 })
      fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2) + '\n', { mode: 0o600 })
    } catch (_) {}
  }

  // 已装 deb 用系统启动器；开发/免安装运行时退回当前 electron + 应用目录，
  // 并沿用当前的沙箱开关，避免外部拉起时因 chrome-sandbox 权限起不来。
  let execLine = ''
  if (fs.existsSync('/usr/bin/jukan')) {
    execLine = '/usr/bin/jukan %u'
  } else {
    const appPath = app && typeof app.getAppPath === 'function' ? app.getAppPath() : process.cwd()
    const parts = [desktopExecQuote(process.execPath), desktopExecQuote(appPath)]
    if (process.argv.includes('--no-sandbox')) parts.push('--no-sandbox')
    if (process.argv.includes('--disable-gpu-sandbox')) parts.push('--disable-gpu-sandbox')
    parts.push('%u')
    execLine = parts.join(' ')
  }
  const mimeTypes = CLIENT_SCHEMES.map((sc) => `x-scheme-handler/${sc};`).join('')
  const content = [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=聚看',
    'Name[en]=Jukan',
    'Comment=打开聚看里的视频链接',
    `Exec=${execLine}`,
    'Icon=jukan',
    'Terminal=false',
    'NoDisplay=true',
    `MimeType=${mimeTypes}`,
    '',
  ].join('\n')
  let desktopChanged = true
  try {
    if (fs.readFileSync(desktopFile, 'utf8') === content) desktopChanged = false
  } catch (_) {}
  try {
    fs.mkdirSync(appsDir, { recursive: true, mode: 0o755 })
    if (desktopChanged) fs.writeFileSync(desktopFile, content, { mode: 0o644 })
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), changed: 0, kept: 0 }
  }
  const r = updateMimeApps(mimeFile, CLIENT_SCHEMES, true)
  if (desktopChanged || r.changed) refreshDesktopDb(appsDir)
  return {
    ok: r.ok,
    changed: (desktopChanged ? 1 : 0) + (r.changed ? CLIENT_SCHEMES.length : 0),
    kept: 0,
  }
}

function registerProtocols(app, on) {
  if (process.platform === 'linux') return registerProtocolsLinux(app, on)
  if (process.platform !== 'win32') return { ok: true, skipped: true }
  let changed = 0
  let kept = 0
  for (const sc of CLIENT_SCHEMES) {
    try {
      // 每次启动都重写 9 个协议会触发系统重新广播文件关联、还多一遍注册表写入；
      // 已经指向聚看的直接跳过，只在未注册 / 指向别家客户端时才改。
      const isDefault =
        typeof app.isDefaultProtocolClient === 'function' ? !!app.isDefaultProtocolClient(sc) : false
      if (on) {
        if (isDefault) {
          kept++
          continue
        }
        const ok = app.setAsDefaultProtocolClient(sc)
        if (ok) changed++
      } else {
        if (!isDefault && typeof app.isDefaultProtocolClient === 'function') {
          kept++
          continue
        }
        app.removeAsDefaultProtocolClient(sc)
        changed++
      }
    } catch (_) {}
  }
  return { ok: true, changed, kept }
}

let pageScript = ''
try {
  pageScript = fs.readFileSync(path.join(__dirname, 'client-jump-page.js'), 'utf8')
} catch (_) {
  pageScript = ''
}

module.exports = {
  CLIENT_SCHEMES,
  LINUX_DESKTOP_ID,
  isClientSchemeUrl,
  translateClientUrl,
  registerProtocols,
  PAGE_SCRIPT: pageScript,
}
