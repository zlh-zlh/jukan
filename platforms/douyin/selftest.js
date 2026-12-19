/** boost.js 逻辑自测：纯 Node 运行，无需 Electron。 node platforms/douyin/selftest.js */
'use strict'
const b = require('./boost.js')
let pass = 0, fail = 0
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  OK  ' + name) }
  else { fail++; console.log('  XX  ' + name + (extra ? '  → ' + JSON.stringify(extra) : '')) }
}

console.log('=== 1. Referer 梯度 ===')
const vs = b.refererVariants({ pageUrl: 'https://www.douyin.com/?recommend=1', videoId: 'abc' })
ok(vs[0].referer === null, '空 Referer 排第一')
ok(vs.some((v) => v.referer === 'https://www.douyin.com/'), '含主站 Referer')
ok(vs.some((v) => v.referer && v.referer.endsWith('/video/abc')), '含视频页 Referer')
ok(new Set(vs.map((v) => v.label)).size === vs.length, '无重复标签')

console.log('=== 2. 探测判定 classifyProbe ===')
ok(b.classifyProbe({ status: 200, contentType: 'image/jpeg', bytes: 5000 }).usable, '正常图片通过')
ok(b.classifyProbe({ status: 200, contentType: 'video/mp4', bytes: 99999 }).usable, '正常视频通过')
ok(b.classifyProbe({ status: 403 }).reason === 'http-403', '403 被识别')
ok(b.classifyProbe({ status: 404 }).reason === 'http-4xx', '404 被识别')
ok(b.classifyProbe({ status: 500 }).reason === 'http-5xx', '5xx 被识别')
ok(b.classifyProbe({ status: 200, contentType: 'text/html', bytes: 800 }).reason === 'text-body', '错误 HTML 正文被识别')
ok(b.classifyProbe({ status: 200, contentType: 'application/json', bytes: 100, sample: '{"error":"signature expired"}' }).reason === 'bad-text', '签名过期正文被识别')
ok(b.classifyProbe({ status: 200, contentType: 'image/png', bytes: 0 }).reason === 'empty-body', '空正文被识别')
ok(b.classifyProbe({ error: 'ETIMEDOUT' }).reason === 'net-error', '网络错误被识别')

console.log('=== 3. 备份 URL backupUrls ===')
const u = 'https://p3-douyinpic.com/obj/tos-cn-i-0000/abc~tplv-xx.image?x-expires=1&x-signature=deadbeef'
const bus = b.backupUrls(u)
ok(bus.some((x) => !x.includes('x-signature')), '生成去签名候选')
ok(bus.some((x) => x.includes('p6-douyinpic.com') || x.includes('p9-douyinpic.com')), '生成换图床候选')
ok(!bus.includes(u), '候选不含原始 URL')
ok(b.backupUrls('https://www.douyin.com/video/123').length === 0, '非图床 URL 无候选')

console.log('=== 4. 长缓存 withLongCache ===')
ok(b.withLongCache('https://x.com/a.jpg').includes('max_age=31536000'), '追加 max_age')
ok((b.withLongCache('https://x.com/a.jpg?max_age=1').match(/max_age=/g) || []).length === 1, '不重复累积 max_age')

console.log('=== 5. pickReferer（模拟探测：只有 video-page 能过）===')
;(async () => {
  const probe = async ({ referer }) => {
    if (referer && referer.includes('/video/')) return { status: 200, contentType: 'image/jpeg', bytes: 1234 }
    return { status: 403 }
  }
  const r = await b.pickReferer('https://p3-douyinpic.com/x.jpg', { videoId: 'v1' }, probe)
  ok(r.reason === 'ok' && r.referer.includes('/video/'), '选出视频页 Referer', r)
  ok(r.tried.length >= 2, '记录了尝试过程')

  console.log('=== 6. resolve（原 URL 全挂、备份 URL 可救）===')
  const probe2 = async ({ url }) => {
    if (url.includes('p6-douyinpic.com')) return { status: 200, contentType: 'image/jpeg', bytes: 2000 }
    return { status: 403 }
  }
  const url2 = 'https://p3-douyinpic.com/obj/a.image?x-signature=x'
  const r2 = await b.resolve(url2, {}, probe2, { timeout: 100 })
  ok(r2.usable && r2.url.includes('p6-douyinpic.com'), '备份图床救回', r2.url)

  console.log('=== 7. resolve 全失败时放行原 URL ===')
  const probe3 = async () => ({ status: 403 })
  const r3 = await b.resolve('https://p3-douyinpic.com/a.jpg', {}, probe3, { timeout: 100 })
  ok(!r3.usable && r3.url === 'https://p3-douyinpic.com/a.jpg', '失败时返回原 URL（调用方据此放行）')
  ok(r3.reason === 'http-403', '给出可读失败原因')

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})()
