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

/* ------------------------------------------------ Windows：显卡与解码信息 */

// 来自本机各家 Windows 客户端实测：
//  - 腾讯视频 / 爱奇艺：系统解码器优先（D3D11 / DXVA2），多显卡机器按显卡分别探测能力；
//  - 优酷（Electron）：Windows 下启动期加 --disable-gpu-sandbox，避免个别驱动/安全软件下 GPU 进程起不来；
//  - 抖音（Electron 39）：basic 级 GPU 信息 + 性能采样，不做额外禁用。
// Electron 在 Windows 上默认走 D3D11 硬解；这里只补探测信息与显卡选择。

const VENDOR_NAMES = { '0x1002': 'AMD', '0x1022': 'AMD', '0x10de': 'NVIDIA', '0x8086': 'Intel', '0x5143': 'Qualcomm', '0x1414': 'Microsoft' }

let winGpu = null

function normalizeVendor(v) {
  if (v === undefined || v === null) return ''
  const s = String(v).toLowerCase()
  if (/^0x/.test(s)) return s
  const n = Number(v)
  if (Number.isFinite(n)) return '0x' + n.toString(16)
  return s
}

/** 读一次 Windows 显卡列表（app ready 之后调用，缓存给设置界面） */
async function captureWinGpu(app) {
  if (process.platform !== 'win32' || !app || typeof app.getGPUInfo !== 'function') return null
  try {
    const info = await app.getGPUInfo('basic')
    const devs = Array.isArray(info && info.gpuDevice) ? info.gpuDevice : []
    const adapters = []
    for (const d of devs) {
      const vendor = normalizeVendor(d.vendorId)
      const device = normalizeVendor(d.deviceId)
      // 0x1414（Microsoft Basic Render Driver）是软件兜底，不算显卡
      if (!vendor || vendor === '0x1414') continue
      const vendorName = VENDOR_NAMES[vendor] || vendor
      adapters.push({
        vendor,
        device,
        active: !!d.active,
        label: `${vendorName}${device ? ' ' + device : ''}`,
      })
    }
    winGpu = { adapters, active: (adapters.find((a) => a.active) || {}).label || '' }
    return winGpu
  } catch (_) {
    return null
  }
}

function winGpuStatus() {
  return winGpu || { adapters: [], active: '' }
}

/**
 * 把硬件解码模式转成 Chromium 启动开关。
 * 返回 { mode, flags }，flags 仅用于日志/界面展示。
 * opts.preferHighPerfGpu：双显卡机器强制用高性能独显（Windows）
 */
function applyFlags(commandLine, mode, platform = process.platform, opts = {}) {
  const m = ['auto', 'on', 'off'].includes(mode) ? mode : 'auto'
  const flags = []
  if (platform === 'win32') {
    // 优酷 Windows 客户端同款：不关硬解，只关 GPU 进程沙箱，兼容差驱动/安全软件
    commandLine.appendSwitch('disable-gpu-sandbox')
    if (opts && opts.preferHighPerfGpu) {
      commandLine.appendSwitch('force_high_performance_gpu')
      flags.push('--force_high_performance_gpu')
    }
  }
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
    } else if (platform === 'win32') {
      commandLine.appendSwitch('ignore-gpu-blocklist')
      // 和腾讯视频/爱奇艺的“系统解码优先”对齐：允许 Chromium 使用系统 HEVC 硬解
      commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport')
      flags.push('--ignore-gpu-blocklist')
      flags.push('--enable-features=PlatformHEVCDecoderSupport')
    } else if (platform === 'darwin') {
      commandLine.appendSwitch('ignore-gpu-blocklist')
      flags.push('--ignore-gpu-blocklist')
    }
    return { mode: m, flags }
  }
  // auto：保持 Electron/Chromium 默认（能硬解就硬解，不能就软解）
  return { mode: m, flags }
}

module.exports = { vaStatus, applyFlags, captureWinGpu, winGpuStatus }
