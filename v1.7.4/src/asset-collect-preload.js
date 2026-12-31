/**
 * 素材预缓存 —— 页面侧只读收集 preload（公共增强）
 *
 * 只做两件事：
 *   1. 观察页面里已经成功显示出尺寸的 <img>（≥48px，跳过图标/头像/1x1 埋点）；
 *   2. 把新出现的图片地址（以及被预缓存替换前的 data-jukan-orig 原始地址）
 *      通过 IPC 报给主进程，由主进程用当前平台 session 下载并存入软件内部缓存。
 *
 * 约束：完全只读 DOM，不修改页面、不暴露任何接口给页面脚本（contextIsolation 隔离）；
 * 任何异常都吞掉，绝不影响站点本身运行。
 */
'use strict'

const { ipcRenderer } = require('electron')

;(() => {
  const seen = new Set()
  let timer = null
  let observer = null

  function scan() {
    try {
      // 隐藏的视图/后台页面不扫描，切回来再扫（省 CPU，老机器上体感明显）
      if (document.hidden) return
      const imgs = document.images
      if (!imgs || !imgs.length) return
      const out = []
      for (let i = 0; i < imgs.length; i++) {
        const img = imgs[i]
        if (!img) continue
        const w = img.naturalWidth || 0
        const h = img.naturalHeight || 0
        if (w < 48 || h < 48) continue // 图标、头像、埋点像素不入库
        const orig = img.getAttribute('data-jukan-orig')
        const cur = img.currentSrc || img.src || ''
        for (const u of [cur, orig]) {
          if (!u || !/^https?:\/\//i.test(u) || u.length > 4096) continue
          if (seen.has(u)) continue
          seen.add(u)
          out.push(u)
          if (out.length >= 40) break
        }
        if (out.length >= 40) break
      }
      if (seen.size > 4000) {
        // 长会话防无限增长：保留最近的一小部分即可（已收藏的在主进程 manifest 里）
        seen.clear()
      }
      if (out.length) ipcRenderer.send('precache:seen', out)
    } catch (_) {
      /* 页面结构异常忽略 */
    }
  }

  function schedule() {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      scan()
    }, 600)
  }

  try {
    document.addEventListener('DOMContentLoaded', schedule, true)
    window.addEventListener('load', schedule, true)
    // 切回前台时补扫一次（隐藏期间跳过的图不会丢）
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) schedule()
    })
    observer = new MutationObserver(schedule)
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'srcset', 'data-jukan-orig'],
    })
    // SPA 懒加载/轮播换图不一定会触发可观察的属性变化，低频兜底扫一次
    setInterval(schedule, 8000)
  } catch (_) {
    /* 初始化失败则退化为仅定时扫描 */
    setInterval(schedule, 8000)
  }
})()
