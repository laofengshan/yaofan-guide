#!/bin/bash
# 要饭指南 · macOS 双击启动器（下载 ZIP 解压后直接双击即可，零命令行操作）
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$HOME/Tools/yaofan-guide"
PORT="${PORT:-5720}"

pause_on_error() {
  echo ""
  read -r -p "按回车键关闭窗口..." _
}

echo ""
echo "============================================"
echo "  要饭指南 · 双击一键启动"
echo "============================================"
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "❌ 尚未安装 Node.js（需要 Node.js 18 或以上版本）。"
  echo ""
  echo "请打开 https://nodejs.org/ 下载安装 macOS 安装包（LTS 版本），"
  echo "装完后再次双击本文件即可。"
  pause_on_error
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "❌ 当前 Node.js 版本过低（$(node -v)），请升级到 Node.js 18 或以上版本。"
  echo "下载地址：https://nodejs.org/"
  pause_on_error
  exit 1
fi
echo "✓ Node.js $(node -v)"

mkdir -p "$APP_DIR"
if [ -d "$SCRIPT_DIR/templates" ]; then
  echo "→ 正在准备程序目录：$APP_DIR"
  if command -v rsync >/dev/null 2>&1; then
    rsync -a       --exclude 'config.json'       --exclude 'data.json'       --exclude 'resumes/'       --exclude '*.log'       "$SCRIPT_DIR/templates/" "$APP_DIR/"
  else
    cp -R "$SCRIPT_DIR/templates/." "$APP_DIR/"
  fi
elif [ ! -f "$APP_DIR/server.mjs" ]; then
  echo "❌ 未找到 templates 目录，请保持本文件与解压后的仓库文件夹在一起。"
  pause_on_error
  exit 1
fi

cd "$APP_DIR"
node init.mjs

if curl -fsS "http://127.0.0.1:$PORT/api/setup/status" >/dev/null 2>&1; then
  echo "✓ 本地服务已在端口 $PORT 运行"
else
  echo "→ 正在后台启动要饭指南服务（端口 $PORT）..."
  PORT="$PORT" nohup node "$APP_DIR/server.mjs" > "$APP_DIR/server.log" 2>&1 < /dev/null &
  READY=0
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    if curl -fsS "http://127.0.0.1:$PORT/api/setup/status" >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 0.5
  done
  if [ "$READY" -ne 1 ]; then
    echo "❌ 启动超时，请查看日志：$APP_DIR/server.log"
    pause_on_error
    exit 1
  fi
  echo "✓ 本地服务已就绪"
fi

SETUP_DONE="$(curl -fsS "http://127.0.0.1:$PORT/api/setup/status" 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{try{console.log(JSON.parse(d).setupCompleted?"1":"0")}catch{console.log("0")}})' || echo "0")"
if [ "$SETUP_DONE" = "1" ]; then
  TARGET_URL="http://localhost:$PORT/"
else
  TARGET_URL="http://localhost:$PORT/setup.html"
fi

echo ""
echo "🎉 已就绪！正在为你打开浏览器：$TARGET_URL"
echo "（本窗口可随时关闭，后台服务会继续运行）"
echo ""

if [ -d "/Applications/Google Chrome.app" ]; then
  open -a "Google Chrome" "$TARGET_URL" || open "$TARGET_URL"
else
  open "$TARGET_URL"
fi
