# 哔哩哔哩 · 后台优化台账

**借鉴来源**：BiliBili for Linux 1.21.1（msojocs 开源项目，Electron，主进程 905KB 商业级混淆）。

## 分析结论

这是**连官方客户端身份一起复刻**的重实现路线，和聚看「网页版直连」不是一条路。大部分技巧路线不符，明确不借鉴：

- ❌ **客户端身份伪装**（`buvid3/4`、`appUserAgent`、`API_REFERER`）——涉及服务端风控灰色地带，不碰。
- ❌ **本地 3031 中间服务 + 全链路观测**——架构重，与聚看轻盈直连相反。
- ❌ **多窗口 BrowserView 体系**（main/player/liveRoom/universal/pet）——聚看已用 WebContentsView 实现同类能力。

## 唯一轻量可借鉴项（默认关闭）

- `backupUrlFallback`：下载主 URL 失效时切备用地址（`getBackupDownloadUrl`）。
- `pauseAllOnHide`：窗口隐藏时暂停全部下载与播放（`pauseAllDownloadTasks`）。

这两项目前只是登记，未写专用 patch 模块；需要时在 `config.json` 打开并实现钩子。

## 边界

B站的频道表（40 条 SSR）、`⋯` 溢出面板样式（照官方 `HeaderMoreMenu.2cec3817.css` 对齐）是之前从开源客户端借鉴来的既有实现，**本轮一律不碰**。
