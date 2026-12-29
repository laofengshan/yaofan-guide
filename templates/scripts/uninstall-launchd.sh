#!/bin/bash
# 停止并移除后台项（不会删除你的 data.json / config.json）
set -uo pipefail
for label in com.yaofan.guide com.yaofan.guide-menubar; do
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  rm -f "$HOME/Library/LaunchAgents/$label.plist"
done
echo "已移除后台项"
