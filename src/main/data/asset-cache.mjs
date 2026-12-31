/**
 * 素材缓存（M1/L4）：页面图片/封面等 HTTP 素材落盘缓存。
 * 上限 2GB（启动参数 --disk-cache-size 交给 Chromium 淘汰），目录 --disk-cache-dir 指向
 * ~/.jukan/asset-cache —— 跨启动保留，下次打开直接复用上次缓存的素材。
 * 这里只提供容量统计与一键清除。
 */
import fs from 'node:fs'
import path from 'node:path'
import { assetCacheDir } from '../kernel/paths.mjs'

export const CACHE_LIMIT_BYTES = 2 * 1024 * 1024 * 1024

function walkSize(dir, budget = 200000) {
  let bytes = 0
  let files = 0
  const stack = [dir]
  let seen = 0
  while (stack.length && seen < budget) {
    const cur = stack.pop()
    let ents = []
    try {
      ents = fs.readdirSync(cur, { withFileTypes: true })
    } catch (_) {
      continue
    }
    for (const e of ents) {
      seen += 1
      const p = path.join(cur, e.name)
      if (e.isDirectory()) stack.push(p)
      else {
        try {
          const st = fs.statSync(p)
          bytes += st.size
          files += 1
        } catch (_) {}
      }
    }
  }
  return { bytes, files }
}

/** 清空目录内容（保留根目录本身）：Chromium 运行期间持有缓存目录，删根会让磁盘缓存失效；逐个 best-effort 删。 */
function clearDirContents(dir, depth = 0) {
  let removed = 0
  let failed = 0
  if (depth > 8) return { removed, failed }
  let ents = []
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true })
  } catch (_) {
    return { removed, failed }
  }
  for (const e of ents) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      const r = clearDirContents(p, depth + 1)
      removed += r.removed
      failed += r.failed
      try {
        fs.rmdirSync(p)
      } catch (_) {
        failed += 1
      }
    } else {
      try {
        fs.unlinkSync(p)
        removed += 1
      } catch (_) {
        failed += 1
      }
    }
  }
  return { removed, failed }
}

export function createAssetCache({ sessions = [] } = {}) {
  const dir = assetCacheDir()
  const limit = CACHE_LIMIT_BYTES

  function stats() {
    const { bytes, files } = walkSize(dir)
    return { dir, bytes, files, limit, percent: limit ? Math.min(100, Math.round((bytes / limit) * 100)) : 0 }
  }

  async function clear() {
    let clearedSessions = 0
    let failedSessions = 0
    for (const s of sessions) {
      try {
        await s.clearCache()
        clearedSessions += 1
      } catch (_) {
        failedSessions += 1
      }
    }
    const { removed, failed } = clearDirContents(dir)
    return { ...stats(), clearedSessions, failedSessions, removed, failed }
  }

  return { dir, limit, stats, clear }
}
