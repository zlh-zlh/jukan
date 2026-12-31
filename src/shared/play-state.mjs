/**
 * 播放状态机（纯函数，无 Electron 依赖）。
 * 借鉴华为视频播放引擎「显式状态 + 事件」的做法：把 media-agent 上报的采样快照
 * 归并成明确状态，避免各模块各自判断 playing / paused / ended。
 * 状态取 11 个足够用：idle → attaching → loading ⇄ playing ⇄ paused（含 buffering / ad / auth）→ ended / error / released。
 * 事件词表按聚看实际上报裁剪：ATTACH / LOAD_START / LOADED / PLAY / PAUSE / BUFFERING / BUFFERED /
 * SEEK / SEEKED / ENDED / ERROR / AD_START / AD_END / AUTH_REQUIRED / AUTH_OK / BACKGROUND / RELEASE。
 */
export const PLAY_STATES = Object.freeze({
  IDLE: 'idle',
  ATTACHING: 'attaching',
  LOADING: 'loading',
  PLAYING: 'playing',
  PAUSED: 'paused',
  BUFFERING: 'buffering',
  AD: 'ad',
  AUTH: 'auth',
  ENDED: 'ended',
  ERROR: 'error',
  RELEASED: 'released',
})

export const PLAY_STATUSES = Object.values(PLAY_STATES)

export const PLAY_EVENTS = Object.freeze({
  ATTACH: 'attach',
  LOAD_START: 'load_start',
  LOADED: 'loaded',
  PLAY: 'play',
  PAUSE: 'pause',
  BUFFERING: 'buffering',
  BUFFERED: 'buffered',
  SEEK: 'seek',
  SEEKED: 'seeked',
  ENDED: 'ended',
  ERROR: 'error',
  AD_START: 'ad_start',
  AD_END: 'ad_end',
  AUTH_REQUIRED: 'auth_required',
  AUTH_OK: 'auth_ok',
  BACKGROUND: 'background',
  RELEASE: 'release',
})

/** 事件 → 目标状态；未列出的事件在当前状态下不改变状态（幂等）。 */
const TABLE = {
  idle: { attach: 'attaching' },
  attaching: { attach: 'attaching', load_start: 'loading' },
  loading: { loaded: 'paused', play: 'playing', buffering: 'buffering', ad_start: 'ad', auth_required: 'auth', seek: 'loading' },
  playing: {
    pause: 'paused', buffering: 'buffering', ad_start: 'ad', auth_required: 'auth',
    seek: 'buffering', seeked: 'playing', play: 'playing', load_start: 'loading',
  },
  paused: { play: 'playing', buffering: 'buffering', ad_start: 'ad', auth_required: 'auth', seek: 'paused', load_start: 'loading' },
  buffering: { play: 'playing', buffered: 'playing', pause: 'paused', seeked: 'playing', ad_start: 'ad', auth_required: 'auth', load_start: 'loading' },
  ad: { ad_end: 'loading', pause: 'ad', play: 'ad' },
  auth: { auth_ok: 'loading' },
  ended: { load_start: 'loading', attach: 'attaching', play: 'loading' },
  error: { load_start: 'loading', attach: 'attaching' },
  released: { attach: 'attaching', load_start: 'loading' },
}

/** 正在起播或已起播的「活动状态」：暂停/广告/鉴权都在播放会话里，不包含 idle/ended/error/released。 */
export function isActiveStatus(status) {
  return ['loading', 'playing', 'paused', 'buffering', 'ad', 'auth'].includes(status)
}

export function nextPlayState(status, event) {
  const cur = PLAY_STATUSES.includes(status) ? status : PLAY_STATES.IDLE
  const ev = String(event || '')
  if (!ev) return cur
  if (ev === PLAY_EVENTS.RELEASE) return cur === PLAY_STATES.IDLE ? cur : PLAY_STATES.RELEASED
  if (ev === PLAY_EVENTS.ERROR) return cur === PLAY_STATES.IDLE || cur === PLAY_STATES.RELEASED ? cur : PLAY_STATES.ERROR
  if (ev === PLAY_EVENTS.ENDED) return isActiveStatus(cur) ? PLAY_STATES.ENDED : cur
  if (ev === PLAY_EVENTS.BACKGROUND) return cur === PLAY_STATES.PLAYING || cur === PLAY_STATES.BUFFERING ? PLAY_STATES.PAUSED : cur
  const row = TABLE[cur]
  return (row && row[ev]) || cur
}

/** 依次应用一串事件；用在「一次快照差分出多条事件」的场合。 */
export function applyPlayEvents(status, events) {
  let s = PLAY_STATUSES.includes(status) ? status : PLAY_STATES.IDLE
  for (const ev of events || []) s = nextPlayState(s, ev)
  return s
}

/**
 * 把 media-agent 的两次采样快照（上一帧 prev / 当前帧 next）差分成事件序列。
 * next 为空表示目标已关闭（RELEASE）。纯函数，不读时间、不碰 DOM。
 */
export function derivePlayEvents(prev, next) {
  const events = []
  if (!next) {
    if (prev) events.push(PLAY_EVENTS.RELEASE)
    return events
  }
  if (!prev) events.push(PLAY_EVENTS.ATTACH)
  if (!next.hasVideo) {
    if (prev && prev.hasVideo) events.push(PLAY_EVENTS.RELEASE)
    return events
  }
  const wasVideo = !!(prev && prev.hasVideo)
  const wasEnded = !!(prev && prev.ended)
  if (!wasVideo || (wasEnded && !next.ended)) {
    events.push(PLAY_EVENTS.LOAD_START)
    if (!next.playing) events.push(PLAY_EVENTS.LOADED)
  }
  if (next.ended) {
    if (!wasEnded) events.push(PLAY_EVENTS.ENDED)
    return events
  }
  const wasPlaying = !!(wasVideo && prev.playing && !prev.ended)
  if (next.playing && !wasPlaying) events.push(PLAY_EVENTS.PLAY)
  else if (!next.playing && wasPlaying) events.push(PLAY_EVENTS.PAUSE)
  return events
}

/**
 * 开播条件（对应华为视频 ConditionOfGoStart）：内容就绪 + 用户意图 + 无贴片广告。
 * 三缺一时不进入 playing，避免各模块重复写 if (hasVideo && playing)。
 */
export function startCondition(st, { intent = true } = {}) {
  const content = !!(st && st.hasVideo)
  const ad = !!(st && (st.ad || st.adPlaying))
  const userIntent = !!intent
  return { content, intent: userIntent, adClear: !ad, canPlay: content && userIntent && !ad }
}
