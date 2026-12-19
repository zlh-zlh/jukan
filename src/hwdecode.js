/**
 * 硬件解码：启动开关 + 本机能力探测
 *
 * Chromium/Electron 在 Linux 上走 VA-API：
 *   <video> → GPU 进程 VaapiVideoDecoder → libva / libva-drm → 厂商 VA 驱动
 *   （AMD: radeonsi_drv_video.so；Intel: iHD/i965；NVIDIA: libva-nvidia-driver）
 *   → /dev/dri/renderD128 → 内核驱动 → GPU 硬解
 *
 * 新版 Electron（本机 45.5.0 / Chromium 156）在检测到 VA-API 可用时默认就会启用，
 * 所以默认「自动」不加任何参数；「强制开启」给显卡被 blocklist 挡住或老驱动环境用；
 * 「关闭」用于硬解花屏/崩溃时退回软解。
 *
 * 注意：这些开关必须在 app ready 之前 appendSwitch，修改后要重启生效。
 */
'use strict'

const fs = require('fs')

const VA_LIB_PATHS = [
  '/usr/lib/x86_64-linux-gnu/libva.so.2',
  '/usr/lib/x86_64-linux-gnu/libva-drm.so.2',
  '/usr/lib/aarch64-linux-gnu/libva.so.2',
  '/usr/lib/aarch64-linux-gnu/libva-drm.so.2',
  '/usr/lib64/libva.so.2',
  '/usr/lib64/libva-drm.so.2',
  '/usr/lib/libva.so.2',
  '/usr/lib/libva-drm.so.2',
]
const DRIVER_DIRS = [
  '/usr/lib/x86_64-linux-gnu/dri',
  '/usr/lib/aarch64-linux-gnu/dri',
  '/usr/lib64/dri',
  '/usr/lib/dri',
]

function exists(p) {
  try {
    return fs.existsSync(p)
  } catch (_) {
    return false
  }
}

/** 探测本机 VA-API 环境，给设置界面显示诊断信息；非 Linux 返回 applicable:false */
function vaStatus() {
  if (process.platform !== 'linux') return { applicable: false }
  const libs = VA_LIB_PATHS.filter(exists)
  const drivers = []
  for (const d of DRIVER_DIRS) {
    try {
      for (const f of fs.readdirSync(d)) {
        if (/_drv_video\.so(\.\d+)*$/.test(f) && !drivers.includes(f)) drivers.push(f)
      }
    } catch (_) {}
  }
  let renderNodes = []
  try {
    renderNodes = fs.readdirSync('/dev/dri').filter((f) => /^renderD\d+$/.test(f))
  } catch (_) {}
  return {
    applicable: true,
    hasLibva: libs.length > 0,
    hasVaDrm: libs.some((p) => /libva-drm/.test(p)),
    drivers,
    renderNodes,
  }
}

/**
 * 把硬件解码模式转成 Chromium 启动开关。
 * 返回 { mode, flags }，flags 仅用于日志/界面展示。
 */
function applyFlags(commandLine, mode, platform = process.platform) {
  const m = ['auto', 'on', 'off'].includes(mode) ? mode : 'auto'
  const flags = []
  if (m === 'off') {
    commandLine.appendSwitch('disable-accelerated-video-decode')
    flags.push('--disable-accelerated-video-decode')
    return { mode: m, flags }
  }
  if (m === 'on') {
    if (platform === 'linux') {
      // 强制开启：部分显卡/驱动被 Chromium blocklist 挡住时，需要忽略黑名单并显式启用
      commandLine.appendSwitch('ignore-gpu-blocklist')
      commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder,AcceleratedVideoDecodeLinuxGL')
      flags.push('--ignore-gpu-blocklist')
      flags.push('--enable-features=VaapiVideoDecoder,AcceleratedVideoDecodeLinuxGL')
    } else if (platform === 'win32' || platform === 'darwin') {
      commandLine.appendSwitch('ignore-gpu-blocklist')
      flags.push('--ignore-gpu-blocklist')
    }
    return { mode: m, flags }
  }
  // auto：保持 Electron/Chromium 默认（能硬解就硬解，不能就软解）
  return { mode: m, flags }
}

module.exports = { vaStatus, applyFlags }
