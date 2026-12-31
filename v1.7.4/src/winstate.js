/**
 * 窗口状态持久化 + 显示兜底 —— 借鉴 iQIYI Linux 客户端 winstate.js / mainwin.js。
 *
 * 这是公共增强，但只加稳定性，不改变任何平台的行为：
 *  - 记住窗口尺寸/位置/最大化状态，下次启动还原（首次运行仍用默认 1440x900）；
 *  - 显示加三重兜底（ready-to-show + did-finish-load + 超时），避免 Linux GPU/合成器
 *    异常时「窗口开了但一直隐藏」。
 *
 * 状态文件放 userData，不碰各平台自己的 partition 数据。
 */

const fs = require('fs')
const path = require('path')
const { app } = require('electron')

function statePath() {
  return path.join(app.getPath('userData'), 'winstate.json')
}

/** 读取上次的窗口状态；损坏/不存在返回 null。 */
function load() {
  try {
    const raw = fs.readFileSync(statePath(), 'utf8')
    const s = JSON.parse(raw)
    if (!s || typeof s !== 'object') return null
    const num = (v) => (Number.isFinite(v) ? Math.round(v) : null)
    return {
      x: num(s.x),
      y: num(s.y),
      width: num(s.width),
      height: num(s.height),
      maximized: !!s.maximized,
    }
  } catch (_) {
    return null
  }
}

/** 把窗口当前几何落盘。关闭/退出前调用（此时 getBounds 还有效）。 */
function save(win) {
  try {
    if (!win || win.isDestroyed()) return
    const b = win.getBounds()
    const data = {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      maximized: win.isMaximized(),
    }
    fs.mkdirSync(path.dirname(statePath()), { recursive: true })
    fs.writeFileSync(statePath(), JSON.stringify(data))
  } catch (_) {
    /* 落盘失败不影响运行 */
  }
}

/**
 * 根据历史状态给出 BrowserWindow 的初始几何。
 * @param {{width,height,minWidth,minHeight}} defaults 默认尺寸
 * @returns {object} 可展开进 BrowserWindow 构造参数的字段
 */
function initialBounds(defaults) {
  const out = { width: defaults.width, height: defaults.height }
  const s = load()
  if (!s) return out
  // 尺寸有效才用；位置仅在屏幕坐标合理时采用（避免换屏后窗口飞到屏外）
  if (s.width >= (defaults.minWidth || 0) && s.height >= (defaults.minHeight || 0)) {
    out.width = s.width
    out.height = s.height
  }
  if (Number.isFinite(s.x) && Number.isFinite(s.y) && s.x > -2000 && s.y > -2000) {
    out.x = s.x
    out.y = s.y
  }
  return out
}

/**
 * 三重兜底显示窗口：ready-to-show / did-finish-load / 超时。
 * 只 show 一次。返回 cleanup 函数供窗口销毁时解绑。
 */
function revealWhenReady(win, timeoutMs) {
  let shown = false
  const reveal = () => {
    if (shown || !win || win.isDestroyed()) return
    shown = true
    try {
      win.show()
      win.focus()
    } catch (_) {}
  }
  const onReady = () => reveal()
  const onFinish = () => setTimeout(reveal, 150)
  win.once('ready-to-show', onReady)
  win.webContents.once('did-finish-load', onFinish)
  const timer = setTimeout(reveal, timeoutMs || 4000)
  return () => {
    clearTimeout(timer)
    try {
      win.off('ready-to-show', onReady)
      win.webContents.off('did-finish-load', onFinish)
    } catch (_) {}
  }
}

module.exports = { load, save, initialBounds, revealWhenReady }
