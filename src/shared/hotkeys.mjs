/** 热键键位归一 / 输入事件转换 / 冲突检测（纯函数，主进程与测试共用）。 */

const MOD_ORDER = ['Ctrl', 'Alt', 'Shift', 'Meta']
const KEY_ALIASES = {
  space: 'Space', spacebar: 'Space',
  arrowleft: 'Left', left: 'Left',
  arrowright: 'Right', right: 'Right',
  arrowup: 'Up', up: 'Up',
  arrowdown: 'Down', down: 'Down',
  escape: 'Esc', esc: 'Esc',
  enter: 'Enter', return: 'Enter',
  tab: 'Tab', backspace: 'Backspace', delete: 'Delete', insert: 'Insert',
  home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
}

export function normalizeAccelerator(raw) {
  if (typeof raw !== 'string') return ''
  const parts = raw.split('+').map((s) => s.trim()).filter(Boolean)
  if (!parts.length) return ''
  const mods = new Set()
  let key = ''
  for (const part of parts) {
    const low = part.toLowerCase()
    if (low === 'ctrl' || low === 'control') mods.add('Ctrl')
    else if (low === 'alt' || low === 'option') mods.add('Alt')
    else if (low === 'shift') mods.add('Shift')
    else if (low === 'meta' || low === 'cmd' || low === 'command' || low === 'super' || low === 'win') mods.add('Meta')
    else key = part
  }
  if (!key) return ''
  let k = KEY_ALIASES[key.toLowerCase()] || (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1))
  return [...MOD_ORDER.filter((m) => mods.has(m)), k].join('+')
}

/** Electron before-input-event 的 input 对象 → 归一后的 accelerator；不认识返回 ''。 */
export function acceleratorFromInput(input) {
  if (!input || typeof input.key !== 'string') return ''
  const k = input.key
  let key = ''
  if (k === ' ') key = 'Space'
  else if (k === 'ArrowLeft') key = 'Left'
  else if (k === 'ArrowRight') key = 'Right'
  else if (k === 'ArrowUp') key = 'Up'
  else if (k === 'ArrowDown') key = 'Down'
  else if (k === 'Escape') key = 'Esc'
  else if (k === 'Enter') key = 'Enter'
  else if (k === 'Tab') key = 'Tab'
  else if (k === 'Backspace') key = 'Backspace'
  else if (k === 'Delete') key = 'Delete'
  else if (/^F([1-9]|1[0-2])$/.test(k)) key = k
  else if (k.length === 1) key = /[a-z]/i.test(k) ? k.toUpperCase() : k
  else return ''
  const mods = []
  if (input.control) mods.push('Ctrl')
  if (input.alt) mods.push('Alt')
  if (input.shift) mods.push('Shift')
  if (input.meta) mods.push('Meta')
  return [...mods, key].join('+')
}

/** 热键表条目：{ action, label, keys: string[], scope?: 'window'|'global', arg? } */
export function flattenHotkeys(table) {
  const out = []
  for (const item of table || []) {
    for (const key of item.keys || []) {
      const accel = normalizeAccelerator(key)
      if (!accel) continue
      out.push({ accel, action: item.action, arg: item.arg, scope: item.scope || 'window', label: item.label || item.action })
    }
  }
  return out
}

/**
 * 窗口热键匹配（纯函数）：只认 keyDown 且非自动重复；输入框聚焦时单键热键（字母/空格/方向键…）让位，
 * 组合键（Ctrl+= 等）与 F11 这类功能键照常生效。
 */
export function matchHotkey(windowMap, input, { editable = false } = {}) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return null
  const accel = acceleratorFromInput(input)
  if (!accel) return null
  const hit = windowMap && typeof windowMap.get === 'function' ? windowMap.get(accel) : windowMap && windowMap[accel]
  if (!hit) return null
  const unmodified = !input.control && !input.alt && !input.meta
  if (unmodified && editable && !/^F\d{1,2}$/.test(accel)) return null
  return hit
}

/** 覆盖热键表：把 overrides（{action: string[]}）合并到默认表上；无法识别的键位忽略。 */
export function applyHotkeyOverrides(defaults, overrides) {
  const table = (defaults || []).map((h) => ({ ...h, keys: [...(h.keys || [])] }))
  if (!overrides || typeof overrides !== 'object') return table
  for (const [action, keys] of Object.entries(overrides)) {
    const item = table.find((h) => h.action === action)
    if (!item || !Array.isArray(keys)) continue
    const normalized = [...new Set(keys.map(normalizeAccelerator).filter(Boolean))]
    if (normalized.length) item.keys = normalized
  }
  return table
}

/** 改某个动作的热键：未知动作 / 无法识别 / 与其他动作冲突都抛 EINVAL；返回新表（不修改原表）。 */
export function setHotkeyKeys(table, action, keys) {
  const fail = (msg) => {
    const e = new Error(msg)
    e.code = 'EINVAL'
    throw e
  }
  if (!(table || []).some((h) => h.action === action)) fail(`未知动作: ${action}`)
  const normalized = [...new Set((Array.isArray(keys) ? keys : []).map(normalizeAccelerator).filter(Boolean))]
  if (!normalized.length) fail('热键无法识别')
  const next = table.map((h) => (h.action === action ? { ...h, keys: normalized } : { ...h, keys: [...h.keys] }))
  const conflicts = findConflicts(next)
  if (conflicts.length) {
    const c = conflicts.find((x) => x.actions.includes(action)) || conflicts[0]
    fail(`热键冲突: ${c.accel} 已用于 ${c.actions.join(' / ')}`)
  }
  return next
}

/** 冲突检测：同一作用域 + 同一键位出现多次即冲突；返回 [{accel, scope, actions}] */
export function findConflicts(table) {
  const seen = new Map()
  for (const e of flattenHotkeys(table)) {
    const id = `${e.scope}:${e.accel}`
    if (!seen.has(id)) seen.set(id, { accel: e.accel, scope: e.scope, actions: [] })
    const slot = seen.get(id)
    if (!slot.actions.includes(e.action)) slot.actions.push(e.action)
  }
  return [...seen.values()].filter((x) => x.actions.length > 1)
}
