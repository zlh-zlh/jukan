# 聚看 Jukan · 安装与二次开发说明

> 本文档随安装包分发，位置：`/usr/share/doc/jukan/README.md` 与 `/opt/jukan/app/docs/README.md`。
> 对应版本：聚看 1.7.4（2026-12-22）。致谢与借鉴来源见同目录 `CREDITS.md`。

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
sudo apt install ./jukan_1.7.4_amd64.deb
# 或者
sudo dpkg -i jukan_1.7.4_amd64.deb && sudo apt -f install
```

- 架构：amd64；主要依赖：GTK3、NSS、GBM、ALSA、X11 相关库（见 `dpkg-deb -I` 的 Depends）。
  安装时 `apt` 会自动补齐；若 `dpkg -i` 报缺依赖，执行 `sudo apt -f install`。
- 启动：应用菜单里的「聚看」，或终端执行 `jukan`。
- 卸载：`sudo apt remove jukan`。用户数据目录不会被自动删除，见下。
- Windows：GitHub Releases 提供 1.7.3 的 `jukan-1.7.3-win-x64-setup.exe`（NSIS 安装包）、
  `jukan-1.7.3-win-x64-portable.exe`（便携版）与 `jukan-1.7.3-win-x64.zip`（解压即用）；
  1.7.4 的 Windows 源码与 Linux 同一份，用根目录 `electron-builder.yml` 构建（`npm install && npm run dist:win`），
  产物在 `out/`：NSIS 安装包、便携版 exe 与 zip，文件名形如 `jukan-<版本>-win-x64-setup.exe`。

### 用户数据位置

| 内容 | 位置 |
|---|---|
| 应用数据目录（Electron `userData`） | `~/.config/jukan/`（含各平台登录态分区 `Partitions/`） |
| 窗口尺寸/位置/最大化 | `~/.config/jukan/winstate.json` |
| **日志目录（隐藏目录，所有平台统一收集）** | `~/.jukan/` |
| 应用设置（硬件解码/显卡/低资源/独立视频窗口/托盘/续播/热键/客户端跳转/缓存与存图目录） | `~/.jukan/settings.json`（权限 600） |
| 本地中心：待看清单 | `~/.jukan/watchlist.json`（权限 600，上限 300 条） |
| 本地中心：观看记录（续播进度） | `~/.jukan/history.json`（权限 600，上限 400 条） |
| 本地中心：下载台账 | `~/.jukan/downloads.json`（权限 600，上限 80 条；退出时未完成的任务下次启动标为「已中断」） |
| 日志设置（开关/级别/分类/文件保留） | `~/.jukan/logging.json`（权限 600） |
| 运行日志（按天滚动，单文件超限自动分号） | `~/.jukan/logs/jukan-YYYY-MM-DD.log`（权限 600） |
| 抖音存图诊断日志（需开开关） | 并入统一日志 `~/.jukan/logs/`（平台增强分类） |
| 素材预缓存（上次界面加载过的图片） | 默认 `~/.config/jukan/asset-cache/`（`preload/` 上次素材，`session/` 本次新采集），可在设置里改到其他目录 |
| 优酷验证状态快照（cookie，含 x5sec） | `~/.config/jukan/youku-session.json`（权限 600，仅本机） |
| 存图与下载目录（默认） | `~/图片/聚看/<平台名>/`（即 `app.getPath('pictures')/聚看/<平台>`，可在设置 → 缓存里改） |
| Linux 协议接管桌面项 | `~/.local/share/applications/jukan-url-handlers.desktop`（NoDisplay 专用项） |
| Linux 协议接管前的原默认程序备份 | `~/.config/jukan-url-handlers.backup.json`（关闭接管时恢复并删除） |
| Windows 协议接管 | `HKCU\Software\Classes\<协议>`（`tencentvideo`、`qqlive`、`iqiyi`、`qiyi`、`youku`、`bilibili`、`douyin`、`snssdk1128`、`aweme`） |

> 说明：`~/.config/jukan` 的具体目录名取决于 Electron 的 `app.getName()`，正常安装后即 `jukan`。

## 三、目录结构

```
/opt/jukan/
├── electron/                # 随包分发的 Electron 运行时（约 274MB）
├── app/
│   ├── main.js              # 主进程：窗口、WebContentsView、下载/存图、本地中心/续播、迷你条、老板键、托盘、IPC
│   ├── preload.js           # 主窗口 UI 的受控桥接
│   ├── package.json
│   ├── electron-builder.yml # Windows 打包配置（仅仓库根目录，进包时不带）
│   ├── src/
│   │   ├── channels.js      # 五个平台的元数据与链接表
│   │   ├── iqiyi-patch.js   # 爱奇艺专属：请求修正 / cookie 保活 / 快照脚本
│   │   ├── winstate.js      # 窗口状态持久化 + 显示三重兜底
│   │   ├── app-settings.js  # 应用设置（含关闭显卡加速与硬件解码互斥规则）
│   │   ├── hwdecode.js      # 硬件解码启动开关 + VA-API / Windows 显卡探测
│   │   ├── perf-mode.js     # 低资源模式识别与 Chromium 启动开关
│   │   ├── media-center.js  # 待看清单 / 观看记录 / 下载台账（纯 Node，原子写）
│   │   ├── download-center.js  # 下载任务运行态：暂停 / 继续 / 取消
│   │   ├── client-jump.js   # 私有协议翻译 + 协议注册（Windows 注册表 / Linux mimeapps）
│   │   ├── client-jump-page.js  # 注入页面的客户端跳转守卫（隐藏入口 + 拦截点击）
│   │   ├── asset-cache.js   # 素材预缓存：轮转清理 / 采集 / 本地协议 / 注入 / 低资源节流
│   │   ├── asset-collect-preload.js  # 视图只读 preload：上报界面里显示过的图片
│   │   ├── preload-minibar.js  # 迷你播放条 preload
│   │   ├── preload-resume.js   # 续播提示小窗 preload
│   │   └── logger.js        # 日志收集：级别/分类/滚动清理/console 接管/导出诊断
│   ├── ui/                  # 顶栏 / 设置 / 本地中心（index.html / style.css / app.js）
│   │   └── minibar.html · resume.html  # 迷你播放条与续播提示小窗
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
   落盘目标优先取设置里的「存图与下载目录」（`saveDir`，默认 `~/图片/聚看/<平台名>/`）；
   每个下载任务经 `download-center.js` 登记到 `media-center`，供本地中心暂停 / 继续 / 取消 / 移除。
6. **托盘驻留**：默认点 × 不退出，隐藏到托盘继续播放；托盘菜单「退出」才是真退出。
   设置里可关掉「关闭时收进托盘」（点 × 直接退出）、开启「最小化时收进托盘」「启动时收进托盘」。
   单实例锁：重复启动只把原窗口叫回前台；第二次启动带 `--platform=`、`--open-library`、`--minibar`
   或私有协议 URL 时由 `handleSecondArgs` 路由；首次启动的私有协议 URL 在界面就绪后处理。
7. **公共稳定性**：`winstate.js` 记住窗口几何；`revealWhenReady` 用
   `ready-to-show` + `did-finish-load` + 超时三重兜底避免 Linux 下窗口不显示。
8. **素材预缓存**（`src/asset-cache.js` + `src/asset-collect-preload.js`）：
   - 目的：彻底杀掉后台再启动时，界面上次加载过的封面/缩略图先拿本地缓存顶上，减少空白等待；
   - 采集：视图/独立窗口挂只读 preload，页面里尺寸 ≥48px 的 `<img>` 加载成功后上报 URL，
     主进程用该平台自己的 session 取回图片写入 `asset-cache/session/<平台>/` 并写 manifest
     （只缓存界面里实际显示过的素材，单张 3MB 内、每平台最多 180 张 / 40MB，超出淘汰最旧）；
   - 使用：启动时把上次的 `session/` 提升为 `preload/`；页面 `dom-ready` 时注入脚本，把命中
     映射的 `<img>` 先指向 `jukan-precache://<平台>/<文件>` 本地协议，加载失败自动还原原地址；
   - 清理：每次启动把旧的 `preload/` 与空的 `session/` 先改名成 `.trash-*`（同盘改名毫秒级），
     12～25 秒后在后台异步删除，不挡冷启动；manifest 合并写（1.8～4 秒一次），信任 manifest 不逐个 stat；
   - 低资源节流（1.7）：低资源模式下并发降到 1、每张图间隔 450ms、冷启动先 `hold()` 8～12 秒；
     主窗口隐藏到托盘时 `setActive(false)` 暂停预取，回到前台恢复；页面隐藏时 preload 不扫描。

9. **优酷验证状态保活**（`platforms/youku/session-keep.js`，只作用于 `persist:youku`）：
   - 优酷视频页（`v.youku.com`）的风控凭证 `x5sec` 是 host-only 且只存 30 分钟，
     实测从首页进视频页经常被跳到「请验证后继续」；
   - 启动时在首次加载优酷前恢复 `~/.config/jukan/youku-session.json` 里的 cookie 快照
     （含会话 cookie）；运行中每次 cookie 变化 + 15 秒心跳落盘，退出同步兜底；
   - 一旦出现 `x5sec`，复制成 `.youku.com` 域 cookie 让 www/v 等子域共用，浏览器侧有效期延到 180 天；
   - 边界：实测优酷服务端只认 `x5sec` 签发后约 30 分钟，超过后仍会重新出滑块（通过后自动换新凭证）。
     本模块做到的是「30 分钟有效期内跨子域、跨重启、跨切平台不再重复验证」，不伪造不绕过验证本身。

10. **客户端跳转接管**（`src/client-jump.js` + `src/client-jump-page.js`，1.7）：
    - 页面脚本：MutationObserver 增量扫描 + 低频兜底，隐藏「打开客户端 / 下载客户端 / APP 内打开」入口，
      点击此类按钮或 `tencentvideo://`、`iqiyi://`、`youku://`、`bilibili://`、`snssdk1128://` 等链接时拦下，
      通过 `window.open('https://jukan.invalid/client-jump?u=...')` 交给主进程；页面隐藏时暂停扫描；
    - 翻译（`translateClientUrl`）：把私有协议里的 vid / cid / BV 号 / 弹层 id 翻回对应平台的 https 视频页，
      翻不出来也拦截、不放去拉起官方客户端；
    - 协议注册（`registerProtocols`）：Windows 写 `HKCU\Software\Classes`（覆盖官方客户端在 HKLM 的注册）；
      Linux 写 `~/.local/share/applications/jukan-url-handlers.desktop` 并在 `~/.config/mimeapps.list`
      的 `[Default Applications]` 里把 9 个 `x-scheme-handler/*` 指向它，同时把原来的默认程序备份到
      `~/.config/jukan-url-handlers.backup.json`，关闭接管时删除桌面项并恢复原默认程序；
    - 外部拉起：`process.argv` 中的私有协议 URL 在首屏就绪后打开；应用已运行时由 `second-instance` 转交。
11. **本地中心 / 续播 / 下载台账**（`src/media-center.js`、`src/download-center.js`，1.7）：
    - `canonicalKey(platform, url)` 把各平台视频 URL 归一成稳定 key（腾讯 cover/vid/cid、爱奇艺 `v_xxx`、
      优酷 `id_xxx`/vid、B站 BV/av/ep、抖音 video/note/modal_id），去掉跟踪参数；
    - 待看清单 `watchlist.json`（上限 300）、观看记录 `history.json`（上限 400，进度只增不减，
      回看开头且上次接近结尾时允许重新计）、下载台账 `downloads.json`（上限 80）；
    - 写入策略：内存修改 + 1.8～3 秒合并落盘（退出前 `flushAll`），单文件先写 `.tmp` 再 rename 原子替换；
      下载进度 1.2 秒合并一次；
    - 下载中断处理：启动加载时把 `progressing`/`paused`（没有对应 DownloadItem 的僵尸任务）立即标成
      `interrupted` + `stale: true` 并写回磁盘，界面只提供「移除 / 文件夹」，不再出现无法操作的暂停/继续；
    - 轮询：每 5 秒（低资源 8 秒）读取当前可见视图或独立视频窗里的 `<video>` 状态，用于记录进度、
      迷你条与媒体键；主窗收进托盘/最小化后只对仍在后台播放的页面继续轮询；隐藏的视图、设置/本地中心
      打开时以及老板键隐身期间不轮询；
    - 续播：打开视频页并加载完成后，若记录进度 ≥15 秒且未接近结尾，弹出小型提示窗（继续观看 / 从头播放，
      16 秒自动消失）；从本地中心点「继续看」时直接跳到上次位置。
12. **迷你播放条 / 老板键 / 全局热键 / 跳转列表**（1.7）：
    - 迷你条是无边框置顶小窗（`ui/minibar.html` + `src/preload-minibar.js`），只暴露 `state / togglePlay /
      toggleMute / showMain / close`，IPC 校验 sender 必须是迷你条自己的 webContents；
    - 老板键记录隐身前的可见窗口、正在播放的页面与原本静音的页面，隐藏全部窗口、暂停并静音，恢复时原样还原；
    - 全局热键 `Ctrl+Alt+H`（老板键）、`Ctrl+Alt+M`（迷你条）、`MediaPlayPause`；可在设置里整体关闭，
      注册失败的项在设置页提示；`will-quit` 时 `unregisterAll`；
    - Windows 跳转列表：五个平台任务（`--platform=<id>`）+「待看与下载」（`--open-library`）。
13. **低资源模式与冷启动**（`src/perf-mode.js`，1.7）：
    - `lowSpecMode: auto` 时 CPU ≤ 4 核或内存 < 8GB（或 `JUKAN_LOW_SPEC=1`）视为低配；
    - Windows 低配加 `--renderer-process-limit=4`；预取并发/间隔、轮询间隔、协议注册与跳转列表的延迟、
      预缓存清理延迟都按低配放宽；高配机器保持 Chromium 默认行为。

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

## 六、设置界面（1.6.4 日志 → 1.6.5 收进 `~/.jukan/` → 1.6.6 播放/账号/缓存 → 1.6.7 分类页签 → 1.7 桌面体验选项）

顶栏右侧齿轮按钮打开「设置」。1.6.7 起参考各家视频客户端（爱奇艺：基本/下载/其他/播放/高级/热键；
腾讯、优酷：播放设置/下载设置/常规；B站：播放设置/退出登录），改为**左侧分类页签 + 右侧内容**：
**通用 / 播放 / 缓存 / 账号 / 快捷键 / 日志 / 关于**，底部固定显示保存位置与操作提示。
1.7 在对应页签里补了启动收托盘、客户端跳转、高性能显卡、关闭显卡加速、低资源模式、记住播放进度、
存图与下载目录、全局热键等开关；1.7.4 修正了关闭显卡加速与硬件解码可同时开启的矛盾。
应用设置写入 `~/.jukan/settings.json`，日志设置写入 `~/.jukan/logging.json`，修改**立即生效**
（硬件解码 / 显卡 / 低资源模式需重启）；日志文件在 `~/.jukan/logs/`（家目录下隐藏目录，权限 600，纯本地、不联网）。
所有平台（腾讯/爱奇艺/优酷/B站/抖音）的日志——包括各平台增强产生的日志——都统一收集到这里，不再另建零散日志文件。

### 6.1 通用（1.6.7 / 1.7）

| 设置项 | 默认 | 说明 |
|---|---|---|
| 启动时打开 | 上次停留的平台 | 可选 上次停留 / 腾讯 / 爱奇艺 / 优酷 / B站 / 抖音；每次切换平台会把平台 id 记到 `lastPlatform`；优先级：`--platform=` > `HUB_START` > 固定平台 > 上次平台 |
| 开机自动启动 | 关 | Linux 写入 `~/.config/autostart/jukan.desktop`（`Exec=/usr/bin/jukan`，开发运行时为 Electron 启动命令），启动时按设置自动同步/清理该文件；Windows/macOS 用系统登录项 |
| 关闭时收进托盘 | 开 | 关掉后点窗口 × 直接退出 |
| 最小化时收进托盘 | 关 | 点最小化不占任务栏，从托盘图标恢复 |
| 启动时收进托盘 | 关 | 打开聚看时不弹主窗口直接驻留托盘（开机自启也一样）；`--show`、`HUB_SHOT`、设置页重启后仍正常显示 |
| 屏蔽客户端跳转 | 开 | 隐藏「打开客户端 / 下载客户端 / APP 内打开」入口，拦截私有协议并改由聚看打开；同时注册系统协议关联（Windows 注册表 / Linux mimeapps.list），关闭时解除并恢复原默认程序 |

### 6.2 播放（1.6.6 / 1.6.7 / 1.7）

| 设置项 | 默认 | 说明 |
|---|---|---|
| 硬件解码 | 自动（推荐） | 自动 = Electron/Chromium 默认（检测到 VA-API / D3D11 就硬解）；强制开启 = 加 `--ignore-gpu-blocklist` 与 `--enable-features=VaapiVideoDecoder,AcceleratedVideoDecodeLinuxGL`（Windows 为 `PlatformHEVCDecoderSupport`）；关闭 = 加 `--disable-accelerated-video-decode` 退回软解。**重启生效**，界面显示 `video_decode`、VA-API 探测（libva / VA 驱动 / `/dev/dri` 渲染节点）或 Windows 显卡列表 |
| 优先使用高性能显卡 | 关 | 仅 Windows 显示；双显卡机器加 `--force_high_performance_gpu`，让解码与网页合成走独显；重启生效 |
| 关闭显卡加速（兼容老显卡） | 关 | 调 `app.disableHardwareAcceleration()`，老核显 / 坏驱动卡顿花屏时兜底；**开启后硬件解码强制为 off、高性能显卡开关一并关闭（互斥）**，后端在 `app-settings.js` 里强制保证；重启生效 |
| 低资源模式 | 自动（推荐） | 自动 / 开启 / 关闭；4 核及以下或内存 < 8GB 自动启用，限制渲染进程数量、放缓预取与扫描；重启生效 |
| 播放时阻止息屏 | 开 | 监听各视图/视频窗口的 `media-started-playing` / `media-paused`，有视频在播就持有 `powerSaveBlocker('prevent-display-sleep')`，全部暂停或销毁后释放（1.6.7） |
| 独立视频窗口 | 开 | 关掉后各平台点击视频都在当前界面内打开；抖音始终不弹独立窗口 |
| 记住播放进度 | 开 | 记录本机观看进度，再次打开同一视频提示续播（1.7） |

> 画质、倍速、弹幕、字幕等由各家网页播放器自己提供（播放器右下角齿轮 / 更多播放设置），聚看不重复造一套；
> 切到别的平台时聚看会自动暂停上一家的声音。

**硬件解码跨机器可用性**：
- Linux 走 Chromium 自带的 VA-API（GPU 进程 `VaapiVideoDecoder` → `libva` / `libva-drm` → 厂商 VA 驱动 → `/dev/dri/renderD128`）。
  deb 的 `Recommends` 已列出 `libva2`、`libva-drm2` 以及 `mesa-va-drivers | intel-media-va-driver | i965-va-driver | libva-nvidia-driver`，
  在干净系统上 `apt install ./jukan_*.deb` 会自动带上；AMD/Intel 由 Mesa/厂商驱动提供，NVIDIA 需 `libva-nvidia-driver`。
- 本机实测（Electron 45.5.0 / Chromium 156，AMD 780M + RX 7600）：默认「自动」无需任何参数即 `video_decode: enabled`；
  「关闭」实测变为 `disabled_software`；「强制开启」实测 `enabled`。
- Windows 走 D3D11 解码，默认加 `--disable-gpu-sandbox`（参考优酷 Windows 客户端做法），自动档另加
  `--ignore-gpu-blocklist` 与 `PlatformHEVCDecoderSupport` 以启用系统 HEVC 硬解；未在 Windows 真机逐项复测。
- 若某台机器仍显示软解：先看设置里「硬件解码」下方的状态提示——缺 `libva`、缺 VA 驱动或没有 `/dev/dri/renderD*`
  会直接写出来；补装对应驱动包后重启聚看即可，必要时选「强制开启」。
- 互斥关系：关闭显卡加速时整条 GPU 路径都不初始化，硬件解码 select 在界面上禁用并显示为「关闭（软解）」；
  改回「强制开启」会自动取消「关闭显卡加速」。

### 6.3 缓存（1.6.6 / 1.6.7 / 1.7）

- **启用素材预缓存**（1.6.7）：关闭后立即暂停采集并停止注入（`assetCache.pause()`），已有缓存保留；重新打开即刻恢复。
- **素材预缓存目录**：默认 `~/.config/jukan/asset-cache/`，可「更改目录…」选到其他磁盘；切换时自动把现有缓存复制过去并删除旧目录，
  设置保存在 `~/.jukan/settings.json` 的 `cacheDir`，下次启动直接使用新目录。
- **存图与下载目录**（1.7）：另存图片、图集、网页触发的下载与快照都放这里，按平台分子文件夹；
  默认 `~/图片/聚看`，可「更改目录…」「打开目录」「恢复默认」，保存在 `saveDir`（空串 = 默认）。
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

### 6.5 快捷键（1.6.7 / 1.7）

- `Alt + 1…5`：切换平台（顺序：腾讯 / 爱奇艺 / 优酷 / B站 / 抖音；主窗口和平台页面内都生效，`before-input-event` 拦截）。
- `Ctrl + Shift + S`：保存鼠标所指图片到存图目录（默认 `~/图片/聚看/<平台>/`）。
- `Esc`：关闭设置面板 / 本地中心。
- **全局热键**（1.7，聚看在后台也生效，可在设置里整体关闭）：
  - `Ctrl + Alt + H`：老板键，隐藏全部窗口、暂停并静音，再按恢复；
  - `Ctrl + Alt + M`：显示 / 隐藏迷你播放条；
  - 媒体播放键 `MediaPlayPause`：播放 / 暂停当前视频。
  - 注册失败（被其它软件占用）的项在设置页「未注册（被占用）」处列出；退出时统一注销。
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

### 6.7 关于与维护（1.6.7 / 1.7）

- 版本信息：聚看版本、Electron、Chromium、系统平台。
- 「打开目录」：设置与日志目录 `~/.jukan/`（settings.json、logging.json、logs/、watchlist.json、history.json、downloads.json）；应用数据目录 `~/.config/jukan/`。
- 「恢复默认设置」：重置通用 / 播放 / 缓存 / 快捷键等全部开关（含 `hardwareDecode`、`preferHighPerfGpu`、`disableGpu`、`lowSpecMode`、`videoPopup`、`closeToTray`、`minimizeToTray`、`startMinimized`、`autostart`、`startPlatform`、`precache`、`preventSleep`、`autoResume`、`globalHotkeys`、`clientJump`），
  同时关闭开机自启、解除预缓存暂停、按默认重新注册 / 解除协议关联、重同步全局热键；
  **保留**自定义缓存目录 `cacheDir`、存图与下载目录 `saveDir` 与 `lastPlatform`，不退出登录、不删缓存/日志。

## 七、1.7 新增：本地中心与桌面体验

### 7.1 本地中心（顶栏书签图标 / 托盘菜单）

- **待看清单**：视频页右键「加入待看清单」或面板「把当前页加入待看」；条目显示平台、标题、加入时间，
  可打开（`library:open`，视频页按设置进独立窗口或当前视图）、移除、清空。
- **观看记录**：由播放轮询自动记录（仅 `looksLikeVideo` 的具体视频页、时长 > 5 秒、进度 ≥ 3 秒），
  显示进度条、看到的位置与更新时间；可单条删除或清空；点「继续看」自动跳到上次位置。
- **下载**：网页下载与另存图片统一登记；进行中显示进度条、百分比与速度，支持暂停 / 继续 / 取消；
  完成后可打开文件或所在文件夹；结束后可移除；「清除已结束」一次性清理完成 / 取消 / 失败 / 中断的记录。
  聚看退出时未下完的任务，下次启动立刻标为「已中断（上次退出时任务未完成，无法继续）」并落盘，可移除后重下。
- 面板打开期间每秒刷新一次，只渲染变化的内容（签名对比）；关闭面板后停止刷新。
- 数据文件都在 `~/.jukan/`，原子写（`.tmp` → rename），上限：待看 300、记录 400、下载 80。

### 7.2 续播提示

- 设置 → 播放「记住播放进度」（`autoResume`，默认开）关闭后不再弹提示（已有记录保留）。
- 触发条件：视频页加载完成、视频元素可用、记录进度 ≥ 15 秒且距结尾 ≥ 8 秒；弹出 392×92 无边框置顶小窗
  （`ui/resume.html`），显示「继续观看」与「从头播放」；16 秒不操作自动关闭。
- 「继续观看」通过 `seekWcTo` 设置 `<video>.currentTime` 并尝试播放（多次重试，自动避开片尾 2 秒）。
- 从本地中心点「继续看」时通过 `autoResumeOnce` 直接跳进度，不再重复弹提示。

### 7.3 迷你播放条与老板键

- **迷你播放条**（`ui/minibar.html`，默认 372×58，屏幕右下角、置顶、不占任务栏）：
  显示当前平台、片名、时间进度与进度条；播放 / 暂停、静音 / 取消静音、显示主窗口、关闭。
  可通过 `Ctrl+Alt+M`、托盘菜单、设置页按钮或 `--minibar` 打开。
- **老板键**（`Ctrl+Alt+H`）：记录当前可见窗口、正在播放的页面、我们加过静音的页面 → 暂停全部音视频并静音 →
  隐藏主窗 / 视频窗 / 迷你条 → 托盘提示改为「隐身中」；再按或托盘点击恢复：显示原窗口、解除我们加的静音、
  恢复原先在播的页面。隐身期间媒体轮询跳过，不产生后台唤醒。
- 两个窗口都用独立的最小 preload（`src/preload-minibar.js`、`src/preload-resume.js`），
  `sandbox: true`，IPC 只接受对应窗口 sender 的消息。

### 7.4 客户端跳转接管

- 默认开启（`clientJump`）。页面侧：隐藏明显的「打开/下载/安装/前往/跳转/使用/启动 客户端/APP」按钮，
  拦截私有协议链接与上述按钮点击（提示「已经在聚看里了，不用跳客户端」），不误伤正常内容链接。
- 翻译规则：`tencentvideo://`/`qqlive://`、`iqiyi://`/`qiyi://`、`youku://`、`bilibili://`、`douyin://`/`snssdk1128://`/`aweme://`
  解析 query 或协议体里的 id（腾讯 cover/cid + vid、爱奇艺 `v_xxx`、优酷 vid / `v_show/id_xxx`、
  B站 BV/av/ep/aid/bvid、抖音 video/note/aweme id / modal_id），拼回网页地址；协议里直接夹 http(s) 地址时取该地址。
- 系统关联：
  - Windows：`app.setAsDefaultProtocolClient` / `removeAsDefaultProtocolClient`，已指向聚看时跳过，减少注册表写入；
  - Linux（1.7.4 补全）：写 `~/.local/share/applications/jukan-url-handlers.desktop`（`NoDisplay=true`，
    `Exec=/usr/bin/jukan %u`，开发运行时为当前 Electron + 应用目录并沿用 `--no-sandbox` 等参数），
    改 `~/.config/mimeapps.list` 的 `[Default Applications]`，只动这 9 个 `x-scheme-handler/*`，其它类型与段原样保留；
    接管前把原本的默认程序备份到 `~/.config/jukan-url-handlers.backup.json`，关闭时删除桌面项并恢复；
    写完后调用 `update-desktop-database -q ~/.local/share/applications`（缺少该命令也不影响）；
  - macOS 未实现（返回 skipped）。
- 启动 / 二次启动参数里的私有协议 URL 会打开对应平台的视频页（按「独立视频窗口」设置决定弹窗还是在当前视图打开）。
- 注意：Linux 下 `xdg-open` / 桌面环境需要 `update-desktop-database` 刷新缓存后才能识别新关联；
  已实测 `xdg-mime query default x-scheme-handler/tencentvideo` 返回 `jukan-url-handlers.desktop`，关闭后恢复为空 / 原程序。

### 7.5 冷启动与低资源模式

- 低资源模式判定：`lowSpecMode`（自动 / 开 / 关），自动档 CPU ≤ 4 核或内存 < 8GB 触发，`JUKAN_LOW_SPEC=1` 强制触发。
- 低配时的差异：
  - Windows 加 `--renderer-process-limit=4`；
  - 预缓存并发 1、每张间隔 450ms、冷启动 hold 12 秒；旧缓存清理延后 25 秒；manifest 合并写 4 秒；
  - 媒体轮询 8 秒一次（默认 5 秒）；
  - 自启 / 协议 / 热键集成延后 3.5 秒（默认 2.2 秒），跳转列表延后 9 秒（默认 5.5 秒）。
- 默认档（非低配）：预取并发 2、间隔 80ms、hold 8 秒，旧缓存 12 秒后后台清理，manifest 合并写 1.8 秒。
- 启动期工作分区：先建主窗加载界面，再轮转预缓存的旧目录（只改名），优酷保活不阻塞首屏，显卡列表等打开设置页时才采。

### 7.6 Windows 打包

- 唯一配置：仓库根目录 `electron-builder.yml`（`appId: com.jukan.app`，`productName: Jukan`，`electronVersion: 45.5.0`，`asar: false`）。
- 目标：`nsis`（可改安装目录、桌面/开始菜单快捷方式）、`portable`（单文件便携版）、`zip`，均 x64。
- 输出目录 `out/`，产物名 `jukan-${version}-win-x64.${ext}`、`...-setup.${ext}`、`...-portable.${ext}`。
- `package.json` 脚本：`npm run dist:win`（全部目标）、`npm run dist:win:dir`（仅免安装目录）。
- `files` 包含 `main.js`、`preload.js`、`package.json`、`LICENSE`、`docs/`、`src/`、`ui/`、`assets/`、`platforms/`。
- 旧的 `build/build-win.sh`（引用已不存在的 `preload-panel.js`）与 `build/electron-builder-win.yml` 已在 1.7.4 删除。

## 八、二次开发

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
bash build/build-deb.sh 1.7.4     # 不传版本号时读取 package.json 的 version
# 产物：build/jukan_1.7.4_amd64.deb
```

`build-deb.sh` 会按顺序找 Electron 运行时：环境变量 `SRC_ELECTRON` → 源码包自带的 `./electron/` →
本机 `/opt/jukan/electron` → 旧环境 B站运行时。发布版源码 ZIP 已随附 `electron/`（约 274MB），
解压即可直接打包，无需另装任何依赖（只要系统有 `dpkg-deb`）。

注意：`build-deb.sh` 里的 `build/stage` 是**就地覆盖、不删目录**。如果删除了某个平台/
某个资源文件，要先把 `build/stage/opt/jukan/app/` 里的旧副本删掉再重打，否则残留文件
会再次进包（例如之前移除网易云后的 `platforms/netease`、`assets/icons/netease.png`）。
脚本还会把 `docs/` 拷到 `/opt/jukan/app/docs/`，并拷一份到 `/usr/share/doc/jukan/`。

### 3) 打包 Windows（electron-builder，1.7.4 统一）

```bash
cd /path/to/video-hub
npm install            # 安装 electron-builder ^26.18.0（devDependencies）
npm run dist:win       # NSIS 安装包 + 便携版 + zip → out/
npm run dist:win:dir   # 只出免安装目录 out/win-unpacked
```

- 配置只认根目录 `electron-builder.yml`，所有产物名 / 卸载显示名都用 `${version}`，改版本号只改 `package.json`。
- 首次构建会下载 Electron 45.5.0 运行时并解压到系统缓存（约 100MB+），需要网络；
  国内网络慢可给 `npm` / electron-builder 设置镜像环境变量（如 `ELECTRON_MIRROR`）。
- 旧版 `build/build-win.sh` 与 `build/electron-builder-win.yml` 已删除（它们引用了不存在的 `preload-panel.js`）。

### 4) 修改或新增平台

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

### 5) 改动边界（项目约定）

- 只针对某平台的优化，不要改公共切换/窗口逻辑；公共改动只加稳定性、不改其他平台行为。
- 平台配置放 `platforms/<id>/`，不要把可调参数写死在主进程里。
- 不引入破解、去广告、绕过会员/DRM 或代理功能。

## 九、常见问题

- **安装时报依赖不满足**：`sudo apt -f install` 自动补齐。
- **启动报 SUID sandbox 错误**：安装脚本会设置 `chrome-sandbox` 权限；若手动解压运行，
  启动器检测到没有 setuid 位时会自动退回 `--no-sandbox`。
- **窗口开了不显示**：已内置三重兜底；仍异常时可删除 `~/.config/jukan/winstate.json`
  重置窗口几何后重试。
- **启动后没窗口**：检查设置里是否开了「启动时收进托盘」（`startMinimized`），点托盘图标即可唤回；
  命令行加 `--show` 可强制显示。
- **某平台白屏/加载失败**：页面右上有错误页，确认后点「刷新」或「首页」按钮重试；
  也可右键页面 → 刷新 / 切换到其他平台再切回（会自动 reload）。
- **点了「打开客户端」没反应 / 跳回网页**：这是「屏蔽客户端跳转」在起作用；要允许官方客户端拉起，
  在设置 → 通用里关掉它，Linux 下会把协议默认程序恢复为接管前的配置。
- **下载任务显示「已中断」**：上次退出时还没下完，原下载连接已不存在，无法继续；移除记录后重新下载即可。
- **恢复默认设置后目录还在**：自定义缓存目录与存图/下载目录会被保留（属于用户数据位置，不算开关），
  需要改回默认请分别点「缓存目录 / 存图与下载目录」的恢复默认 / 重新选择。
- **抖音存图失败**：打开 `platforms/douyin/config.json` 的 `diagnosticLog.enabled=true`，
  重试一次后查看 `~/.jukan/logs/` 里的失败原因（平台增强分类）。
- **登录态丢失**：登录数据在各平台独立分区（`~/.config/jukan/Partitions/`）；
  清除该目录会需要重新登录。切平台会重载页面但不会清除分区 cookie。
- **程序出问题想反馈**：顶栏齿轮 → 设置 → 「复制诊断信息」或「导出日志…」；也可以在设置里
  把记录级别临时调到「调试」复现一次。日志文件只在隐藏目录 `~/.jukan/logs/`，不会上传。

## 十、致谢与许可

完整借鉴来源与声明见同目录 `CREDITS.md`。
本项目为非官方个人聚合外壳，不包含任何平台的私有代码；随包分发的 Electron 运行时
遵循其各自开源许可（MIT / BSD 等）。
