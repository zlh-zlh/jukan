import { webContents } from 'electron'
import { CHANNELS } from '../../shared/contracts.mjs'
import { TOPIC_LIST } from '../../shared/topics.mjs'
import { logger } from './logger.mjs'

/** 唯一 IPC 路由：通道白名单 + 入参校验 + 统一 Result。 */
export function createRouter() {
  const handlers = new Map()
  const subs = new Map()

  function fail(code, message) {
    return { ok: false, error: { code, message } }
  }

  return {
    register(channel, fn) {
      if (!CHANNELS[channel]) throw new Error(`未在契约中声明的通道: ${channel}`)
      handlers.set(channel, fn)
    },
    registered() {
      return [...handlers.keys()].sort()
    },
    async dispatch(sender, channel, payload) {
      const contract = CHANNELS[channel]
      if (!contract) return fail('ENOCHANNEL', `未知通道: ${channel}`)
      const handler = handlers.get(channel)
      if (!handler) return fail('ENOHANDLER', `通道未注册: ${channel}`)
      let args
      try {
        args = contract.validate ? contract.validate(payload) : undefined
      } catch (e) {
        return fail('EINVAL', String((e && e.message) || e))
      }
      try {
        const data = await handler({ sender, payload: args })
        return { ok: true, data: data === undefined ? null : data }
      } catch (e) {
        const code = (e && e.code) || 'EFAIL'
        if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'ENOMEDIA') {
          logger.error('ipc', `${channel} 失败: ${(e && e.message) || e}`)
        }
        return fail(code, String((e && e.message) || e))
      }
    },
    subscribe(wc, topics) {
      const list = topics.filter((t) => TOPIC_LIST.includes(t))
      subs.set(wc.id, { wc, topics: new Set(list) })
      wc.once('destroyed', () => subs.delete(wc.id))
      return list
    },
    broadcast(topic, payload) {
      for (const [wcId, entry] of subs) {
        if (!entry.topics.has(topic)) continue
        const wc = webContents.fromId(wcId)
        if (!wc || wc.isDestroyed()) {
          subs.delete(wcId)
          continue
        }
        try {
          wc.send('hub:event', { topic, data: payload })
        } catch (_) {}
      }
    },
  }
}
