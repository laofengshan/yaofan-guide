#!/bin/bash
# 要饭指南 · 一行命令安装与启动脚本（全程只需复制粘贴 1 次）
# 用法：curl -fsSL https://raw.githubusercontent.com/laofengshan/yaofan-guide/main/install.sh | bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

REPO_URL="https://github.com/laofengshan/yaofan-guide.git"
SRC_DIR="$HOME/.cache/yaofan-guide-src"
APP_DIR="$HOME/Tools/yaofan-guide"
PORT="${PORT:-5720}"

echo ""
echo "============================================"
echo "  要饭指南 · 一键安装与初始化"
echo "============================================"
echo ""

if [ "$(uname -s)" != "Darwin" ]; then
  echo "⚠️  提示：自动巡检、菜单栏小饭盆和系统通知目前仅支持 macOS；网页看板仍可运行。"
fi

# 1. 检查 Node.js (>= 18)
if ! command -v node >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js（需要 Node.js 18 或以上版本）。"
  echo ""
  echo "请任选以下一种方式安装 Node.js 后重新运行本命令："
  echo "  方式 1（Homebrew）：brew install node"
  echo "  方式 2（官网安装包）：https://nodejs.org/"
  echo ""
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "❌ 当前 Node.js 版本为 $(node -v)，需要 Node.js 18 及以上版本。"
  echo "请升级后再运行：brew upgrade node 或访问 https://nodejs.org/"
  exit 1
fi
echo "✓ Node.js $(node -v)"

# 2. 克隆或更新仓库源码
mkdir -p "$(dirname "$SRC_DIR")" "$APP_DIR"
if [ -d "$SRC_DIR/.git" ]; then
  echo "→ 正在更新要饭指南源码..."
  git -C "$SRC_DIR" fetch --depth 1 origin main >/dev/null 2>&1 || true
  git -C "$SRC_DIR" reset --hard origin/main >/dev/null 2>&1 || true
else
  echo "→ 正在下载要饭指南..."
  rm -rf "$SRC_DIR"
  if command -v git >/dev/null 2>&1; then
    git clone --depth 1 "$REPO_URL" "$SRC_DIR" >/dev/null 2>&1
  else
    TMP_ZIP="$(mktemp -t yaofan-guide.XXXXXX).zip"
    curl -fsSL "https://github.com/laofengshan/yaofan-guide/archive/refs/heads/main.zip" -o "$TMP_ZIP"
    TMP_UNZIP="$(mktemp -d -t yaofan-guide-unzip.XXXXXX)"
    unzip -q "$TMP_ZIP" -d "$TMP_UNZIP"
    mv "$TMP_UNZIP"/yaofan-guide-* "$SRC_DIR"
    rm -rf "$TMP_ZIP" "$TMP_UNZIP"
  fi
fi

# 3. 复制 templates/ 到 ~/Tools/yaofan-guide（不覆盖已有个人配置与数据）
echo "→ 正在同步程序文件到 $APP_DIR ..."
if command -v rsync >/dev/null 2>&1; then
  rsync -a     --exclude 'config.json'     --exclude 'data.json'     --exclude 'resumes/'     --exclude '*.log'     "$SRC_DIR/templates/" "$APP_DIR/"
else
  cp -R "$SRC_DIR/templates/." "$APP_DIR/"
fi

# 4. 初始化 config.json / data.json（已存在则跳过）
cd "$APP_DIR"
node init.mjs

# 5. 启动本地服务（端口 5720）
if curl -fsS "http://127.0.0.1:$PORT/api/setup/status" >/dev/null 2>&1; then
  echo "✓ 本地服务已在端口 $PORT 运行"
else
  echo "→ 正在后台启动本地服务（端口 $PORT）..."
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
    echo "❌ 本地服务启动超时，请查看日志：$APP_DIR/server.log"
    exit 1
  fi
  echo "✓ 本地服务启动成功"
fi

# 6. 判断是否已完成初始化问卷，自动在浏览器打开对应页面
SETUP_DONE="$(curl -fsS "http://127.0.0.1:$PORT/api/setup/status" 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{try{console.log(JSON.parse(d).setupCompleted?"1":"0")}catch{console.log("0")}})' || echo "0")"
if [ "$SETUP_DONE" = "1" ]; then
  TARGET_URL="http://localhost:$PORT/"
else
  TARGET_URL="http://localhost:$PORT/setup.html"
fi

echo ""
echo "🎉 安装完成！正在打开浏览器：$TARGET_URL"
echo ""

if [ "$(uname -s)" = "Darwin" ]; then
  if [ -d "/Applications/Google Chrome.app" ]; then
    open -a "Google Chrome" "$TARGET_URL" || open "$TARGET_URL"
  else
    open "$TARGET_URL"
  fi
fi
