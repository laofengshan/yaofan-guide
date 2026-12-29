# Changelog

## v1.2.0 (2026-12-29)

### 新手安装与引导体验升级（全程最多复制粘贴 1 次）
- **新增 4 步网页引导问卷（`templates/public/setup.html`）与后端接口**：
  - `GET /api/setup/status`：自动检测本机 Node.js 版本、Google Chrome 运行状态、Chrome「允许 Apple 事件中的 JavaScript」开关状态及 LaunchAgent/小饭盆安装状态；
  - `POST /api/setup/save`：保存称呼、常驻城市/通勤片区、英语高要求标红开关、期望薪资与 1–3 套多版本简历（填写本地 PDF 路径时自动复制到 `resumes/` 目录）至 `config.json` 并标记 `setupCompleted: true`；
  - `POST /api/setup/install-autostart`：按勾选一键编译并安装开机自启 LaunchAgent 与 Mac 右上角小饭盆菜单栏心跳图标。
  - 主看板首次访问且尚未完成初始化时，顶部展示温和可关闭的引导横幅（不拦截已有用户）。
- **新增 `install.sh` 一行命令安装脚本**：只需复制粘贴 1 行 `curl ... | bash`，自动检查环境、同步模板到 `~/Tools/yaofan-guide`、启动本地服务并在浏览器弹出 4 步引导问卷。
- **新增 `双击启动-要饭指南.command`**：下载 ZIP 解压后直接双击运行，零命令行操作自动拉起本地服务并打开引导问卷或主看板。
- **重写 `README.md` 快速开始**：置顶「给 AI 助手的一句话安装口令」与「1 行命令 / 双击启动」两种极简入口，砍掉冗长的多步复制粘贴流程。
- **默认监听端口升级为 `5720`**：同步更新 `server.mjs`、`config.mjs`、`config.example.json`、`JobHubMenubar.swift` 与 `launchd/*.plist`；菜单栏打开看板时若 `/etc/hosts` 已配置 `yaofan.720` 将优先打开 `http://yaofan.720:5720`，否则打开 `http://localhost:5720`。


## v1.1.0 (2026-12-29)

### 逻辑与稳定性修复
- **打通猎聘真实会话扫描**：巡检时自动展开猎聘首页内嵌 IM 抽屉（`.im-ui-basic-entry`），解析 `.im-ui-contact-list-item` 中的联系人、公司、最新消息与未读角标，过滤系统提示，并修复同姓 HR 跨公司误匹配问题。
- **重构红点判定逻辑（`lastMessageRole` / `needsMyReply`）**：改为按最新一条真实消息的发信方驱动待回复红点，解决「已发简历后 HR 再次发来约面消息可能丢红点」的隐患；发出回复或标为已处理后自动消红。
- **本地与云端定时任务职责解耦**：明确本地后台服务独占每半小时浏览器巡检与 `data.json` 写入，云端/外部定时任务仅只读本地看板状态并检查自荐邮箱，避免重复刷新与并发写冲突。
- **菜单栏小饭盆升级**：将 `unknown`（后台 Chrome 未打开或缺少平台标签页）纳入黄点提醒并区分「掉线需扫码 / 需验证码 / 后台窗口未打开」文案；菜单新增「恢复后台三平台窗口」，调用 `POST /api/monitor/restore-tabs` 在最小化后台窗口中自动补开缺失标签页。
- **修复 BOSS 直聘发送按钮时序问题**：在 `chat-bridge.mjs` 中填入文本并派发 `input`/`change` 事件后等待 300ms 再点击发送按钮，避免前端框架尚未解除禁用态导致的偶发发送失败。
- **三平台附件简历同步升级规范**：更新本地多版本 PDF 简历后，建议同步替换 BOSS 直聘、猎聘、智联招聘附件库中的旧版文件，确保站内一键发简历始终发出最新版本。
