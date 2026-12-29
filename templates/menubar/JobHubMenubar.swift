import AppKit
import Foundation

// 端口可用环境变量 YAOFAN_PORT 覆盖，默认 5720（需与本地服务 PORT 一致）
let baseURL = "http://127.0.0.1:\(ProcessInfo.processInfo.environment["YAOFAN_PORT"] ?? "5720")"

func shFormatter(_ format: String) -> DateFormatter {
    let f = DateFormatter()
    f.locale = Locale(identifier: "zh_CN")
    f.timeZone = TimeZone(identifier: "Asia/Shanghai")
    f.dateFormat = format
    return f
}

func parseISO(_ s: String?) -> Date? {
    guard let s = s else { return nil }
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    if let d = f.date(from: s) { return d }
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.date(from: s)
}


enum HeartbeatKind { case ok, warn, reply, offline }

/// 18×18pt vector rice bowl: rounded bowl body, rim ellipse, rice mound and two small chopsticks.
/// Bowl uses labelColor so it adapts to light/dark menu bars; the status dot keeps its own color.
func riceBowlIcon(_ kind: HeartbeatKind) -> NSImage {
    let img = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
        let ink = NSColor.labelColor
        ink.setStroke()
        ink.setFill()

        // Bowl body
        let body = NSBezierPath()
        body.move(to: NSPoint(x: 2.2, y: 9.2))
        body.curve(to: NSPoint(x: 8.0, y: 2.6), controlPoint1: NSPoint(x: 2.4, y: 5.2), controlPoint2: NSPoint(x: 4.8, y: 2.6))
        body.line(to: NSPoint(x: 9.6, y: 2.6))
        body.curve(to: NSPoint(x: 15.4, y: 9.2), controlPoint1: NSPoint(x: 12.8, y: 2.6), controlPoint2: NSPoint(x: 15.2, y: 5.2))
        body.close()
        body.lineWidth = 1.3
        body.lineJoinStyle = .round
        body.stroke()

        // Foot of the bowl
        let foot = NSBezierPath()
        foot.move(to: NSPoint(x: 6.6, y: 2.2))
        foot.line(to: NSPoint(x: 11.0, y: 2.2))
        foot.lineWidth = 1.2
        foot.lineCapStyle = .round
        foot.stroke()

        // Rice mound peeking above the rim
        let rice = NSBezierPath()
        rice.move(to: NSPoint(x: 4.2, y: 9.6))
        rice.curve(to: NSPoint(x: 13.4, y: 9.6), controlPoint1: NSPoint(x: 5.6, y: 13.4), controlPoint2: NSPoint(x: 12.0, y: 13.4))
        rice.close()
        rice.fill()

        // Rim
        let rim = NSBezierPath(ovalIn: NSRect(x: 1.8, y: 8.3, width: 14.0, height: 2.6))
        rim.lineWidth = 1.3
        rim.stroke()

        // Two small chopsticks resting across the rim
        for (dx, dy) in [(0.0, 0.0), (1.1, 0.7)] {
            let stick = NSBezierPath()
            stick.move(to: NSPoint(x: 9.2 + dx, y: 10.6 + dy))
            stick.line(to: NSPoint(x: 16.4 + dx * 0.3, y: 15.2 + dy))
            stick.lineWidth = 0.9
            stick.lineCapStyle = .round
            stick.stroke()
        }

        // Status dot, bottom-right, with a knockout ring so it stays legible over the bowl
        let dotColor: NSColor
        switch kind {
        case .ok: dotColor = .systemGreen
        case .warn: dotColor = .systemYellow
        case .reply: dotColor = .systemRed
        case .offline: dotColor = .systemGray
        }
        let dotRect = NSRect(x: 12.2, y: 0.4, width: 5.4, height: 5.4)
        if let ctx = NSGraphicsContext.current {
            ctx.saveGraphicsState()
            ctx.compositingOperation = .destinationOut
            NSColor.black.setFill()
            NSBezierPath(ovalIn: dotRect.insetBy(dx: -1.1, dy: -1.1)).fill()
            ctx.restoreGraphicsState()
        }
        dotColor.setFill()
        NSBezierPath(ovalIn: dotRect).fill()
        return true
    }
    img.isTemplate = false
    return img
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    var statusItem: NSStatusItem!
    var pollTimer: Timer?
    var tickTimer: Timer?
    var state: [String: Any]?
    var serverOnline = false
    var lastFetch: Date?
    var inspecting = false

    let itemLast = NSMenuItem(title: "上次巡检：—", action: nil, keyEquivalent: "")
    let itemNext = NSMenuItem(title: "下次巡检：—", action: nil, keyEquivalent: "")
    let itemBoss = NSMenuItem(title: "BOSS直聘：—", action: nil, keyEquivalent: "")
    let itemLiepin = NSMenuItem(title: "猎聘：—", action: nil, keyEquivalent: "")
    let itemZhilian = NSMenuItem(title: "智联招聘：—", action: nil, keyEquivalent: "")
    let itemServer = NSMenuItem(title: "本地服务：—", action: nil, keyEquivalent: "")

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.button?.image = riceBowlIcon(.offline)
        statusItem.button?.imagePosition = .imageLeft
        statusItem.button?.title = ""
        let menu = NSMenu()
        menu.delegate = self
        for it in [itemServer, itemLast, itemNext] { it.isEnabled = false; menu.addItem(it) }
        menu.addItem(NSMenuItem.separator())
        for it in [itemBoss, itemLiepin, itemZhilian] { it.isEnabled = false; menu.addItem(it) }
        menu.addItem(NSMenuItem.separator())
        let open = NSMenuItem(title: "打开要饭指南", action: #selector(openHub), keyEquivalent: "o")
        open.target = self
        menu.addItem(open)
        let run = NSMenuItem(title: "立即巡检", action: #selector(runMonitor), keyEquivalent: "r")
        run.target = self
        menu.addItem(run)
        let restore = NSMenuItem(title: "恢复后台三平台窗口", action: #selector(restoreTabs), keyEquivalent: "")
        restore.target = self
        menu.addItem(restore)
        menu.addItem(NSMenuItem.separator())
        let quit = NSMenuItem(title: "退出菜单栏图标", action: #selector(quitApp), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
        statusItem.menu = menu

        fetchState()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in self?.fetchState() }
        tickTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.refreshMenuText() }
    }

    func fetchState() {
        guard let url = URL(string: baseURL + "/api/state") else { return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 6
        req.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, err in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.lastFetch = Date()
                if let data = data, err == nil,
                   let http = resp as? HTTPURLResponse, http.statusCode == 200,
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    self.state = obj
                    self.serverOnline = true
                } else {
                    self.serverOnline = false
                }
                self.refreshTitle()
                self.refreshMenuText()
            }
        }.resume()
    }

    func meta() -> [String: Any] { (state?["monitorMeta"] as? [String: Any]) ?? [:] }
    func platforms() -> [String: Any] { (state?["platforms"] as? [String: Any]) ?? [:] }

    func pendingReplies() -> Int {
        var unread = 0
        for key in ["boss", "liepin", "zhilian"] {
            if let p = platforms()[key] as? [String: Any] { unread += (p["unreadCount"] as? Int) ?? 0 }
        }
        var urgent = 0
        if let derived = state?["derived"] as? [String: Any],
           let actions = derived["todayActions"] as? [String: Any],
           let list = actions["urgentReplies"] as? [Any] { urgent = list.count }
        return max(unread, urgent)
    }

    func problemPlatforms() -> [String] {
        var out: [String] = []
        for key in ["boss", "liepin", "zhilian"] {
            if let p = platforms()[key] as? [String: Any] {
                let st = (p["status"] as? String) ?? "unknown"
                if st == "offline" || st == "captcha" || st == "unknown" {
                    let label = (p["name"] as? String) ?? key
                    out.append("\(label)(\(statusText(st)))")
                }
            }
        }
        return out
    }

    func refreshTitle() {
        guard let button = statusItem.button else { return }
        button.imagePosition = .imageLeft
        if !serverOnline {
            button.image = riceBowlIcon(.offline)
            button.title = ""
            button.toolTip = "要饭指南 · 本地服务离线"
            return
        }
        let n = pendingReplies()
        if n > 0 {
            button.image = riceBowlIcon(.reply)
            button.title = "\(n)"
            button.toolTip = "要饭指南 · 有 \(n) 条 HR 新回复待处理"
            return
        }
        button.title = ""
        if !problemPlatforms().isEmpty {
            button.image = riceBowlIcon(.warn)
            button.toolTip = "要饭指南 · " + problemPlatforms().joined(separator: "、")
            return
        }
        button.image = riceBowlIcon(.ok)
        button.toolTip = "要饭指南 · 三平台在线"
    }

    func statusText(_ st: String) -> String {
        switch st {
        case "online": return "在线"
        case "offline": return "掉线需扫码"
        case "captcha": return "需验证码"
        default: return "后台窗口未打开"
        }
    }

    func platformLine(_ key: String, _ label: String) -> String {
        guard serverOnline, let p = platforms()[key] as? [String: Any] else { return "\(label)：—" }
        let st = (p["status"] as? String) ?? "unknown"
        let unread = (p["unreadCount"] as? Int) ?? 0
        var scanned = "—"
        if let last = meta()["lastRun"] as? [String: Any],
           let plats = last["platforms"] as? [String: Any],
           let lp = plats[key] as? [String: Any],
           let s = lp["scanned"] as? Int { scanned = "\(s)" }
        let dot = st == "online" ? "🟢" : "🟡"
        return "\(dot) \(label)：\(statusText(st)) · 实扫 \(scanned) 条 · 未读 \(unread)"
    }

    func refreshMenuText() {
        let tf = shFormatter("HH:mm:ss")
        let hm = shFormatter("HH:mm")
        if !serverOnline {
            itemServer.title = "本地服务：⚪ 离线（\(baseURL.replacingOccurrences(of: "http://", with: "")) 无响应）"
            itemLast.title = "上次巡检：—"
            itemNext.title = "下次巡检：—"
        } else {
            itemServer.title = "本地服务：🟢 运行中" + (inspecting ? " · 巡检中…" : "")
            let m = meta()
            if let last = m["lastRun"] as? [String: Any] {
                let seq = (last["seq"] as? Int).map { "#\($0) " } ?? ""
                let trig = (last["trigger"] as? String) ?? ""
                let trigLabel = trig == "auto" ? "自动" : ((trig == "ari" || trig == "ai") ? "AI" : "手动")
                let dur = (last["durationMs"] as? Double) ?? Double((last["durationMs"] as? Int) ?? 0)
                let t = parseISO(last["finishedAt"] as? String).map { tf.string(from: $0) } ?? "—"
                let reloaded = (last["reloaded"] as? Bool) ?? false
                itemLast.title = "上次巡检：\(seq)\(t)（\(trigLabel) · \(String(format: "%.1f", dur / 1000))s\(reloaded ? " · 已刷新三平台" : "")）"
            } else {
                itemLast.title = "上次巡检：尚无真实巡检记录"
            }
            if (m["isRunning"] as? Bool) == true {
                itemNext.title = "下次巡检：巡检中…"
            } else if let next = parseISO(m["nextRunAt"] as? String) {
                let serverNow = parseISO(m["serverNow"] as? String) ?? Date()
                let drift = lastFetch.map { serverNow.timeIntervalSince($0) } ?? 0
                let remain = Int(next.timeIntervalSince(Date().addingTimeInterval(drift)).rounded(.up))
                if remain > 0 {
                    let h = remain / 3600, mm = (remain % 3600) / 60, ss = remain % 60
                    let cd = h > 0 ? String(format: "%d:%02d:%02d", h, mm, ss) : String(format: "%02d:%02d", mm, ss)
                    itemNext.title = "下次巡检：\(hm.string(from: next))（\(cd) 后）"
                } else {
                    itemNext.title = "下次巡检：\(hm.string(from: next)) 已到点，等待后端巡检结果…"
                }
            } else {
                itemNext.title = "下次巡检：—"
            }
        }
        itemBoss.title = platformLine("boss", "BOSS直聘")
        itemLiepin.title = platformLine("liepin", "猎聘")
        itemZhilian.title = platformLine("zhilian", "智联招聘")
    }

    func menuWillOpen(_ menu: NSMenu) {
        fetchState()
        refreshMenuText()
    }

    func preferredDashboardURL() -> String {
        let port = ProcessInfo.processInfo.environment["YAOFAN_PORT"] ?? "5720"
        if let hosts = try? String(contentsOfFile: "/etc/hosts", encoding: .utf8) {
            for rawLine in hosts.components(separatedBy: .newlines) {
                let line = rawLine.trimmingCharacters(in: .whitespaces)
                if line.isEmpty || line.hasPrefix("#") { continue }
                if line.components(separatedBy: .whitespaces).contains("yaofan.720") {
                    return "http://yaofan.720:\(port)"
                }
            }
        }
        return "http://localhost:\(port)"
    }

    @objc func openHub() {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        p.arguments = ["-a", "Google Chrome", preferredDashboardURL()]
        try? p.run()
    }

    @objc func runMonitor() {
        guard let url = URL(string: baseURL + "/api/monitor/run") else { return }
        inspecting = true
        refreshMenuText()
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 120
        URLSession.shared.dataTask(with: req) { [weak self] _, _, _ in
            DispatchQueue.main.async {
                self?.inspecting = false
                self?.fetchState()
            }
        }.resume()
    }

    @objc func restoreTabs() {
        guard let url = URL(string: baseURL + "/api/monitor/restore-tabs") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 20
        URLSession.shared.dataTask(with: req) { [weak self] _, _, _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
                self?.runMonitor()
            }
        }.resume()
    }

    @objc func quitApp() { NSApp.terminate(nil) }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
