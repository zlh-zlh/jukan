# 抖音 · 后台优化

**借鉴来源**：抖音 for Linux 8.7.1（otohime 移植），核心是 `dy-bridge-main.js`（73KB，注释详尽）。

## 抖音客户端做对了什么

它的下载桥接层把「无水印存图/存视频」做到了工程化极致，几个关键技巧：

1. **下载前先探测（probeOnce）**：真正下载前用 `net` 发一个探测请求，检查返回的是媒体正文还是错误文本，从而在落盘前就区分 403 / 签名过期 / Referer 拒绝 / 连接重置。
2. **Referer 策略梯度**：视频 CDN 防盗链多只认 Referer，而"允许空 Referer、拒绝非白名单"很常见。所以按梯度试：空 → 主站 → 当前页 → 视频页，**去掉 Referer 排在最前**。
3. **换第二个网络栈复刻**：用 Node `https` 再问一次，区分「URL 真失效」和「Chromium 网络栈被拦」。
4. **诊断日志**：`~/.config/douyin/dy-download.log`，每个事件带耗时——打包版没有 DevTools，这是唯一定位手段。
5. **竞态状态机**：迟到启动救援、取消竞态、相对路径修正、目录权限探测。

## 聚看这里借鉴了什么

`boost.js` 实现了上述 1/2/3/4 的思路，外加 B站式备份 URL 回退、腾讯式长缓存 query：

- `refererVariants()` —— Referer 梯度。
- `classifyProbe()` —— 探测判定（403 / 文本正文 / 空正文 / 网络错误 / 正常媒体）。
- `pickReferer()` —— 依次探测，取第一个可用的 Referer。
- `backupUrls()` —— 去签名 query + p3/p6/p9 图床互换。
- `withLongCache()` —— 加 `max_age` 参数（默认关）。
- `resolve()` —— 主入口：原 URL + 备份 × Referer 梯度，返回第一个可用组合。
- `logLine()` —— 结构化诊断日志（默认关）。

## 怎么开关

编辑本文件夹 `config.json` 的 `features.<项>.enabled`：

| 开关 | 默认 | 作用 |
|---|---|---|
| `preflightProbe` | 开 | 存图前探测，失败给可读原因 |
| `refererGradient` | 开 | Referer 梯度取图 |
| `backupUrlFallback` | 开 | 换图床镜像兜底 |
| `diagnosticLog` | 关 | 写入统一日志 `~/.jukan/logs/`（平台增强分类） |
| `longCacheQuery` | 关 | 加 `max_age` 缓存参数 |

改完**重新切一次抖音**即生效（加载器按 mtime 自动重载）。

## 安全边界

- 探测/回退任何一步失败 → 放行原 URL、走原来的下载流程，存图不会比 1.4.0 更差。
- 只作用于抖音存图 / 图集；其他平台、频道表、`⋯` 面板样式一律不碰。

> 注：本模块是**纯逻辑 + 可注入探测函数**，Node 环境可直接自测（`node platforms/douyin/selftest.js`），不强依赖 Electron。
