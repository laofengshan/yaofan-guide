#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.join(__dirname, "data.json");

const LOCK_PATH = path.join(__dirname, "monitor.lock");
const sleep = ms => new Promise(r => setTimeout(r, ms));

const PLATFORM_TABS = {
  boss: { label: "BOSS直聘", patterns: ["zhipin.com/web/geek/chat"] },
  liepin: { label: "猎聘", patterns: ["liepin.com"] },
  zhilian: { label: "智联招聘", patterns: ["i.zhaopin.com/im"] }
};

function writeJsonAtomic(file, obj) {
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

function readDataFile() {
  return JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
}

function acquireLock() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(LOCK_PATH, "wx");
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let stale = false;
      try {
        const info = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
        let alive = false;
        try { process.kill(info.pid, 0); alive = true; } catch {}
        stale = !alive || Date.now() - (info.at || 0) > 180000;
      } catch {
        stale = true;
      }
      if (!stale) return false;
      try { fs.unlinkSync(LOCK_PATH); } catch {}
    }
  }
  return false;
}

function releaseLock() {
  try {
    const info = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
    if (info.pid === process.pid) fs.unlinkSync(LOCK_PATH);
  } catch {}
}

function osa(script, args, timeout = 20000) {
  try {
    return execFileSync("osascript", ["-e", script, "--", ...args], { encoding: "utf8", timeout }).trim();
  } catch (err) {
    return "ERR:" + (err.stderr || err.message || String(err)).trim().slice(0, 200);
  }
}

// Silent reload: never calls "activate", so Chrome is not brought to the foreground.
function reloadPlatformTabs() {
  const script = `
on run argv
  set out to ""
  tell application "System Events"
    try
      set frontApp to name of first application process whose frontmost is true
    on error
      set frontApp to "unknown"
    end try
  end tell
  set out to "FRONT_BEFORE=" & frontApp & linefeed
  tell application "Google Chrome"
    if not running then return out & "CHROME_NOT_RUNNING"
    set wIdx to 0
    repeat with w in windows
      set wIdx to wIdx + 1
      set tIdx to 0
      repeat with t in tabs of w
        set tIdx to tIdx + 1
        set u to URL of t
        set platKey to ""
        if u contains "zhipin.com/web/geek/chat" then
          set platKey to "boss"
        else if u contains "i.zhaopin.com/im" then
          set platKey to "zhilian"
        else if u contains "liepin.com" and u does not contain "wow.liepin.com" then
          set platKey to "liepin"
        end if
        if platKey is not "" then
          try
            reload t
            set out to out & platKey & "||" & wIdx & ":" & tIdx & "||" & "reloaded" & "||" & u & linefeed
          on error errMsg
            set out to out & platKey & "||" & wIdx & ":" & tIdx & "||" & "reload_failed" & "||" & u & linefeed
          end try
        end if
      end repeat
    end repeat
  end tell
  tell application "System Events"
    try
      set frontApp2 to name of first application process whose frontmost is true
    on error
      set frontApp2 to "unknown"
    end try
  end tell
  return out & "FRONT_AFTER=" & frontApp2
end run
`;
  const raw = osa(script, []);
  const evidence = { boss: [], liepin: [], zhilian: [], frontBefore: "", frontAfter: "", error: "" };
  if (raw.startsWith("ERR:")) {
    evidence.error = raw;
    return evidence;
  }
  for (const line of raw.split("\n")) {
    if (line.startsWith("FRONT_BEFORE=")) evidence.frontBefore = line.slice(13);
    else if (line.startsWith("FRONT_AFTER=")) evidence.frontAfter = line.slice(12);
    else if (line === "CHROME_NOT_RUNNING") evidence.error = "Chrome 未运行";
    else {
      const [key, tabIdx, result, url] = line.split("||");
      if (evidence[key]) evidence[key].push({ tab: tabIdx, result, url });
    }
  }
  return evidence;
}

function tabLoadingState(patterns) {
  const script = `
on run argv
  set patternsStr to item 1 of argv
  set AppleScript's text item delimiters to "|"
  set patterns to text items of patternsStr
  tell application "Google Chrome"
    if not running then return "CHROME_NOT_RUNNING"
    repeat with w in windows
      repeat with t in tabs of w
        set u to URL of t
        repeat with p in patterns
          if u contains (p as text) then
            return (loading of t) as text
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "NO_TAB"
end run
`;
  return osa(script, [patterns.join("|")], 10000);
}

function nowIsoSh() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  const sh = new Date(d.getTime() + 8 * 3600 * 1000);
  return `${sh.getUTCFullYear()}-${pad(sh.getUTCMonth() + 1)}-${pad(sh.getUTCDate())}T${pad(sh.getUTCHours())}:${pad(sh.getUTCMinutes())}:${pad(sh.getUTCSeconds())}+08:00`;
}

function runJsInChromeTab(urlMatches, jsCode) {
  const script = `
on run argv
  set patternsStr to item 1 of argv
  set jsCode to item 2 of argv
  set AppleScript's text item delimiters to "|"
  set patterns to text items of patternsStr
  tell application "Google Chrome"
    if not running then return "CHROME_NOT_RUNNING"
    repeat with w in windows
      repeat with t in tabs of w
        set u to URL of t
        repeat with p in patterns
          if u contains (p as text) then
            return execute t javascript jsCode
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "NO_TAB"
end run
`;
  try {
    return execFileSync("osascript", ["-e", script, "--", urlMatches.join("|"), jsCode], {
      encoding: "utf8",
      timeout: 15000
    }).trim();
  } catch (err) {
    return "ERR:" + (err.stderr || err.message || String(err)).trim().slice(0, 200);
  }
}


function isSystemHint(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return true;
  if (/您正在与\s*Bo/i.test(t)) return true;
  if (/您正在与.*沟通/.test(t)) return true;
  if (/你与该职位竞争者PK情况/.test(t)) return true;
  if (/^\[?(系统提示|温馨提示)\]?/.test(t)) return true;
  if (/我们为您生成了合适的打招呼语|不支持此消息查看，请登录/.test(t)) return true;
  return false;
}

function isMyOutgoingNotice(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return false;
  if (/您的附件简历.*已发送给|附件简历.*已发送|已发送给\s*Bo/i.test(t)) return true;
  if (/^\[(送达|已读|未读)\]/.test(t)) return true;
  return false;
}

function normalizeCompany(name) {
  return (name || "")
    .replace(/[（）()]/g, "")
    .replace(/北京|上海|中国|有限公司|有限责任公司|股份有限公司|科技|文化|体育|集团|服务|咨询/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function matchJob(jobs, platform, company, hrName) {
  const normC = normalizeCompany(company);
  const normHr = (hrName || "").trim();
  let found = jobs.find(j => {
    if (j.platform !== platform || j.stage === "passed") return false;
    const jNorm = normalizeCompany(j.company);
    const companyMatch = normC && jNorm && (jNorm.includes(normC) || normC.includes(jNorm));
    const hrMatch = normHr && j.hrName && j.hrName.trim() === normHr;
    return companyMatch && (hrMatch || !j.hrName || !normHr);
  });
  if (found) return found;
  if (!normC && normHr) {
    found = jobs.find(j => j.platform === platform && j.stage !== "passed" && j.hrName && j.hrName.trim() === normHr);
  }
  return found || null;
}

function scrapeBoss() {
  const js = [
    "(() => {",
    "  const url = location.href;",
    "  if (/verify|captcha|security|验证|安全验证/.test(url + ' ' + document.title) || document.querySelector('.geetest_widget, #nc_1_n1z')) {",
    "    return JSON.stringify({ status: 'captcha', url, items: [] });",
    "  }",
    "  if (url.includes('login') || document.querySelector('.login-form, .sign-form')) {",
    "    return JSON.stringify({ status: 'offline', url, items: [] });",
    "  }",
    "  const els = Array.from(document.querySelectorAll('.friend-content'));",
    "  const seen = new Set();",
    "  const items = [];",
    "  for (const el of els) {",
    "    const name = (el.querySelector('.name-text')?.innerText || '').trim();",
    "    const company = (el.querySelector('.name-box .gray, .company-name, .name-box span:nth-child(2)')?.innerText || '').trim();",
    "    const time = (el.querySelector('.time')?.innerText || '').trim();",
    "    const unreadEl = el.querySelector('.notice-badge, .badge');",
    "    const unread = unreadEl ? (parseInt(unreadEl.innerText, 10) || 1) : 0;",
    "    const fullText = (el.innerText || '').replace(/\s+/g, ' ').trim();",
    "    const rawMsg = (el.querySelector('.last-msg-text, .msg-text')?.innerText || '').replace(/\s+/g, ' ').trim();",
    "    const key = name + '|' + company;",
    "    if (!name || seen.has(key)) continue;",
    "    seen.add(key);",
    "    let readStatus = 'delivered';",
    "    let isHrReply = false;",
    "    let lastMessageRole = 'me';",
    "    const isMyResumeNotice = /您的附件简历.*已发送给|已发送给\s*Bo/i.test(rawMsg);",
    "    if (fullText.includes('[已读]')) {",
    "      readStatus = 'read_no_reply';",
    "      lastMessageRole = 'me';",
    "    } else if (fullText.includes('[送达]') || fullText.includes('[未读]') || isMyResumeNotice) {",
    "      readStatus = 'delivered';",
    "      lastMessageRole = 'me';",
    "    } else if (rawMsg.length > 0 && !rawMsg.startsWith('您好，我') && !rawMsg.startsWith('不好意思') && !rawMsg.startsWith('好的')) {",
    "      readStatus = 'replied';",
    "      isHrReply = true;",
    "      lastMessageRole = 'hr';",
    "    }",
    "    if (unread > 0) {",
    "      readStatus = 'replied';",
    "      isHrReply = true;",
    "      lastMessageRole = 'hr';",
    "    }",
    "    const cleanMsg = rawMsg.replace(/^\[(送达|已读|未读)\]\s*/, '').slice(0, 180);",
    "    items.push({ name, company, time, unread, readStatus, isHrReply, lastMessageRole, lastMsg: cleanMsg });",
    "  }",
    "  return JSON.stringify({ status: 'online', url, count: items.length, items: items.slice(0, 30) });",
    "})()"
  ].join("\n");

  const raw = runJsInChromeTab(["zhipin.com/web/geek/chat", "zhipin.com"], js);
  if (raw === "NO_TAB") return { status: "unknown", note: "Chrome 未打开 BOSS 直聘标签页", items: [] };
  if (raw === "CHROME_NOT_RUNNING") return { status: "unknown", note: "Chrome 未运行", items: [] };
  if (raw.startsWith("ERR:")) return { status: "unknown", note: raw, items: [] };
  try {
    return JSON.parse(raw);
  } catch {
    return { status: "unknown", note: "BOSS 页面解析失败", items: [] };
  }
}

function scrapeZhilian() {
  const js = [
    "(() => {",
    "  const url = location.href;",
    "  if (/captcha|verify|安全验证/.test(url + ' ' + document.title)) {",
    "    return JSON.stringify({ status: 'captcha', url, items: [] });",
    "  }",
    "  if (url.includes('login') || url.includes('passport.zhaopin.com')) {",
    "    return JSON.stringify({ status: 'offline', url, items: [] });",
    "  }",
    "  const els = Array.from(document.querySelectorAll('.im-session-item'));",
    "  const items = [];",
    "  for (const el of els.slice(0, 30)) {",
    "    const txt = (el.innerText || '').replace(/\s+/g, ' ').trim();",
    "    if (!txt || txt.includes('列表数据最多保留')) continue;",
    "    const lines = (el.innerText || '').split(String.fromCharCode(10)).map(s => s.trim()).filter(Boolean);",
    "    const badgeEl = el.querySelector('[class*=badge], [class*=unread], [class*=num]');",
    "    const unread = badgeEl ? (parseInt(badgeEl.innerText, 10) || 0) : 0;",
    "    let name = '';",
    "    let company = '';",
    "    let title = '';",
    "    const pipeIdx = lines.findIndex(l => l.includes('|') || l === '|');",
    "    if (pipeIdx >= 0) {",
    "      if (lines[pipeIdx] === '|') {",
    "        company = lines[pipeIdx - 1] || '';",
    "        name = lines[pipeIdx - 2] || '';",
    "        title = lines[pipeIdx + 1] || '';",
    "      } else {",
    "        const parts = lines[pipeIdx].split('|').map(s => s.trim());",
    "        company = parts[0] || '';",
    "        title = parts[1] || '';",
    "        name = lines[pipeIdx - 1] || '';",
    "      }",
    "    } else {",
    "      name = lines[0] || '';",
    "      company = lines[1] || '';",
    "    }",
    "    if (/^\d+$/.test(name) && lines.length > 2) name = lines[1];",
    "    const time = lines[lines.length - 1] || '';",
    "    const msgLine = lines.find(l => l.length > 15 && !l.includes('|') && l !== company && l !== title) || lines[lines.length - 2] || '';",
    "    const lastMsg = msgLine.replace(/^\[(送达|已读|未读|新招呼)\]\s*/, '').slice(0, 180);",
    "    let readStatus = 'delivered';",
    "    let isHrReply = false;",
    "    if (txt.includes('[已读]')) {",
    "      readStatus = 'read_no_reply';",
    "    } else if (txt.includes('[送达]')) {",
    "      readStatus = 'delivered';",
    "    } else if (txt.includes('[新招呼]') || unread > 0) {",
    "      readStatus = 'replied';",
    "      isHrReply = true;",
    "    } else if (lastMsg.startsWith('您好，我')) {",
    "      readStatus = 'delivered';",
    "    }",
    "    items.push({ name, company, title, time, unread, readStatus, isHrReply, lastMsg });",
    "  }",
    "  return JSON.stringify({ status: 'online', url, count: items.length, items });",
    "})()"
  ].join("\n");

  const raw = runJsInChromeTab(["i.zhaopin.com/im", "i.zhaopin.com", "zhaopin.com"], js);
  if (raw === "NO_TAB") return { status: "unknown", note: "Chrome 未打开智联招聘标签页", items: [] };
  if (raw === "CHROME_NOT_RUNNING") return { status: "unknown", note: "Chrome 未运行", items: [] };
  if (raw.startsWith("ERR:")) return { status: "unknown", note: raw, items: [] };
  try {
    return JSON.parse(raw);
  } catch {
    return { status: "unknown", note: "智联页面解析失败", items: [] };
  }
}

function openLiepinImDrawer() {
  const js = [
    "(() => {",
    "  const existing = document.querySelectorAll('.im-ui-contact-list-item').length;",
    "  if (existing > 0) return 'already-open:' + existing;",
    "  const btn = document.querySelector('.im-ui-basic-entry');",
    "  if (btn) { btn.click(); return 'clicked'; }",
    "  return 'no-entry';",
    "})()"
  ].join("\n");
  return runJsInChromeTab(["c.liepin.com", "liepin.com"], js);
}

function scrapeLiepin() {
  const js = [
    "(() => {",
    "  const url = location.href;",
    "  if (/captcha|verify|安全验证/.test(url + ' ' + document.title)) {",
    "    return JSON.stringify({ status: 'captcha', url, items: [] });",
    "  }",
    "  if (url.includes('passport.liepin.com') || url.includes('/login')) {",
    "    return JSON.stringify({ status: 'offline', url, items: [] });",
    "  }",
    "  const loggedIn = !!(document.querySelector('.im-ui-basic-entry, .im-ui-contact-list-item, [class*=header-quick-menu], [class*=user], [class*=avatar]') || (document.body.innerText || '').includes('退出') || (document.body.innerText || '').includes('简历'));",
    "  if (!loggedIn) return JSON.stringify({ status: 'offline', url, items: [] });",
    "  const nodes = Array.from(document.querySelectorAll('.im-ui-contact-list-item'));",
    "  const seen = new Set();",
    "  const items = [];",
    "  for (const el of nodes.slice(0, 30)) {",
    "    const name = (el.querySelector('.im-ui-contact-title-name')?.innerText || '').trim();",
    "    const sub = (el.querySelector('.im-ui-contact-title-sub')?.innerText || '').trim();",
    "    const company = sub.includes('·') ? sub.split('·').slice(1).join('·').trim() : sub;",
    "    const time = (el.querySelector('.contact-time')?.innerText || '').trim();",
    "    const rawMsg = (el.querySelector('.im-ui-contact-item-message')?.innerText || '').replace(/\s+/g, ' ').trim();",
    "    const badgeEl = el.querySelector('sup.ant-im-badge-count, .ant-im-badge-count');",
    "    const unread = badgeEl ? (parseInt(badgeEl.getAttribute('title') || badgeEl.innerText || '0', 10) || 0) : 0;",
    "    const key = name + '|' + company;",
    "    if (!name || seen.has(key)) continue;",
    "    seen.add(key);",
    "    let readStatus = 'delivered';",
    "    let isHrReply = false;",
    "    let lastMessageRole = 'me';",
    "    let cleanMsg = rawMsg;",
    "    if (rawMsg.startsWith('[未读]')) {",
    "      readStatus = 'delivered';",
    "      lastMessageRole = 'me';",
    "      cleanMsg = rawMsg.replace(/^\[未读\]\s*/, '');",
    "    } else if (rawMsg.startsWith('[已读]')) {",
    "      readStatus = 'read_no_reply';",
    "      lastMessageRole = 'me';",
    "      cleanMsg = rawMsg.replace(/^\[已读\]\s*/, '');",
    "    } else if (unread > 0 || (rawMsg.length > 0 && !rawMsg.startsWith('这是我的简历'))) {",
    "      readStatus = 'replied';",
    "      isHrReply = true;",
    "      lastMessageRole = 'hr';",
    "    }",
    "    if (unread > 0) {",
    "      readStatus = 'replied';",
    "      isHrReply = true;",
    "      lastMessageRole = 'hr';",
    "    }",
    "    items.push({ name, company, time, unread, readStatus, isHrReply, lastMessageRole, lastMsg: cleanMsg.slice(0, 180) });",
    "  }",
    "  const note = items.length > 0 ? ('在线，已扫描 ' + items.length + ' 条会话') : '在线（猎聘消息抽屉未加载出联系人）';",
    "  return JSON.stringify({ status: 'online', url, count: items.length, note, items });",
    "})()"
  ].join("\n");

  const raw = runJsInChromeTab(["c.liepin.com", "liepin.com"], js);
  if (raw === "NO_TAB") return { status: "unknown", note: "Chrome 未打开猎聘标签页", items: [] };
  if (raw === "CHROME_NOT_RUNNING") return { status: "unknown", note: "Chrome 未运行", items: [] };
  if (raw.startsWith("ERR:")) return { status: "unknown", note: raw, items: [] };
  try {
    return JSON.parse(raw);
  } catch {
    return { status: "unknown", note: "猎聘页面解析失败", items: [] };
  }
}

function notifyMac(title, subtitle, body) {
  const clean = s => String(s || "").replace(/[\\"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  const script = `display notification "${clean(body)}" with title "${clean(title)}" subtitle "${clean(subtitle)}" sound name "Glass"`;
  try {
    execFileSync("osascript", ["-e", script], { encoding: "utf8", timeout: 8000 });
    return { sent: true, title, subtitle, body: clean(body) };
  } catch (err) {
    return { sent: false, error: String(err.stderr || err.message || err).slice(0, 200), title, subtitle, body: clean(body) };
  }
}

function sendEventNotifications(changes, newlyOffline, newlyCaptcha) {
  const sent = [];
  if (changes.newReplies.length > 0) {
    const names = changes.newReplies.map(r => `${r.company}${r.hrName ? "·" + r.hrName : ""}`);
    const body = names.slice(0, 3).join("、") + (names.length > 3 ? ` 等 ${names.length} 家` : "") + " 刚回复了消息";
    sent.push(notifyMac("要饭指南", "HR 新回复", body));
  }
  if (newlyOffline.length > 0 || newlyCaptcha.length > 0) {
    const bits = [];
    if (newlyOffline.length) bits.push(newlyOffline.join("、") + " 已掉线，需要重新扫码登录");
    if (newlyCaptcha.length) bits.push(newlyCaptcha.join("、") + " 出现验证码，需要手动处理");
    sent.push(notifyMac("要饭指南", "平台登录异常", bits.join("；")));
  }
  return sent;
}

function applyResults(results, meta) {
  if (!fs.existsSync(DATA_PATH)) {
    throw new Error("data.json not found. Run node init.mjs first.");
  }
  const data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  const checkedAt = nowIsoSh();


  const changes = {
    offlinePlatforms: [],
    captchaPlatforms: [],
    newReplies: [],
    newlyRead: [],
    historicalAdded: 0,
    pendingEmails: (data.emailQueue || []).filter(e => e.status === "queued").length
  };

  const prevStatus = {};
  for (const key of ["boss", "liepin", "zhilian"]) prevStatus[key] = data.platforms[key]?.status || "unknown";

  for (const [key, res] of Object.entries(results)) {
    const p = data.platforms[key] || { key, name: key };
    p.status = res.status || "unknown";
    p.lastChecked = checkedAt;
    const items = Array.isArray(res.items) ? res.items : [];
    p.unreadCount = items.reduce((s, it) => {
      if (key === "zhilian" && !matchJob(data.jobs, key, it.company, it.name)) return s;
      return s + (it.unread || 0);
    }, 0);
    p.newRepliesCount = items.filter(it => it.isHrReply).length;
    p.note = res.note || (p.status === "online" ? `在线，已扫描 ${items.length} 条会话` : p.status);
    data.platforms[key] = p;

    if (p.status === "offline") changes.offlinePlatforms.push(p.name);
    if (p.status === "captcha") changes.captchaPlatforms.push(p.name);

    for (const item of items) {
      const existing = matchJob(data.jobs, key, item.company, item.name);
      if (existing) {
        const prevRead = existing.readStatus;
        const prevReply = existing.latestReply;
        existing.lastCheckedAt = checkedAt;

        const msgIsSystem = isSystemHint(item.lastMsg);
        const msgIsMine = isMyOutgoingNotice(item.lastMsg) || item.lastMessageRole === "me";
        const realHrReply = Boolean(item.isHrReply) && !msgIsSystem && !msgIsMine;
        const hasUnread = Number(item.unread) > 0;
        if (realHrReply || hasUnread) {
          existing.readStatus = "replied";
          if (existing.stage === "greeted" || existing.stage === "resume_sent" || existing.stage === "pending") {
            existing.stage = "replied";
          }
          const isBrandNewMsg = Boolean(item.lastMsg && !msgIsSystem && !msgIsMine && item.lastMsg !== prevReply);
          if (isBrandNewMsg || (hasUnread && existing.needsMyReply !== true)) {
            existing.lastMessageRole = "hr";
            existing.needsMyReply = true;
          }
          if (isBrandNewMsg) {
            existing.latestReply = item.lastMsg;
            existing.lastStatusChangeAt = checkedAt;
            existing.timeline.push({
              at: checkedAt,
              type: "replied",
              text: `HR 回复：${item.lastMsg.slice(0, 80)}`
            });
            changes.newReplies.push({
              platform: p.name,
              company: existing.company,
              title: existing.title,
              hrName: existing.hrName || item.name,
              reply: item.lastMsg
            });
          }
        } else if (msgIsMine && !hasUnread) {
          if (existing.needsMyReply !== true) existing.lastMessageRole = "me";
        } else if (msgIsSystem && !existing.lastMessageRole) {
          existing.lastMessageRole = "system";
        } else if (item.readStatus === "read_no_reply" && prevRead !== "read_no_reply" && prevRead !== "replied") {
          existing.readStatus = "read_no_reply";
          existing.lastStatusChangeAt = checkedAt;
          existing.timeline.push({
            at: checkedAt,
            type: "read",
            text: `对方已读消息（${item.time || "刚刚"}）`
          });
          changes.newlyRead.push({
            platform: p.name,
            company: existing.company,
            title: existing.title,
            hrName: existing.hrName || item.name
          });
        }
      } else if (item.company || item.name) {
        const histId = `hist-${key}-${Buffer.from((item.name + "|" + item.company).slice(0, 40)).toString("hex").slice(0, 12)}`;
        const alreadyHist = data.jobs.find(j => j.id === histId);
        if (!alreadyHist) {
          data.jobs.push({
            id: histId,
            platform: key,
            company: item.company || "（历史沟通）",
            title: item.title || "历史沟通岗位",
            salary: "",
            location: "",
            hrName: item.name || "",
            hrTitle: "",
            url: "",
            resumeVersion: loadConfig().defaultResumeVersion,
            stage: item.isHrReply ? "replied" : "greeted",
            readStatus: item.readStatus || "delivered",
            riskTags: [],
            passReason: "",
            greeting: "",
            latestReply: item.isHrReply ? item.lastMsg : "",
            appliedAt: null,
            lastStatusChangeAt: checkedAt,
            lastCheckedAt: checkedAt,
            isHistorical: true,
            interview: { time: "", location: "", salaryTalk: "", certSent: false, portfolioPending: false },
            notes: `从 ${p.name} 消息列表自动归档（消息时间：${item.time || "未知"}）`,
            timeline: [
              { at: checkedAt, type: "historical", text: `自动归档历史会话：${(item.lastMsg || "").slice(0, 70)}` }
            ]
          });
          changes.historicalAdded++;
        } else {
          alreadyHist.lastCheckedAt = checkedAt;
          if (item.isHrReply && item.lastMsg && item.lastMsg !== alreadyHist.latestReply) {
            alreadyHist.latestReply = item.lastMsg;
            alreadyHist.readStatus = "replied";
            alreadyHist.stage = "replied";
          }
        }
      }
    }
  }

  data.meta.updatedAt = checkedAt;
  data.monitorLogs = data.monitorLogs || [];
  data.monitorLogs.unshift({
    at: checkedAt,
    platforms: {
      boss: data.platforms.boss.status,
      liepin: data.platforms.liepin.status,
      zhilian: data.platforms.zhilian.status
    },
    changes
  });
  data.monitorLogs = data.monitorLogs.slice(0, 30);

  // ---- monitorMeta: real run ledger ----
  const prevMeta = data.monitorMeta || {};
  const runSeq = (Number(prevMeta.runSeq) || 0) + 1;
  const finishedAt = nowIsoSh();
  const durationMs = Date.now() - meta.startedMs;
  const platSummary = {};
  for (const key of ["boss", "liepin", "zhilian"]) {
    const res = results[key] || {};
    const items = Array.isArray(res.items) ? res.items : [];
    const ev = (meta.reloadEvidence && meta.reloadEvidence[key]) || [];
    platSummary[key] = {
      status: res.status || "unknown",
      scanned: items.length,
      unread: items.reduce((s, it) => s + (it.unread || 0), 0),
      reloaded: ev.some(e => e.result === "reloaded"),
      reloadedTabs: ev.map(e => e.tab + " " + e.url),
      retried: Boolean(meta.retried && meta.retried[key]),
      note: res.note || ""
    };
  }
  const parts = [];
  if (changes.newReplies.length) parts.push(`新回复 ${changes.newReplies.length} 条`);
  if (changes.newlyRead.length) parts.push(`新变已读 ${changes.newlyRead.length} 家`);
  if (changes.offlinePlatforms.length) parts.push(`掉线：${changes.offlinePlatforms.join("、")}`);
  if (changes.captchaPlatforms.length) parts.push(`触发验证：${changes.captchaPlatforms.join("、")}`);
  if (changes.historicalAdded) parts.push(`新归档历史 ${changes.historicalAdded} 条`);
  if (!parts.length) parts.push("无新回复、无新已读");
  const run = {
    id: `run-${runSeq}-${meta.startedMs}`,
    seq: runSeq,
    trigger: meta.trigger,
    startedAt: meta.startedAt,
    finishedAt,
    durationMs,
    reloaded: meta.reloaded,
    reloadSkippedReason: meta.reloadSkippedReason || "",
    frontBefore: meta.reloadEvidence ? meta.reloadEvidence.frontBefore : "",
    frontAfter: meta.reloadEvidence ? meta.reloadEvidence.frontAfter : "",
    summary: parts.join("；"),
    platforms: platSummary
  };
  const recentRuns = [run, ...((prevMeta.recentRuns) || [])].slice(0, 15);
  data.monitorMeta = {
    runSeq,
    isRunning: false,
    currentRun: null,
    lastRun: run,
    recentRuns
  };

  const newlyOffline = [];
  const newlyCaptcha = [];
  for (const key of ["boss", "liepin", "zhilian"]) {
    const st = data.platforms[key]?.status;
    const name = data.platforms[key]?.name || key;
    if (st === "offline" && prevStatus[key] !== "offline") newlyOffline.push(name);
    if (st === "captcha" && prevStatus[key] !== "captcha") newlyCaptcha.push(name);
  }
  const notifications = meta.noNotify ? [] : sendEventNotifications(changes, newlyOffline, newlyCaptcha);
  run.notifications = notifications;
  run.changes = {
    newReplies: changes.newReplies.length,
    newlyRead: changes.newlyRead.length,
    offline: changes.offlinePlatforms,
    captcha: changes.captchaPlatforms
  };

  if (fs.existsSync(DATA_PATH)) {
    const latestSettings = readDataFile().settings;
    if (latestSettings !== undefined) data.settings = latestSettings;
    else delete data.settings;
  }
  writeJsonAtomic(DATA_PATH, data);

  return {
    ok: true,
    checkedAt,
    platforms: data.platforms,
    changes,
    notifications,
    monitorMeta: data.monitorMeta
  };
}

function markRunning(trigger, startedAt) {
  const data = readDataFile();
  const prev = data.monitorMeta || {};
  data.monitorMeta = {
    runSeq: Number(prev.runSeq) || 0,
    isRunning: true,
    currentRun: { trigger, startedAt },
    lastRun: prev.lastRun || null,
    recentRuns: prev.recentRuns || []
  };
  writeJsonAtomic(DATA_PATH, data);
}

function clearRunning() {
  try {
    const data = readDataFile();
    if (data.monitorMeta && data.monitorMeta.isRunning) {
      data.monitorMeta.isRunning = false;
      data.monitorMeta.currentRun = null;
      writeJsonAtomic(DATA_PATH, data);
    }
  } catch {}
}

const SCRAPERS = { boss: scrapeBoss, liepin: scrapeLiepin, zhilian: scrapeZhilian };

export async function runMonitor(options = {}) {
  if (!fs.existsSync(DATA_PATH)) {
    throw new Error("data.json not found. Run seed.mjs first.");
  }
  const trigger = ["auto", "manual", "ai", "ari"].includes(options.trigger) ? options.trigger : "manual";
  const noReload = Boolean(options.noReload);
  if (!acquireLock()) {
    return { ok: false, busy: true, error: "已有一轮巡检正在进行，已跳过本次" };
  }
  const startedMs = Date.now();
  const startedAt = nowIsoSh();
  try {
    markRunning(trigger, startedAt);

    let reloadEvidence = null;
    let reloaded = false;
    let reloadSkippedReason = "";
    if (noReload) {
      reloadSkippedReason = "--no-reload";
    } else {
      reloadEvidence = reloadPlatformTabs();
      reloaded = ["boss", "liepin", "zhilian"].some(k => (reloadEvidence[k] || []).some(e => e.result === "reloaded"));
      if (reloadEvidence.error) reloadSkippedReason = reloadEvidence.error;
      // Wait for pages and their data requests to finish loading.
      await sleep(3500);
      for (let i = 0; i < 6; i++) {
        const states = Object.values(PLATFORM_TABS).map(p => tabLoadingState(p.patterns));
        if (!states.includes("true")) break;
        await sleep(1000);
      }
    }

    const results = {};
    const retried = {};
    const lpOpen = openLiepinImDrawer();
    if (lpOpen === "clicked") await sleep(2000);

    for (const key of ["boss", "liepin", "zhilian"]) {
      if (key === "liepin") {
        const lpOpen2 = openLiepinImDrawer();
        if (lpOpen2 === "clicked") await sleep(2000);
      }
      let res = SCRAPERS[key]();
      const tabs = reloadEvidence ? reloadEvidence[key] || [] : null;
      if (tabs && tabs.length === 0 && res.status !== "unknown") {
        // pattern mismatch fallback; keep scraped result
      }
      if (res.status === "online" && (!res.items || res.items.length === 0)) {
        await sleep(2000);
        const again = SCRAPERS[key]();
        retried[key] = true;
        if (again && (again.status !== "online" || (again.items && again.items.length > 0))) res = again;
      }
      if (reloadEvidence) {
        const ev = reloadEvidence[key] || [];
        res.reload = ev.length ? ev : [];
      }
      results[key] = res;
    }

    return applyResults(results, {
      trigger, startedAt, startedMs, reloaded, reloadSkippedReason, reloadEvidence, retried,
      noNotify: Boolean(options.noNotify)
    });
  } catch (err) {
    clearRunning();
    throw err;
  } finally {
    releaseLock();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  let trigger = "manual";
  let noReload = false;
  for (const a of argv) {
    if (a.startsWith("--trigger=")) trigger = a.slice("--trigger=".length);
    if (a === "--no-reload") noReload = true;
  }
  const noNotify = argv.includes("--no-notify");
  runMonitor({ trigger, noReload, noNotify }).then(out => {
    console.log(JSON.stringify(out, null, 2));
    if (out && out.busy) process.exit(2);
  }).catch(err => {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  });
}
