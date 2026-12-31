/**
 * 系统托盘（后台运行图标）：显示主窗 / 播放暂停 / 退出。关闭主窗默认隐藏到托盘（受 closeToTray 设置控制）。
 * 只做纯播放必需的三项，不放签到、会员、下载等入口。
 */
import { Tray, Menu, nativeImage } from 'electron'
import path from 'node:path'

function loadTrayImage(iconPath) {
  const candidates = [iconPath, path.join(path.dirname(iconPath), 'icon-32.png'), path.join(path.dirname(iconPath), 'jukan-256.png')]
  for (const p of candidates) {
    if (!p) continue
    try {
      const img = nativeImage.createFromPath(p)
      if (!img.isEmpty()) return img
    } catch (_) {}
  }
  return nativeImage.createEmpty()
}

export function createTray({ iconPath, onShow, onTogglePlay, onQuit, logger }) {
  let tray = null
  try {
    tray = new Tray(loadTrayImage(iconPath))
    tray.setToolTip('聚看')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗', click: () => onShow && onShow() },
        { label: '播放 / 暂停', click: () => onTogglePlay && onTogglePlay() },
        { type: 'separator' },
        { label: '退出聚看', click: () => onQuit && onQuit() },
      ])
    )
    tray.on('click', () => onShow && onShow())
    tray.on('double-click', () => onShow && onShow())
    logger?.info('tray', `系统托盘已就绪: ${path.basename(iconPath || '')}`)
  } catch (e) {
    logger?.warn('tray', `托盘创建失败: ${(e && e.message) || e}`)
    tray = null
  }
  return {
    ok: !!tray,
    destroy() {
      try {
        if (tray) tray.destroy()
      } catch (_) {}
      tray = null
    },
  }
}
