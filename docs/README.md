# 聚看 Jukan · 安装与二次开发说明

> 本文档随安装包分发，位置：`/usr/share/doc/jukan/README.md` 与 `/opt/jukan/app/docs/README.md`。
> 对应版本：聚看 1.6.7（2026-12-19）。致谢与借鉴来源见同目录 `CREDITS.md`。

## 一、这是什么

聚看（Jukan）是一个 **Electron 桌面外壳**：把 **腾讯视频 / 爱奇艺 / 优酷 / 哔哩哔哩 / 抖音**
五个视频平台的网页端放进同一个窗口，顶栏一键切换平台（频道导航直接用各平台页面自带的入口）。

- 不自己实现播放器：播放、广告、会员、清晰度全部由各家自己的网页播放器处理。
- 不做破解、去广告、绕过 VIP / DRM 或代理。
- 各平台使用独立的持久分区（`persist:<平台id>`），登录态互不污染。
- 非官方项目，与各平台运营方无关；平台名称、图标、商标归各自权利人所有。

## 二、安装与运行

### 从 deb 安装

```bash
sudo apt install ./jukan_1.6.7_amd64.deb
# 或者
sudo dpkg -i jukan_1.6.7_amd64.deb && sudo apt -f install
```

- 架构：amd64；主要依赖：GTK3、NSS、GBM、ALSA、X11 相关库（见 `dpkg-deb -I` 的 Depends）。
  安装时 `apt` 会自动补齐；若 `dpkg -i` 报缺依赖，执行 `sudo apt -f install`。
- 启动：应用菜单里的「聚看」，或终端执行 `jukan`。
- 卸载：`sudo apt remove jukan`。用户数据目录不会被自动删除，见下。

### 用户数据位置

| 内容 | 位置 |
|---|---|
| 应用数据目录（Electron `userData`） | `~/.config/jukan/`（含各平台登录态分区 `Partitions/`） |
| 窗口尺寸/位置/最大化 | `~/.config/jukan/winstate.json` |
| **日志目录（隐藏目录，所有平台统一收集）** | `~/.jukan/` |
| 应用设置（硬件解码/独立视频窗口/托盘/缓存目录） | `~/.jukan/settings.json`（权限 600） |
| 日志设置（开关/级别/分类/文件保留） | `~/.jukan/logging.json`（权限 600） |
| 运行日志（按天滚动，单文件超限自动分号） | `~/.jukan/logs/jukan-YYYY-MM-DD.log`（权限 600） |
| 抖音存图诊断日志（需开开关） | 并入统一日志 `~/.jukan/logs/`（平台增强分类） |
| 素材预缓存（上次界面加载过的图片） | 默认 `~/.config/jukan/asset-cache/`（`preload/` 上次素材，`session/` 本次新采集），可在设置里改到其他目录 |
| 优酷验证状态快照（cookie，含 x5sec） | `~/.config/jukan/youku-session.json`（权限 600，仅本机） |
| 存图默认目录 | `~/图片/聚看/<平台名>/`（即 `app.getPath('pictures')/聚看/<平台>`） |

> 说明：`~/.config/jukan` 的具体目录名取决于 Electron 的 `app.getName()`，正常安装后即 `jukan`。

## 三、目录结构

```
/opt/jukan/
├── electron/                # 随包分发的 Electron 运行时（约 274MB）
├── app/
│   ├── main.js              # 主进程：窗口、WebContentsView、下载/存图、托盘、IPC
│   ├── preload.js           # 主窗口 UI 的受控桥接
│   ├── package.json
│   ├── src/
│   │   ├── channels.js      # 五个平台的元数据与链接表
│   │   ├── iqiyi-patch.js   # 爱奇艺专属：请求修正 / cookie 保活 / 快照脚本
│   │   ├── winstate.js      # 窗口状态持久化 + 显示三重兜底
│   │   ├── app-settings.js  # 应用设置（硬件解码/独立视频窗口/托盘/缓存目录）
│   │   ├── hwdecode.js      # 硬件解码启动开关 + VA-API 环境探测
│   │   ├── asset-cache.js   # 素材预缓存：轮转清理 / 采集 / 本地协议 / 注入脚本
│   │   ├── asset-collect-preload.js  # 视图只读 preload：上报界面里显示过的图片
│   │   └── logger.js        # 日志收集：级别/分类/滚动清理/console 接管/导出诊断
│   ├── ui/                  # 顶栏与设置界面（index.html / style.css / app.js）
│   ├── assets/icons/        # 平台图标、应用图标
│   ├── platforms/           # 平台优化配置中心（见第五节）
│   └── docs/                # 本文档与 CREDITS.md
└── ...
/usr/bin/jukan               # 启动器脚本
/usr/share/applications/jukan.desktop
/usr/share/doc/jukan/        # README.md、CREDITS.md、copyright
```

## 四、工作原理（读代码前先看）

1. **主窗口** `BrowserWindow` 加载 `ui/index.html`（无边框，顶栏 56px）。
2. **平台视图**：每个平台一个 `WebContentsView`，`webPreferences.partition = persist:<id>`、
   `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
   视图放在主窗口 `contentView` 下层区域（顶栏下方），通过 `setBounds` 对齐。
3. **切换平台** `switchPlatform(id)`（`main.js`）：
   - 调用 `platforms/index.js` 的 `activate(id)` 激活该平台文件夹的 `config.json`；
   - 离开的旧平台：`pauseMediaIn(wc)` 暂停音视频并静音，然后 `setVisible(false)` 隐藏；
   - 切到目标平台：若视图已存在（之前访问过），执行 `reloadView(id)` 重新加载一次，
     丢弃上次停留的页面状态；首次创建则由 `getView` 里的 `loadURL(home)` 加载；
   - 显示视图并 `layout()`。
   - 直接点当前平台也会 `reload()` 一次（等同刷新）。
   > 采用 `reload()` 而不是销毁重建视图：保留 partition 登录态与 sessionStorage，
   > 且避免反复向 session 注册 `will-download` / `webRequest` 监听。
4. **新窗口链接分流**（`makeWindowOpenHandler`，各平台视图与子窗口共用）：
   - 同站链接（如 `v.qq.com` 下的页面）：就在当前视图里打开；
   - 同站点开视频页（`isVideoUrl`，四个长视频平台：腾讯 `v.qq.com/x/cover|page|...`；
     爱奇艺 `www.iqiyi.com/v_*.html` 与首页卡片常用的 `/tvg/to_page_url?...`（302 到 `v_*.html`）；
     优酷改版后的 `v.youku.com/video?vid=...`/`?s=...` 与旧版 `v_show/id_*`；
     B站 `video/BV*` / `bangumi/play/*`）：
     弹出**应用内独立视频窗口**（`openVideoWindow`，共享该平台 `partition` 与 UA），
     主窗口列表页不跳走，关掉该窗口即结束该视频；页面内点击会被注入的捕获监听转成 `window.open`
     （按 `closest('a[href], [href]')` 取入口，B站/爱奇艺/优酷卡片带 `target="_blank"` 一并拦截），
     实际导航也会被 `will-navigate` 拦下；**抖音是短视频平台，不弹独立窗口**，点开就在当前界面内播放；
     设置里关掉「独立视频窗口」后所有平台都改为在当前界面内播放；
   - 同平台其它域名（按可注册域名判断，如腾讯的 `vip.video.qq.com`、`film.qq.com`）：
     同样在应用自己的新窗口里打开，不再跳系统浏览器；
   - 真外部链接：`shell.openExternal` 交给系统浏览器。
   - 顶栏不再放频道切换（各平台页面自带频道导航），仅保留平台切换、前进/后退/刷新/首页与窗口按钮。
5. **存图 / 下载**：右键菜单（`context-menu`）按坐标取图（`hitImageAt`），
   走 `saveMediaAs` → `session.downloadURL` + session 级 `will-download` 配对落盘。
   抖音图文帖还支持 `saveAlbum` 批量存图；爱奇艺右键支持 `saveVideoSnapshot` 保存当前帧。
6. **托盘驻留**：默认点 × 不退出，隐藏到托盘继续播放；托盘菜单「退出」才是真退出。
   设置里可关掉「关闭时收进托盘」，关掉后点 × 直接退出。单实例锁：重复启动只会唤起已有窗口。
7. **公共稳定性**：`winstate.js` 记住窗口几何；`revealWhenReady` 用
   `ready-to-show` + `did-finish-load` + 超时三重兜底避免 Linux 下窗口不显示。
8. **素材预缓存**（`src/asset-cache.js` + `src/asset-collect-preload.js`）：
   - 目的：彻底杀掉后台再启动时，界面上次加载过的封面/缩略图先拿本地缓存顶上，减少空白等待；
   - 采集：视图/独立窗口挂只读 preload，页面里尺寸 ≥48px 的 `<img>` 加载成功后上报 URL，
     主进程用该平台自己的 session 取回图片写入 `asset-cache/session/<平台>/` 并实时写 manifest
     （只缓存界面里实际显示过的素材，单张 3MB 内、每平台最多 180 张 / 40MB，超出淘汰最旧）；
   - 使用：启动时把上次的 `session/` 提升为 `preload/`；页面 `dom-ready` 时注入脚本，把命中
     映射的 `<img>` 先指向 `jukan-precache://<平台>/<文件>` 本地协议，加载失败自动还原原地址；
   - 清理：每次启动先删掉旧的 `preload/`，只留下最近一次运行采集的素材作为本次预缓存；
     manifest 实时落盘，正常退出或强杀都保留最后一次的素材；离线/取不到时从上次预缓存续档。

9. **优酷验证状态保活**（`platforms/youku/session-keep.js`，只作用于 `persist:youku`）：
   - 优酷视频页（`v.youku.com`）的风控凭证 `x5sec` 是 host-only 且只存 30 分钟，
     实测从首页进视频页经常被跳到「请验证后继续」；
   - 启动时在首次加载优酷前恢复 `~/.config/jukan/youku-session.json` 里的 cookie 快照
     （含会话 cookie）；运行中每次 cookie 变化 + 15 秒心跳落盘，退出同步兜底；
   - 一旦出现 `x5sec`，复制成 `.youku.com` 域 cookie 让 www/v 等子域共用，浏览器侧有效期延到 180 天；
   - 边界：实测优酷服务端只认 `x5sec` 签发后约 30 分钟，超过后仍会重新出滑块（通过后自动换新凭证）。
     本模块做到的是「30 分钟有效期内跨子域、跨重启、跨切平台不再重复验证」，不伪造不绕过验证本身。

## 五、平台优化配置中心（`platforms/`）

规则：**每个平台一个文件夹，点到哪个平台就启用哪个文件夹的配置**。

```
platforms/
├── index.js              # 加载器：读 config.json / 缓存 / isOn / activate（按 mtime 自动重载）
├── tencent/              # README.md + config.json
├── iqiyi/
├── youku/
├── bilibili/
├── youku/                # README.md + config.json + session-keep.js（验证状态保活）
└── douyin/               # README.md + config.json + boost.js（下载增强）
```

- `config.json` 字段：`id`、`name`、`source`、`note`、`enabled`（总开关）、
  `features.<项>.enabled`（单项开关）、`desc`、`borrowedFrom`。
- 改配置后**重新切一次平台即生效**（无需改代码/重启）；读取失败则该项自动降级为关闭。
  （优酷 `sessionKeep` 的启动恢复在应用启动时执行，改开关后重启聚看生效。）
- 优酷当前开关（`platforms/youku/config.json`）：

| 开关 | 默认 | 作用 |
|---|---|---|
| `sessionKeep` | 开 | cookie 快照跨启动恢复；x5sec 统一 `.youku.com` 并保留（服务端约 30 分钟有效） |

- 抖音当前开关（`platforms/douyin/config.json`）：

| 开关 | 默认 | 作用 |
|---|---|---|
| `preflightProbe` | 开 | 存图前探测 URL，区分 403 / 签名过期 / Referer 拒 / 网络不通 |
| `refererGradient` | 开 | Referer 梯度：空 → 主站 → 当前页 → 视频页 |
| `backupUrlFallback` | 开 | 主图床失败时去签名 query、换 p3/p6/p9 图床 |
| `diagnosticLog` | 关 | 写入统一日志 `~/.jukan/logs/`（平台增强分类） |
| `longCacheQuery` | 关 | 追加 `max_age=31536000`（腾讯思路） |

安全约定：任何探测/增强失败或开关关闭，一律回退原 URL、走原下载路径，不会比未增强更差。

## 六、设置界面（1.6.4 日志 → 1.6.5 收进 `~/.jukan/` → 1.6.6 播放/账号/缓存 → 1.6.7 分类页签与通用选项）

顶栏右侧齿轮按钮打开「设置」。1.6.7 起参考各家视频客户端（爱奇艺：基本/下载/其他/播放/高级/热键；
腾讯、优酷：播放设置/下载设置/常规；B站：播放设置/退出登录），改为**左侧分类页签 + 右侧内容**：
**通用 / 播放 / 缓存 / 账号 / 快捷键 / 日志 / 关于**，底部固定显示保存位置与操作提示。
应用设置写入 `~/.jukan/settings.json`，日志设置写入 `~/.jukan/logging.json`，修改**立即生效**
（硬件解码需重启）；日志文件在 `~/.jukan/logs/`（家目录下隐藏目录，权限 600，纯本地、不联网）。
所有平台（腾讯/爱奇艺/优酷/B站/抖音）的日志——包括各平台增强产生的日志——都统一收集到这里，不再另建零散日志文件。

### 6.1 通用（1.6.7）

| 设置项 | 默认 | 说明 |
|---|---|---|
| 启动时打开 | 上次停留的平台 | 可选 上次停留 / 腾讯 / 爱奇艺 / 优酷 / B站 / 抖音；每次切换平台会把平台 id 记到 `lastPlatform` |
| 开机自动启动 | 关 | Linux 写入 `~/.config/autostart/jukan.desktop`（`Exec=/usr/bin/jukan`，开发运行时为 Electron 启动命令），启动时按设置自动同步/清理该文件；Windows/macOS 用系统登录项 |
| 关闭时收进托盘 | 开 | 关掉后点窗口 × 直接退出 |
| 最小化时收进托盘 | 关 | 点最小化不占任务栏，从托盘图标恢复 |

### 6.2 播放（1.6.6 / 1.6.7）

| 设置项 | 默认 | 说明 |
|---|---|---|
| 硬件解码 | 自动（推荐） | 自动 = Electron/Chromium 默认（检测到 VA-API 就硬解）；强制开启 = 加 `--ignore-gpu-blocklist` 与 `--enable-features=VaapiVideoDecoder,AcceleratedVideoDecodeLinuxGL`；关闭 = 加 `--disable-accelerated-video-decode` 退回软解。**重启生效**，界面会显示当前 `video_decode` 状态与 VA-API 探测结果（libva / VA 驱动 / `/dev/dri` 渲染节点） |
| 播放时阻止息屏 | 开 | 监听各视图/视频窗口的 `media-started-playing` / `media-paused`，有视频在播就持有 `powerSaveBlocker('prevent-display-sleep')`，全部暂停或销毁后释放（1.6.7） |
| 独立视频窗口 | 开 | 关掉后各平台点击视频都在当前界面内打开；抖音始终不弹独立窗口 |

> 画质、倍速、弹幕、字幕等由各家网页播放器自己提供（播放器右下角齿轮 / 更多播放设置），聚看不重复造一套；
> 切到别的平台时聚看会自动暂停上一家的声音。

**硬件解码跨机器可用性**：
- Linux 走 Chromium 自带的 VA-API（GPU 进程 `VaapiVideoDecoder` → `libva` / `libva-drm` → 厂商 VA 驱动 → `/dev/dri/renderD128`）。
  deb 的 `Recommends` 已列出 `libva2`、`libva-drm2` 以及 `mesa-va-drivers | intel-media-va-driver | i965-va-driver | libva-nvidia-driver`，
  在干净系统上 `apt install ./jukan_*.deb` 会自动带上；AMD/Intel 由 Mesa/厂商驱动提供，NVIDIA 需 `libva-nvidia-driver`。
- 本机实测（Electron 45.5.0 / Chromium 156，AMD 780M + RX 7600）：默认「自动」无需任何参数即 `video_decode: enabled`；
  「关闭」实测变为 `disabled_software`；「强制开启」实测 `enabled`。
- 若某台机器仍显示软解：先看设置里「硬件解码」下方的状态提示——缺 `libva`、缺 VA 驱动或没有 `/dev/dri/renderD*`
  会直接写出来；补装对应驱动包后重启聚看即可，必要时选「强制开启」。

### 6.3 缓存（1.6.6 / 1.6.7）

- **启用素材预缓存**（1.6.7）：关闭后立即暂停采集并停止注入（`assetCache.pause()`），已有缓存保留；重新打开即刻恢复。
- 以下为原有内容：

- **素材预缓存目录**：默认 `~/.config/jukan/asset-cache/`，可「更改目录…」选到其他磁盘；切换时自动把现有缓存复制过去并删除旧目录，
  设置保存在 `~/.jukan/settings.json` 的 `cacheDir`，下次启动直接使用新目录。
- **占用统计**：素材预缓存（上次/本次张数与大小）、网页/播放器缓存（各 partition 的 `Cache`/`Code Cache`/`GPUCache` 等）、日志大小与合计。
- **清理**：`清理网页缓存`（调用各 session 的 `clearCache`/`clearCodeCaches` 并删除磁盘缓存目录，不动 cookies/登录态）、
  `清理素材预缓存`（清空 preload/session 并暂停本次采集，下一次页面加载自动恢复，避免刚清完又被当前页面填满）、
  `清理全部缓存`；另有「打开目录」「刷新占用」。

### 6.4 账号（1.6.6）

集中列出五个平台的登录状态（按各平台 partition 的登录 cookie 判断：腾讯 `v_vuserid`/`v_vusession`/`v_t_access_token`、
爱奇艺 `P00001`/`P00003`、优酷 `__aysid`、B站 `SESSDATA`/`DedeUserID`、抖音 `sessionid`/`sid_guard` 等）。
- 「去登录」：关闭设置并跳到该平台自己的页面（B站直达 `passport.bilibili.com/login`，其余回平台首页用站内登录入口）；
- 「退出」：清除该平台 partition 的 cookies / localStorage / IndexedDB / Service Worker 等站点数据（不影响其他平台），
  优酷还会同时删除 `~/.config/jukan/youku-session.json` 保活快照，避免下次启动恢复旧登录态；当前正打开该平台时会自动刷新。

### 6.5 快捷键（1.6.7）

- `Alt + 1…5`：切换平台（顺序：腾讯 / 爱奇艺 / 优酷 / B站 / 抖音；主窗口和平台页面内都生效，`before-input-event` 拦截）。
- `Ctrl + Shift + S`：保存鼠标所指图片到 `~/图片/聚看/<平台>/`。
- `Esc`：关闭设置面板。
- 播放/暂停、快进快退、全屏等由各家网页播放器处理，设置页只做说明，不与站点冲突。

### 6.6 日志设置


| 设置项 | 默认 | 说明 |
|---|---|---|
| 启用日志记录 | 开 | 总开关；关闭后不再写新日志，已有文件保留 |
| 记录级别 | 常规信息（info） | 仅错误 / 错误与警告 / 常规信息 / 调试（详细） |
| 收录控制台输出 | 开 | 把程序原有的 `console.*` 输出也归类收进日志 |
| 记录分类 | 全部开启 | 8 类：启动与窗口、平台与页面、素材预缓存、下载与存图、平台增强、异常与崩溃、界面与设置、日志自身 |
| 单个文件上限 | 2 MB | 256KB～10MB，写满自动换下一个文件（`jukan-日期.1.log`…） |
| 最多保留文件数 | 7 个 | 超出后自动清理最旧的文件 |
| 保留天数 | 7 天 | 超期旧日志在启动、跨天或修改设置时清理 |

- 日志行格式：`2026-12-19T13:34:04.835+08:00 [DEBUG] [ui] 关闭设置界面 {"changed":[...]}`，
  级别 `ERROR / WARN / INFO / DEBUG`，按级别与分类过滤。
- 显式记录的关键事件：启动（版本/Electron/Chromium/Node/系统）、窗口创建、平台切换与视图创建、
  页面加载失败、独立视频窗口与链接分流、下载结果、存图、优酷保活恢复结果、退出前缓存统计等。
- 原有 `console.log('[precache] …')` 之类的调用由主进程在 `logger.init()` 时接管：终端照常输出，
  同时按标签自动归到对应分类（`precache`→缓存、`douyin-boost`/`youku-keep`→平台增强、
  `uncaught`/`child-gone` 等→异常）。
- 设置里可「打开日志目录」「导出日志…」（合并成一个 txt）「复制诊断信息」（版本、配置、缓存状态、
  最近 60 行日志）「清空日志」。
- 隐私约定：不记录 cookie、密码等凭据；主进程写日志时 URL 只保留 `origin + pathname`（去掉可能带签名
  token 的 query）；导出/复制都只在本机操作。

### 6.7 关于与维护（1.6.7）

- 版本信息：聚看版本、Electron、Chromium、系统平台。
- 「打开目录」：设置与日志目录 `~/.jukan/`；应用数据目录 `~/.config/jukan/`。
- 「恢复默认设置」：重置通用/播放/缓存开关（`hardwareDecode`、`videoPopup`、`closeToTray`、`minimizeToTray`、`autostart`、`startPlatform`、`precache`、`preventSleep`），同时关闭开机自启并解除暂停采集；
  **保留**自定义缓存目录与 `lastPlatform`，不退出登录、不删缓存/日志。

## 七、二次开发

### 1) 直接运行源码（调试）

```bash
cd /path/to/video-hub
# 用随包运行时（已安装 deb 时）：
/opt/jukan/electron/electron . --disable-gpu-sandbox --no-sandbox
# 或者用自己安装的 Electron：
npx electron .
```

常用调试环境变量（`main.js`）：

| 变量 | 作用 |
|---|---|
| `HUB_START=<平台id>` | 启动时直接进入指定平台（如 `douyin`、`iqiyi`） |
| `HUB_FAILTEST=1` | 让腾讯视图故意加载不存在的域名，验证失败页 |
| `HUB_SHOT=/tmp/x.png` + `HUB_SHOT_DELAY=15000` | 延迟截图（UI + 页面） |
| `HUB_DUMP=1` | 把顶栏结构（平台图标）读回控制台 |
| `HUB_OPEN_SETTINGS=1` | 启动后自动打开设置界面（配合 `HUB_SHOT` 截图/调试） |

### 2) 打包 deb

```bash
cd /path/to/video-hub
bash build/build-deb.sh 1.6.7
# 产物：build/jukan_1.6.7_amd64.deb
```

`build-deb.sh` 会按顺序找 Electron 运行时：环境变量 `SRC_ELECTRON` → 源码包自带的 `./electron/` →
本机 `/opt/jukan/electron` → 旧环境 B站运行时。发布版源码 ZIP 已随附 `electron/`（约 274MB），
解压即可直接打包，无需另装任何依赖（只要系统有 `dpkg-deb`）。

注意：`build-deb.sh` 里的 `build/stage` 是**就地覆盖、不删目录**。如果删除了某个平台/
某个资源文件，要先把 `build/stage/opt/jukan/app/` 里的旧副本删掉再重打，否则残留文件
会再次进包（例如之前移除网易云后的 `platforms/netease`、`assets/icons/netease.png`）。
脚本还会把 `docs/` 拷到 `/opt/jukan/app/docs/`，并拷一份到 `/usr/share/doc/jukan/`。

### 3) 修改或新增平台

1. `src/channels.js` 的 `PLATFORMS` 加一项：
   ```js
   someid: {
     id: 'someid', name: '显示名', brand: '#rrggbb',
     home: 'https://...', partition: 'persist:someid',
     channels: { 推荐: 'https://...', ... },
     navPriority: [...], // 仅当该平台槽位不满 7 格时需要补位
   }
   ```
   `navFor` / `coverage` / `splitNav` 会自动纳入；顶栏槽位不足时用 `navPriority` 补齐。
2. `platforms/<id>/config.json` 与 `README.md`（可仿照现有平台）；并在
   `platforms/index.js` 的 `IDS` 登记（若频道表 id 与文件夹名不同，类似 `bili` → `bilibili`，
   加到 `DIR_ALIAS`）。
3. `ui/app.js` 的 `ICONS` 加图标映射；把图标放进 `assets/icons/`。
4. 有专属增强时，在 `main.js` 的 `getView(id)` 里按 `id` 精确判断挂载，避免影响其他平台；
   session 级监听必须幂等（参考 `attachDownloads` 的 `ses.__jukanDownloads` 标记、
   `iqiyi-patch.js` 的安装标记）。
5. 打包前跑语法检查与自测：
   ```bash
   for f in main.js src/*.js platforms/index.js platforms/douyin/boost.js ui/app.js; do node --check "$f"; done
   node platforms/douyin/selftest.js   # 24 项
   ```

### 4) 改动边界（项目约定）

- 只针对某平台的优化，不要改公共切换/窗口逻辑；公共改动只加稳定性、不改其他平台行为。
- 平台配置放 `platforms/<id>/`，不要把可调参数写死在主进程里。
- 不引入破解、去广告、绕过会员/DRM 或代理功能。

## 八、常见问题

- **安装时报依赖不满足**：`sudo apt -f install` 自动补齐。
- **启动报 SUID sandbox 错误**：安装脚本会设置 `chrome-sandbox` 权限；若手动解压运行，
  启动器检测到没有 setuid 位时会自动退回 `--no-sandbox`。
- **窗口开了不显示**：已内置三重兜底；仍异常时可删除 `~/.config/jukan/winstate.json`
  重置窗口几何后重试。
- **某平台白屏/加载失败**：页面右上有错误页，确认后点「刷新」或「首页」按钮重试；
  也可右键页面 → 刷新 / 切换到其他平台再切回（会自动 reload）。
- **抖音存图失败**：打开 `platforms/douyin/config.json` 的 `diagnosticLog.enabled=true`，
  重试一次后查看 `~/.jukan/logs/` 里的失败原因（平台增强分类）。
- **登录态丢失**：登录数据在各平台独立分区（`~/.config/jukan/Partitions/`）；
  清除该目录会需要重新登录。切平台会重载页面但不会清除分区 cookie。
- **程序出问题想反馈**：顶栏齿轮 → 设置 → 「复制诊断信息」或「导出日志…」；也可以在设置里
  把记录级别临时调到「调试」复现一次。日志文件只在隐藏目录 `~/.jukan/logs/`，不会上传。

## 九、致谢与许可

完整借鉴来源与声明见同目录 `CREDITS.md`。
本项目为非官方个人聚合外壳，不包含任何平台的私有代码；随包分发的 Electron 运行时
遵循其各自开源许可（MIT / BSD 等）。
