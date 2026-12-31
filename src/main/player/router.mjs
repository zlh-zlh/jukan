/** 语义动作路由：动作 → 目标选择 → media-agent 命令 / 窗口操作。 */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

export function createPlayerRouter({ sessions, windows }) {
  function targetId() {
    return windows.focusedVideoTarget() || windows.activeViewTarget()
  }

  async function exec(action, arg, source) {
    switch (action) {
      case 'toggleTopmost': {
        const topmost = windows.toggleTopmostActive()
        return { ok: true, topmost, toast: topmost ? '窗口已置顶（再按一次取消）' : '已取消置顶' }
      }
      case 'toggleFullscreen': {
        const fullscreen = windows.toggleFullscreenActive()
        return { ok: true, fullscreen }
      }
      case 'zoomIn':
        return { ok: true, zoom: windows.zoomOn(source, 'in') }
      case 'zoomOut':
        return { ok: true, zoom: windows.zoomOn(source, 'out') }
      case 'zoomReset':
        return { ok: true, zoom: windows.zoomOn(source, 'reset') }
      case 'bossKey': {
        const hidden = await windows.bossToggle()
        return { ok: true, hidden }
      }
      default:
        break
    }
    const tid = targetId()
    if (!tid) throw Object.assign(new Error('还没有打开的平台页面'), { code: 'ENOTARGET' })
    const st = sessions.stateOf(tid) || {}
    const needMedia = () => {
      if (!st.hasVideo) throw Object.assign(new Error('当前页面未检测到可控制的视频'), { code: 'ENOMEDIA' })
    }
    switch (action) {
      case 'playPause':
        needMedia()
        await sessions.command(tid, 'toggle')
        break
      case 'play':
        needMedia()
        await sessions.command(tid, 'play')
        break
      case 'pause':
        needMedia()
        await sessions.command(tid, 'pause')
        break
      case 'seekBack':
        needMedia()
        await sessions.command(tid, 'seekBy', -Math.abs(Number(arg) || 5))
        break
      case 'seekFwd':
        needMedia()
        await sessions.command(tid, 'seekBy', Math.abs(Number(arg) || 5))
        break
      case 'volumeUp':
        needMedia()
        await sessions.command(tid, 'volume', clamp((Number(st.volume) || 1) + 0.05, 0, 1))
        break
      case 'volumeDown':
        needMedia()
        await sessions.command(tid, 'volume', clamp((Number(st.volume) || 1) - 0.05, 0, 1))
        break
      case 'mute':
        needMedia()
        await sessions.command(tid, 'mute', !st.muted)
        break
      case 'rate': {
        needMedia()
        await sessions.command(tid, 'rate', clamp(Number(arg) || 1, 0.25, 4))
        break
      }
      default:
        throw Object.assign(new Error(`未实现动作: ${action}`), { code: 'ENOTSUP' })
    }
    return { ok: true }
  }

  return { exec, targetId }
}
