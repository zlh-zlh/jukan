/**
 * 热键表持久化（M1）：~/.jukan/hotkeys.json 只存「与默认表不同的动作」，
 * 启动时合并默认表；读写走原子仓储。不提供录制 UI（纯播放定位）。
 */
import { createStore } from '../kernel/stores.mjs'
import { dataFile } from '../kernel/paths.mjs'
import { DEFAULT_HOTKEYS } from '../../shared/hotkey-defaults.mjs'
import { applyHotkeyOverrides } from '../../shared/hotkeys.mjs'

const store = createStore(dataFile('hotkeys.json'), {
  create: () => ({ schemaVersion: 2, overrides: {} }),
  migrate: (raw) => ({
    schemaVersion: 2,
    overrides: raw && raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides) ? raw.overrides : {},
  }),
})

export function loadHotkeyTable() {
  return applyHotkeyOverrides(DEFAULT_HOTKEYS, store.read().overrides)
}

/** 把当前表与默认表的差异写回 hotkeys.json。 */
export function saveHotkeyTable(table) {
  const overrides = {}
  for (const h of table || []) {
    const d = DEFAULT_HOTKEYS.find((x) => x.action === h.action)
    if (d && JSON.stringify(d.keys) !== JSON.stringify(h.keys)) overrides[h.action] = [...h.keys]
  }
  store.update((data) => {
    data.overrides = overrides
  })
  return overrides
}

export function resetHotkeyTable() {
  store.update((data) => {
    data.overrides = {}
  })
  return loadHotkeyTable()
}

export function hotkeyOverrides() {
  return { ...store.read().overrides }
}
