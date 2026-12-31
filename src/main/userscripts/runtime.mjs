/**
 * 注入到隔离世界的用户脚本运行时与包装器。
 * hostRuntime 会被 Function.prototype.toString 原样嵌入脚本包装代码，
 * 因此只能使用自包含的浏览器全局（不能引用模块作用域变量）。
 */
import { VERSION } from '../kernel/paths.mjs'

function hostRuntime(cfg) {
  var pending = {}
  var seq = 0
  var store = cfg.values || {}
  function send(op, data) {
    try {
      var msg = data || {}
      msg.token = cfg.token
      msg.scriptId = cfg.id
      msg.op = op
      window.dispatchEvent(new CustomEvent('__jukan_gm', { detail: JSON.stringify(msg) }))
    } catch (_) {}
  }
  function addStyle(css) {
    var el = document.createElement('style')
    el.textContent = String(css)
    var root = document.head || document.documentElement || document
    root.appendChild(el)
    return el
  }
  function log() {
    var args = Array.prototype.slice.call(arguments)
    try {
      console.log.apply(console, ['[userscript:' + cfg.name + ']'].concat(args))
    } catch (_) {}
    try {
      var msg = args
        .map(function (a) {
          try {
            return typeof a === 'string' ? a : JSON.stringify(a)
          } catch (_) {
            return String(a)
          }
        })
        .join(' ')
      send('log', { level: 'info', msg: msg.slice(0, 800) })
    } catch (_) {}
  }
  function xhr(details) {
    var d = details || {}
    var reqId = cfg.id.slice(0, 4) + '_' + ++seq + '_' + Math.random().toString(36).slice(2, 8)
    pending[reqId] = d
    send('xhr', {
      reqId: reqId,
      req: {
        method: String(d.method || 'GET').toUpperCase(),
        url: String(d.url || ''),
        headers: d.headers || {},
        data: d.data === undefined || d.data === null ? null : String(d.data),
        timeout: Number(d.timeout) || 0,
      },
    })
    return {
      abort: function () {
        delete pending[reqId]
        send('xhr-abort', { reqId: reqId })
      },
    }
  }
  window.addEventListener('__jukan_gm_res', function (ev) {
    var msg
    try {
      msg = JSON.parse(ev.detail)
    } catch (_) {
      return
    }
    var d = msg && pending[msg.reqId]
    if (!d) return
    delete pending[msg.reqId]
    if (msg.ok) {
      var res = {
        status: msg.status,
        statusText: msg.statusText || '',
        responseText: msg.responseText || '',
        response: msg.responseText || '',
        responseHeaders: msg.responseHeaders || '',
        finalUrl: msg.finalUrl || '',
        readyState: 4,
      }
      try {
        if (typeof d.onload === 'function') d.onload(res)
        if (typeof d.onloadend === 'function') d.onloadend(res)
      } catch (_) {}
    } else {
      var err = { error: msg.error || '网络请求失败', status: msg.status || 0, readyState: 4 }
      try {
        if (typeof d.onerror === 'function') d.onerror(err)
        if (typeof d.onloadend === 'function') d.onloadend(err)
      } catch (_) {}
    }
  })
  return {
    GM_getValue: function (key, def) {
      key = String(key)
      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : def
    },
    GM_setValue: function (key, val) {
      key = String(key)
      store[key] = val
      send('set', { key: key, value: val === undefined ? null : val })
    },
    GM_deleteValue: function (key) {
      key = String(key)
      delete store[key]
      send('delete', { key: key })
    },
    GM_listValues: function () {
      return Object.keys(store)
    },
    GM_addStyle: addStyle,
    GM_log: log,
    GM_xmlhttpRequest: xhr,
    GM_info: {
      script: {
        name: cfg.name,
        namespace: cfg.namespace || '',
        version: cfg.version || '0',
        description: cfg.description || '',
        matches: cfg.matches || [],
        grant: cfg.grant || [],
      },
      scriptHandler: '聚看用户脚本',
      version: cfg.handlerVersion || '',
    },
    unsafeWindow: window,
  }
}

/** 生成单个脚本的隔离世界包装代码：注入 GM_* API 后执行用户源码，异常写回运行日志。 */
export function buildWrapper(script, token, values) {
  const cfg = {
    id: script.id,
    token,
    name: script.name,
    namespace: script.namespace || '',
    version: script.version || '0',
    description: script.description || '',
    matches: [].concat(script.match || [], script.include || []),
    grant: script.grant || [],
    handlerVersion: VERSION,
    values: values || {},
  }
  return `(function(){
  var __api = (${hostRuntime.toString()})(${JSON.stringify(cfg)})
  var GM_getValue = __api.GM_getValue, GM_setValue = __api.GM_setValue, GM_deleteValue = __api.GM_deleteValue, GM_listValues = __api.GM_listValues
  var GM_addStyle = __api.GM_addStyle, GM_log = __api.GM_log, GM_xmlhttpRequest = __api.GM_xmlhttpRequest, GM_info = __api.GM_info
  var GM = { getValue: GM_getValue, setValue: GM_setValue, deleteValue: GM_deleteValue, listValues: GM_listValues, addStyle: GM_addStyle, log: GM_log, xmlHttpRequest: GM_xmlhttpRequest, info: GM_info }
  var unsafeWindow = window
  try {
${script.code}
  } catch (__err) {
    try { GM_log('脚本异常: ' + ((__err && __err.message) || __err)) } catch (__e2) {}
  }
})()`
}
