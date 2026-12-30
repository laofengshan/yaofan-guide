#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { loadConfig, normalizeResumeKey } from "./config.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function isSystemHint(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return true;
  if (/您正在与\s*Bo/i.test(t)) return true;
  if (/您正在与.*沟通/.test(t)) return true;
  if (/你与该职位竞争者PK情况/.test(t)) return true;
  if (/查看详细分析/.test(t) && t.includes("竞争者")) return true;
  if (/^\[?(系统提示|温馨提示)\]?/.test(t)) return true;
  return false;
}

export function normalizeCompany(name) {
  return String(name || "")
    .replace(/（.*?）|\(.*?\)/g, "")
    .replace(/北京|上海|中国|有限公司|有限责任公司|股份有限公司|科技|文化|体育|集团/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

export function runJsInChromeTab(urlMatches, jsCode) {
  const script = [
    "on run argv",
    "  set patternsStr to item 1 of argv",
    "  set jsCode to item 2 of argv",
    "  set AppleScript's text item delimiters to \"|\"",
    "  set patterns to text items of patternsStr",
    "  tell application \"Google Chrome\"",
    "    if not running then return \"CHROME_NOT_RUNNING\"",
    "    repeat with w in windows",
    "      repeat with t in tabs of w",
    "        set u to URL of t",
    "        repeat with p in patterns",
    "          if u contains (p as text) then",
    "            return execute t javascript jsCode",
    "          end if",
    "        end repeat",
    "      end repeat",
    "    end repeat",
    "  end tell",
    "  return \"NO_TAB\"",
    "end run"
  ].join("\n");
  try {
    return execFileSync("osascript", ["-e", script, "--", urlMatches.join("|"), jsCode], {
      encoding: "utf8",
      timeout: 18000
    }).trim();
  } catch (err) {
    return "ERR:" + String(err.stderr || err.message || err).trim().slice(0, 240);
  }
}

export function focusChromeTab(platform) {
  const map = {
    boss: ["zhipin.com/web/geek/chat", "zhipin.com"],
    zhilian: ["i.zhaopin.com/im", "i.zhaopin.com", "zhaopin.com"],
    liepin: ["c.liepin.com", "liepin.com"]
  };
  const patterns = map[platform];
  if (!patterns) return { ok: false, error: "不支持的平台" };
  const script = [
    "on run argv",
    "  set patternsStr to item 1 of argv",
    "  set AppleScript's text item delimiters to \"|\"",
    "  set patterns to text items of patternsStr",
    "  tell application \"Google Chrome\"",
    "    if not running then return \"CHROME_NOT_RUNNING\"",
    "    repeat with w in windows",
    "      set idx to 0",
    "      repeat with t in tabs of w",
    "        set idx to idx + 1",
    "        set u to URL of t",
    "        repeat with p in patterns",
    "          if u contains (p as text) then",
    "            set active tab index of w to idx",
    "            set index of w to 1",
    "            activate",
    "            return \"OK\"",
    "          end if",
    "        end repeat",
    "      end repeat",
    "    end repeat",
    "  end tell",
    "  return \"NO_TAB\"",
    "end run"
  ].join("\n");
  try {
    const out = execFileSync("osascript", ["-e", script, "--", patterns.join("|")], {
      encoding: "utf8",
      timeout: 10000
    }).trim();
    if (out === "OK") return { ok: true };
    return { ok: false, error: out === "NO_TAB" ? "Chrome 中未找到对应平台标签页" : out };
  } catch (err) {
    return { ok: false, error: String(err.stderr || err.message || err).slice(0, 160) };
  }
}

function platformPatterns(platform) {
  if (platform === "boss") return ["zhipin.com/web/geek/chat", "zhipin.com"];
  if (platform === "zhilian") return ["i.zhaopin.com/im", "i.zhaopin.com", "zhaopin.com"];
  if (platform === "liepin") return ["c.liepin.com", "liepin.com"];
  return [];
}

function parseChromeJson(raw, platformName) {
  if (raw === "NO_TAB") return { ok: false, error: `Chrome 未打开${platformName}标签页` };
  if (raw === "CHROME_NOT_RUNNING") return { ok: false, error: "Chrome 未运行" };
  if (raw.startsWith("ERR:")) return { ok: false, error: `执行页面脚本失败：${raw.slice(4)}` };
  try {
    return JSON.parse(raw);
  } catch {
    return { ok: false, error: `${platformName}页面返回解析失败` };
  }
}

function selectConversationJs(platform, company, hrName) {
  const normC = normalizeCompany(company);
  const normHr = String(hrName || "").trim();
  const payload = JSON.stringify({ normC, normHr, rawCompany: company || "" });

  if (platform === "boss") {
    return `(() => {
      const target = ${payload};
      if (!location.pathname.includes('/web/geek/chat')) {
        return JSON.stringify({ ok: false, error: 'Chrome 中的 BOSS 标签页未停留在消息页（zhipin.com/web/geek/chat）' });
      }
      const clean = s => String(s || '').replace(/\\s+/g, '').toLowerCase();
      const norm = s => String(s || '')
        .replace(/（.*?）|\\(.*?\\)/g, '')
        .replace(/北京|上海|中国|有限公司|有限责任公司|股份有限公司|科技|文化|体育|集团/g, '')
        .replace(/\\s+/g, '').toLowerCase();
      const wantName = clean(target.normHr);
      const wantCompany = clean(target.rawCompany);
      const els = Array.from(document.querySelectorAll('.friend-content'));
      const candidates = [];
      for (const el of els) {
        const box = el.querySelector('.name-box');
        const nameEl = el.querySelector('.name-text');
        const name = (nameEl?.textContent || '').trim();
        let company = '';
        const explicit = el.querySelector('.company-name, .name-box .gray');
        if (explicit) company = (explicit.textContent || '').trim();
        else if (box) {
          for (const child of Array.from(box.children)) {
            if (child.classList.contains('vline')) break;
            if (child !== nameEl && child.tagName === 'SPAN') {
              company = (child.textContent || '').trim();
              break;
            }
          }
        }
        const nc = norm(company);
        const nameMatch = Boolean(wantName && clean(name) === wantName);
        const companyMatch = Boolean(wantCompany && company && (
          wantCompany === clean(company) ||
          (target.normC && nc && (target.normC === nc || target.normC.includes(nc) || nc.includes(target.normC)))
        ));
        if ((!wantName && !wantCompany) ||
            (wantName && !nameMatch) ||
            (wantCompany && !companyMatch)) continue;
        const exact = Number(Boolean(wantCompany && wantCompany === clean(company)));
        candidates.push({ el, name, company, exact });
      }
      if (!candidates.length) {
        return JSON.stringify({ ok: false, error: '在 BOSS 消息列表中未找到对应会话：' + [target.rawCompany, target.normHr].filter(Boolean).join(' · ') });
      }
      candidates.sort((a, b) => b.exact - a.exact);
      const best = candidates[0];
      if (candidates.length > 1 && candidates[1].exact === best.exact) {
        return JSON.stringify({ ok: false, error: 'BOSS 消息列表中有多个匹配的会话，请在 BOSS 页面核对' });
      }
      const alreadySelected = best.el.classList.contains('selected');
      if (!alreadySelected) {
        best.el.scrollIntoView({ block: 'nearest' });
        best.el.click();
      }
      return JSON.stringify({ ok: true, matched: best.name + ' · ' + best.company, name: best.name, company: best.company, alreadySelected });
    })()`;
  }

  if (platform === "zhilian") {
    return `(() => {
      const { normC, normHr } = ${payload};
      const norm = s => String(s || '').replace(/（.*?）|\(.*?\)/g, '').replace(/北京|上海|中国|有限公司|有限责任公司|股份有限公司|科技|文化|体育|集团/g, '').replace(/\s+/g, '').toLowerCase();
      if (!location.href.includes('i.zhaopin.com/im')) {
        return JSON.stringify({ ok: false, error: 'Chrome 中的智联标签页未停留在消息页（i.zhaopin.com/im）' });
      }
      const els = Array.from(document.querySelectorAll('.im-session-item'));
      let best = null;
      let bestScore = 0;
      for (const el of els) {
        const txt = (el.innerText || '').replace(/\s+/g, ' ').trim();
        const ntxt = norm(txt);
        let score = 0;
        if (normHr && txt.includes(normHr)) score += 3;
        if (normC && ntxt.includes(normC)) score += 3;
        if (score > bestScore) { bestScore = score; best = { el, txt: txt.slice(0, 60) }; }
      }
      if (!best || bestScore < 2) {
        return JSON.stringify({ ok: false, error: '在智联消息列表中未找到该 HR 会话' });
      }
      best.el.scrollIntoView({ block: 'nearest' });
      best.el.click();
      return JSON.stringify({ ok: true, matched: best.txt });
    })()`;
  }

  // Liepin
  return `(() => {
    const { normC, normHr } = ${payload};
    const norm = s => String(s || '').replace(/（.*?）|\(.*?\)/g, '').replace(/北京|上海|中国|有限公司|有限责任公司|股份有限公司|科技|文化|体育|集团/g, '').replace(/\s+/g, '').toLowerCase();
    const els = Array.from(document.querySelectorAll('[class*=chat-item], [class*=session-item], [class*=contact-item], .im-list li'));
    if (!els.length) {
      return JSON.stringify({ ok: false, error: '猎聘当前停留在首页，请先在 Chrome 猎聘标签页点开「我的沟通」消息抽屉' });
    }
    let best = null;
    let bestScore = 0;
    for (const el of els) {
      const txt = (el.innerText || '').replace(/\s+/g, ' ').trim();
      const ntxt = norm(txt);
      let score = 0;
      if (normHr && txt.includes(normHr)) score += 3;
      if (normC && ntxt.includes(normC)) score += 3;
      if (score > bestScore) { bestScore = score; best = { el, txt: txt.slice(0, 60) }; }
    }
    if (!best || bestScore < 2) {
      return JSON.stringify({ ok: false, error: '在猎聘消息列表中未找到该 HR 会话' });
    }
    best.el.scrollIntoView({ block: 'nearest' });
    best.el.click();
    return JSON.stringify({ ok: true, matched: best.txt });
  })()`;
}

function readMessagesJs(platform) {
  if (platform === "boss") {
    return `(() => {
      const els = Array.from(document.querySelectorAll('.chat-message .message-item, .message-list li.message-item'));
      const raw = els.slice(-100).map(el => {
        const cls = String(el.className || '');
        const time = (el.querySelector('.message-time, .time, [class*=time]')?.innerText || '').trim();
        let text = (el.innerText || '').replace(/\\s+/g, ' ').trim();
        if (time && text.startsWith(time)) text = text.slice(time.length).trim();
        text = text.replace(/^(已读|送达|未读)\\s+/, '').trim();
        const btns = Array.from(el.querySelectorAll('.card-btn, button, a.btn')).map(b => ({
          txt: (b.innerText || '').trim(),
          disabled: b.classList.contains('disabled') || b.hasAttribute('disabled') || /disabled|gray/.test(b.className || '')
        })).filter(b => b.txt);

        let role = 'system';
        if (cls.includes('item-myself')) role = 'me';
        else if (cls.includes('item-friend')) {
          if (/你与该职位竞争者PK情况|查看详细分析/.test(text)) role = 'system';
          else role = 'hr';
        }
        const isResumeRequest = role === 'hr' && /我想要一份您的附件简历/.test(text);
        const hasAgreeBtn = isResumeRequest && btns.some(b => b.txt === '同意' && !b.disabled);
        const isResumeSent = (role === 'me' && (/附件简历|\\.pdf/i.test(text) || /已发送.*简历/.test(text))) ||
          (role === 'system' && /您的附件简历.*已发送给\\s*Bo|对方已查看了您的附件简历/i.test(text));
        if (isResumeRequest) {
          text = text.replace(/\\s*拒绝\\s*同意\\s*$/, '').trim();
        }
        return { role, time, text, isResumeRequest, hasAgreeBtn, isResumeSent };
      }).filter(m => m.text);

      let resumeRequested = false;
      let resumeSentInChat = false;
      for (const m of raw) {
        if (m.isResumeRequest && m.hasAgreeBtn) resumeRequested = true;
        if (m.isResumeSent) { resumeSentInChat = true; resumeRequested = false; }
      }
      return JSON.stringify({ ok: true, messages: raw.slice(-100), resumeRequested, resumeSentInChat });
    })()`;
  }

  if (platform === "zhilian") {
    return `(() => {
      const container = document.querySelector('.im-chat-record, .im-message-list, [class*=im-chat__body], [class*=message-list], [class*=chat-record], .im-chat-main, [class*=chat-content]');
      let allEls = container ? Array.from(container.querySelectorAll('[class*=message-item], [class*=msg-item], [class*=chat-record__item], [class*=im-msg]')) : [];
      let els = allEls.filter(el => !allEls.some(other => other !== el && other.contains(el)));
      if (!els.length) {
        els = Array.from(document.querySelectorAll('[class*=im-msg]')).filter(el => (el.innerText || '').trim().length > 0 && el.children.length <= 6);
      }
      const raw = els.slice(-14).map(el => {
        const cls = String(el.className || '').toLowerCase();
        const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
        const time = (el.querySelector('[class*=time]')?.innerText || '').trim();
        let role = 'hr';
        if (/self|mine|myself|right|sender|me/.test(cls)) role = 'me';
        else if (/sys|tip|notice|time-line/.test(cls)) role = 'system';
        const isResumeRequest = role === 'hr' && /想要一份.*简历|发.*简历/.test(text);
        const isResumeSent = role === 'me' && (/简历|\.pdf/i.test(text));
        return { role, time, text: text.slice(0, 300), isResumeRequest, hasAgreeBtn: false, isResumeSent };
      }).filter(m => m.text && m.text.length > 1);
      const resumeRequested = raw.some(m => m.isResumeRequest);
      const resumeSentInChat = raw.some(m => m.isResumeSent);
      return JSON.stringify({ ok: true, messages: raw.slice(-10), resumeRequested, resumeSentInChat });
    })()`;
  }

  // Liepin
  return `(() => {
    const els = Array.from(document.querySelectorAll('[class*=msg-item], [class*=message-item], [class*=chat-msg]'));
    const seen = new Set();
    const raw = els.slice(-20).map(el => {
      const cls = String(el.className || '').toLowerCase();
      if (/status|badge|read-tag/.test(cls)) return null;
      const time = (el.querySelector('[class*=time]')?.innerText || '').trim();
      let text = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (time && text.startsWith(time)) text = text.slice(time.length).trim();
      text = text.replace(/\s*(未读|已读|送达|发送中)\s*$/g, '').replace(/^(未读|已读|送达|发送中)\s+/g, '').trim();
      if (!text || /^(未读|已读|送达|发送中|我|对方)$/.test(text)) return null;
      if (/我们为您生成了合适的打招呼语|不支持此消息查看，请登录/.test(text)) return null;
      let role = 'hr';
      const pCls = (cls + " " + String(el.parentElement?.className || "") + " " + String(el.closest("[class*=msg],[class*=message]")?.className || "")).toLowerCase();
      if (/self|mine|right|myself|owner|send|reverse/.test(pCls) || getComputedStyle(el).flexDirection === "row-reverse") role = 'me';
      else if (/sys|tip|notice/.test(cls)) role = 'system';
      const key = role + "|" + text;
      if (seen.has(key)) return null;
      seen.add(key);
      return {
        role, time,
        text: text.slice(0, 400),
        isResumeRequest: role === 'hr' && /我想要一份.*简历|发份.*简历|发一份.*简历|方便发.*简历/.test(text),
        hasAgreeBtn: false,
        isResumeSent: role === 'me' && (/附件简历|\.pdf/i.test(text) || /已发送.*简历/.test(text))
      };
    }).filter(Boolean);
    const resumeSentInChat = raw.some(m => m.isResumeSent);
    return JSON.stringify({ ok: true, messages: raw.slice(-10), resumeRequested: !resumeSentInChat && raw.some(m => m.isResumeRequest), resumeSentInChat });
  })()`;
}

const BUTTON_ONLY_RE = /^(拒绝|同意|已同意|已拒绝|拒绝\s*同意|同意\s*拒绝|撤回|查看|发简历|退出|发送|未读|已读|送达)$/;
function extractLatestHrReply(messages) {
  let fallback = "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "hr" && !isSystemHint(m.text) && !BUTTON_ONLY_RE.test((m.text || "").trim())) {
      if (!m.isResumeRequest) return m.text;
      if (!fallback) fallback = m.text;
    }
  }
  return fallback;
}

function bossHeaderCheckJs(selected) {
  const identity = JSON.stringify({ name: selected.name || "", company: selected.company || "" });
  return `(() => {
    const target = ${identity};
    const clean = s => String(s || '').replace(/\\s+/g, '').toLowerCase();
    const header = document.querySelector('.chat-conversation .top-info-content .base-info');
    const name = (header?.querySelector('.name-text')?.textContent || '').trim();
    let company = '';
    if (header) {
      for (const child of Array.from(header.children)) {
        if (child.classList.contains('vline') || child.classList.contains('base-title')) break;
        if (child.tagName === 'SPAN') {
          company = (child.textContent || '').trim();
          break;
        }
      }
    }
    const listMatches = Array.from(document.querySelectorAll('.friend-content.selected')).some(el =>
      clean(el.querySelector('.name-text')?.textContent) === clean(target.name) &&
      clean(el.querySelector('.name-box')?.textContent).includes(clean(target.company))
    );
    return Boolean(header && target.name && listMatches &&
      clean(name) === clean(target.name) && clean(company) === clean(target.company));
  })()`;
}

async function waitForBossConversation(patterns, selected, requireMessages = true) {
  const probe = `(() => {
    if (!${bossHeaderCheckJs(selected)}) return JSON.stringify({ ok: true, matches: false });
    if (!${requireMessages ? "true" : "false"}) return JSON.stringify({ ok: true, matches: true });
    const chat = JSON.parse(${readMessagesJs("boss")});
    return JSON.stringify({ ...chat, matches: true });
  })()`;
  let previous = null;
  let last = null;
  for (let attempt = 0; attempt < 12; attempt++) {
    await sleep(attempt === 0 ? 400 : 350);
    const parsed = parseChromeJson(runJsInChromeTab(patterns, probe), "BOSS直聘");
    if (!parsed.ok) return parsed;
    last = parsed;
    if (!parsed.matches) {
      previous = null;
      continue;
    }
    if (!requireMessages) return parsed;
    const signature = JSON.stringify(parsed.messages || []);
    if (parsed.messages?.length && previous === signature) return parsed;
    previous = signature;
  }
  if (!last?.matches) {
    return { ok: false, error: "BOSS 尚未切换到对应 HR 的会话，请稍后重试", messages: [] };
  }
  return last;
}

let bossOperationQueue = Promise.resolve();
function serializeBoss(job, operation) {
  if (job?.platform !== "boss") return operation();
  const pending = bossOperationQueue.then(operation, operation);
  bossOperationQueue = pending.catch(() => {});
  return pending;
}

export async function fetchJobChat(job) {
  return serializeBoss(job, () => fetchJobChatInternal(job));
}

async function fetchJobChatInternal(job) {
  if (!job || job.platform === "email") {
    return { ok: true, unsupported: true, error: "邮箱直投岗位无平台即时聊天", messages: [], resumeRequested: false, resumeSentInChat: false, latestHrReply: "" };
  }
  const patterns = platformPatterns(job.platform);
  const pName = { boss: "BOSS直聘", zhilian: "智联招聘", liepin: "猎聘" }[job.platform] || job.platform;

  const selRaw = runJsInChromeTab(patterns, selectConversationJs(job.platform, job.company, job.hrName));
  const sel = parseChromeJson(selRaw, pName);
  if (!sel.ok) return { ok: false, error: sel.error || "无法定位会话", messages: [] };

  let parsed;
  if (job.platform === "boss") {
    parsed = await waitForBossConversation(patterns, sel, true);
    if (!parsed.ok) return { ok: false, error: parsed.error || "读取聊天记录失败", messages: [] };
  } else {
    await sleep(650);
    const msgRaw = runJsInChromeTab(patterns, readMessagesJs(job.platform));
    parsed = parseChromeJson(msgRaw, pName);
  }
  if (!parsed.ok) return { ok: false, error: parsed.error || "读取聊天记录失败", messages: [] };

  const messages = (Array.isArray(parsed.messages) ? parsed.messages : []).filter(m => m && m.text && !BUTTON_ONLY_RE.test(String(m.text).trim()));
  const latestHrReply = extractLatestHrReply(messages);
  return {
    ok: true,
    platform: job.platform,
    messages,
    resumeRequested: Boolean(parsed.resumeRequested),
    resumeSentInChat: Boolean(parsed.resumeSentInChat),
    latestHrReply
  };
}

export async function sendJobReply(job, text) {
  return serializeBoss(job, () => sendJobReplyInternal(job, text));
}

async function sendJobReplyInternal(job, text) {
  const cleanText = String(text || "").trim();
  if (!cleanText) return { ok: false, error: "回复内容不能为空" };
  if (!job || job.platform === "email") return { ok: false, error: "邮箱直投岗位不支持平台内直接回复" };

  const patterns = platformPatterns(job.platform);
  const pName = { boss: "BOSS直聘", zhilian: "智联招聘", liepin: "猎聘" }[job.platform] || job.platform;

  const selRaw = runJsInChromeTab(patterns, selectConversationJs(job.platform, job.company, job.hrName));
  const sel = parseChromeJson(selRaw, pName);
  if (!sel.ok) return { ok: false, error: sel.error || "无法定位会话" };

  if (job.platform === "boss") {
    const ready = await waitForBossConversation(patterns, sel, false);
    if (!ready.ok) return { ok: false, error: ready.error || "BOSS 尚未切换到对应 HR 的会话" };
  } else {
    await sleep(600);
  }

  const textJson = JSON.stringify(cleanText);
  let fillAndSendJs = "";
  if (job.platform === "boss") {
    const fillOnlyJs = `(() => {
      if (!${bossHeaderCheckJs(sel)}) {
        return JSON.stringify({ ok: false, error: 'BOSS 当前会话已变化，已停止发送，请重新拉取对话' });
      }
      const txt = ${textJson};
      const input = document.querySelector('#chat-input, .chat-input[contenteditable=true], [contenteditable=true]');
      if (!input) return JSON.stringify({ ok: false, error: '未找到 BOSS 聊天输入框' });
      input.focus();
      input.innerText = '';
      try {
        document.execCommand('selectAll', false, null);
        document.execCommand('insertText', false, txt);
      } catch {}
      if ((input.innerText || '').trim() !== txt) {
        input.innerText = txt;
      }
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: txt }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return JSON.stringify({ ok: true });
    })()`;
    const fillRaw = runJsInChromeTab(patterns, fillOnlyJs);
    const fillRes = parseChromeJson(fillRaw, pName);
    if (!fillRes.ok) return { ok: false, error: fillRes.error || "BOSS 填充输入失败" };
    await sleep(300);
    fillAndSendJs = `(() => {
      if (!${bossHeaderCheckJs(sel)}) {
        return JSON.stringify({ ok: false, error: 'BOSS 当前会话已变化，已停止发送，请重新拉取对话' });
      }
      const sendBtn = document.querySelector('button.btn-send, .chat-controls button.btn-v2.btn-sure-v2');
      if (!sendBtn) return JSON.stringify({ ok: false, error: '未找到 BOSS 发送按钮' });
      if (sendBtn.classList.contains('disabled') || sendBtn.disabled) {
        return JSON.stringify({ ok: false, error: 'BOSS 发送按钮处于禁用状态，未能触发输入事件' });
      }
      sendBtn.click();
      return JSON.stringify({ ok: true });
    })()`;
  } else if (job.platform === "zhilian") {
    const fillJs = `(() => {
      const txt = ${textJson};
      const input = document.querySelector('textarea.im-sender__input, textarea');
      if (!input) return JSON.stringify({ ok: false, error: '未找到智联聊天输入框' });
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(input, txt);
      else input.value = txt;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ' }));
      return JSON.stringify({ ok: true });
    })()`;
    const fRaw = runJsInChromeTab(patterns, fillJs);
    const fRes = parseChromeJson(fRaw, "智联招聘");
    if (!fRes.ok) return { ok: false, error: fRes.error || "写入智联输入框失败" };
    await sleep(350);
    fillAndSendJs = `(() => {
      const sendBtn = document.querySelector('button.im-sender__send-btn') || Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '发送');
      if (!sendBtn) return JSON.stringify({ ok: false, error: '未找到智联发送按钮' });
      if (sendBtn.disabled) {
        const input = document.querySelector('textarea.im-sender__input, textarea');
        if (input) {
          input.focus();
          input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', keyCode: 13 }));
          return JSON.stringify({ ok: true, viaEnter: true });
        }
        return JSON.stringify({ ok: false, error: '智联发送按钮当前不可用' });
      }
      sendBtn.click();
      return JSON.stringify({ ok: true });
    })()`;
  } else {
    fillAndSendJs = `(() => {
      const txt = ${textJson};
      const input = document.querySelector('[contenteditable=true], textarea');
      if (!input) return JSON.stringify({ ok: false, error: '猎聘当前未打开聊天输入框，请先在猎聘页面点开对应会话' });
      input.focus();
      if (input.tagName === 'TEXTAREA') {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
        if (setter) setter.call(input, txt);
        else input.value = txt;
      } else {
        input.innerText = txt;
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const sendBtn = Array.from(document.querySelectorAll('button, [class*=send]')).find(b => (b.innerText || '').trim() === '发送');
      if (!sendBtn) return JSON.stringify({ ok: false, error: '未找到猎聘发送按钮' });
      sendBtn.click();
      return JSON.stringify({ ok: true });
    })()`;
  }

  const sendRaw = runJsInChromeTab(patterns, fillAndSendJs);
  const sendRes = parseChromeJson(sendRaw, pName);
  if (!sendRes.ok) return { ok: false, error: sendRes.error || "发送失败" };

  await sleep(1100);
  const msgRaw = runJsInChromeTab(patterns, readMessagesJs(job.platform));
  const after = parseChromeJson(msgRaw, pName);
  const messages = Array.isArray(after.messages) ? after.messages : [];
  const probe = cleanText.replace(/\s+/g, "").slice(0, 14);
  const confirmed = messages.slice(-4).some(m => m.role === "me" && (m.text || "").replace(/\s+/g, "").includes(probe));
  if (!confirmed) {
    return { ok: false, error: `已尝试在${pName}点击发送，但回读聊天区未确认出现该消息，请切到标签页核对`, messages };
  }
  return {
    ok: true,
    messages,
    latestHrReply: extractLatestHrReply(messages),
    resumeRequested: Boolean(after.resumeRequested)
  };
}

export async function sendJobResume(job, resumeVersion) {
  return serializeBoss(job, () => sendJobResumeInternal(job, resumeVersion));
}

async function sendJobResumeInternal(job, resumeVersion) {
  const cfg = loadConfig();
  const ver = normalizeResumeKey(resumeVersion, cfg);
  const verInfo = cfg.resumeVersions.find(v => v.key === ver) || {};
  const keyword = verInfo.matchKeyword || verInfo.label || "";
  const fileName = verInfo.filename || "";

  if (!job || job.platform === "email") {
    return { ok: false, error: "邮箱直投岗位请使用「邮箱自荐直投」队列发送附件" };
  }

  const patterns = platformPatterns(job.platform);
  const pName = { boss: "BOSS直聘", zhilian: "智联招聘", liepin: "猎聘" }[job.platform] || job.platform;

  const selRaw = runJsInChromeTab(patterns, selectConversationJs(job.platform, job.company, job.hrName));
  const sel = parseChromeJson(selRaw, pName);
  if (!sel.ok) return { ok: false, error: sel.error || "无法定位会话" };

  if (job.platform === "boss") {
    const ready = await waitForBossConversation(patterns, sel, false);
    if (!ready.ok) return { ok: false, error: ready.error || "BOSS 尚未切换到对应 HR 的会话" };
  } else {
    await sleep(600);
  }

  if (job.platform === "boss") {
    // Step 1: Click "同意" on resume request card if present, else click toolbar "发简历"
    const openDialogJs = `(() => {
      if (!${bossHeaderCheckJs(sel)}) {
        return JSON.stringify({ ok: false, error: 'BOSS 当前会话已变化，已停止发送，请重新拉取对话' });
      }
      const items = Array.from(document.querySelectorAll('.chat-message .message-item')).reverse();
      for (const el of items) {
        if (/我想要一份您的附件简历/.test(el.innerText || '')) {
          const agree = Array.from(el.querySelectorAll('.card-btn, button, a')).find(b => (b.innerText || '').trim() === '同意' && !/disabled|gray/.test(b.className || ''));
          if (agree) {
            agree.click();
            return JSON.stringify({ ok: true, via: 'agree_card' });
          }
        }
      }
      const btn = document.querySelector('.btn-resume') || Array.from(document.querySelectorAll('.toolbar-btn-content, .chat-controls button, .chat-controls a, .chat-op a')).find(b => (b.innerText || '').trim() === '发简历');
      if (!btn) return JSON.stringify({ ok: false, error: '未在 BOSS 聊天栏找到「发简历」或「同意」按钮' });
      btn.click();
      return JSON.stringify({ ok: true, via: 'toolbar_btn' });
    })()`;

    const openRes = parseChromeJson(runJsInChromeTab(patterns, openDialogJs), pName);
    if (!openRes.ok) return { ok: false, error: openRes.error || "打开简历选择弹窗失败" };

    await sleep(750);

    // Step 2: Check for restriction toast or choose-resume-dialog, select matching .list-item, try .btn-confirm
    const pickJs = `(() => {
      if (!${bossHeaderCheckJs(sel)}) {
        return JSON.stringify({ ok: false, error: 'BOSS 当前会话已变化，已停止发送，请重新拉取对话' });
      }
      const kw = ${JSON.stringify(keyword)};
      const bodyTxt = (document.body.innerText || '');
      const dlg = document.querySelector('.choose-resume-dialog');
      const dlgVisible = dlg && dlg.offsetParent !== null && getComputedStyle(dlg).display !== 'none';
      if (!dlgVisible) {
        if (/对方回复后|回复后才能|解锁发简历|暂不能发/.test(bodyTxt)) {
          return JSON.stringify({ ok: false, error: 'BOSS 需对方先回复后才能解锁发简历' });
        }
        return JSON.stringify({ ok: false, error: '未能打开 BOSS 附件简历选择弹窗（可能需对方先回复，或当前页已弹窗关闭）' });
      }
      const items = Array.from(dlg.querySelectorAll('.list-item, li, [class*=resume-item]'));
      const target = items.find(el => (el.innerText || '').includes(kw));
      if (!target) {
        const available = items.map(e => (e.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 5);
        return JSON.stringify({ ok: false, error: '在 BOSS 附件简历列表中未找到「' + kw + '」（当前仅有：' + (available.join(' / ') || '空') + '）' });
      }
      target.click();
      const confirmBtn = dlg.querySelector('.btn-confirm, .btn-v2.btn-sure-v2.btn-confirm') || Array.from(dlg.querySelectorAll('button, span.btn-v2')).find(b => (b.innerText || '').trim() === '发送');
      let clickedConfirm = false;
      if (confirmBtn) {
        confirmBtn.click();
        clickedConfirm = true;
      }
      return JSON.stringify({ ok: true, selected: (target.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60), clickedConfirm });
    })()`;

    const pickRes = parseChromeJson(runJsInChromeTab(patterns, pickJs), pName);
    if (!pickRes.ok) return { ok: false, error: pickRes.error || "选择简历版本失败" };

    // Step 3: Poll up to 6s (every 500ms) for dialog to close or chat to confirm resume sent
    const verifyJs = `(() => {
      const dlg = document.querySelector('.choose-resume-dialog');
      const dlgVisible = Boolean(dlg && dlg.offsetParent !== null && getComputedStyle(dlg).display !== 'none' && getComputedStyle(dlg).visibility !== 'hidden');
      const recent = Array.from(document.querySelectorAll('.chat-message .message-item')).slice(-4).map(e => (e.innerText || '')).join(' ');
      const sentInChat = /已发送给Bo|您的附件简历|附件简历.*已发送/i.test(recent);
      return JSON.stringify({ ok: true, dlgVisible, sentInChat });
    })()`;
    let confirmed = false;
    for (let i = 0; i < 12; i++) {
      await sleep(500);
      const verRes = parseChromeJson(runJsInChromeTab(patterns, verifyJs), pName);
      if (verRes.ok && (!verRes.dlgVisible || verRes.sentInChat)) {
        confirmed = true;
        break;
      }
    }
    const msgRes = parseChromeJson(runJsInChromeTab(patterns, readMessagesJs("boss")), pName);
    const messages = Array.isArray(msgRes.messages) ? msgRes.messages : [];
    if (!confirmed) {
      return {
        ok: false,
        error: `已选中「${keyword}」并点击发送，但 6 秒内弹窗未关闭，请稍后点击「拉取最新对话」核对是否已发出`,
        messages
      };
    }
    return {
      ok: true,
      resumeVersion: ver,
      fileName,
      message: `已在 BOSS 发送「${keyword}」附件简历`,
      messages
    };
  }

  if (job.platform === "zhilian") {
    const clickRes = parseChromeJson(runJsInChromeTab(patterns, `(() => {
      const btn = document.querySelector('button.im-send-resume-nav__chip') || Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '发简历');
      if (!btn) return JSON.stringify({ ok: false, error: '未在智联聊天栏找到「发简历」按钮' });
      btn.click();
      return JSON.stringify({ ok: true });
    })()`), pName);
    if (!clickRes.ok) return { ok: false, error: clickRes.error || "点击智联发简历失败" };

    await sleep(800);
    const pickZl = parseChromeJson(runJsInChromeTab(patterns, `(() => {
      const kw = ${JSON.stringify(keyword)};
      const items = Array.from(document.querySelectorAll('[class*=resume] li, [class*=dialog] li, [class*=modal] [class*=item]')).filter(el => el.offsetParent !== null && (el.innerText || '').includes(kw));
      if (items.length) items[0].click();
      const send = Array.from(document.querySelectorAll('[class*=dialog] button, [class*=modal] button, button')).find(b => b.offsetParent !== null && /^(发送|确认发送|确定)$/.test((b.innerText || '').trim()));
      if (send) { send.click(); return JSON.stringify({ ok: true, clickedSend: true }); }
      return JSON.stringify({ ok: true, clickedSend: false });
    })()`), pName);
    await sleep(1100);
    const msgRes = parseChromeJson(runJsInChromeTab(patterns, readMessagesJs("zhilian")), pName);
    return {
      ok: true,
      needsManualClick: !pickZl.clickedSend,
      resumeVersion: ver,
      fileName,
      message: pickZl.clickedSend ? `已在智联发送「${keyword}」简历` : `已在智联点开「发简历」面板，请切到智联标签页确认发送「${keyword}」`,
      messages: Array.isArray(msgRes.messages) ? msgRes.messages : []
    };
  }

  // Liepin
  const lpRes = parseChromeJson(runJsInChromeTab(patterns, `(() => {
    const btn = Array.from(document.querySelectorAll('button, a, span')).find(b => b.offsetParent !== null && /^(发简历|发送简历)$/.test((b.innerText || '').trim()));
    if (!btn) return JSON.stringify({ ok: false, error: '猎聘当前未找到「发简历」按钮，请先打开对应聊天窗口' });
    btn.click();
    return JSON.stringify({ ok: true });
  })()`), pName);
  if (!lpRes.ok) return { ok: false, error: lpRes.error };
  return {
    ok: true,
    needsManualClick: true,
    resumeVersion: ver,
    fileName,
    message: `已在猎聘打开「发简历」面板，请切到猎聘标签页确认发送「${keyword}」`
  };
}
