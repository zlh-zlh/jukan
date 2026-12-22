/**
 * 启动性能档位（Windows 冷启动 / 老 x86 机器优化）
 *
 * 目标：冷启动头几秒不要把 CPU、磁盘、GPU 同时打满，避免「打开聚看整个系统都卡」。
 *  - 自动识别低配：逻辑核心 ≤ 4 或 内存 < 8GB，或设置里手动开启，或环境变量 JUKAN_LOW_SPEC=1；
 *  - 低配档在 app ready 之前给 Chromium 加启动开关（限制渲染进程数量，x86 双核/四核机器尤其明显）；
 *  - 其余两档开关（预取批次、轮询间隔、页面扫描频率）由主进程/页面脚本读取 profile.low 自行放慢。
 *
 * 纯 Node，可在 app ready 之前 require。
 */
'use strict'

const os = require('os')

function detect(settings = {}, env = process.env) {
  const mode = ['auto', 'on', 'off'].includes(settings.lowSpecMode) ? settings.lowSpecMode : 'auto'
  const cpus = os.cpus() || []
  const cores = cpus.length || 1
  const memGB = Math.round((os.totalmem() / 1073741824) * 10) / 10
  const cpuModel = (cpus[0] && cpus[0].model) || ''
  const reasons = []
  let low = false
  if (mode === 'on') {
    low = true
    reasons.push('设置手动开启')
  } else if (mode === 'off') {
    low = false
  } else {
    if (cores <= 4) {
      low = true
      reasons.push('CPU ' + cores + ' 核')
    }
    if (memGB < 8) {
      low = true
      reasons.push('内存 ' + memGB + 'GB')
    }
    if (String((env && env.JUKAN_LOW_SPEC) || '') === '1') {
      low = true
      reasons.push('JUKAN_LOW_SPEC=1')
    }
  }
  return { mode, low, cores, memGB, cpuModel, reasons }
}

/**
 * 在 app ready 之前调用。目前只对 Windows 低配档加 Chromium 开关：
 *  - --renderer-process-limit=4：限制同时存在的渲染进程数量，老 x86 机器上直接少开几个
 *    Chromium 子进程，冷启动内存和调度压力都小一截（页面 iframe 多时由 Chromium 复用进程）。
 * 高配机器不加任何额外开关，保持 Chromium 默认行为。
 */
function applyFlags(commandLine, platform, profile) {
  const flags = []
  if (platform !== 'win32' || !profile || !profile.low) return flags
  try {
    commandLine.appendSwitch('renderer-process-limit', '4')
    flags.push('--renderer-process-limit=4')
  } catch (_) {}
  return flags
}

module.exports = { detect, applyFlags }
