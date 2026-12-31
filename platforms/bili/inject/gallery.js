/**
 * 哔哩哔哩页面图片采集脚本（平台包自带，由主进程注入页面主世界）。
 * 来源：
 *   1) 页面自身 XHR / fetch 返回的 JSON：评论区图片（content.pictures[].img_src）、
 *      动态/专栏/opus 正文图（pics[].url、draw.items[].src、image_urls 等）——任何字段里的
 *      hdslb/biliimg 内容图链接都会被收下；
 *   2) 首屏 SSR：window.__INITIAL_STATE__ 赋值时吸收；
 *   3) 专栏 / 动态正文 DOM 兜底（<img>）。
 * 只认 /bfs/article|new_dyn|opus|comment|dyn|h5/ 路径（排除头像、封面、装扮、表情），
 * URL 去掉 @ 缩放后缀取原图；不依赖任何第三方脚本/扩展。
 */
function galleryHook() {
  try {
    if (window.__jukanGallery) return
    var state = { href: String(location.href || ''), images: [], seen: {} }
    try {
      Object.defineProperty(window, '__jukanGallery', { value: state, configurable: false, enumerable: false, writable: false })
    } catch (_) {
      window.__jukanGallery = state
    }
    var MAX_DEPTH = 12
    var MAX_PAYLOAD = 16e6
    var MAX_IMAGES = 120
    var seenNodes = new WeakSet()

    function clean(u) {
      if (typeof u !== 'string') return ''
      var s = u.trim()
      if (!s) return ''
      if (s.indexOf('//') === 0) s = 'https:' + s
      if (!/^https?:\/\//i.test(s)) return ''
      var qi = s.indexOf('?')
      if (qi >= 0) s = s.slice(0, qi)
      var at = s.indexOf('@')
      if (at >= 0) s = s.slice(0, at)
      if (!/^https?:\/\/(?:[a-z0-9-]+\.)*(?:hdslb\.com|biliimg\.com)\/bfs\/(?:article|new_dyn|opus|comment|dyn|h5)\//i.test(s)) return ''
      if (!/\.(?:jpe?g|png|webp|gif|avif)$/i.test(s)) return ''
      return s
    }
    function sync() {
      var h = String(location.href || '')
      if (state.href !== h) {
        state.href = h
        state.images = []
        state.seen = {}
      }
    }
    function add(u) {
      try {
        sync()
        var s = clean(u)
        if (!s || state.seen[s]) return
        if (state.images.length >= MAX_IMAGES) return
        state.seen[s] = 1
        state.images.push(s)
      } catch (_) {}
    }
    function absorb(node, depth) {
      try {
        if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return
        if (seenNodes.has(node)) return
        seenNodes.add(node)
        if (Array.isArray(node)) {
          for (var i = 0; i < node.length; i++) absorb(node[i], depth + 1)
          return
        }
        for (var k in node) {
          var v = node[k]
          if (typeof v === 'string') add(v)
          else if (v && typeof v === 'object') absorb(v, depth + 1)
        }
      } catch (_) {}
    }
    function scanDom() {
      try {
        var sels = '#read-article-holder img, .read-article-holder img, .opus-module-content img, .article-content img, .bili-dyn-content img, .bili-dyn-item img, .bili-opus img'
        var list = document.querySelectorAll(sels)
        for (var i = 0; i < list.length && i < 200; i++) {
          var img = list[i]
          add(img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src') || '')
        }
      } catch (_) {}
    }
    state.absorb = absorb
    state.scanDom = scanDom
    state.sync = sync

    // 1) 首屏 SSR state：赋值后异步吸收，避免拖慢页面脚本执行
    try {
      var cur
      Object.defineProperty(window, '__INITIAL_STATE__', {
        configurable: true,
        get: function () {
          return cur
        },
        set: function (next) {
          cur = next
          if (next && typeof next === 'object') {
            setTimeout(function () {
              try {
                absorb(next, 0)
              } catch (_) {}
            }, 30)
          }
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

function galleryExtract() {
  try {
    var st = window.__jukanGallery
    if (!st || !st.sync) return JSON.stringify({ ok: false, error: '当前页面还没有可下载的图片：评论区图片、专栏或动态正文图片出现后再试' })
    st.sync()
    try {
      if (window.__INITIAL_STATE__) st.absorb(window.__INITIAL_STATE__, 0)
    } catch (_) {}
    try {
      st.scanDom()
    } catch (_) {}
    var images = Array.isArray(st.images) ? st.images : []
    if (!images.length) {
      return JSON.stringify({ ok: false, error: '当前页面还没有可下载的图片：评论区图片、专栏或动态正文图片出现后再试' })
    }
    var title = String(document.title || '')
      .replace(/\s*[_|]\s*哔哩哔哩.*$/i, '')
      .trim()
      .slice(0, 200)
    return JSON.stringify({ ok: true, id: '', title: title, author: '', images: images.slice(0, 80) })
  } catch (e) {
    return JSON.stringify({ ok: false, error: '解析页面图片失败: ' + String((e && e.message) || e) })
  }
}

export const HOOK = `(${galleryHook.toString()})()`
export const PROBE = galleryExtract.toString()
export const EXTRACT = `(${PROBE})()`
