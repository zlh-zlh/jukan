# 聚看 Jukan · 致谢与借鉴来源

> 本文档随安装包一起分发（位于 `/usr/share/doc/jukan/CREDITS.md` 与
> `/opt/jukan/app/docs/CREDITS.md`）。
>
> 聚看是一个**非官方**的桌面聚合外壳：把腾讯视频、爱奇艺、优酷、哔哩哔哩、抖音
> 五个视频平台的网页端放进同一个窗口，播放、广告、会员、清晰度全部走各家自己的
> 网页实现，不做任何破解、去广告、翻墙或代理。项目的很多工程思路来自对各平台
> Linux 客户端（含官方与第三方移植/开源项目）的学习。在此向以下项目与作者致谢。

## 一、运行时与基础组件

| 项目 | 许可证 | 说明 |
|---|---|---|
| **Electron**（含 Chromium、Node.js、V8） | MIT / BSD-style / MIT | 聚看的外壳运行时。安装包内 `/opt/jukan/electron/` 为随包分发的 Electron 运行时（约 274MB），当前打包使用本机已安装的副本；**不依赖**用户机器上安装任何视频客户端。 |
| **BiliBili For Linux**（`io.github.msojocs.bilibili` 1.21.1-1，作者 msojocs） | 以其仓库声明为准 | 该客户端安装目录中的 Electron 运行时曾被用作聚看早期打包的运行时来源（`/opt/apps/io.github.msojocs.bilibili/files/bin/electron`），后期改为随包自带的副本。特此致谢。 |
| **electron-builder** 26.x（含 NSIS） | MIT（NSIS 为 zlib） | 1.7 起 Windows 安装包 / 便携版 / zip 的构建工具（根目录 `electron-builder.yml`、`npm run dist:win`）。仅用于打包，不随应用代码分发其源码。 |

## 二、直接借鉴过实现思路的客户端项目

### 1. 抖音 for Linux（otohime 移植）`com.douyin.otohime` 8.7.1

- **来源**：抖音 Linux 客户端 8.7.1（otohime 移植），核心参考文件 `resources/app/dy-bridge-main.js`（约 73KB，注释详尽）。
- **借鉴内容**：
  - **存图前先探测（probeOnce）**：下载前先确认 URL 返回的是媒体还是错误页，区分 403 / 签名过期 / Referer 被拒 / 网络不通。
  - **Referer 策略梯度（buildRefererVariants）**：空 Referer 优先，再依次尝试主站 / 当前页 / 视频页，取第一个可用者。
  - **第二网络栈复刻**：用 Node `http/https` 再探测一次，区分「URL 真失效」还是「Chromium 网络栈被拦」。
  - **诊断日志（logLine）**：把探测失败原因落盘到用户目录，便于打包版排障。
- **落地位置**：`platforms/douyin/boost.js`、`main.js` 中的 `boostProbe` / `resolveDouyinImage` / `boostLog`。

### 2. 爱奇艺 for Linux（otohime 移植）`com.iqiyi.otohime` 14.10.0.10320

- **来源**：爱奇艺 Linux 客户端 14.10.0.10320（otohime 移植，Electron 41.1.0）。这是一份把「网页版套壳」工程化做的很完整的参考实现。
- **借鉴内容**：
  - **请求层修正**：修复 CDN 在 IPv6 下返回 `https://[::]:80` 导致握手失败的问题；把混合内容的 http 图片升级为 https。
  - **登录态保活**：把爱奇艺域的会话 cookie 提升为持久项，减少重复登录。
  - **视频画面快照**：右键「保存当前播放画面」，优先取 `<video>` 当前帧，跨域取不到时回退视图截图。
  - **窗口状态持久化 + 显示兜底**：记住窗口尺寸/位置/最大化；`ready-to-show` + `did-finish-load` + 超时三重兜底，避免 Linux 下窗口开了不显示。
  - **主进程模块化与 127.0.0.1 本地资源服务**的思路参考（仅学习架构，聚看仍保持网页直连，不引入本地反代服务）。
- **落地位置**：`src/iqiyi-patch.js`、`src/winstate.js`、`main.js` 中爱奇艺专属分支与窗口创建逻辑。

### 3. 腾讯视频 Linux 版 Re:Birth `tenvideo-universal` 11.164.9775.0

- **来源**：腾讯视频通用版 Re:Birth 11.164.9775.0（校医软件室基于官方 2020 年 v1.0.10 复刻，Electron 41.1.0，源码未混淆）。
- **借鉴内容**：
  - **静态资源长缓存 query**（`max_age=31536000`）思路。
  - **播放器预创建**（`prefetch` + `dom-ready` 后再显示）与 `setWindowOpenHandler` 站内/站外分流思路。
  - **Ctrl+H 紧急刷新**（作为候选优化登记，未启用）。
- **落地位置**：`platforms/tencent/config.json`、`platforms/tencent/README.md`、`platforms/douyin/boost.js` 的 `withLongCache`（默认关）。

### 4. 哔哩哔哩 PC / BiliBili For Linux（msojocs）`io.github.msojocs.bilibili` 1.21.1-1

- **来源**：msojocs 维护的开源客户端 BiliBili For Linux。
- **借鉴内容**：
  - **备份 URL 回退**思路（下载主地址失效时切备用地址）。
  - 主进程架构与混淆方式仅作分析参考；其「客户端身份伪装 / 本地 3031 服务」等重实现路线**没有**被聚看采用。
- **落地位置**：`platforms/bilibili/config.json`、`platforms/bilibili/README.md`、`platforms/douyin/boost.js` 的 `backupUrls`。

### 5. 优酷 Linux 客户端 `youku-electron` 2.0.3（YoukuFE）

- **来源**：`YoukuFE` 的 Youku-Electron 2.0.3。
- **借鉴内容**：仅作分析对照，**没有直接借鉴代码或配置**。优酷的频道表、配色等来自其官方网页与官方 Mac 客户端。
- **自研补充**：`platforms/youku/session-keep.js`（验证状态保活）基于对本机优酷网页风控行为的实测，与 `youku-electron` 无关。
- **落地位置**：`platforms/youku/`.

## 三、作为数据来源与设计参考的官方网页 / 客户端

聚看没有打包或复制以下项目的程序代码，仅把公开可见的频道入口、品牌色、界面样式作为设计参照：

| 来源 | 参考内容 |
|---|---|
| 腾讯视频官方 Windows / Mac 客户端与 v.qq.com | 频道表（17 项）、品牌色 `#ff5c38`、图标风格参考（1785 个 SVG 仅作分析） |
| 爱奇艺官方 Mac 端 `iQIYI Experience Pack`（`iqiyi_webapp.zip`） | 设计 token（如 `#00da5a`）与「一套网页 + 多个宿主壳」的架构验证 |
| 优酷官方 Mac 客户端的 `webPlayerVersion/2.2.0` 离线缓存 | 28 条官方频道表、品牌色 `#61f6ff` |
| 哔哩哔哩网页首页 SSR 与 `HeaderMoreMenu.2cec3817.css` | 40 条频道入口；顶栏 `⋯` 溢出面板样式对齐 |
| 抖音 `www.douyin.com` 真实页面 DOM | 10 条顶栏频道入口 |

## 四、声明

- 聚看与腾讯视频、爱奇艺、优酷、哔哩哔哩、抖音的运营方**没有任何关联**，也未获得其背书。
- 各平台的名称、图标、商标、频道数据与网页内容，版权归各自权利人所有。
- 本项目只做窗口聚合与网页加载，**不内置**任何破解、去广告、绕过会员/DRM 的功能，也不重分发各平台的内容或客户端代码。
- 对第三方项目，本文档仅致谢其**公开可见的实现思路与设计**；除随包的 Electron 运行时（MIT 等开源许可）外，聚看没有复制其源代码。若任何权利人或作者认为有不妥之处，请联系维护者删除相关借鉴内容。
- 本文档随版本更新维护。对应版本：聚看 1.7.4（2026-12-22）。
