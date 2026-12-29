#!/bin/bash
# 编译 Mac 菜单栏心跳小灯（需要 Xcode Command Line Tools：xcode-select --install）
set -euo pipefail
cd "$(dirname "$0")"
swiftc -O JobHubMenubar.swift -o YaofanMenubar
echo "已生成 $(pwd)/YaofanMenubar"
