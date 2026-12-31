/**
 * 抖音图文原图采集脚本（平台包自带，由主进程注入页面主世界，不依赖任何第三方脚本/扩展）。
 * 数据来源与 douyin-pic-spy 等开源方案一致：
 *   1) 首屏 SSR：window._ROUTER_DATA（document-start 拦截赋值 + 提取时兜底直读）
 *   2) 运行期点开作品：页面自己请求的 JSON（XHR / fetch 响应）里递归查找 { aweme_id, images[] }
 * 只用 images[].url_list 作为无水印原图候选（download_url_list 是带水印的「保存图片」版本，禁用），
 * 且绝不改写 URL 参数（x-signature 与完整 URL 绑定，改了就 403）。
 */
function galleryHook() {
  try {
    if (window.__jukanGallery) return
    var state = { byId: {}, order: [], lastId: '' }
    try {
      Object.defineProperty(window, '__jukanGallery', { value: state, configurable: false, enumerable: false, writable: false })
    } catch (_) {
      window.__jukanGallery = state
    }
    var MAX_DEPTH = 12
    var MAX_PAYLOAD = 24e6
    var MAX_ITEMS = 24
    var seen = new WeakSet()

    function badUrl(u) {
      return /tplv-dy-water|watermark/i.test(String(u || ''))
    }
    function rank(u) {
      if (/\.jpe?g(?:[?#]|$)/i.test(u)) return 3
      if (/\.png(?:[?#]|$)/i.test(u)) return 2
      if (/\.webp(?:[?#]|$)/i.test(u)) return 1
      return 0
    }
    function pickUrls(im) {
      var list = im && Array.isArray(im.url_list) ? im.url_list : []
      var clean = []
      for (var i = 0; i < list.length; i++) {
        var u = list[i]
        if (typeof u === 'string' && /^https?:\/\//i.test(u) && !badUrl(u)) clean.push(u)
      }
      clean.sort(function (a, b) {
        return rank(b) - rank(a)
      })
      return clean
    }
    function register(item) {
      try {
        var id = String(item.aweme_id || '')
        if (!id) return
        var imgs = []
        var arr = Array.isArray(item.images) ? item.images : []
        for (var i = 0; i < arr.length && imgs.length < 80; i++) {
          var urls = pickUrls(arr[i])
          if (urls.length) imgs.push(urls[0])
        }
        if (!imgs.length) return
        if (!state.byId[id]) {
          state.order.push(id)
          if (state.order.length > MAX_ITEMS) {
            var old = state.order.shift()
            delete state.byId[old]
          }
        }
        state.byId[id] = {
          id: id,
          title: String(item.desc || item.title || '').trim().slice(0, 300),
          author: String((item.author && item.author.nickname) || '').trim().slice(0, 100),
          images: imgs,
          ts: Date.now(),
        }
        state.lastId = id
      } catch (_) {}
    }
    function absorb(node, depth) {
      try {
        if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return
        if (Array.isArray(node)) {
          for (var i = 0; i < node.length; i++) absorb(node[i], depth + 1)
          return
        }
        if (seen.has(node)) return
        seen.add(node)
        var hasId = typeof node.aweme_id === 'string' || typeof node.aweme_id === 'number'
        if (hasId && Array.isArray(node.images) && node.images.length) register(node)
        for (var k in node) {
          var v = node[k]
          if (v && typeof v === 'object') absorb(v, depth + 1)
        }
      } catch (_) {}
    }

    // 1) 首屏 SSR：_ROUTER_DATA 赋值时立刻吸收（页面自己读仍然是同一个值）
    try {
      var cur
      Object.defineProperty(window, '_ROUTER_DATA', {
        configurable: true,
        get: function () {
          return cur
        },
        set: function (next) {
          cur = next
          try {
            absorb(next, 0)
          } catch (_) {}
        },
      })
    } catch (_) {}

    // 2) 页面自身 XHR 的 JSON 响应
    try {
      var XO = XMLHttpRequest.prototype.open
      var XS = XMLHttpRequest.prototype.send
      XMLHttpRequest.prototype.open = function () {
        try {
          this.__jkUrl = String(arguments[1] || '')
        } catch (_) {}
        return XO.apply(this, arguments)
      }
      XMLHttpRequest.prototype.send = function () {
        try {
          this.addEventListener('load', function () {
            try {
              var rt = this.responseType || ''
              if (rt === 'json') {
                if (this.response && typeof this.response === 'object') absorb(this.response, 0)
                return
              }
              if (rt && rt !== 'text') return
              var ct = this.getResponseHeader('content-type') || ''
              if (ct.indexOf('json') < 0) return
              var text = this.responseText
              if (!text || text.length > MAX_PAYLOAD) return
              absorb(JSON.parse(text), 0)
            } catch (_) {}
          })
        } catch (_) {}
        return XS.apply(this, arguments)
      }
    } catch (_) {}

    // 3) 页面自身 fetch 的 JSON 响应（clone 后读取，不影响页面）
    try {
      var OF = window.fetch
      if (typeof OF === 'function') {
        window.fetch = function () {
          var p = OF.apply(this, arguments)
          try {
            p.then(function (res) {
              try {
                var ct = (res.headers && res.headers.get('content-type')) || ''
                if (ct.indexOf('json') < 0) return
                res
                  .clone()
                  .text()
                  .then(function (text) {
                    if (!text || text.length > MAX_PAYLOAD) return
                    try {
                      absorb(JSON.parse(text), 0)
                    } catch (_) {}
                  })
                  .catch(function () {})
              } catch (_) {}
            }).catch(function () {})
          } catch (_) {}
          return p
        }
      }
    } catch (_) {}
  } catch (_) {}
}

function galleryExtract(fast) {
  try {
    var store = window.__jukanGallery
    var href = String(location.href || '')
    var id = ''
    var m = /\/(?:note|video)\/(\d{8,})/.exec(href)
    if (m) id = m[1]
    if (!id) {
      try {
        var mid = new URLSearchParams(location.search).get('modal_id')
        if (mid && /^\d{8,}$/.test(mid)) id = mid
      } catch (_) {}
    }
    function badUrl(u) {
      return /tplv-dy-water|watermark/i.test(String(u || ''))
    }
    function rank(u) {
      if (/\.jpe?g(?:[?#]|$)/i.test(u)) return 3
      if (/\.png(?:[?#]|$)/i.test(u)) return 2
      if (/\.webp(?:[?#]|$)/i.test(u)) return 1
      return 0
    }
    function imagesOf(item) {
      var out = []
      var arr = item && Array.isArray(item.images) ? item.images : []
      for (var i = 0; i < arr.length && out.length < 80; i++) {
        var im = arr[i]
        var list = im && Array.isArray(im.url_list) ? im.url_list : []
        var clean = []
        for (var j = 0; j < list.length; j++) {
          var u = list[j]
          if (typeof u === 'string' && /^https?:\/\//i.test(u) && !badUrl(u)) clean.push(u)
        }
        clean.sort(function (a, b) {
          return rank(b) - rank(a)
        })
        if (clean.length) out.push(clean[0])
      }
      return out
    }
    var item = null
    if (store && store.byId) {
      // 有明确作品 ID 时只认该 ID；无 ID（如推荐流弹层）才用最近截获的作品
      item = id ? store.byId[id] || null : store.byId[store.lastId] || null
    }
    // 兜底：直接扫描 _ROUTER_DATA（钩子安装前 SSR 已赋值等情况）；fast=true 时跳过（供悬浮框高频探测）
    if (!item && !fast) {
      var scan = function (node, depth) {
        if (!node || typeof node !== 'object' || depth > 12) return null
        if (Array.isArray(node)) {
          for (var i = 0; i < node.length; i++) {
            var r = scan(node[i], depth + 1)
            if (r) return r
          }
          return null
        }
        if (node.aweme_id && Array.isArray(node.images) && node.images.length) {
          if (!id || String(node.aweme_id) === id) return node
        }
        for (var k in node) {
          var v = node[k]
          if (v && typeof v === 'object') {
            var hit = scan(v, depth + 1)
            if (hit) return hit
          }
        }
        return null
      }
      var hit = scan(window._ROUTER_DATA, 0)
      if (hit) {
        var imgs = imagesOf(hit)
        if (imgs.length) {
          item = {
            id: String(hit.aweme_id),
            title: String(hit.desc || hit.title || '').trim(),
            author: String((hit.author && hit.author.nickname) || '').trim(),
            images: imgs,
          }
        }
      }
    }
    if (item && item.images && item.images.length) {
      return JSON.stringify({
        ok: true,
        id: String(item.id || id || ''),
        title: item.title || '',
        author: item.author || '',
        images: item.images.slice(0, 80),
      })
    }
    return JSON.stringify({
      ok: false,
      error: '未在当前页面截获图文数据：请打开具体的图文作品页（/note/…）或点开图文作品后再试，必要时刷新页面',
    })
  } catch (e) {
    return JSON.stringify({ ok: false, error: '解析图文数据失败: ' + String((e && e.message) || e) })
  }
}

export const HOOK = `(${galleryHook.toString()})()`
export const PROBE = galleryExtract.toString()
export const EXTRACT = `(${PROBE})()`
