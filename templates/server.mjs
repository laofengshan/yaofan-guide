#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";
import { fetchJobChat, sendJobReply, sendJobResume, focusChromeTab, isSystemHint } from "./chat-bridge.mjs";
import { loadConfig, resumeMap, normalizeResumeKey, resumeLabel, scheduleMinutes } from "./config.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.join(__dirname, "data.json");
const EXAMPLE_DATA_PATH = path.join(__dirname, "data.example.json");

// 首次启动没有 data.json 时，自动生成一个空台账（不含示例岗位）。
if (!fs.existsSync(DATA_PATH) && fs.existsSync(EXAMPLE_DATA_PATH)) {
  const empty = JSON.parse(fs.readFileSync(EXAMPLE_DATA_PATH, "utf8"));
  empty.jobs = [];
  empty.meta.isExample = false;
  fs.writeFileSync(DATA_PATH, JSON.stringify(empty, null, 2), "utf8");
  console.log("[init] 已根据 data.example.json 创建空台账 data.json");
}
const PUBLIC_DIR = path.join(__dirname, "public");

const MONITOR_PATH = path.join(__dirname, "monitor.mjs");

// ---- Real scheduler: Asia/Shanghai, 09:00-22:30 at :00 and :30 ----
let nextRunAtMs = null;
let schedulerTimer = null;
let monitorInFlight = null;

function shWall(ms) {
  return new Date(ms + 8 * 3600 * 1000);
}

function computeNextRunMs(nowMs = Date.now()) {
  const sh = shWall(nowMs);
  const y = sh.getUTCFullYear(), m = sh.getUTCMonth(), d = sh.getUTCDate();
  const minutesNow = sh.getUTCHours() * 60 + sh.getUTCMinutes() + sh.getUTCSeconds() / 60 + sh.getUTCMilliseconds() / 60000;
  const { start, end } = scheduleMinutes();
  // wall-clock minutes -> epoch ms (Shanghai = UTC+8)
  const at = (dayOffset, mins) => Date.UTC(y, m, d + dayOffset, 0, mins) - 8 * 3600 * 1000;
  if (minutesNow < start) return at(0, start);
  const step = scheduleMinutes().interval;
  let slot = (Math.floor(minutesNow / step) + 1) * step;
  if (slot < start) slot = start;
  if (slot > end) return at(1, start);
  return at(0, slot);
}

function isoShFromMs(ms) {
  if (!ms) return null;
  const sh = shWall(ms);
  const pad = n => String(n).padStart(2, "0");
  return `${sh.getUTCFullYear()}-${pad(sh.getUTCMonth() + 1)}-${pad(sh.getUTCDate())}T${pad(sh.getUTCHours())}:${pad(sh.getUTCMinutes())}:${pad(sh.getUTCSeconds())}+08:00`;
}

function spawnMonitor(trigger) {
  if (monitorInFlight) return monitorInFlight.then(r => ({ ...r, joinedExisting: true }));
  monitorInFlight = new Promise(resolve => {
    const child = spawn(process.execPath, [MONITOR_PATH, `--trigger=${trigger}`], { cwd: __dirname });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", c => { stdout += c; });
    child.stderr.on("data", c => { stderr += c; });
    const killer = setTimeout(() => child.kill("SIGTERM"), 120000);
    child.on("close", code => {
      clearTimeout(killer);
      let parsed = null;
      try { parsed = JSON.parse(stdout); } catch {}
      resolve({ code, parsed, stderr: stderr.slice(0, 500) });
    });
    child.on("error", err => {
      clearTimeout(killer);
      resolve({ code: -1, parsed: null, stderr: err.message });
    });
  }).finally(() => { monitorInFlight = null; });
  return monitorInFlight;
}

function scheduleNext() {
  if (schedulerTimer) clearTimeout(schedulerTimer);
  nextRunAtMs = computeNextRunMs(Date.now());
  const delay = Math.max(1000, nextRunAtMs - Date.now());
  schedulerTimer = setTimeout(async () => {
    const planned = nextRunAtMs;
    try {
      // If a manual run is in flight, wait for it rather than starting a concurrent reload.
      if (monitorInFlight) await monitorInFlight.catch(() => {});
      const r = await spawnMonitor("auto");
      console.log(`[scheduler] auto run for ${isoShFromMs(planned)} -> exit ${r.code} ${r.parsed?.monitorMeta?.lastRun?.id || r.parsed?.error || r.stderr || ""}`);
    } catch (err) {
      console.error("[scheduler] error", err.message);
    } finally {
      scheduleNext();
    }
  }, delay);
  console.log(`[scheduler] next auto monitor at ${isoShFromMs(nextRunAtMs)}`);
}

function monitorMetaForResponse(data) {
  const meta = data.monitorMeta || { runSeq: 0, isRunning: false, lastRun: null, recentRuns: [] };
  let lockRunning = false;
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(__dirname, "monitor.lock"), "utf8"));
    try { process.kill(lock.pid, 0); lockRunning = Date.now() - (lock.at || 0) < 180000; } catch {}
  } catch {}
  return {
    ...meta,
    isRunning: Boolean(meta.isRunning) || Boolean(monitorInFlight) || lockRunning,
    nextRunAt: isoShFromMs(nextRunAtMs || computeNextRunMs()),
    serverNow: nowIsoSh(),
    schedule: (() => { const c = loadConfig(); return `每天 ${c.schedule.start}–${c.schedule.end} 每 ${c.schedule.intervalMinutes} 分钟自动巡检（北京时间）`; })()
  };
}

const PORT = Number(process.env.PORT || loadConfig().port || 5720);
const HOST = "127.0.0.1";

function nowIsoSh() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  const sh = new Date(d.getTime() + 8 * 3600 * 1000);
  return `${sh.getUTCFullYear()}-${pad(sh.getUTCMonth() + 1)}-${pad(sh.getUTCDate())}T${pad(sh.getUTCHours())}:${pad(sh.getUTCMinutes())}:${pad(sh.getUTCSeconds())}+08:00`;
}

function readData() {
  return JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
}

const DEFAULT_SETTINGS = {
  discoveryEnabled: true,
  discoveryFrequency: "twice_daily",
  discoveryMorningTime: "10:00",
  discoveryAfternoonTime: "15:00",
  discoveryTimezone: "Asia/Shanghai"
};

function isValidSetting(key, value) {
  if (!Object.hasOwn(DEFAULT_SETTINGS, key)) return false;
  if (key === "discoveryFrequency") return ["daily", "twice_daily", "every_2_days", "manual"].includes(value);
  if (key === "discoveryMorningTime" || key === "discoveryAfternoonTime") {
    return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) && value.length === 5;
  }
  if (key === "discoveryTimezone") return value === "Asia/Shanghai";
  return typeof value === "boolean";
}

function getSettings(data) {
  const result = { ...DEFAULT_SETTINGS };
  for (const [key, value] of Object.entries(data?.settings || {})) {
    if (!Object.hasOwn(DEFAULT_SETTINGS, key)) {
      if (key !== "__proto__") result[key] = value;
    } else if (isValidSetting(key, value)) result[key] = value;
  }
  return result;
}

function writeData(data, options = {}) {
  // Preserve settings saved while an asynchronous operation was in progress.
  const latest = fs.existsSync(DATA_PATH) ? readData() : {};
  data.settings = options.updateSettings ? getSettings(data) : getSettings(latest);
  data.meta.updatedAt = nowIsoSh();
  const tmp = DATA_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, DATA_PATH);
}

function normalizeKey(str) {
  return (str || "")
    .replace(/（.*?）|(.*?)/g, "")
    .replace(/北京|上海|中国|有限公司|有限责任公司|股份有限公司/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function computeDerived(data) {
  const jobs = data.jobs || [];
  const todayStr = nowIsoSh().slice(0, 10);
  const nowMs = Date.now();

  // Duplicate detection by normalized company + core title
  const keyMap = new Map();
  for (const j of jobs) {
    if (j.isHistorical) continue;
    const k = normalizeKey(j.company) + "::" + normalizeKey(j.title).slice(0, 6);
    if (!keyMap.has(k)) keyMap.set(k, []);
    keyMap.get(k).push(j.id);
  }
  const duplicateIds = new Set();
  for (const ids of keyMap.values()) {
    if (ids.length > 1) ids.forEach(id => duplicateIds.add(id));
  }

  const activeJobs = jobs.filter(j => !j.isHistorical && j.stage !== "passed");
  const passedJobs = jobs.filter(j => !j.isHistorical && j.stage === "passed");
  const historicalJobs = jobs.filter(j => j.isHistorical);

  const todayApplied = activeJobs.filter(j => (j.appliedAt || "").startsWith(todayStr)).length;
  const totalApplied = activeJobs.filter(j => j.stage !== "pending").length;
  const readCount = activeJobs.filter(j => ["read_no_reply", "viewed", "replied"].includes(j.readStatus)).length;
  const repliedCount = activeJobs.filter(j => j.readStatus === "replied" || ["replied", "interview", "offer"].includes(j.stage)).length;
  const interviewCount = activeJobs.filter(j => ["interview", "offer"].includes(j.stage)).length;

  // Resume A/B (or multi-version) comparison, driven by config.resumeVersions
  const cfgForStats = loadConfig();
  const resumeStats = {};
  for (const v of cfgForStats.resumeVersions) resumeStats[v.key] = { total: 0, read: 0, replied: 0 };
  for (const j of activeJobs) {
    if (j.stage === "pending") continue;
    const rv = normalizeResumeKey(j.resumeVersion, cfgForStats);
    if (!resumeStats[rv]) resumeStats[rv] = { total: 0, read: 0, replied: 0 };
    resumeStats[rv].total++;
    if (["read_no_reply", "viewed", "replied"].includes(j.readStatus)) resumeStats[rv].read++;
    if (j.readStatus === "replied" || ["replied", "interview", "offer"].includes(j.stage)) resumeStats[rv].replied++;
  }

  // Follow-up reminders: read > 48h no reply OR delivered > 72h unread
  const followUps = [];
  for (const j of activeJobs) {
    if (j.stage === "replied" || j.stage === "interview" || j.stage === "offer" || j.stage === "pending") continue;
    const refTime = Date.parse(j.lastStatusChangeAt || j.appliedAt || "");
    if (!Number.isFinite(refTime)) continue;
    const hours = (nowMs - refTime) / 3600000;
    if (j.readStatus === "read_no_reply" && hours >= 48) {
      followUps.push({ jobId: j.id, company: j.company, title: j.title, reason: `已读超 ${Math.floor(hours)} 小时未回复`, hours: Math.floor(hours) });
    } else if (j.readStatus === "delivered" && hours >= 72) {
      followUps.push({ jobId: j.id, company: j.company, title: j.title, reason: `投递超 ${Math.floor(hours / 24)} 天未读`, hours: Math.floor(hours) });
    }
  }

  const urgentReplies = activeJobs.filter(j => j.ignored !== true && j.needsMyReply === true);
  const activeChats = activeJobs.filter(j =>
    j.stage === "replied" ||
    j.stage === "interview" ||
    j.stage === "offer" ||
    j.readStatus === "replied" ||
    Boolean(j.resumeRequested) ||
    (j.latestReply && !isSystemHint(j.latestReply))
  );
  const upcomingInterviews = activeJobs.filter(j => j.stage === "interview" || (j.interview && j.interview.time));
  const pendingEmails = (data.emailQueue || []).filter(e => e.status === "queued");

  return {
    duplicateIds: Array.from(duplicateIds),
    stats: {
      todayApplied,
      totalApplied,
      readCount,
      repliedCount,
      interviewCount,
      activeChatsCount: activeChats.length,
      passedCount: passedJobs.length,
      historicalCount: historicalJobs.length,
      resumeStats
    },
    activeChats,
    todayActions: {
      urgentReplies,
      followUps,
      pendingEmails,
      upcomingInterviews
    }
  };
}

function generateEmailDraft({ company, title, resumeVersion, notes }) {
  const cfg = loadConfig();
  const key = normalizeResumeKey(resumeVersion, cfg);
  const ver = cfg.resumeVersions.find(v => v.key === key) || {};
  const name = cfg.profile.displayName || "";
  const intro = (ver.emailIntro || "").trim();
  const lines = [
    `您好，`,
    `关注到贵司（${company || "贵司"}）正在招聘「${title || "相关岗位"}」，非常希望能有机会自荐。`,
    intro && !intro.startsWith("（") ? intro : null,
    notes ? `结合岗位要点（${notes.trim()}），我的过往实操经验与团队当前方向非常契合。` : null,
    `附件附上我的个人简历（${ver.label || "简历"}），期待有机会进一步沟通。`,
    `祝工作顺利！`,
    name || null
  ].filter(Boolean);
  return { subject: `自荐｜${title || "相关岗位"}${name ? " - " + name : ""}`, body: lines.join("\n") };
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", chunk => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) reject(new Error("Payload too large"));
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon"
};

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = urlObj.pathname;

  try {
    if (pathname === "/api/state" && req.method === "GET") {
      const data = readData();
      const cfg = loadConfig();
      return sendJson(res, 200, { ...data, settings: getSettings(data), derived: computeDerived(data), monitorMeta: monitorMetaForResponse(data), config: { profile: cfg.profile, resumeVersions: cfg.resumeVersions, defaultResumeVersion: cfg.defaultResumeVersion } });
    }

    if (pathname === "/api/settings" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, settings: getSettings(readData()) });
    }

    if (pathname === "/api/settings" && req.method === "PATCH") {
      let patch;
      try { patch = await parseBody(req); }
      catch { return sendJson(res, 400, { ok: false, error: "设置内容不是有效的 JSON" }); }
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        return sendJson(res, 400, { ok: false, error: "设置内容必须是对象" });
      }
      for (const [key, value] of Object.entries(patch)) {
        if (!isValidSetting(key, value)) {
          return sendJson(res, 400, { ok: false, error: "无效的设置项：" + key });
        }
      }
      const data = readData();
      const nextSettings = { ...getSettings(data), ...patch };
      if (Object.keys(patch).some(key => key.startsWith("discovery")) &&
          nextSettings.discoveryFrequency === "twice_daily" &&
          nextSettings.discoveryMorningTime >= nextSettings.discoveryAfternoonTime) {
        return sendJson(res, 400, { ok: false, error: "下午收集时间需要晚于上午收集时间" });
      }
      data.settings = nextSettings;
      writeData(data, { updateSettings: true });
      return sendJson(res, 200, { ok: true, settings: data.settings, derived: computeDerived(data) });
    }

    if (pathname === "/api/monitor/run" && req.method === "POST") {
      let trigger = urlObj.searchParams.get("trigger") || "manual";
      if (!["manual", "ai", "ari", "auto"].includes(trigger)) trigger = "manual";
      const r = await spawnMonitor(trigger);
      const data = readData();
      const meta = monitorMetaForResponse(data);
      if (!r.parsed || r.parsed.ok === false) {
        const busy = Boolean(r.parsed?.busy) || r.code === 2;
        return sendJson(res, busy ? 409 : 500, {
          ok: false,
          busy,
          error: r.parsed?.error || r.stderr || "巡检进程失败",
          monitorMeta: meta,
          state: { ...data, derived: computeDerived(data), monitorMeta: meta }
        });
      }
      return sendJson(res, 200, {
        summary: r.parsed,
        monitorMeta: meta,
        state: { ...data, derived: computeDerived(data), monitorMeta: meta }
      });
    }

    if (pathname === "/api/monitor/restore-tabs" && req.method === "POST") {
      const script = `
tell application "Google Chrome"
  if not running then launch
  set hasBoss to false
  set hasLiepin to false
  set hasZhilian to false
  set targetWin to missing value
  repeat with w in windows
    repeat with t in tabs of w
      set u to URL of t
      if u contains "zhipin.com/web/geek/chat" then
        set hasBoss to true
        set targetWin to w
      else if u contains "liepin.com" and u does not contain "wow.liepin.com" then
        set hasLiepin to true
        set targetWin to w
      else if u contains "i.zhaopin.com/im" then
        set hasZhilian to true
        set targetWin to w
      end if
    end repeat
  end repeat
  set restored to ""
  if (not hasBoss) or (not hasLiepin) or (not hasZhilian) then
    if targetWin is missing value then
      set targetWin to make new window
      set firstUsed to false
    else
      set firstUsed to true
    end if
    if not hasBoss then
      if not firstUsed then
        set URL of active tab of targetWin to "https://www.zhipin.com/web/geek/chat"
        set firstUsed to true
      else
        make new tab at end of tabs of targetWin with properties {URL:"https://www.zhipin.com/web/geek/chat"}
      end if
      set restored to restored & "boss,"
    end if
    if not hasLiepin then
      if not firstUsed then
        set URL of active tab of targetWin to "https://c.liepin.com/"
        set firstUsed to true
      else
        make new tab at end of tabs of targetWin with properties {URL:"https://c.liepin.com/"}
      end if
      set restored to restored & "liepin,"
    end if
    if not hasZhilian then
      if not firstUsed then
        set URL of active tab of targetWin to "https://i.zhaopin.com/im"
        set firstUsed to true
      else
        make new tab at end of tabs of targetWin with properties {URL:"https://i.zhaopin.com/im"}
      end if
      set restored to restored & "zhilian,"
    end if
    try
      set minimized of targetWin to true
    end try
  end if
  return restored
end tell
`;
      try {
        const out = execFileSync("osascript", ["-e", script], { encoding: "utf8", timeout: 15000 }).trim();
        const restored = out ? out.split(",").filter(Boolean) : [];
        return sendJson(res, 200, { ok: true, restored, message: restored.length ? ("已补开后台标签页：" + restored.join("、")) : "三个平台标签页均已在后台运行" });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message || "恢复后台窗口失败" });
      }
    }

    if (pathname === "/api/chrome/focus" && req.method === "POST") {
      const body = await parseBody(req);
      const r = focusChromeTab(body.platform);
      return sendJson(res, r.ok ? 200 : 400, r);
    }

    if (pathname.startsWith("/api/jobs/") && pathname.endsWith("/chat") && req.method === "GET") {
      const id = decodeURIComponent(pathname.slice("/api/jobs/".length, -"/chat".length));
      const data = readData();
      const job = data.jobs.find(j => j.id === id);
      if (!job) return sendJson(res, 404, { ok: false, error: "未找到该岗位" });
      const result = await fetchJobChat(job);
      if (job.platform === "boss" && result.ok && !result.unsupported && (!Array.isArray(result.messages) || !result.messages.length)) {
        return sendJson(res, 200, { ...result, messages: [], job, warning: "本次没有拉取到 BOSS 对话内容" });
      }
      if (result.ok && !result.unsupported) {
        let changed = false;
        if (result.latestHrReply && !isSystemHint(result.latestHrReply) && result.latestHrReply !== job.latestReply) {
          job.latestReply = result.latestHrReply;
          job.readStatus = "replied";
          if (job.stage === "greeted" || job.stage === "pending") job.stage = "replied";
          changed = true;
        } else if (isSystemHint(job.latestReply) && result.latestHrReply) {
          job.latestReply = result.latestHrReply;
          changed = true;
        }
        if (typeof result.resumeRequested === "boolean" && job.resumeRequested !== result.resumeRequested) {
          job.resumeRequested = result.resumeRequested;
          changed = true;
        }
        if (result.resumeSentInChat && !job.resumeSent) {
          job.resumeSent = true;
          changed = true;
        }
        job.lastChatSyncAt = nowIsoSh();
        if (changed) writeData(data);
        return sendJson(res, 200, { ...result, job, derived: computeDerived(data) });
      }
      return sendJson(res, result.ok ? 200 : 400, { ...result, job });
    }

    if (pathname.startsWith("/api/jobs/") && pathname.endsWith("/reply") && req.method === "POST") {
      const id = decodeURIComponent(pathname.slice("/api/jobs/".length, -"/reply".length));
      const body = await parseBody(req);
      const text = String(body.text || "").trim();
      if (!text) return sendJson(res, 400, { ok: false, error: "回复内容不能为空" });
      const data = readData();
      const job = data.jobs.find(j => j.id === id);
      if (!job) return sendJson(res, 404, { ok: false, error: "未找到该岗位" });
      const result = await sendJobReply(job, text);
      if (!result.ok) return sendJson(res, 400, result);
      const now = nowIsoSh();
      job.lastStatusChangeAt = now;
      job.lastMessageRole = "me";
      job.needsMyReply = false;
      job.timeline = job.timeline || [];
      job.timeline.push({ at: now, type: "reply_sent", text: "直接回复 HR：" + text.slice(0, 120) });
      if (result.latestHrReply && !isSystemHint(result.latestHrReply)) {
        job.latestReply = result.latestHrReply;
      }
      writeData(data);
      return sendJson(res, 200, { ok: true, messages: result.messages, job, derived: computeDerived(data) });
    }

    if (pathname.startsWith("/api/jobs/") && pathname.endsWith("/send-resume") && req.method === "POST") {
      const id = decodeURIComponent(pathname.slice("/api/jobs/".length, -"/send-resume".length));
      const body = await parseBody(req);
      const resumeVersion = normalizeResumeKey(body.resumeVersion);
      const data = readData();
      const job = data.jobs.find(j => j.id === id);
      if (!job) return sendJson(res, 404, { ok: false, error: "未找到该岗位" });
      const result = await sendJobResume(job, resumeVersion);
      if (!result.ok) return sendJson(res, 400, result);
      if (!result.needsManualClick) {
        const now = nowIsoSh();
        job.resumeVersion = resumeVersion;
        job.resumeSent = true;
        job.resumeRequested = false;
        if (!["interview", "offer"].includes(job.stage)) {
          job.stage = "resume_sent";
        }
        job.lastStatusChangeAt = now;
        job.timeline = job.timeline || [];
        const label = resumeLabel(resumeVersion);
        job.timeline.push({ at: now, type: "resume_sent", text: "已发送附件简历（" + label + "）" });
        writeData(data);
      }
      return sendJson(res, 200, { ...result, job, derived: computeDerived(data) });
    }

    if (pathname.startsWith("/api/jobs/") && pathname.endsWith("/restore") && req.method === "POST") {
      const id = decodeURIComponent(pathname.slice("/api/jobs/".length, -"/restore".length));
      const data = readData();
      const job = data.jobs.find(j => j.id === id);
      if (!job) return sendJson(res, 404, { error: "Job not found" });
      job.stage = "pending";
      job.readStatus = "pending_send";
      job.lastStatusChangeAt = nowIsoSh();
      job.timeline.push({ at: job.lastStatusChangeAt, type: "restored", text: "从已Pass捞回至「待投」" });
      writeData(data);
      return sendJson(res, 200, { ok: true, job, derived: computeDerived(data) });
    }

    if (pathname.startsWith("/api/jobs/") && req.method === "PATCH") {
      const id = decodeURIComponent(pathname.slice("/api/jobs/".length));
      const patch = await parseBody(req);
      const data = readData();
      const job = data.jobs.find(j => j.id === id);
      if (!job) return sendJson(res, 404, { error: "Job not found" });

      const changes = [];
      if (patch.stage && patch.stage !== job.stage) {
        changes.push(`阶段：${job.stage} → ${patch.stage}`);
        job.stage = patch.stage;
        job.lastStatusChangeAt = nowIsoSh();
      }
      if (patch.readStatus && patch.readStatus !== job.readStatus) {
        changes.push(`阅读状态：${job.readStatus} → ${patch.readStatus}`);
        job.readStatus = patch.readStatus;
        job.lastStatusChangeAt = nowIsoSh();
      }
      if (typeof patch.needsMyReply === "boolean") {
        job.needsMyReply = patch.needsMyReply;
        if (!patch.needsMyReply) changes.push("标为已处理（清除待回复红点）");
      }
      if (typeof patch.notes === "string") job.notes = patch.notes;
      if (typeof patch.latestReply === "string") job.latestReply = patch.latestReply;
      if (typeof patch.greeting === "string") job.greeting = patch.greeting;
      if (typeof patch.passReason === "string") job.passReason = patch.passReason;
      if (patch.resumeVersion) job.resumeVersion = patch.resumeVersion;
      if (patch.interview && typeof patch.interview === "object") {
        job.interview = { ...job.interview, ...patch.interview };
        changes.push("更新约面/材料备忘");
      }
      if (changes.length > 0) {
        job.timeline.push({ at: nowIsoSh(), type: "edit", text: changes.join("；") });
      }
      writeData(data);
      return sendJson(res, 200, { ok: true, job, derived: computeDerived(data) });
    }

    if (pathname === "/api/email-queue" && req.method === "POST") {
      const body = await parseBody(req);
      if (!body.toEmail || !body.toEmail.includes("@")) {
        return sendJson(res, 400, { error: "请填写有效的 HR 邮箱地址" });
      }
      const data = readData();
      const now = nowIsoSh();
      const resumeVersion = normalizeResumeKey(body.resumeVersion);
      const resumeInfo = resumeMap()[resumeVersion] || { filename: "", path: "" };
      const draft = generateEmailDraft({
        company: body.company,
        title: body.title,
        resumeVersion,
        notes: body.notes
      });
      const id = "email-" + crypto.randomBytes(4).toString("hex");
      const jobId = "job-" + id;
      const entry = {
        id,
        jobId,
        toEmail: body.toEmail.trim(),
        company: (body.company || "未填公司").trim(),
        title: (body.title || "自荐岗位").trim(),
        resumeVersion,
        resumeFilename: resumeInfo.filename,
        resumePath: resumeInfo.path,
        notes: (body.notes || "").trim(),
        subject: body.subject?.trim() || draft.subject,
        draftBody: body.draftBody?.trim() || draft.body,
        status: "queued",
        createdAt: now,
        sentAt: null
      };
      data.emailQueue = data.emailQueue || [];
      data.emailQueue.unshift(entry);

      data.jobs.unshift({
        id: jobId,
        platform: "email",
        company: entry.company,
        title: entry.title,
        salary: "",
        location: "邮箱直投",
        hrName: entry.toEmail,
        hrTitle: "HR 邮箱",
        url: `mailto:${entry.toEmail}`,
        resumeVersion,
        stage: "pending",
        readStatus: "pending_send",
        riskTags: [],
        passReason: "",
        greeting: entry.draftBody,
        latestReply: "",
        appliedAt: now,
        lastStatusChangeAt: now,
        lastCheckedAt: now,
        isHistorical: false,
        interview: { time: "", location: "", salaryTalk: "", certSent: false, portfolioPending: false },
        notes: `邮箱自荐直投队列｜收件人：${entry.toEmail}｜附件：${entry.resumeFilename}${entry.notes ? "｜备注：" + entry.notes : ""}`,
        timeline: [
          { at: now, type: "email_queued", text: `已加入邮箱自荐待发队列（收件人：${entry.toEmail}，附件：${entry.resumeFilename}）` }
        ]
      });

      writeData(data);
      return sendJson(res, 200, { ok: true, entry, state: { ...data, derived: computeDerived(data) } });
    }

    if (pathname.startsWith("/api/email-queue/") && req.method === "PATCH") {
      const id = decodeURIComponent(pathname.slice("/api/email-queue/".length));
      const patch = await parseBody(req);
      const data = readData();
      const entry = (data.emailQueue || []).find(e => e.id === id);
      if (!entry) return sendJson(res, 404, { error: "Email entry not found" });
      if (typeof patch.subject === "string") entry.subject = patch.subject;
      if (typeof patch.draftBody === "string") entry.draftBody = patch.draftBody;
      if (patch.status && patch.status !== entry.status) {
        entry.status = patch.status;
        if (patch.status === "sent") {
          entry.sentAt = nowIsoSh();
          const job = data.jobs.find(j => j.id === entry.jobId);
          if (job) {
            job.stage = "resume_sent";
            job.readStatus = "delivered";
            job.lastStatusChangeAt = entry.sentAt;
            job.timeline.push({ at: entry.sentAt, type: "email_sent", text: `已通过邮箱发送自荐信与附件简历至 ${entry.toEmail}` });
          }
        }
      }
      writeData(data);
      return sendJson(res, 200, { ok: true, entry, derived: computeDerived(data) });
    }

    if (pathname === "/api/gmail/sync" && req.method === "POST") {
      const body = await parseBody(req);
      const data = readData();
      const now = nowIsoSh();
      data.platforms.gmail = {
        ...data.platforms.gmail,
        status: body.status || "online",
        lastChecked: now,
        unreadCount: Number(body.unreadCount || 0),
        newRepliesCount: Number(body.newRepliesCount || 0),
        note: body.note || "邮箱联动正常"
      };
      writeData(data);
      return sendJson(res, 200, { ok: true, gmail: data.platforms.gmail });
    }

    if (pathname === "/api/export/json" && req.method === "GET") {
      const raw = fs.readFileSync(DATA_PATH, "utf8");
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="job-hub-backup-${nowIsoSh().slice(0, 10)}.json"`
      });
      return res.end(raw);
    }

    if (pathname === "/api/export/csv" && req.method === "GET") {
      const data = readData();
      const headers = ["平台", "公司", "岗位", "薪资", "区位", "对接人", "简历版本", "阶段", "阅读状态", "风险/Pass标签", "投递时间", "最新回复", "备注", "链接"];
      const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const rows = [headers.map(esc).join(",")];
      for (const j of data.jobs) {
        rows.push([
          j.platform, j.company, j.title, j.salary, j.location, j.hrName,
          resumeLabel(j.resumeVersion, loadConfig(), true),
          j.stage, j.readStatus, (j.riskTags || []).join(" / "),
          j.appliedAt || "", j.latestReply || "", j.notes || "", j.url || ""
        ].map(esc).join(","));
      }
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="job-hub-${nowIsoSh().slice(0, 10)}.csv"`
      });
      return res.end("\uFEFF" + rows.join("\n"));
    }


    // ---- Setup Wizard APIs ----
    if (pathname === "/api/setup/status" && req.method === "GET") {
      const cfg = loadConfig();
      const home = os.homedir();
      const agentsDir = path.join(home, "Library", "LaunchAgents");
      const launchdServerInstalled = fs.existsSync(path.join(agentsDir, "com.yaofan.guide.plist"));
      const launchdMenubarInstalled = fs.existsSync(path.join(agentsDir, "com.yaofan.guide-menubar.plist"));
      const menubarBuilt = fs.existsSync(path.join(__dirname, "menubar", "YaofanMenubar"));

      let swiftcAvailable = false;
      try {
        execFileSync("xcrun", ["-f", "swiftc"], { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] });
        swiftcAvailable = true;
      } catch {}

      let chromeRunning = false;
      let chromeJsEnabled = "unknown";
      let chromeJsHint = "";
      if (process.platform === "darwin") {
        try {
          const runningOut = execFileSync("osascript", ["-e", 'application "Google Chrome" is running'], { encoding: "utf8", timeout: 4000 }).trim();
          chromeRunning = runningOut === "true";
        } catch {
          chromeRunning = false;
        }
        if (!chromeRunning) {
          chromeJsEnabled = "no_chrome";
          chromeJsHint = "未检测到 Google Chrome 正在运行，请先打开 Chrome。";
        } else {
          try {
            const winCount = Number(execFileSync("osascript", ["-e", 'tell application "Google Chrome" to count of windows'], { encoding: "utf8", timeout: 4000 }).trim());
            if (!winCount) {
              chromeJsEnabled = "no_window";
              chromeJsHint = "Chrome 已运行但当前没有打开的窗口，点击下方按钮可自动打开三平台登录窗口。";
            } else {
              const jsOut = execFileSync("osascript", ["-e", 'tell application "Google Chrome" to execute active tab of front window javascript "1+1"'], { encoding: "utf8", timeout: 5000 }).trim();
              chromeJsEnabled = jsOut === "2" ? "enabled" : "unknown";
            }
          } catch (err) {
            const msg = String(err.stderr || err.message || "");
            if (/JavaScript through AppleScript is turned off|Apple Events|turned off/i.test(msg)) {
              chromeJsEnabled = "disabled";
              chromeJsHint = "尚未开启「允许 Apple 事件中的 JavaScript」。";
            } else if (/Not authorized|1743|automation/i.test(msg)) {
              chromeJsEnabled = "no_permission";
              chromeJsHint = "尚未授予 macOS 自动化权限，请在系统弹窗或「系统设置 → 隐私与安全性 → 自动化」中允许控制 Google Chrome。";
            } else {
              chromeJsEnabled = "unknown";
              chromeJsHint = msg.slice(0, 140);
            }
          }
        }
      }

      return sendJson(res, 200, {
        ok: true,
        setupCompleted: Boolean(cfg.setupCompleted),
        port: PORT,
        config: cfg,
        env: {
          platform: process.platform,
          nodeVersion: process.version,
          chromeRunning,
          chromeJsEnabled,
          chromeJsHint,
          launchdServerInstalled,
          launchdMenubarInstalled,
          menubarBuilt,
          swiftcAvailable
        }
      });
    }

    if (pathname === "/api/setup/save" && req.method === "POST") {
      const body = await parseBody(req);
      const cfgPath = path.join(__dirname, "config.json");
      let current = loadConfig();
      if (fs.existsSync(cfgPath)) {
        try { current = { ...current, ...JSON.parse(fs.readFileSync(cfgPath, "utf8")) }; } catch {}
      }

      const displayName = typeof body.displayName === "string" ? body.displayName.trim() : (current.profile?.displayName || "");
      const targetCity = typeof body.targetCity === "string" ? body.targetCity.trim() : (current.preferences?.targetCity || "");
      const commuteNote = typeof body.commuteNote === "string" ? body.commuteNote.trim() : (current.preferences?.commuteNote || "");
      const expectedSalary = typeof body.expectedSalary === "string" ? body.expectedSalary.trim() : (current.preferences?.expectedSalary || "");
      const flagHighEnglish = typeof body.flagHighEnglish === "boolean" ? body.flagHighEnglish : Boolean(current.preferences?.flagHighEnglish ?? true);

      const locationBase = [targetCity, commuteNote].filter(Boolean).join(" · ") || current.profile?.locationBase || "";

      const copiedResumes = [];
      let nextResumes = current.resumeVersions || [];
      if (Array.isArray(body.resumeVersions) && body.resumeVersions.length > 0) {
        const resumesDir = path.join(__dirname, "resumes");
        fs.mkdirSync(resumesDir, { recursive: true });
        const cleaned = [];
        for (let i = 0; i < Math.min(3, body.resumeVersions.length); i++) {
          const item = body.resumeVersions[i] || {};
          const label = String(item.label || "").trim();
          const rawLocalPath = String(item.localPath || "").trim();
          const subtitle = String(item.subtitle || "").trim();
          if (!label && !rawLocalPath) continue;

          const key = String(item.key || ("version-" + String.fromCharCode(97 + cleaned.length))).trim();
          let filename = String(item.filename || "").trim();
          if (rawLocalPath) {
            const expanded = rawLocalPath.startsWith("~/")
              ? path.join(os.homedir(), rawLocalPath.slice(2))
              : rawLocalPath;
            if (!filename) filename = path.basename(expanded);
            try {
              if (fs.existsSync(expanded) && fs.statSync(expanded).isFile()) {
                const dest = path.join(resumesDir, filename);
                if (path.resolve(expanded) !== path.resolve(dest)) {
                  fs.copyFileSync(expanded, dest);
                }
                copiedResumes.push({ key, filename, source: rawLocalPath });
              }
            } catch {}
          }
          const finalLabel = label || ("简历版本 " + (cleaned.length + 1));
          cleaned.push({
            key,
            label: finalLabel,
            shortLabel: String(item.shortLabel || finalLabel).trim().slice(0, 10),
            subtitle,
            filename,
            localPath: rawLocalPath,
            matchKeyword: String(item.matchKeyword || finalLabel.replace(/版$/, "")).trim(),
            emailIntro: String(item.emailIntro || "").trim()
          });
        }
        if (cleaned.length > 0) nextResumes = cleaned;
      }

      const nextConfig = {
        ...current,
        setupCompleted: body.setupCompleted !== false,
        port: Number(current.port || PORT || 5720),
        profile: {
          ...(current.profile || {}),
          displayName,
          locationBase,
          subtitle: current.profile?.subtitle || "本地 AI 求职中枢"
        },
        resumeVersions: nextResumes,
        defaultResumeVersion: nextResumes[0]?.key || current.defaultResumeVersion || "version-a",
        preferences: {
          ...(current.preferences || {}),
          targetCity,
          commuteNote,
          expectedSalary,
          flagHighEnglish
        }
      };

      fs.writeFileSync(cfgPath, JSON.stringify(nextConfig, null, 2), "utf8");
      return sendJson(res, 200, { ok: true, config: loadConfig(), copiedResumes });
    }

    if (pathname === "/api/setup/install-autostart" && req.method === "POST") {
      const body = await parseBody(req);
      const installServer = Boolean(body.installServer);
      const installMenubar = Boolean(body.installMenubar);
      if (!installServer && !installMenubar) {
        return sendJson(res, 200, { ok: true, skipped: true, message: "未勾选常驻项，已跳过安装。" });
      }
      if (process.platform !== "darwin") {
        return sendJson(res, 400, { ok: false, error: "开机自启与菜单栏小饭盆仅支持 macOS。" });
      }

      const notes = [];
      const menubarBin = path.join(__dirname, "menubar", "YaofanMenubar");
      if (installMenubar && !fs.existsSync(menubarBin)) {
        try {
          execFileSync("bash", [path.join(__dirname, "menubar", "build.sh")], {
            cwd: __dirname,
            encoding: "utf8",
            timeout: 60000
          });
          notes.push("已编译小饭盆菜单栏图标");
        } catch (err) {
          return sendJson(res, 500, {
            ok: false,
            error: "编译小饭盆失败：请先在终端执行 xcode-select --install 安装命令行工具后重试。",
            detail: String(err.stderr || err.message || "").slice(0, 300)
          });
        }
      }

      const installScript = path.join(__dirname, "scripts", "install-launchd.sh");
      if (installServer) {
        const flag = installMenubar ? " --menubar" : "";
        const handoverCmd = 'sleep 0.6; kill ' + process.pid + ' 2>/dev/null || true; sleep 0.4; bash "' + installScript + '"' + flag;
        const child = spawn("bash", ["-c", handoverCmd], {
          cwd: __dirname,
          detached: true,
          stdio: "ignore"
        });
        child.unref();
        notes.push("已触发安装开机自启后台服务" + (installMenubar ? "与菜单栏小饭盆" : ""));
        return sendJson(res, 200, { ok: true, handover: true, message: notes.join("，") + "。" });
      }

      try {
        const agentsDir = path.join(os.homedir(), "Library", "LaunchAgents");
        fs.mkdirSync(agentsDir, { recursive: true });
        const src = path.join(__dirname, "launchd", "com.yaofan.guide-menubar.plist");
        const dest = path.join(agentsDir, "com.yaofan.guide-menubar.plist");
        const content = fs.readFileSync(src, "utf8").replace(/__PROJECT_DIR__/g, __dirname);
        fs.writeFileSync(dest, content, "utf8");
        const uid = process.getuid();
        try { execFileSync("launchctl", ["bootout", "gui/" + uid + "/com.yaofan.guide-menubar"], { stdio: "ignore" }); } catch {}
        execFileSync("launchctl", ["bootstrap", "gui/" + uid, dest], { encoding: "utf8", timeout: 10000 });
        notes.push("已安装并启动菜单栏小饭盆");
        return sendJson(res, 200, { ok: true, message: notes.join("，") + "。" });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: "安装菜单栏小饭盆失败：" + (err.message || "") });
      }
    }

    // Static files
    let filePath = path.join(PUBLIC_DIR, pathname === "/" ? "index.html" : pathname);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      if (pathname !== "/" && path.extname(pathname)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("Not found");
      }
      filePath = path.join(PUBLIC_DIR, "index.html");
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    sendJson(res, 500, { error: err.message || "Internal error" });
  }
});

if (fs.existsSync(DATA_PATH)) {
  const initial = readData();
  const normalized = getSettings(initial);
  if (JSON.stringify(initial.settings) !== JSON.stringify(normalized)) {
    initial.settings = normalized;
    writeData(initial, { updateSettings: true });
  }
}

server.listen(PORT, HOST, () => {
  console.log(`Job Hub listening at http://${HOST}:${PORT}`);
  scheduleNext();
});
