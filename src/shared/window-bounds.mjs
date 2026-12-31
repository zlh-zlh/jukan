/**
 * 窗口几何纯函数（共享层，无 Electron 依赖，可单测）：
 * - clampBounds：把记忆的窗口矩形夹回可见工作区（多屏离线 / 分辨率变化 / 损坏数据都安全）；
 * - cascadeRect：新开视频窗与已有视频窗几乎重合时按步长错开，避免多窗完全叠在一起。
 */

function finite(v, d) {
  const n = Number(v)
  return Number.isFinite(n) ? n : d
}

function validAreas(areas) {
  const list = (Array.isArray(areas) ? areas : []).filter(
    (a) => a && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(Number(a[k]))) && Number(a.width) > 0 && Number(a.height) > 0
  )
  return list.length ? list : [{ x: 0, y: 0, width: 1920, height: 1080 }]
}

/** 把矩形夹进与它相交最多（或主屏）的工作区，保证窗口标题栏一定可见。 */
export function clampBounds(b, areas) {
  const raw = b && typeof b === 'object' ? b : {}
  const box = {
    x: Math.round(finite(raw.x, 0)),
    y: Math.round(finite(raw.y, 0)),
    width: Math.max(1, Math.round(finite(raw.width, 1180))),
    height: Math.max(1, Math.round(finite(raw.height, 760))),
  }
  const list = validAreas(areas)
  let best = list[0]
  let bestArea = 0
  for (const wa of list) {
    const w = Math.max(0, Math.min(box.x + box.width, Number(wa.x) + Number(wa.width)) - Math.max(box.x, Number(wa.x)))
    const h = Math.max(0, Math.min(box.y + box.height, Number(wa.y) + Number(wa.height)) - Math.max(box.y, Number(wa.y)))
    if (w * h > bestArea) {
      bestArea = w * h
      best = wa
    }
  }
  const width = Math.max(320, Math.min(box.width, Number(best.width)))
  const height = Math.max(240, Math.min(box.height, Number(best.height)))
  const x = Math.max(Number(best.x), Math.min(box.x, Number(best.x) + Number(best.width) - width))
  const y = Math.max(Number(best.y), Math.min(box.y, Number(best.y) + Number(best.height) - height))
  return { x, y, width, height }
}

/** 新矩形与 others 中某个矩形位置几乎重合（|dx|<near 且 |dy|<near）时按 (step, step) 级联错开。 */
export function cascadeRect(rect, others = [], { step = 32, near = 24, maxTries = 16 } = {}) {
  const r = rect && typeof rect === 'object' ? rect : { x: 0, y: 0, width: 1180, height: 760 }
  const list = (Array.isArray(others) ? others : []).filter(
    (o) => o && Number.isFinite(Number(o.x)) && Number.isFinite(Number(o.y))
  )
  let x = finite(r.x, 0)
  let y = finite(r.y, 0)
  const clash = (px, py) => list.some((o) => Math.abs(Number(o.x) - px) < near && Math.abs(Number(o.y) - py) < near)
  let n = 0
  while (clash(x, y) && n < maxTries) {
    x += step
    y += step
    n += 1
  }
  return { ...r, x: Math.round(x), y: Math.round(y) }
}
