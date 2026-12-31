/**
 * 低功耗策略（纯函数，零 Electron 依赖，可在 Node 下单测）。
 * 证据来源：优酷/抖音的 force_low_power_gpu、battery_poll_ms、system_power 采样、
 * 抖音 uniplayer 的 minBatteryThreshold/minFpsThreshold、腾讯 pause_when_minimized、
 * 抖音托盘/最小化状态感知。
 */
// 内部播放核心选型：开源 FFmpeg（libav* + AMF），不打包 mpv；本地播放不进 2.0。
// 画面保持原样直通，不挂载任何超分 / 插帧 / 滤镜，避免覆盖流媒体画面。
export const POWER_PROFILES = {
  saver: {
    label: '省电',
    chromium: ['--force_low_power_gpu'],
    ffmpeg: {
      hwdec: 'd3d11va-copy',
      vf: '',
      'video-sync': 'audio',
      gpu: 'igpu',
    },
    hints: ['锁定核显', '后台视图 detach', '窗口不可见时仅阻止系统睡眠'],
  },
  balanced: {
    label: '均衡',
    chromium: [],
    ffmpeg: {
      hwdec: 'd3d11va-copy',
      vf: '',
      'video-sync': 'audio',
      gpu: 'auto',
    },
    hints: ['按需硬解', '原画直通无滤镜', '可见播放才阻止息屏'],
  },
  performance: {
    label: '高性能',
    chromium: ['--force_high_performance_gpu'],
    ffmpeg: {
      hwdec: 'd3d11va-copy',
      vf: '',
      'video-sync': 'display-resample',
      gpu: 'dgpu',
    },
    hints: ['4K/HDR/高码率可用独显', '原画直通无滤镜'],
  },
}

/** 纯决策：给定电源/窗口/播放状态，算出功耗档、防休眠级别与是否需要暂停。 */
export function decidePower({
  settings = {},
  onBattery = false,
  batteryLevel = null,
  locked = false,
  minimized = false,
  playing = false,
  fullscreen = false,
} = {}) {
  const reasons = []
  const pref = settings.powerMode || 'auto'
  let mode = pref
  if (pref === 'auto') {
    if (onBattery || (batteryLevel !== null && batteryLevel <= 0.2)) {
      mode = 'saver'
      reasons.push(onBattery ? '电池供电' : '电量低于 20%')
    } else if (fullscreen) {
      mode = 'performance'
      reasons.push('接电且全屏播放')
    } else {
      mode = 'balanced'
      reasons.push('接电常规播放')
    }
  } else {
    reasons.push(`用户指定 ${pref}`)
    if (pref === 'performance' && onBattery) reasons.push('警告：电池供电下使用高性能档')
  }

  // 固定规则（不再给用户三选一）：可见播放才阻止息屏，窗口不可见时只防系统睡眠。
  const preventSleep = settings.preventSleep !== false
  let blocker = 'none'
  if (preventSleep && playing) {
    if (locked || minimized) {
      blocker = 'suspend'
      reasons.push('窗口不可见：仅防系统睡眠')
    } else {
      blocker = 'display'
      reasons.push('可见播放：阻止息屏与睡眠')
    }
  }

  const pause = !!(settings.pauseWhenMinimized && playing && (minimized || locked))
  if (pause) reasons.push('最小化/锁屏暂停播放')

  return {
    mode,
    blocker,
    pause,
    reasons,
    profile: POWER_PROFILES[mode] || POWER_PROFILES.balanced,
  }
}

/** 预留丢帧检测：最近两个采样窗口任一丢帧率超阈值即判定性能不足（当前不挂载任何画面滤镜）。 */
export function shouldFallbackShaders(windows = [], maxDropRate = 0.02) {
  if (!Array.isArray(windows) || windows.length < 2) return false
  for (const w of windows.slice(-2)) {
    const frames = Number(w && w.frames) || 0
    const drops = Number(w && w.drops) || 0
    if (frames < 10) continue // 样本不足不判定，避免误伤
    if (drops / frames > maxDropRate) return true
  }
  return false
}
