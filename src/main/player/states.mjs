/**
 * 播放状态跟踪（M1）：订阅 media.state / media.ended，用 shared/play-state.mjs 的纯状态机
 * 把采样快照归并成显式播放状态；只在状态真正迁移时记一条日志，供诊断与后续能力读取。
 */
import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'
import { PLAY_STATES, derivePlayEvents, applyPlayEvents, isActiveStatus } from '../../shared/play-state.mjs'

const MAX_TRACKED = 24

export function attachPlayStates({ log } = {}) {
  const map = new Map() // targetId → { status, snap, platform }

  function apply(st) {
    if (!st || !st.targetId) return
    const key = st.targetId
    let rec = map.get(key)
    if (!rec) rec = { status: PLAY_STATES.IDLE, snap: null, platform: st.platform || '' }
    const events = derivePlayEvents(rec.snap, st)
    if (!events.length) {
      rec.snap = st
      return
    }
    const from = rec.status
    const next = applyPlayEvents(from, events)
    rec.snap = st
    rec.platform = st.platform || rec.platform
    rec.status = next
    map.set(key, rec)
    if (map.size > MAX_TRACKED) map.delete(map.keys().next().value)
    if (next !== from && log && (isActiveStatus(next) || isActiveStatus(from))) {
      const title = st.title ? ` · ${String(st.title).slice(0, 40)}` : ''
      log.info('media', `播放状态 ${rec.platform}: ${from} → ${next}${title}`)
    }
  }

  bus.on(TOPICS.MEDIA_STATE, apply)
  bus.on(TOPICS.MEDIA_ENDED, (st) => {
    if (st) apply({ ...st, ended: true })
  })

  return {
    stateOf: (targetId) => map.get(targetId) || null,
    snapshot: () => Object.fromEntries([...map.entries()].map(([k, v]) => [k, { status: v.status, platform: v.platform, key: (v.snap && v.snap.key) || '' }])),
  }
}
