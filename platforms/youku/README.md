# 优酷（youku）平台包

- `index.mjs`：频道 / 搜索 / 视频窗规则 / 登录 cookie 名表 / capabilities。
- `inject/ad-pause.js`：暂停广告层隐藏（`capabilities.adPauseBlock`）。
  - 证据：2026-12-23 实测，暂停时 `#ykPlayer` 内插入 `#youku-pause-container`（400x300 广告图）。
  - 处理：隔离世界脚本隐藏 `#youku-pause-container` / `[id^="youku-pause-"]`，不影响暂停与继续播放。
  - 失效检测：暂停仍弹广告时核对容器 id；失效静默降级。
- `patch/session.mjs`：会话补丁（`capabilities.sessionKeep`）：验证状态保活（`x5sec`）。
  - 证据：2026-12-19 实测，优酷人机验证（阿里系风控 `x5sec`）为 host-only 且浏览器侧仅约 30 分钟有效，丢失即跳「请验证后继续」。
  - 处理：快照优酷域 cookie 到分区存储目录跨启动恢复；`x5sec` 出现即复制到 `.youku.com` 并延长 180 天，让 www / v / tv 共用；cookie 变化 + 15 秒心跳落盘。**不伪造、不绕过验证本身**，能否复用由优酷服务端决定。
  - 失效检测：服务端策略变化时最坏退化为「验证后仍可能再验一次」，不影响正常播放。
- 客户端跳转守卫（`capabilities.clientJump`）：同腾讯说明。
