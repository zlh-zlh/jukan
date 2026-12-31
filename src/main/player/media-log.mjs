import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'

/**
 * 视频状态迁移日志：只记录变化（检测到视频 / 开始播放 / 暂停 / 播放结束 / 无视频），
 * 不随 media-agent 每 500ms 的状态上报刷屏；供设置面板「运行日志」排障使用。
 */
export function attachMediaLog(logger) {
  const seen = new Map()
  bus.on(TOPICS.MEDIA_STATE, (st) => {
    try {
      const prev = seen.get(st.targetId)
      const nowKey = st.hasVideo ? `${st.key || ''}|${st.title || ''}` : ''
      const cur = { hasVideo: !!st.hasVideo, nowKey, playing: !!st.playing }
      if (!prev || prev.hasVideo !== cur.hasVideo || prev.nowKey !== cur.nowKey) {
        if (cur.hasVideo) {
          logger.info('media', `${st.platform} 检测到视频: ${st.title || '(无标题)'} | ${st.url ? String(st.url).slice(0, 140) : ''}`)
        } else if (prev && prev.hasVideo) {
          logger.info('media', `${st.platform} 页面已无视频`)
        }
      } else if (prev.playing !== cur.playing) {
        logger.info('media', `${st.platform} ${cur.playing ? '开始播放' : '已暂停'}: ${st.title || ''}`)
      }
      seen.set(st.targetId, cur)
    } catch (_) {}
  })
  bus.on(TOPICS.MEDIA_ENDED, (st) => {
    if (!st || !st.key) return
    logger.info('media', `${st.platform} 播放结束: ${st.title || st.key}`)
  })
}
