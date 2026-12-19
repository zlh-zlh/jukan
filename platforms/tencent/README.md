# 腾讯视频 · 后台优化台账

**借鉴来源**：腾讯视频 Linux 版 Re:Birth 11.164.9775.0（校医软件室基于官方 2020 v1.0.10 复刻，Electron 41.1.0，源码裸露 856 行）。

## 可借鉴技巧（analyze 结论）

1. **静态资源长缓存**：`addLongCache()` 给 `vm.gtimg.cn` / `cache.tv.qq.com` / `v.qq.com` 资源强加 `max_age=31536000`，减少重复拉取。
2. **紧急刷新逃生通道**：`Ctrl+H` 强制 reload——网页套壳卡死时的救命键。
3. **锁窗口标题**：`page-title-updated` 时禁止站点改标题。
4. **独立播放器窗 + 预创建**：单实例 `Player`，`prefetch()` 先加载 `?player=frame`、`dom-ready` 后再 show，防白闪。
5. **contextBridge 规范化**：preload 只暴露 4 个窗口控制 API。
6. **base64 内嵌字体**：Segoe MDL2 以 data URL 注入，解决 Linux 图标方框。

## 当前状态

以上均为**台账/候选，默认全部关闭**——腾讯平台现有逻辑（频道表、brand 色 `#ff5c38`）不碰。需要某项时，把 `config.json` 对应 `enabled` 打开，并在主进程加对应钩子（本项目当前未为腾讯写专用 patch 模块）。

`standalonePlayerWindow` 用户已明确不做（侵入性大、会改变现有站内/站外打开交互）。
