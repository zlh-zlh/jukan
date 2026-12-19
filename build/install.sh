#!/bin/bash
# 卸载四个官方客户端，装上「聚看」。需要输入一次 sudo 密码。
# 用法：bash build/install.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEB="$(ls -1t "$ROOT"/build/jukan_*.deb 2>/dev/null | head -1)"

if [ -z "$DEB" ]; then
  echo "找不到 deb，先跑：bash build/build-deb.sh" >&2
  exit 1
fi

echo "==> 将要安装：$DEB"
echo "==> 将要卸载：com.iqiyi.otohime io.github.msojocs.bilibili tenvideo-universal uos-youku-app"
echo
read -r -p "继续？[y/N] " ok
[ "$ok" = y ] || [ "$ok" = Y ] || { echo "已取消"; exit 0; }

echo
echo "==> 卸载四个官方客户端（含配置）"
sudo apt-get purge -y com.iqiyi.otohime io.github.msojocs.bilibili tenvideo-universal uos-youku-app

echo
echo "==> 安装聚看"
sudo dpkg -i "$DEB" || sudo apt-get install -f -y

echo
echo "==> 结果"
dpkg -l jukan | tail -1
command -v jukan
echo "从应用菜单点「聚看」即可启动，或命令行执行：jukan"
