# 爱奇艺（iqiyi）平台包

- `index.mjs`：频道 / 搜索 / 视频窗规则 / 登录 cookie 名表 / capabilities。
- `inject/ad-pause.js`：暂停广告层隐藏（`capabilities.adPauseBlock`）。
  - 证据：2026-12-23 实测，暂停后出现 `.maxPauseAd-container` 等广告层与右侧会员购买面板。
  - 处理：隔离世界脚本隐藏广告层（含其中 `video/audio` 暂停静音）；右侧面板仅在暂停广告存在时隐藏，广告移除后恢复；点画面空白可恢复播放。
  - 失效检测：暂停仍弹广告时核对选择器是否改名；失效静默降级。
- `patch/session.mjs`：会话补丁（`capabilities.sessionKeep`，迁自 1.8 借鉴的官方客户端做法）。
  - 请求修正：CDN 在 IPv6 下返回 `https://[addr]:80` 必握手失败 → 纠正为 `http:80`；`iqiyipic.com` 图片被混合内容拦截时 http 升级 https。
  - 登录保活：把 `QIR/QC/auth/...` 等登录语义的会话 cookie 转成 180 天持久 cookie，减少重登。「清 cookie 后请重启聚看让补丁重新绑定。」
  - 失效检测：若页面无法播放且 CDN 请求异常，先看是否该补丁引起；删除本文件对应能力开关即可停用。
- 客户端跳转守卫（`capabilities.clientJump`）：同腾讯说明。
