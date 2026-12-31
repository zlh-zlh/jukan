/** 进程内事件总线：域间只靠主题事件和注入的接口对象通信。 */
const listeners = new Map()
let anyListener = null

export const bus = {
  on(topic, fn) {
    if (!listeners.has(topic)) listeners.set(topic, new Set())
    listeners.get(topic).add(fn)
    return () => listeners.get(topic)?.delete(fn)
  },
  onAny(fn) {
    anyListener = fn
  },
  emit(topic, payload) {
    for (const fn of [...(listeners.get(topic) || [])]) {
      try {
        fn(payload)
      } catch (_) {}
    }
    if (anyListener) {
      try {
        anyListener(topic, payload)
      } catch (_) {}
    }
  },
  clear() {
    listeners.clear()
    anyListener = null
  },
}
