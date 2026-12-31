# 腾讯视频（tencent）平台包

- `index.mjs`：频道 / 搜索 / 视频窗规则 / 登录 cookie 名表 / capabilities。
- `inject/ad-pause.js`：暂停广告层隐藏（`capabilities.adPauseBlock`）。
  - 证据：2026-12-23 实测，点暂停时播放器插入 `[data-role^="creative-player-pause-"]` 广告层（SVIP 同样出现）。
  - 处理：隔离世界脚本只隐藏该组 `data-role` 并对其中 `video/audio` 暂停静音；不碰控制条。
  - 失效检测：暂停仍出现广告层时，核对 `creative-player-pause-` 前缀是否改版；失效只静默降级（不影响播放）。
- 客户端跳转守卫（`capabilities.clientJump`）：由核心能力层注入通用脚本，隐藏「打开/下载客户端」入口并拦截私有协议链接点击；主进程 `will-navigate` 拦截非 http(s) 协议。
