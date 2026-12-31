/**
 * 窗口几何记忆（M1）：按窗口角色（main / video）把位置与尺寸落盘到 window-state.json，
 * 下次启动/新建窗时恢复；多屏离线或分辨率变化时夹回可见工作区。
 * 纯函数在 shared/window-bounds.mjs（可单测），这里只做 Electron screen 与落盘。
 */
import { screen } from 'electron'
import { createStore } from '../kernel/stores.mjs'
import { dataFile } from '../kernel/paths.mjs'
import { clampBounds, cascadeRect } from '../../shared/window-bounds.mjs'

export { clampBounds, cascadeRect }

const store = createStore(dataFile('window-state.json'), {
  create: () => ({ schemaVersion: 2, roles: {} }),
  migrate: (raw) => ({ schemaVersion: 2, roles: raw && typeof raw.roles === 'object' && raw.roles ? raw.roles : {} }),
})

function workAreas() {
  try {
    const displays = screen.getAllDisplays()
    if (displays.length) return displays.map((d) => d.workArea)
  } catch (_) {}
  return []
}

export function createGeometry() {
  function get(role) {
    const g = store.read().roles[role]
    if (!g || typeof g !== 'object') return null
    return { ...clampBounds(g, workAreas()), maximized: !!g.maximized }
  }

  function persist(role, win) {
    if (!win || win.isDestroyed()) return
    const maximized = typeof win.isMaximized === 'function' ? win.isMaximized() : false
    let b = null
    try {
      b = maximized && win.getNormalBounds ? win.getNormalBounds() : win.getBounds()
    } catch (_) {}
    if (!b || !b.width || !b.height) return
    store.update((data) => {
      if (!data.roles || typeof data.roles !== 'object') data.roles = {}
      data.roles[role] = { x: b.x, y: b.y, width: b.width, height: b.height, maximized }
    })
  }

  /**
   * 绑定窗口：移动/缩放节流保存，最大化状态变化即时保存，关闭前保存一次。
   * 返回 detach()：解绑监听（多视频窗时只保留当前一扇作为几何来源，避免互相覆盖）。
   */
  function attach(role, win) {
    if (!win || win.isDestroyed()) return () => {}
    let timer = null
    const queue = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        persist(role, win)
      }, 400)
    }
    const flush = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      persist(role, win)
    }
    const evs = [
      ['resize', queue],
      ['move', queue],
      ['maximize', flush],
      ['unmaximize', flush],
      ['close', flush],
    ]
    for (const [ev, fn] of evs) win.on(ev, fn)
    return function detach() {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      for (const [ev, fn] of evs) {
        try {
          win.removeListener(ev, fn)
        } catch (_) {}
      }
    }
  }

  return {
    get,
    attach,
    save: persist,
  }
}
