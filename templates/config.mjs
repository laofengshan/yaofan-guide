// 读取本地配置：优先 config.json（用户自己的），没有就用 config.example.json（通用示例）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEFAULTS = {
  setupCompleted: false,
  profile: { displayName: "", locationBase: "", subtitle: "本地 AI 求职中枢" },
  resumeVersions: [
    { key: "version-a", label: "方向 A 版", shortLabel: "方向 A", subtitle: "适合 A 类公司", filename: "简历_方向A版.pdf", localPath: "", matchKeyword: "方向A", emailIntro: "" },
    { key: "version-b", label: "方向 B 版", shortLabel: "方向 B", subtitle: "适合 B 类公司", filename: "简历_方向B版.pdf", localPath: "", matchKeyword: "方向B", emailIntro: "" }
  ],
  defaultResumeVersion: "version-a",
  liepinLoginMarkers: ["我的首页"],
  schedule: { start: "09:00", end: "22:30", intervalMinutes: 30 },
  port: 5720,
  preferences: {
    targetRoles: [],
    targetCity: "",
    commuteNote: "",
    expectedSalary: "",
    flagHighEnglish: true,
    avoidRules: []
  }
};

export function loadConfig() {
  let raw = {};
  for (const name of ["config.json", "config.example.json"]) {
    const p = path.join(__dirname, name);
    if (fs.existsSync(p)) {
      try { raw = JSON.parse(fs.readFileSync(p, "utf8")); break; } catch (err) {
        console.error(`[config] 无法解析 ${name}: ${err.message}`);
      }
    }
  }
  const cfg = {
    ...DEFAULTS,
    ...raw,
    setupCompleted: Boolean(raw.setupCompleted),
    profile: { ...DEFAULTS.profile, ...(raw.profile || {}) },
    schedule: { ...DEFAULTS.schedule, ...(raw.schedule || {}) },
    preferences: { ...DEFAULTS.preferences, ...(raw.preferences || {}) }
  };
  if (!Array.isArray(cfg.resumeVersions) || cfg.resumeVersions.length === 0) cfg.resumeVersions = DEFAULTS.resumeVersions;
  cfg.resumeVersions = cfg.resumeVersions.map((v, i) => ({
    key: String(v.key || `version-${i + 1}`),
    label: v.label || v.key || `版本 ${i + 1}`,
    shortLabel: v.shortLabel || v.label || v.key,
    subtitle: v.subtitle || "",
    filename: v.filename || "",
    localPath: v.localPath || "",
    matchKeyword: v.matchKeyword || v.label || "",
    emailIntro: v.emailIntro || ""
  }));
  if (!cfg.resumeVersions.some(v => v.key === cfg.defaultResumeVersion)) cfg.defaultResumeVersion = cfg.resumeVersions[0].key;
  if (!Array.isArray(cfg.liepinLoginMarkers)) cfg.liepinLoginMarkers = DEFAULTS.liepinLoginMarkers;
  return cfg;
}

export function resumeMap(cfg = loadConfig()) {
  const map = {};
  for (const v of cfg.resumeVersions) {
    map[v.key] = { ...v, path: v.filename ? path.join(__dirname, "resumes", v.filename) : "" };
  }
  return map;
}

export function normalizeResumeKey(key, cfg = loadConfig()) {
  return cfg.resumeVersions.some(v => v.key === key) ? key : cfg.defaultResumeVersion;
}

export function resumeLabel(key, cfg = loadConfig(), short = false) {
  const v = cfg.resumeVersions.find(x => x.key === key) || cfg.resumeVersions.find(x => x.key === cfg.defaultResumeVersion);
  if (!v) return key || "";
  return short ? v.shortLabel : v.label;
}

function parseHM(s, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ""));
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function scheduleMinutes(cfg = loadConfig()) {
  const start = parseHM(cfg.schedule.start, 9 * 60);
  const end = parseHM(cfg.schedule.end, 22 * 60 + 30);
  const interval = Math.max(5, Number(cfg.schedule.intervalMinutes) || 30);
  return { start, end: Math.max(start, end), interval };
}
