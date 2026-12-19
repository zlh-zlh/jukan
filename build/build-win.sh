#!/usr/bin/env bash
# 聚看 Jukan —— Windows 免安装版打包（在 Linux 上交叉组装）
#
# 产物：build/win/Jukan-win32-x64/ 以及同名 zip
# 用法：bash build/build-win.sh [版本号]
#
# 说明：这边没有 wine/rcedit，所以不去改 exe 里嵌的图标资源。
# 窗口与任务栏图标由 main.js 里的 BrowserWindow icon 在运行时指定（assets/icons/jukan.ico），
# 资源管理器里 Jukan.exe 的文件图标仍是 Electron 默认原子 —— 要换得在 Windows 上用
# electron-builder 或 rcedit 重打一次，源码包里附了配置。
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
VER=${1:-1.1.0}
ZIP_SRC=${ELECTRON_WIN_ZIP:-/tmp/ewin/electron-win.zip}
OUT=$ROOT/build/win
STAGE=$OUT/Jukan-win32-x64
NAME=jukan-$VER-win-x64

[ -f "$ZIP_SRC" ] || { echo "缺少 Windows 运行时：$ZIP_SRC"; exit 1; }

echo "==> 解出运行时到 $STAGE"
mkdir -p "$STAGE"
unzip -q -o "$ZIP_SRC" -d "$STAGE"

# electron.exe → Jukan.exe（Windows 上双击这个启动）
if [ -f "$STAGE/electron.exe" ]; then
  mv -f "$STAGE/electron.exe" "$STAGE/Jukan.exe"
fi

echo "==> 放入应用代码"
APP=$STAGE/resources/app
mkdir -p "$APP"
cp -a "$ROOT/main.js" "$ROOT/preload.js" "$ROOT/preload-panel.js" "$ROOT/package.json" \
      "$ROOT/src" "$ROOT/ui" "$ROOT/assets" "$APP/"

# 开发用的探针脚本不发布
python3 - "$APP" <<'PY'
import os, sys, glob
for f in glob.glob(os.path.join(sys.argv[1], 'probe-*.js')):
    os.remove(f)
PY

cat > "$STAGE/说明.txt" <<'TXT'
聚看 Jukan —— Windows 免安装版
================================

双击 Jukan.exe 启动。

- 不需要安装，整个文件夹可以随意移动。
- 登录状态、Cookie 存在 %APPDATA%\jukan，删除该目录即可清空所有站点登录。
- 第一次打开某个平台会比之后慢，各家网页的缓存要建一遍。
- 五个平台分别是 腾讯视频 / 爱奇艺 / 优酷 / 哔哩哔哩 / 抖音，
  点顶栏最左侧的图标切换，每个平台各自独立登录。
- 顶栏的播放三角是频道（推荐/电视剧/电影…），最右的 ⋯ 是本平台独有的频道。
- 播放、广告、会员清晰度全部走各家网页自己的逻辑，本程序不介入。

如果启动报「无法定位程序输入点」之类，多半是系统缺少 WebView2 之外的运行库，
Windows 10 1809 及以上、Windows 11 都可以直接跑。
TXT

echo "==> 压缩"
cd "$OUT"
python3 - "$NAME" <<'PY'
import os, sys, zipfile
name = sys.argv[1]
root = 'Jukan-win32-x64'
with zipfile.ZipFile(name + '.zip', 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for dirpath, _dirs, files in os.walk(root):
        for f in files:
            p = os.path.join(dirpath, f)
            z.write(p, p)
print('zip 完成')
PY

echo "==> 完成"
du -sh "$STAGE" "$OUT/$NAME.zip"
