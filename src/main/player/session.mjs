import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'

/**
 * 播放会话：所有 target（平台视图 / 视频窗）的媒体状态与命令在此聚合。
 * 特性包（续播/历史/防休眠/跳片头）只订阅 media.state / media.ended，不再各自挂钩窗口。
 */
export function createSessions({ resolveKey } = {}) {
  const targets = new Map()
  const byWc = new Map()
  const pending = new Map()
  let seq = 0

  function empty() {
    return {
      targetId: '', platform: '', key: '', loadId: '', url: '', title: '',
      hasVideo: false, videoCount: 0, playing: false, currentTime: 0, duration: 0,
      rate: 1, volume: 1, muted: false, ended: false, editable: false,
    }
  }

  function settleForWc(wcId, err) {
    for (const [id, p] of pending) {
      if (p.wcId !== wcId) continue
      clearTimeout(p.timer)
      pending.delete(id)
      p.reject(err)
    }
  }

  function register({ targetId, platform, wc }) {
    const t = { targetId, platform, wc, wcId: wc.id, state: { ...empty(), targetId, platform } }
    targets.set(targetId, t)
    byWc.set(wc.id, targetId)
    wc.once('destroyed', () => {
      byWc.delete(wc.id)
      targets.delete(targetId)
      settleForWc(wc.id, Object.assign(new Error('播放目标已关闭'), { code: 'ENOTARGET' }))
    })
    return t
  }

  function normalize(t, raw) {
    const s = raw && typeof raw === 'object' ? raw : {}
    const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)
    const url = typeof s.url === 'string' ? s.url : ''
    let key = ''
    try {
      key = resolveKey ? resolveKey(t.platform, url) : ''
    } catch (_) {}
    return {
      targetId: t.targetId,
      platform: t.platform,
      key,
      loadId: String(s.loadId || ''),
      url,
      title: String(s.title || ''),
      hasVideo: !!s.hasVideo,
      videoCount: Math.max(0, Math.round(num(s.videoCount))),
      playing: !!s.playing,
      currentTime: Math.max(0, num(s.currentTime)),
      duration: Math.max(0, Math.round(num(s.duration))),
      rate: num(s.rate, 1),
      volume: Math.min(1, Math.max(0, num(s.volume, 1))),
      muted: !!s.muted,
      ended: !!s.ended,
      editable: !!s.editable,
    }
  }

  function handleState(wc, raw) {
    const targetId = byWc.get(wc.id)
    if (!targetId) return
    const t = targets.get(targetId)
    if (!t) return
    const prev = t.state
    const st = normalize(t, raw)
    t.state = st
    bus.emit(TOPICS.MEDIA_STATE, st)
    if (st.ended && !prev.ended) bus.emit(TOPICS.MEDIA_ENDED, st)
  }

  function handleResult(wc, msg) {
    if (!msg || typeof msg.id !== 'number') return
    const p = pending.get(msg.id)
    if (!p) return
    clearTimeout(p.timer)
    pending.delete(msg.id)
    if (msg.ok) p.resolve({ ok: true })
    else p.reject(Object.assign(new Error(msg.error || '执行失败'), { code: 'EAGENT' }))
  }

  function command(targetId, cmd, arg, timeout = 2000) {
    const t = targets.get(targetId)
    if (!t || t.wc.isDestroyed()) return Promise.reject(Object.assign(new Error('没有可操作的窗口'), { code: 'ENOTARGET' }))
    const id = ++seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Object.assign(new Error('页面没有响应'), { code: 'ETIMEOUT' }))
      }, timeout)
      pending.set(id, { timer, wcId: t.wc.id, resolve, reject })
      try {
        t.wc.send('agent:cmd', { id, cmd, arg })
      } catch (_) {
        clearTimeout(timer)
        pending.delete(id)
        reject(Object.assign(new Error('指令发送失败'), { code: 'ETIMEOUT' }))
      }
    })
  }

  function stateOf(targetId) {
    const t = targets.get(targetId)
    return t ? t.state : null
  }

  function stateForWc(wcId) {
    const targetId = byWc.get(wcId)
    return targetId ? stateOf(targetId) : null
  }

  function snapshot() {
    return { targets: [...targets.values()].map((t) => t.state) }
  }

  return { register, handleState, handleResult, command, stateOf, stateForWc, snapshot }
}
