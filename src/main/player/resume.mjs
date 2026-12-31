/**
 * 续播提示（M1）：打开视频后，媒体状态第一次带出可归一的 key 时查观看记录，
 * 若上次进度值得续，就经事件总线发 resume.offer（由窗口层弹出提示条）。
 * 纯规则见 shared/resume.mjs；这里只管「每目标每轮加载每视频只提示一次」与决定落地。
 */
import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'
import { shouldOfferResume, RESUME_MIN_SECONDS } from '../../shared/resume.mjs'

export function createResumePrompt({ media, sessions, logger, min = RESUME_MIN_SECONDS }) {
  const seen = new Set() // targetId|loadId|key：每轮页面加载的每个视频只判断一次
  const loadOf = new Map() // targetId → 最近一轮 loadId
  let pending = null

  bus.on(TOPICS.MEDIA_STATE, (st) => {
    if (!st || !st.key || !st.hasVideo) return
    const rec = media.find(st.key)
    // 时长未知（直播流/元数据未就绪）：先不判定也不记去重，等 media-agent 带出有限时长后再判
    const knownDur = Math.max(Number(st.duration) || 0, Number(rec && rec.d) || 0)
    if (!(knownDur > 0)) return
    const loadId = String(st.loadId || '')
    const tag = st.targetId + '|' + loadId + '|' + st.key
    if (seen.has(tag)) return
    if (loadOf.get(st.targetId) !== loadId) {
      // 同一目标进入新一轮页面加载：丢掉上一轮的去重记录，避免集合随刷新无限增长
      const prefix = st.targetId + '|'
      loadOf.set(st.targetId, loadId)
      for (const s of seen) if (s.startsWith(prefix)) seen.delete(s)
    }
    seen.add(tag)
    if (!shouldOfferResume(rec, st, { min })) return
    pending = {
      targetId: st.targetId,
      platform: st.platform,
      key: st.key,
      t: Math.floor(Number(rec.t) || 0),
      d: Math.floor(Number(rec.d || st.duration || 0)),
      title: String(rec.title || st.title || '').slice(0, 80),
    }
    bus.emit(TOPICS.RESUME_OFFER, pending)
  })

  /**
   * 用户决定：accept=true 跳到上次进度并播放；false = 从头播放（seekTo 0 + play）。
   * 没有待决提示时 accepted=false；目标已关闭返回 accepted=false；其余情况等命令真正落地再回结果。
   */
  async function decide(accept) {
    const p = pending
    pending = null
    if (!p) return { accepted: false, t: 0 }
    const to = accept ? p.t : 0
    try {
      await sessions.command(p.targetId, 'seekTo', to)
    } catch (e) {
      logger?.warn('player', `续播跳转失败: ${(e && e.message) || e}`)
      return { accepted: false, t: 0 }
    }
    try {
      await sessions.command(p.targetId, 'play')
    } catch (e) {
      // 进度已跳转；起播失败（例如页面限制自动播放）只记日志，不否定这次决定
      logger?.warn('player', `续播起播失败: ${(e && e.message) || e}`)
    }
    return { accepted: true, t: to }
  }

  /** 提示超时/关闭：只丢弃待决提示，不产生播放副作用 */
  function dismiss() {
    pending = null
  }

  return { decide, dismiss, pending: () => pending }
}
