#!/bin/bash
# 把本地看板服务（可选：菜单栏小灯）注册为登录后自动启动的后台项。
# 用法：
#   bash scripts/install-launchd.sh            # 只装本地服务
#   bash scripts/install-launchd.sh --menubar  # 同时装菜单栏小灯（需先 bash menubar/build.sh）
set -euo pipefail
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then echo "未找到 node，请先安装 Node.js"; exit 1; fi
AGENTS="$HOME/Library/LaunchAgents"
mkdir -p "$AGENTS"

install_one() {
  local label="$1"
  local src="$PROJECT_DIR/launchd/$label.plist"
  local dest="$AGENTS/$label.plist"
  sed -e "s|__NODE__|$NODE_BIN|g" -e "s|__PROJECT_DIR__|$PROJECT_DIR|g" "$src" > "$dest"
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$dest"
  echo "已启动 $label"
}

install_one com.yaofan.guide
if [ "${1:-}" = "--menubar" ]; then
  if [ ! -x "$PROJECT_DIR/menubar/YaofanMenubar" ]; then echo "请先运行 bash menubar/build.sh"; exit 1; fi
  install_one com.yaofan.guide-menubar
fi
echo "打开 http://localhost:5720 查看看板"
