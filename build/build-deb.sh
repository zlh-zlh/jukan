#!/bin/bash
# 把 video-hub 打成 deb：自带 Electron 运行时，不依赖任何已装的视频客户端。
# 用法：bash build/build-deb.sh [版本号]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# 不传版本号时读 package.json，保证包名与程序内显示的版本一致
VERSION="${1:-$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -n1)}"
VERSION="${VERSION:-1.0.0}"
PKG=jukan
APPNAME="聚看"
STAGE="$ROOT/build/stage"
OUT="$ROOT/build/${PKG}_${VERSION}_amd64.deb"

# Electron 运行时的来源（按顺序找第一个可用的）：
#   1) 环境变量 SRC_ELECTRON=/path/to/electron
#   2) 源码包自带的 electron/（发布版 ZIP 里随附一份，解压即可直接打包）
#   3) 本机已安装的 /opt/jukan/electron
#   4) 老环境里 B站客户端带的那一份
if [ -z "${SRC_ELECTRON:-}" ]; then
  for cand in "$ROOT/electron" "/opt/jukan/electron" "/opt/apps/io.github.msojocs.bilibili/files/bin/electron"; do
    if [ -x "$cand/electron" ]; then SRC_ELECTRON="$cand"; break; fi
  done
fi

if [ -z "${SRC_ELECTRON:-}" ] || [ ! -x "$SRC_ELECTRON/electron" ]; then
  echo "找不到 Electron 运行时：${SRC_ELECTRON:-（未找到）}" >&2
  echo "可用 SRC_ELECTRON=/path/to/electron bash build/build-deb.sh 指定" >&2
  exit 1
fi
echo "==> Electron 运行时来源：$SRC_ELECTRON"

echo "==> 准备 $STAGE（就地覆盖，不删目录）"
mkdir -p "$STAGE"/DEBIAN \
         "$STAGE/opt/$PKG/app" \
         "$STAGE/usr/bin" \
         "$STAGE/usr/share/applications" \
         "$STAGE/usr/share/pixmaps" \
         "$STAGE/usr/share/doc/$PKG"

echo "==> 拷贝应用代码"
cp -a "$ROOT/main.js" "$ROOT/preload.js" "$ROOT/package.json" \
      "$ROOT/src" "$ROOT/ui" "$ROOT/assets" "$ROOT/platforms" "$ROOT/docs" "$STAGE/opt/$PKG/app/"

echo "==> 拷贝说明文档与致谢（/usr/share/doc/$PKG）"
cp "$ROOT/docs/README.md" "$STAGE/usr/share/doc/$PKG/README.md"
cp "$ROOT/docs/CREDITS.md" "$STAGE/usr/share/doc/$PKG/CREDITS.md"
cp "$ROOT/docs/copyright" "$STAGE/usr/share/doc/$PKG/copyright"

echo "==> 拷贝 Electron 运行时（约 274M，稍等）"
cp -aT "$SRC_ELECTRON" "$STAGE/opt/$PKG/electron"
# 语言包不裁（7.8M，相对 274M 可忽略，且批量删会被沙箱安全策略拦）

echo "==> 启动器"
cat > "$STAGE/usr/bin/$PKG" <<'LAUNCH'
#!/bin/sh
# 聚看 Jukan 启动器
EB=/opt/jukan/electron/electron
APP=/opt/jukan/app
# --disable-gpu-sandbox：这台机器上 GPU 进程在沙箱里会直接 trap（FATAL: GPU process
# isn't usable），关掉 GPU 侧沙箱即可，硬件解码照旧走 GPU 进程。
FLAGS="--disable-gpu-sandbox"
# chrome-sandbox 有 setuid 位就走沙箱，否则退回 --no-sandbox（例如拷走直接用）
if [ -u /opt/jukan/electron/chrome-sandbox ]; then
  exec "$EB" "$APP" $FLAGS "$@"
else
  exec "$EB" "$APP" $FLAGS --no-sandbox "$@"
fi
LAUNCH
chmod 0755 "$STAGE/usr/bin/$PKG"

echo "==> 桌面项"
cat > "$STAGE/usr/share/applications/$PKG.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=$APPNAME
Name[en]=Jukan
GenericName=视频聚合客户端
Comment=腾讯视频 / 爱奇艺 / 优酷 / 哔哩哔哩 / 抖音 五站合一
Exec=/usr/bin/$PKG %U
Icon=$PKG
Terminal=false
Categories=AudioVideo;Video;Player;
Keywords=video;video hub;jukan;腾讯视频;爱奇艺;优酷;哔哩哔哩;抖音;
MimeType=x-scheme-handler/tencentvideo;x-scheme-handler/qqlive;x-scheme-handler/iqiyi;x-scheme-handler/qiyi;x-scheme-handler/youku;x-scheme-handler/bilibili;x-scheme-handler/douyin;x-scheme-handler/snssdk1128;x-scheme-handler/aweme;
StartupWMClass=jukan
DESK

echo "==> 图标"
ICON_SRC="$ROOT/build/icons"
if [ ! -f "$ICON_SRC/$PKG-512.png" ]; then
  echo "缺少图标：$ICON_SRC/$PKG-512.png，先跑 build/make-icon.js" >&2
  exit 1
fi
for s in 48 64 128 256 512; do
  d="$STAGE/usr/share/icons/hicolor/${s}x${s}/apps"
  mkdir -p "$d"
  cp "$ICON_SRC/$PKG-$s.png" "$d/$PKG.png"
done
cp "$ICON_SRC/$PKG-256.png" "$STAGE/usr/share/pixmaps/$PKG.png"

echo "==> 控制信息"
SIZE_KB=$(du -sk "$STAGE" | cut -f1)
cat > "$STAGE/DEBIAN/control" <<CTRL
Package: $PKG
Version: $VERSION
Architecture: amd64
Maintainer: zlh <zlh@localhost>
Installed-Size: $SIZE_KB
Section: video
Priority: optional
Depends: libgtk-3-0t64 | libgtk-3-0, libnss3, libasound2t64 | libasound2, libgbm1, libxss1, libxtst6, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libcups2t64 | libcups2, libdrm2, libxkbcommon0, libpango-1.0-0, libcairo2, libatspi2.0-0t64 | libatspi2.0-0
Recommends: libva2, libva-drm2, mesa-va-drivers | intel-media-va-driver | i965-va-driver | libva-nvidia-driver
Description: $APPNAME Jukan —— 五家视频一站看
 把腾讯视频、爱奇艺、优酷、哔哩哔哩、抖音五家的网页端装进同一个窗口，顶栏可
 一键切换平台与共有频道。播放、广告、会员、清晰度全部走各家自己的网页播放器，
 不做任何破解、去广告或代理。说明与致谢见 /usr/share/doc/$PKG/。
CTRL

cat > "$STAGE/DEBIAN/postinst" <<'POST'
#!/bin/sh
set -e
# Electron 的沙箱助手需要 setuid root，否则启动会报 SUID sandbox helper 错误
if [ -f /opt/jukan/electron/chrome-sandbox ]; then
  chown root:root /opt/jukan/electron/chrome-sandbox
  chmod 4755 /opt/jukan/electron/chrome-sandbox
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
exit 0
POST

cat > "$STAGE/DEBIAN/postrm" <<'POSTR'
#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
exit 0
POSTR

chmod 0755 "$STAGE/DEBIAN/postinst" "$STAGE/DEBIAN/postrm"

echo "==> 打包（xz 压缩，需一两分钟）"
dpkg-deb --root-owner-group -b "$STAGE" "$OUT" >/dev/null
echo "==> 完成：$OUT"
ls -lh "$OUT"
