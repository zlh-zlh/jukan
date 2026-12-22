# 聚看 Jukan

> 把 **腾讯视频 / 爱奇艺 / 优酷 / 哔哩哔哩 / 抖音** 五个视频平台的网页端装进同一个桌面窗口的 Electron 外壳（Linux / Windows）。
> 当前版本：**1.7.4**

聚看不自己实现播放器：播放、广告、会员、清晰度全部走各家自己的网页实现，不破解、不去广告、不绕过 VIP / DRM、不做代理。
它做的是一层好用、统一、干净的原生桌面外壳：一个窗口、一个顶栏、一个设置面板、一个本地中心，把五家分散的网页体验收拢到一起。

详细说明见 [docs/README.md](docs/README.md)，借鉴来源与致谢见 [docs/CREDITS.md](docs/CREDITS.md)。

---

## 1.7 这一版带来了什么

- **本地中心**：待看清单、观看记录、下载任务三合一（顶栏书签图标或托盘菜单打开），数据只存本机 `~/.jukan/`
- **记住播放进度**：同一部片子再次打开会提示「从上次位置继续」，记录按最近观看排序
- **下载任务管理**：网页触发的下载与另存图片统一登记，支持暂停 / 继续 / 取消 / 打开文件 / 打开所在文件夹；上次退出时未完成的任务会立即落盘标为「已中断」并可移除
- **存图与下载目录可改**：默认 `~/图片/聚看/<平台名>/`，设置里可另选目录、打开目录或恢复默认
- **迷你播放条**：桌面右下角悬浮小条，显示片名/进度并可播放暂停、静音、唤回主窗
- **老板键与全局热键**：`Ctrl+Alt+H` 一键隐身（隐藏窗口 + 暂停 + 静音）、`Ctrl+Alt+M` 迷你条、媒体播放键控制当前视频
- **客户端跳转接管**：藏掉网页里的「打开客户端 / 下载客户端 / APP 内打开」，私有协议（`tencentvideo://`、`iqiyi://`、`youku://`、`bilibili://`、`snssdk1128://` 等）翻译回网页视频地址留在聚看里打开；Windows 写注册表、Linux 写 `~/.local/share/applications/jukan-url-handlers.desktop` + `~/.config/mimeapps.list`（关闭时恢复原有默认程序）
- **低资源模式与冷启动优化**：4 核及以下或内存 < 8GB 自动启用（也可手动开/关），限制渲染进程数量、放缓后台预取与页面扫描、启动期错峰执行系统集成
- **Windows 专属显卡选项**：优先使用高性能独显（双显卡笔记本）、关闭显卡加速（兼容老显卡）；关闭显卡加速时硬件解码自动关闭，二者互斥
- **Windows 跳转列表 / 平台参数**：任务栏右键直达五个平台、待看与下载；`--platform=<id>`、`--open-library`、`--minibar`
- **1.7.4 迭代修正**：统一 Windows 打包配置到根目录 `electron-builder.yml`（版本号全部用 `${version}`，删除过期脚本）；托盘 / 最小化隐藏后不再空轮询（后台正在播放的页面除外）；Linux 协议接管补全；下载中断状态落盘；设置 IPC 全部校验主窗口来源

---

## 功能一览

### 五合一窗口
- 顶栏一键切换 腾讯视频 / 爱奇艺 / 优酷 / 哔哩哔哩 / 抖音，`Alt + 1…5` 热键也可以
- 每个平台独立持久分区（`persist:<平台id>`），登录态互不污染、互不挤掉
- 切换平台时自动暂停并静音上一家的音视频
- 无边框窗口，自定义顶栏（56px），支持窗口状态记忆与最小化/最大化；UA 跟随系统平台

### 播放与窗口
- **独立视频窗口**：长视频平台（腾讯 / 爱奇艺 / 优酷 / B站）点视频在独立小窗打开，主界面列表不跳走；**抖音是短视频平台，始终在当前界面内播放**，不弹窗；可在设置里整体关闭
- **硬件解码**：自动 / 强制开启 / 关闭（软解）三档，面板实时显示 `video_decode` 状态与 VA-API 探测结果（libva 库、VA 驱动、`/dev/dri/renderD*`）
- **显卡与性能**：低资源模式（自动 / 开 / 关）；Windows 另有「优先使用高性能显卡」「关闭显卡加速」（开启时硬解同步关闭）
- **播放时阻止息屏**：有视频在播时持有 `powerSaveBlocker`，全部暂停或关窗自动释放
- **启动时收进托盘**：配合开机自启可静默驻留托盘
- **记住播放进度**：续播提示小窗 + 一键回到上次位置
- 画中画、全屏、小窗等由各平台网页播放器自己处理

### 本地中心（1.7）
- **待看清单**：视频页右键「加入待看清单」或面板按钮添加，点击条目直接打开并续播
- **观看记录**：自动记录各平台具体视频页的进度（只增不减，回看开头可重新计），可单条删除或清空
- **下载**：进度 / 速度 / 状态实时刷新，支持暂停、继续、取消、打开文件、打开文件夹、移除、清除已结束
- 数据文件：`~/.jukan/watchlist.json`、`history.json`、`downloads.json`（原子写、定时合并落盘、上限保护）

### 桌面体验（1.7）
- **迷你播放条**：无边框置顶小窗，播放 / 暂停、静音、显示主窗口、关闭
- **老板键 / 全局热键**：可在设置 → 快捷键里关闭；被其它软件占用时会提示
- **托盘菜单**：显示聚看、待看 · 记录 · 下载、迷你播放条、播放 / 暂停、老板键、退出
- **单实例 + 协议拉起**：重复启动只唤回已有窗口；从外部点私有协议链接会交给已运行的聚看打开

### 平台增强（可开关）
- **客户端跳转接管**：页面守卫隐藏入口 + 拦截点击 + 私有协议翻译，系统协议关联可注册 / 注销
- **素材预缓存**：把上次界面加载过的封面 / 缩略图存到本地，下次启动先用缓存顶上；目录可改、可一键清理、清空后不会立刻回填；冷启动后台延迟清理旧缓存，低资源模式下限并发
- **优酷验证状态保活**：`x5sec` 凭证跨子域复制 + 快照落盘，减少进视频页被反复弹滑块的概率（实测服务端仍只认约 30 分钟）
- **爱奇艺适配**：修复 CDN IPv6 握手问题、混合内容图片升级 https、登录 cookie 持久化、视频画面快照保存
- **抖音存图 / 下载增强**：探测 URL 有效性、Referer 策略梯度、备用地址回退、诊断日志（默认关，统一进日志）
- **图片保存**：`Ctrl + Shift + S` 保存鼠标所指图片到 `~/图片/聚看/<平台>/`（目录可改）
- **下载管理**：各平台网页触发的下载在应用内统一处理并登记到本地中心

### 设置中心
左侧七个分类页签，参考爱奇艺 / 腾讯 / 优酷 / B站 桌面客户端的设置结构，底部固定显示保存位置与提示：

| 页签 | 内容 |
|---|---|
| **通用** | 启动时打开（上次停留 / 指定平台）、开机自动启动（Linux 写 `~/.config/autostart/jukan.desktop`；Windows/macOS 登录项）、关闭时收进托盘、最小化时收进托盘、启动时收进托盘、屏蔽客户端跳转 |
| **播放** | 硬件解码三档 + 状态、优先使用高性能显卡（仅 Windows）、关闭显卡加速（兼容老显卡）、低资源模式、播放时阻止息屏、独立视频窗口、记住播放进度 |
| **缓存** | 启用素材预缓存、缓存目录修改（自动迁移）、打开目录、占用统计、存图与下载目录（更改 / 打开 / 恢复默认）、清理网页缓存 / 素材预缓存 / 全部缓存 |
| **账号** | 五个平台登录状态集中查看，未登录可一键「去登录」跳到平台登录页，已登录可「退出登录」（只清该平台，不影响其他平台） |
| **快捷键** | 全局热键开关 + 聚看热键列表 + 各家播放器常见热键说明；可直接打开迷你条 / 试用老板键 |
| **日志** | 开关、级别、分类（8 类）、文件大小上限、保留文件数 / 天数、实时日志、导出、诊断、清空 |
| **关于** | 版本信息、打开数据目录、恢复默认设置（保留登录、缓存、日志、自定义缓存目录、存图/下载目录与上次停留的平台） |

### 热键

| 热键 | 作用 |
|---|---|
| `Alt + 1…5` | 切换平台 |
| `Ctrl + Shift + S` | 保存鼠标所指图片 |
| `Esc` | 关闭设置 / 本地中心面板 |
| `Ctrl + Alt + H` | 老板键：隐藏全部窗口、暂停并静音（全局） |
| `Ctrl + Alt + M` | 显示 / 隐藏迷你播放条（全局） |
| 媒体播放键 | 播放 / 暂停当前视频（全局） |

### 日志与诊断
- 接管 `console` 输出，按级别 / 分类写入 `~/.jukan/logs/`（隐藏目录，权限 600）
- 按天分文件，超限自动滚动，旧日志按数量 / 天数清理
- 所有平台（含平台增强）日志统一汇总，不另建零散文件
- 支持导出为单个 txt、一键复制诊断信息（版本、配置、缓存状态、GPU 状态等）
- URL 只记 origin + pathname，不记录 cookie、密码、查询参数

### 打包与分发
- **Linux**：单个 deb `jukan_<版本>_amd64.deb`，内含 Electron 运行时，不依赖用户机器上安装任何视频客户端；`Recommends` 列出 VA-API 依赖
- **Windows**：根目录 `electron-builder.yml` 统一配置，`npm run dist:win` 产出 NSIS 安装包、便携版 exe 与 zip（输出到 `out/`，文件名带版本号）
- 安装/升级只写 `/opt/jukan`、`/usr/bin/jukan`、`/usr/share/...`，**不动** `~/.config/jukan` 与 `~/.jukan`，升级不丢登录态与设置

---

## 安装

### Linux（deb）

从 deb 安装（Debian / Ubuntu / UOS / Deepin 等）：

```bash
sudo apt install ./jukan_1.7.4_amd64.deb
# 或
sudo dpkg -i jukan_1.7.4_amd64.deb && sudo apt -f install
```

- 启动：应用菜单里的「聚看」，或终端执行 `jukan`
- 卸载：`sudo apt remove jukan`（用户数据目录不会自动删除）
- deb 的桌面项已声明 `MimeType=x-scheme-handler/...`，在聚看里开启「屏蔽客户端跳转」后会把九个私有协议关联到聚看

> 安装包已随 GitHub Releases 发布（Linux deb 与 Windows 1.7.3 安装包）；仓库本身不追踪二进制文件，也可按下文自行构建。

### Windows

GitHub Releases 提供了 1.7.3 的 Windows 安装包（在 Windows 上由作者用 electron-builder 26.18.0 实际打包）：
`jukan-1.7.3-win-x64-setup.exe`（NSIS 安装包）、`jukan-1.7.3-win-x64-portable.exe`（便携版）、
`jukan-1.7.3-win-x64.zip`（解压即用）。1.7.4 的 Windows 源码与 Linux 共用同一份仓库，可在 Windows 上自行构建：

用 electron-builder 打包后得到 `out/jukan-<版本>-win-x64-setup.exe`（NSIS 安装包）或
`out/jukan-<版本>-win-x64-portable.exe`（便携版）或 `out/jukan-<版本>-win-x64.zip`（解压即用）。

```powershell
npm install
npm run dist:win
```

## 从源码运行

```bash
# 已安装 deb 时可复用随包运行时：
/opt/jukan/electron/electron . --disable-gpu-sandbox --no-sandbox
# 或者用自己安装的 Electron：
npx electron .
```

调试环境变量（`HUB_START=平台id`、`HUB_OPEN_SETTINGS=1`、`HUB_SHOT`、`HUB_DUMP` 等）见 [docs/README.md](docs/README.md) 第八节。

## 自行构建

### Linux deb

如果拿到的源码包是「完整打包版」ZIP（目录里随附一份 Electron 运行时 `electron/`，约 274MB），
解压后在任意 Debian/Ubuntu/Mint 机器上都能直接打包，不需要安装聚看、不需要联网装依赖：

```bash
unzip jukan-<版本>-完整打包版.zip
cd jukan-<版本>
bash build/build-deb.sh          # 不传版本号时读取 package.json 的版本
# 也可以显式指定：bash build/build-deb.sh 1.7.4
# 产物：build/jukan_<版本>_amd64.deb
```

`build-deb.sh` 找 Electron 运行时的顺序：
1. 环境变量 `SRC_ELECTRON=/path/to/electron`（显式指定，优先）
2. 源码包自带的 `./electron/`
3. 本机已安装的 `/opt/jukan/electron`
4. 旧环境里的 B站客户端运行时（仅供老机器兼容）

构建只需要 `bash`、`dpkg-deb`、`cp`、`du`（`dpkg-deb` 属于 Debian 系自带的 `dpkg` 包）。

### Windows

仓库根目录的 `electron-builder.yml` 是唯一的 Windows 构建配置（旧的 `build/build-win.sh`、
`build/electron-builder-win.yml` 已删除）。需要 Node.js 18+ 与网络（首次会下载 Electron 45.5.0 运行时）：

```bash
npm install                 # 安装 devDependencies（electron-builder ^26.18.0）
npm run dist:win            # 产出 NSIS / portable / zip 到 out/
npm run dist:win:dir        # 只产出免安装目录 out/win-unpacked
```

- 产物名统一用 `${version}`，升级版本只需改 `package.json`
- 安装界面自动带桌面快捷方式、开始菜单「聚看」，控制面板卸载名「聚看 Jukan <版本>」
- 应用图标：`assets/icons/jukan.ico`；`appId: com.jukan.app`，任务栏 AppUserModelID 与之一致

---

## 测试环境与兼容性

### 实际运行 / 验证过的系统

| 项目 | 实际环境 |
|---|---|
| 操作系统 | **Linux Mint 27（Adrien）** x86_64，Cinnamon 桌面，X11 会话 |
| 内核 | Linux 7.0.0-48-generic |
| 硬件 | AMD Ryzen 7 8745HS（Radeon 780M 核显）+ AMD Radeon RX 7600 独显 |
| 运行时 | Electron 45.5.0 / Chromium 156（随包分发） |
| 验证内容 | deb 安装与 1.6.7 / 1.7.4 运行、五平台页面加载与切换、独立视频窗口、抖音页内播放、优酷验证保活、爱奇艺适配、素材预缓存、硬解三档、账号管理、日志与设置全部页面、1.7 本地中心 / 续播 / 下载 / 迷你条 / 老板键 / 低资源模式 / Linux 协议注册（`xdg-mime query default` 实测）、1.7.4 设置互斥与下载中断状态单测 |

> 开发与自动化测试（模块单测 + 隔离 HOME 下的真实 Electron 实例）均在上述同一台机器完成。
> **Windows 版**的 1.7.3 完整包由作者在 Windows 上用 electron-builder 26.18.0 实际打包；1.7.4 的改动
> 主要在公共代码与配置上，自动化验证仍在 Linux 完成，**未在 Windows 真机上逐项复测**；macOS 未构建、未测试。

### 理论上可以使用的系统

- **deb 系 Linux x86_64（有实机验证的一类）**：Linux Mint 22/27、Ubuntu 24.04 / 26.04 及更新版本、Debian 13 及更新版本、Linux Mint Debian Edition 等。
  - 依赖写法已兼容 t64 过渡（`libgtk-3-0t64 | libgtk-3-0`、`libasound2t64 | libasound2` 等），新旧包名都能装。
  - 随包 Electron 运行时需要的 glibc 符号最高为 **2.25**；保守估计 **glibc ≥ 2.28**（Debian 10+、Ubuntu 20.04+）即可运行。更老的系统（Ubuntu 18.04、UOS 20、Deepin 20 等 glibc 2.27/2.28 边缘版本）**未实测**，可能需要自行补齐依赖或升级系统。
- **其它发行版（Fedora / Arch / openSUSE 等）**：没有提供 rpm / 其它包格式，**未测试**。理论上可手动解压 deb 并把 `/opt/jukan/electron/electron` 当普通 Electron 运行时用，但需要自行准备 GTK3、NSS、ALSA、GBM 等运行库，不保证可用。
- **Wayland 会话**：预计通过 XWayland 可运行，**未实测**（实机为 X11）。
- **硬件解码**：AMD / Intel 走 Mesa VA-API，NVIDIA 需 `libva-nvidia-driver`（deb 的 `Recommends` 已列出）；Windows 走 Chromium D3D11 / 系统 HEVC 解码支持；其它机器若显示软解，可在「设置 → 播放」看探测提示，缺驱动时补装即可。
- **Windows x64**：Windows 10 1809 及以上、Windows 11 x64 理论可用（Electron 45 要求）；已用 electron-builder 产出 1.7.3 的 NSIS / portable / zip，1.7.4 配置保持同一运行时。ARM64、Windows 7/8 不支持。
- **macOS**：未构建、未测试，不承诺可用。

### 安装包校验

下载见 GitHub Releases；SHA-256 同时写在对应 Release 说明里。

| 安装包 | 大小 | SHA-256 |
|---|---|---|
| `jukan_1.7.4_amd64.deb` | 约 94MB | `c373aafa8eecc01e9037160faf2a7c7ff9d90a0eb2c75f1286672eae5030ab0b` |
| `jukan-1.7.3-win-x64-setup.exe` | 约 116MB | `f6c3c366ae852384205db04194f500ad07ff36e740738e802905b3c37b241121` |
| `jukan-1.7.3-win-x64-portable.exe` | 约 106MB | `ed40489e90e59b97b6c55edeb5bf5e0711dac70bcbffeacb68762c5a89b0f6fe` |
| `jukan-1.7.3-win-x64.zip` | 约 147MB | `1dd54cd2e2af1faaa3f5f6f39eda5f818ba394486766367b65be1b731d05bc2d` |

---

## 目录结构

```
video-hub/
├── main.js                  # 主进程：窗口、WebContentsView、本地中心/下载/续播、迷你条、老板键、托盘、IPC
├── preload.js               # 主窗口 UI 受控桥接
├── electron-builder.yml     # Windows 打包配置（NSIS / portable / zip）
├── src/
│   ├── channels.js          # 五平台元数据与链接表
│   ├── app-settings.js      # 应用设置（~/.jukan/settings.json，含显卡互斥规则）
│   ├── hwdecode.js          # 硬解启动开关 + VA-API / Windows 显卡探测
│   ├── perf-mode.js         # 低资源模式识别与 Chromium 开关
│   ├── media-center.js      # 待看清单 / 观看记录 / 下载台账（纯 Node）
│   ├── download-center.js   # 下载任务运行态（暂停 / 继续 / 取消）
│   ├── client-jump.js       # 客户端跳转翻译 + Windows 注册表 / Linux mimeapps 协议注册
│   ├── client-jump-page.js  # 注入页面的客户端跳转守卫脚本
│   ├── logger.js            # 日志收集模块（~/.jukan/logs/）
│   ├── asset-cache.js       # 素材预缓存：轮转 / 采集 / 本地协议 / 注入 / 低资源节流
│   ├── asset-collect-preload.js  # 视图只读 preload：上报显示过的图片
│   ├── iqiyi-patch.js       # 爱奇艺请求修正 / cookie 保活 / 快照脚本
│   ├── preload-minibar.js   # 迷你播放条 preload
│   ├── preload-resume.js    # 续播提示小窗 preload
│   └── winstate.js          # 窗口状态持久化 + 显示三重兜底
├── platforms/               # 平台配置中心（每平台一个目录）
│   ├── index.js             # 配置加载与激活
│   ├── tencent/ iqiyi/ youku/ bilibili/ douyin/
│   └── youku/session-keep.js、douyin/boost.js
├── ui/                      # 顶栏 + 设置 + 本地中心（index.html / style.css / app.js）
│                            # 迷你条 minibar.html、续播提示 resume.html
├── assets/                  # 平台图标、应用图标、界面资源
├── build/build-deb.sh       # deb 打包脚本（icons/ 与 make-icon.js 也在 build/）
├── docs/                    # 详细说明 README.md 与 CREDITS.md
└── LICENSE
```

## 数据位置

| 内容 | 位置 |
|---|---|
| 应用数据（登录态分区、网页缓存、素材预缓存） | `~/.config/jukan/`（Windows 为 `%APPDATA%\jukan`） |
| 应用设置 | `~/.jukan/settings.json`（权限 600） |
| 日志设置 / 运行日志 | `~/.jukan/logging.json`、`~/.jukan/logs/` |
| 本地中心：待看清单 / 观看记录 / 下载台账 | `~/.jukan/watchlist.json`、`history.json`、`downloads.json` |
| 窗口状态 | `~/.config/jukan/winstate.json` |
| 优酷验证快照 | `~/.config/jukan/youku-session.json`（权限 600） |
| 存图与下载默认目录 | `~/图片/聚看/<平台名>/`（可在设置里改） |
| Linux 协议接管桌面项 / 备份 | `~/.local/share/applications/jukan-url-handlers.desktop`、`~/.config/jukan-url-handlers.backup.json` |
| Windows 协议接管 | `HKCU\Software\Classes\<协议>`（可随设置开关注册 / 注销） |

---

## 借鉴与致谢

聚看的很多工程思路来自对各平台 Linux 客户端（官方与第三方移植 / 开源项目）的学习与实测，完整说明见 [docs/CREDITS.md](docs/CREDITS.md)。摘要：

| 项目 | 借鉴内容 |
|---|---|
| **Electron**（Chromium / Node.js） | 外壳运行时（MIT 等开源许可）；安装包内随附运行时 |
| **electron-builder / NSIS** | Windows 安装包（NSIS）、便携版与 zip 打包工具（MIT / zlib） |
| **BiliBili For Linux**（msojocs） | 早期 Electron 运行时来源；下载主地址失效时切备用地址的回退思路 |
| **抖音 for Linux**（otohime 移植 8.7.1） | 存图前探测 URL（probeOnce）、Referer 策略梯度、Node 第二网络栈复测、诊断日志 |
| **爱奇艺 for Linux**（otohime 移植 14.10.0） | 请求层修正（IPv6、https 升级）、登录 cookie 持久化、视频画面快照、窗口状态持久化 + 显示三重兜底 |
| **腾讯视频 Linux 版 Re:Birth**（tenvideo-universal） | 静态资源长缓存 query、播放器预创建与 `setWindowOpenHandler` 分流思路 |
| **优酷 Linux 客户端**（YoukuFE） | 仅作分析对照；聚看的优酷验证保活为自研，基于网页风控实测 |

界面设计参考了腾讯视频、爱奇艺、优酷、哔哩哔哩、抖音官方网页端与客户端公开可见的频道入口、品牌色与布局（未复制其代码）。
设置项分类参考了爱奇艺（基本/下载/其他/播放/高级/热键）、腾讯与优酷（播放/下载/常规）、B站（播放设置/退出登录）的公开设置结构；
本地中心、迷你播放条、老板键、低资源模式等桌面体验参考了常见视频客户端的通用交互。

## 声明

- 本项目为**非官方**项目，与腾讯视频、爱奇艺、优酷、哔哩哔哩、抖音的运营方没有任何关联，也未获得其背书。
- 各平台名称、图标、商标、频道数据与网页内容，版权归各自权利人所有。
- 本项目只做窗口聚合与网页加载，不内置任何破解、去广告、绕过会员 / DRM 的功能，也不重分发各平台内容或客户端代码。
- 第三方项目的思路与设计仅作致谢与学习；除随包的 Electron 运行时外，未复制其源代码。
- 协议接管只是把私有协议跳转回对应网页地址，不安装、不调用、不重分发任何官方客户端。

## 许可证

[MIT](LICENSE) © 2026 zlh-zlh
