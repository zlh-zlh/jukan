import { globalShortcut } from 'electron'
import { DEFAULT_HOTKEYS } from '../../shared/hotkey-defaults.mjs'
import { flattenHotkeys, findConflicts, matchHotkey, setHotkeyKeys } from '../../shared/hotkeys.mjs'
import { logger } from '../kernel/logger.mjs'
import { loadHotkeyTable, saveHotkeyTable, resetHotkeyTable } from './hotkey-store.mjs'

/**
 * 热键表：窗口内（before-input-event）+ 全局（globalShortcut，仅 scope=global 项）。
 * 表来自 hotkeys.json（与默认表合并），可经 update/reset 热更新并落盘。
 */
export function createHotkeyManager({ settings, onAction, isEditable }) {
  let table = loadHotkeyTable()
  let entries = []
  let windowMap = new Map()
  let globalEntries = []
  let conflicts = []
  let lastGlobal = { registered: [], failed: [] }

  function rebuild() {
    entries = flattenHotkeys(table)
    windowMap = new Map()
    globalEntries = []
    for (const e of entries) {
      if (e.scope === 'global') globalEntries.push(e)
      else if (!windowMap.has(e.accel)) windowMap.set(e.accel, e)
    }
    conflicts = findConflicts(table)
  }
  rebuild()

  return {
    get entries() {
      return entries
    },
    get conflicts() {
      return conflicts
    },
    get defaults() {
      return DEFAULT_HOTKEYS
    },
    table() {
      return table.map((h) => ({ ...h, keys: [...h.keys] }))
    },
    registeredGlobal() {
      return { ...lastGlobal }
    },
    update(action, keys) {
      const next = setHotkeyKeys(table, action, keys)
      saveHotkeyTable(next)
      table = next
      rebuild()
      return [...table.find((h) => h.action === action).keys]
    },
    reset() {
      table = resetHotkeyTable()
      rebuild()
      return table.map((h) => ({ ...h, keys: [...h.keys] }))
    },
    match(wc, input) {
      return matchHotkey(windowMap, input, { editable: !!(isEditable && isEditable(wc)) })
    },
    registerGlobal() {
      try {
        globalShortcut.unregisterAll()
      } catch (_) {}
      const registered = []
      const failed = []
      if (settings.get('globalHotkeys')) {
        for (const e of globalEntries) {
          try {
            if (globalShortcut.isRegistered(e.accel)) globalShortcut.unregister(e.accel)
            const ok = globalShortcut.register(e.accel, () => onAction(e.action, e.arg, 'global'))
            if (ok) registered.push(e.accel)
            else failed.push(e.accel)
          } catch (_) {
            failed.push(e.accel)
          }
        }
      }
      if (failed.length) logger.warn('hotkey', `全局热键注册失败（可能被占用）: ${failed.join(', ')}`)
      lastGlobal = { registered, failed }
      return lastGlobal
    },
  }
}
