# 聚看 Jukan

> 把 **腾讯视频 / 爱奇艺 / 优酷 / 哔哩哔哩 / 抖音** 五个视频平台的网页端装进同一个 Linux 桌面窗口的 Electron 外壳。
> 当前版本：**1.6.7**

聚看不自己实现播放器：播放、广告、会员、清晰度全部走各家自己的网页实现，不破解、不去广告、不绕过 VIP / DRM、不做代理。
它做的是一层好用、统一、干净的原生桌面外壳：一个窗口、一个顶栏、一个设置面板，把五家分散的网页体验收拢到一起。

详细说明见 [docs/README.md](docs/README.md)，借鉴来源与致谢见 [docs/CREDITS.md](docs/CREDITS.md)。

---

## 功能一览

### 五合一窗口
- 顶栏一键切换 腾讯视频 / 爱奇艺 / 优酷 / 哔哩哔哩 / 抖音，`Alt + 1…5` 热键也可以
- 每个平台独立持久分区（`persist:<平台id>`），登录态互不污染、互不挤掉
- 切换平台时自动暂停并静音上一家的音视频
- 无边框窗口，自定义顶栏（56px），支持窗口状态记忆与最小化/最大化

### 播放与窗口
- **独立视频窗口**：长视频平台（腾讯 / 爱奇艺 / 优酷 / B站）点视频在独立小窗打开，主界面列表不跳走；**抖音是短视频平台，始终在当前界面内播放**，不弹窗；可在设置里整体关闭
- **硬件解码**：自动 / 强制开启 / 关闭（软解）三档，面板实时显示 `video_decode` 状态与 VA-API 探测结果（libva 库、VA 驱动、`/dev/dri/renderD*`）
- **播放时阻止息屏**：有视频在播时持有 `powerSaveBlocker`，全部暂停或关窗自动释放
- 画中画、全屏、小窗等由各平台网页播放器自己处理

### 平台增强（可开关）
- **素材预缓存**：把上次界面加载过的封面 / 缩略图存到本地，下次启动先用缓存顶上；目录可改、可一键清理、清空后不会立刻回填
- **优酷验证状态保活**：`x5sec` 凭证跨子域复制 + 快照落盘，减少进视频页被反复弹滑块的概率（实测服务端仍只认约 30 分钟）
- **爱奇艺适配**：修复 CDN IPv6 握手问题、混合内容图片升级 https、登录 cookie 持久化、视频画面快照保存
- **抖音存图 / 下载增强**：探测 URL 有效性、Referer 策略梯度、备用地址回退、诊断日志（默认关，统一进日志）
- **图片保存**：`Ctrl + Shift + S` 保存鼠标所指图片到 `~/图片/聚看/<平台>/`
- **下载管理**：各平台网页触发的下载在应用内统一处理

### 设置中心（1.6.7 重做）
左侧七个分类页签，参考爱奇艺 / 腾讯 / 优酷 / B站 桌面客户端的设置结构，底部固定显示保存位置与提示：

| 页签 | 内容 |
|---|---|
| **通用** | 启动时打开（上次停留 / 指定平台）、开机自动启动（写 `~/.config/autostart/jukan.desktop`）、关闭时收进托盘、最小化时收进托盘 |
| **播放** | 硬件解码三档 + 状态、播放时阻止息屏、独立视频窗口开关、播放器内画质/倍速/弹幕/字幕说明 |
| **缓存** | 启用素材预缓存、缓存目录修改（自动迁移）、打开目录、占用统计、清理网页缓存 / 素材预缓存 / 全部缓存 |
| **账号** | 五个平台登录状态集中查看，未登录可一键「去登录」跳到平台登录页，已登录可「退出登录」（只清该平台，不影响其他平台） |
| **快捷键** | 聚看热键列表 + 各家播放器常见热键说明 |
| **日志** | 开关、级别、分类（8 类）、文件大小上限、保留文件数 / 天数、实时日志、导出、诊断、清空 |
| **关于** | 版本信息、打开数据目录、恢复默认设置（保留登录、缓存、自定义缓存目录） |

### 日志与诊断
- 接管 `console` 输出，按级别 / 分类写入 `~/.jukan/logs/`（隐藏目录，权限 600）
- 按天分文件，超限自动滚动，旧日志按数量 / 天数清理
- 所有平台（含平台增强）日志统一汇总，不另建零散文件
- 支持导出为单个 txt、一键复制诊断信息（版本、配置、缓存状态、GPU 状态等）
- URL 只记 origin + pathname，不记录 cookie、密码、查询参数

### 打包与分发
- 单个 deb：`jukan_<版本>_amd64.deb`，内含 Electron 运行时，不依赖用户机器上安装任何视频客户端
- deb 的 `Recommends` 列出 `libva2`、`libva-drm2` 及各家 VA 驱动，干净机器 `apt install` 自动补齐硬解依赖
- 安装/升级只写 `/opt/jukan`、`/usr/bin/jukan`、`/usr/share/...`，**不动** `~/.config/jukan` 与 `~/.jukan`，升级不丢登录态与设置

---

## 安装

从 deb 安装（Debian / Ubuntu / UOS / Deepin 等）：

```bash
sudo apt install ./jukan_1.6.7_amd64.deb
# 或
sudo dpkg -i jukan_1.6.7_amd64.deb && sudo apt -f install
```

- 启动：应用菜单里的「聚看」，或终端执行 `jukan`
- 卸载：`sudo apt remove jukan`（用户数据目录不会自动删除）

> 安装包需自行构建，见下方「自行构建」。仓库中不含二进制 deb。

## 从源码运行

```bash
# 已安装 deb 时可复用随包运行时：
/opt/jukan/electron/electron . --disable-gpu-sandbox --no-sandbox
# 或者用自己安装的 Electron：
npx electron .
```

调试环境变量（`HUB_START=平台id`、`HUB_OPEN_SETTINGS=1`、`HUB_SHOT`、`HUB_DUMP` 等）见 [docs/README.md](docs/README.md) 第七节。

## 自行构建

发布版源码 ZIP（`jukan-1.6.7-完整打包版.zip`）里已经随附一份 Electron 运行时（`electron/`，约 274MB），
解压后在任意 Debian/Ubuntu/Mint 机器上都能直接打包，不需要安装聚看、不需要联网装依赖：

```bash
unzip jukan-1.6.7-完整打包版.zip
cd jukan-1.6.7
bash build/build-deb.sh 1.6.7
# 产物：build/jukan_1.6.7_amd64.deb
```

`build-deb.sh` 找 Electron 运行时的顺序：
1. 环境变量 `SRC_ELECTRON=/path/to/electron`（显式指定，优先）
2. 源码包自带的 `./electron/`
3. 本机已安装的 `/opt/jukan/electron`
4. 旧环境里的 B站客户端运行时（仅供老机器兼容）

构建只需要 `bash`、`dpkg-deb`、`cp`、`du`（`dpkg-deb` 属于 Debian 系自带的 `dpkg` 包）。

> `node_modules/`（electron-builder 等，约 97MB）只有 `build/build-win.sh` 打 Windows 包时才需要，
> 打 deb 不需要，所以没有放进源码 ZIP。

---

## 测试环境与兼容性

### 实际运行 / 验证过的系统

| 项目 | 实际环境 |
|---|---|
| 操作系统 | **Linux Mint 27（Adrien）** x86_64，Cinnamon 桌面，X11 会话 |
| 内核 | Linux 7.0.0-48-generic |
| 硬件 | AMD Ryzen 7 8745HS（Radeon 780M 核显）+ AMD Radeon RX 7600 独显 |
| 运行时 | Electron 45.5.0 / Chromium 156（随包分发） |
| 验证内容 | deb 安装与 1.6.7 运行、五平台页面加载与切换、独立视频窗口、抖音页内播放、优酷验证保活、爱奇艺适配、素材预缓存、硬解三档（`video_decode: enabled / disabled_software`）、账号管理、日志与设置全部页面、Ctrl+Shift+S 存图、Alt+1…5 切换 |

> 开发与自动化测试（隔离 HOME 下的真实 Electron 实例）均在上述同一台机器完成，**没有**在 Windows / macOS 上实测过。

### 理论上可以使用的系统

- **deb 系 Linux x86_64（有实机验证的一类）**：Linux Mint 22/27、Ubuntu 24.04 / 26.04 及更新版本、Debian 13 及更新版本、Linux Mint Debian Edition 等。
  - 依赖写法已兼容 t64 过渡（`libgtk-3-0t64 | libgtk-3-0`、`libasound2t64 | libasound2` 等），新旧包名都能装。
  - 随包 Electron 运行时需要的 glibc 符号最高为 **2.25**；保守估计 **glibc ≥ 2.28**（Debian 10+、Ubuntu 20.04+）即可运行。更老的系统（Ubuntu 18.04、UOS 20、Deepin 20 等 glibc 2.27/2.28 边缘版本）**未实测**，可能需要自行补齐依赖或升级系统。
- **其它发行版（Fedora / Arch / openSUSE 等）**：没有提供 rpm / 其它包格式，**未测试**。理论上可手动解压 deb 并把 `/opt/jukan/electron/electron` 当普通 Electron 运行时用，但需要自行准备 GTK3、NSS、ALSA、GBM 等运行库，不保证可用。
- **Wayland 会话**：预计通过 XWayland 可运行，**未实测**（实机为 X11）。
- **硬件解码**：AMD / Intel 走 Mesa VA-API，NVIDIA 需 `libva-nvidia-driver`（deb 的 `Recommends` 已列出）；其它机器若显示软解，可在「设置 → 播放」看 VA 探测提示，缺驱动时补装即可。
- **Windows / macOS**：代码里有少量平台分支（登录项、路径），但**没有构建脚本，也没有测试**，不承诺可用。

### 安装包校验

- 文件名：`jukan_1.6.7_amd64.deb`（约 94MB，下载见 GitHub Releases）
- SHA-256 见对应 Release 说明。

---

## 目录结构

```
video-hub/
├── main.js                  # 主进程：窗口、WebContentsView、下载/存图、托盘、IPC、账号/缓存/设置
├── preload.js               # 主窗口 UI 受控桥接
├── src/
│   ├── channels.js          # 五平台元数据与链接表
│   ├── app-settings.js      # 应用设置（~/.jukan/settings.json）
│   ├── hwdecode.js          # 硬解启动开关 + VA-API 探测
│   ├── logger.js            # 日志收集模块（~/.jukan/logs/）
│   ├── asset-cache.js       # 素材预缓存：轮转 / 采集 / 本地协议 / 注入
│   ├── asset-collect-preload.js  # 视图只读 preload：上报显示过的图片
│   ├── iqiyi-patch.js       # 爱奇艺请求修正 / cookie 保活 / 快照脚本
│   └── winstate.js          # 窗口状态持久化 + 显示三重兜底
├── platforms/               # 平台配置中心（每平台一个目录）
│   ├── index.js             # 配置加载与激活
│   ├── tencent/ iqiyi/ youku/ bilibili/ douyin/
│   └── youku/session-keep.js、douyin/boost.js
├── ui/                      # 顶栏 + 设置界面（index.html / style.css / app.js）
├── assets/                  # 平台图标、应用图标、界面资源
├── build/build-deb.sh       # deb 打包脚本
└── docs/                    # 详细说明 README.md 与 CREDITS.md
```

## 数据位置

| 内容 | 位置 |
|---|---|
| 应用数据（登录态分区、网页缓存、素材预缓存） | `~/.config/jukan/` |
| 应用设置 | `~/.jukan/settings.json` |
| 日志设置 / 运行日志 | `~/.jukan/logging.json`、`~/.jukan/logs/` |
| 窗口状态 | `~/.config/jukan/winstate.json` |
| 优酷验证快照 | `~/.config/jukan/youku-session.json`（权限 600） |
| 存图默认目录 | `~/图片/聚看/<平台名>/` |

---

## 借鉴与致谢

聚看的很多工程思路来自对各平台 Linux 客户端（官方与第三方移植 / 开源项目）的学习与实测，完整说明见 [docs/CREDITS.md](docs/CREDITS.md)。摘要：

| 项目 | 借鉴内容 |
|---|---|
| **Electron**（Chromium / Node.js） | 外壳运行时（MIT 等开源许可）；安装包内随附运行时 |
| **BiliBili For Linux**（msojocs） | 早期 Electron 运行时来源；下载主地址失效时切备用地址的回退思路 |
| **抖音 for Linux**（otohime 移植 8.7.1） | 存图前探测 URL（probeOnce）、Referer 策略梯度、Node 第二网络栈复测、诊断日志 |
| **爱奇艺 for Linux**（otohime 移植 14.10.0） | 请求层修正（IPv6、https 升级）、登录 cookie 持久化、视频画面快照、窗口状态持久化 + 显示三重兜底 |
| **腾讯视频 Linux 版 Re:Birth**（tenvideo-universal） | 静态资源长缓存 query、播放器预创建与 `setWindowOpenHandler` 分流思路 |
| **优酷 Linux 客户端**（YoukuFE） | 仅作分析对照；聚看的优酷验证保活为自研，基于网页风控实测 |

界面设计参考了腾讯视频、爱奇艺、优酷、哔哩哔哩、抖音官方网页端与客户端公开可见的频道入口、品牌色与布局（未复制其代码）。
设置项分类参考了爱奇艺（基本/下载/其他/播放/高级/热键）、腾讯与优酷（播放/下载/常规）、B站（播放设置/退出登录）的公开设置结构。

## 声明

- 本项目为**非官方**项目，与腾讯视频、爱奇艺、优酷、哔哩哔哩、抖音的运营方没有任何关联，也未获得其背书。
- 各平台名称、图标、商标、频道数据与网页内容，版权归各自权利人所有。
- 本项目只做窗口聚合与网页加载，不内置任何破解、去广告、绕过会员 / DRM 的功能，也不重分发各平台内容或客户端代码。
- 第三方项目的思路与设计仅作致谢与学习；除随包的 Electron 运行时外，未复制其源代码。

## 许可证

[MIT](LICENSE) © 2026 zlh-zlh
