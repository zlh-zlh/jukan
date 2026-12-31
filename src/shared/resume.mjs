/**
 * 续播提示纯规则：打开视频后，若观看记录里有这个 key 的旧进度，
 * 且进度「值得续」（≥10 秒、且没有快看完），就提示一键跳回。
 */
export const RESUME_MIN_SECONDS = 10
export const RESUME_TAIL_SECONDS = 5

/** @param {{t:number,d?:number}|null} rec 观看记录；@param {{key?:string,hasVideo?:boolean,duration?:number}} st 当前媒体状态 */
export function shouldOfferResume(rec, st, { min = RESUME_MIN_SECONDS, tail = RESUME_TAIL_SECONDS } = {}) {
  if (!rec || !st) return false
  if (!st.key || !st.hasVideo) return false
  const t = Math.floor(Number(rec.t) || 0)
  if (t < min) return false
  const known = Math.max(0, Math.floor(Number(st.duration) || 0), Math.floor(Number(rec.d) || 0))
  // 直播/时长未知（duration=Infinity 或未就绪）：没有「片尾」概念，不可能判断值不值得续，不提示
  if (known <= 0) return false
  if (t >= known - tail) return false
  return true
}

/** 秒 → mm:ss / h:mm:ss（续播提示与提示文本共用）。 */
export function fmtClock(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const hh = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`
}
