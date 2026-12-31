/**
 * L0 电源管理器：订阅 Electron 系统电源事件，维护 powerSaveBlocker 生命周期。
 * 纯策略见 src/shared/power-policy.mjs。
 */
import { powerMonitor, powerSaveBlocker } from 'electron'
import { decidePower } from '../../shared/power-policy.mjs'

export function createPowerManager({ settings, sessions, getMainWindow, logger, onPauseAll }) {
  const state = {
    onBattery: false,
    batteryLevel: null,
    locked: false,
    minimized: false,
    suspended: false,
    playing: false,
    fullscreen: false,
  }
  let activeBlocker = null // { type, id, kind }
  let lastDecision = decidePower({ settings: settings.all() })

  function applyBlocker(type) {
    if (activeBlocker && activeBlocker.type === type) return
    if (activeBlocker) {
      try { powerSaveBlocker.stop(activeBlocker.id) } catch (_) {}
      activeBlocker = null
    }
    if (type !== 'none') {
      const kind = type === 'display' ? 'prevent-display-sleep' : 'prevent-app-suspension'
      const id = powerSaveBlocker.start(kind)
      activeBlocker = { type, id, kind }
    }
  }

  function evaluate() {
    const targets = sessions.snapshot().targets
    state.playing = targets.some((t) => t.playing)
    const win = getMainWindow && getMainWindow()
    if (win && !win.isDestroyed()) {
      state.minimized = win.isMinimized()
      state.fullscreen = win.isFullScreen()
    }
    lastDecision = decidePower({ settings: settings.all(), ...state })
    applyBlocker(lastDecision.blocker)
    if (lastDecision.pause && onPauseAll) onPauseAll()
    return snapshot()
  }

  function snapshot() {
    return {
      mode: lastDecision.mode,
      label: lastDecision.profile.label,
      blocker: lastDecision.blocker,
      activeBlocker: activeBlocker ? activeBlocker.kind : null,
      pause: lastDecision.pause,
      reasons: lastDecision.reasons,
      recommendations: lastDecision.profile,
      onBattery: state.onBattery,
      batteryLevel: state.batteryLevel,
      locked: state.locked,
      minimized: state.minimized,
      suspended: state.suspended,
      playing: state.playing,
      fullscreen: state.fullscreen,
    }
  }

  const listeners = []
  function on(evt, fn) {
    try { powerMonitor.on(evt, fn); listeners.push([evt, fn]) } catch (_) {}
  }
  on('on-ac', () => { state.onBattery = false; evaluate() })
  on('on-battery', () => { state.onBattery = true; evaluate() })
  on('suspend', () => { state.suspended = true; evaluate() })
  on('resume', () => { state.suspended = false; evaluate() })
  on('lock-screen', () => { state.locked = true; evaluate() })
  on('unlock-screen', () => { state.locked = false; evaluate() })

  try {
    state.onBattery = powerMonitor.isOnBatteryPower()
  } catch (_) {}

  logger?.info('power', `策略引擎就绪: ${lastDecision.mode} / blocker=${lastDecision.blocker}`)

  return {
    evaluate,
    snapshot,
    dispose() {
      applyBlocker('none')
      for (const [evt, fn] of listeners) {
        try { powerMonitor.removeListener(evt, fn) } catch (_) {}
      }
    },
  }
}
