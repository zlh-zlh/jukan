# 聚看 Jukan 2.0.8

七平台合一的 Windows 桌面播放器外壳：腾讯视频、爱奇艺、优酷、哔哩哔哩、抖音、芒果TV、央视频。基于 Electron 45，零运行期依赖。

旧版（1.7.4，Linux 五平台版）源码保存在 [`v1.7.4/`](v1.7.4/)。

## 功能

- 单层顶栏 + 平台页签，独立视频窗播放，播放状态机与续播提示
- 收藏页：与平台页签同列，全局收藏按钮，按平台原分类归组，可手动改分类；收藏永久保留
- 播放进度保留最近 7 天，满 7 天自动清理
- 页内自绘收藏按钮：视频页浮现，网页全屏 / 窗口全屏时挂入全屏层，静止数秒自动隐去
- 图文原图下载：抖音、哔哩哔哩（多图选图、原图序号保留、保存目录可选），哔哩哔哩解除复制限制
- 老片画质增强：只对低分辨率片源叠加 CSS 滤镜锐化/对比度，原视频直通渲染，不插覆盖层，设置里可关
- 默认解除网页静音（可在设置里改回默认静音）
- 用户脚本、日志查看、功耗策略、老板键等全局热键
- 清单式卸载：安装时写 `install-manifest.json`，卸载按清单清理，支持保留/清除用户数据

## 目录结构

```
src/main/        主进程：窗口、平台宿主、播放器、下载、收藏、设置、日志、卸载
src/preload/     隔离世界 preload：media-agent、shell、页内收藏按钮、画质增强
src/renderer/    壳层界面（顶栏、设置、收藏、日志、用户脚本、续播提示）
src/shared/      共享契约、设置 schema、收藏分类、热键、功耗策略
platforms/<id>/  平台包：tencent / iqiyi / youku / bili / douyin / mgtv / ysp
platforms/*/inject/  页面注入脚本（广告暂停、图片采集、复制解锁等）
tests/           单元、契约、架构、端到端与界面模拟测试
scripts/         图标套件生成器
assets/ build/   品牌与图标资源
v1.7.4/          旧版源码（Linux 五平台版）
```

## 运行与测试

需要本机有 Electron 45 运行时（`npm start` 调用 `electron .`，未装可 `npx electron .`）。

```
npm start          # 启动
npm test           # 单元 + 契约 + 架构测试
npm run e2e        # 端到端测试（本地夹具页面）
npm run sim        # 界面模拟测试
```

`tests/` 下另有 `youku-live-check.mjs`、`tencent-live-check.mjs`、`tencent-login-check.mjs`，用于对真实站点做验证，需要网络。

## 说明

本项目仅作个人学习与技术研究用途，所有网页内容版权归各平台所有。
