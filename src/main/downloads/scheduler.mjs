/**
 * 下载任务调度器（对应华为视频 TaskScheduler）：并发上限 + 先进先出排队 + 取消排队任务。
 * 执行体 worker(id) 由调用方注入；add(id) 返回该任务的完成 Promise（结果或异常）。
 */
export function createScheduler({ limit = 2, worker } = {}) {
  const cap = Math.max(1, Math.floor(Number(limit) || 1))
  const queue = []
  const running = new Set()
  const waiters = new Map() // id → { resolve, reject }

  function finish(id, ok, value) {
    running.delete(id)
    const w = waiters.get(id)
    waiters.delete(id)
    if (w) {
      if (ok) w.resolve(value)
      else w.reject(value)
    }
    pump()
  }

  function pump() {
    while (running.size < cap && queue.length) {
      const id = queue.shift()
      running.add(id)
      Promise.resolve()
        .then(() => worker(id))
        .then(
          (v) => finish(id, true, v),
          (e) => finish(id, false, e)
        )
    }
  }

  function add(id) {
    const p = new Promise((resolve, reject) => waiters.set(id, { resolve, reject }))
    queue.push(id)
    pump()
    return p
  }

  /** 只允许取消还在排队（未开始）的任务；已开始的返回 false。 */
  function cancel(id) {
    const i = queue.indexOf(id)
    if (i < 0) return false
    queue.splice(i, 1)
    const w = waiters.get(id)
    waiters.delete(id)
    if (w) w.reject(Object.assign(new Error('任务已取消'), { code: 'ECANCEL' }))
    return true
  }

  function stats() {
    return { queued: queue.length, running: running.size, limit: cap }
  }

  return { add, cancel, stats }
}
