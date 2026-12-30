const PLATFORM_LABEL = {
  boss: "BOSS直聘",
  liepin: "猎聘",
  zhilian: "智联招聘",
  email: "邮箱直投"
};

const STAGE_LABEL = {
  pending: "待投",
  greeted: "已打招呼",
  resume_sent: "已发简历",
  sent_resume: "已发简历",
  replied: "HR已回复",
  interview: "面试中",
  offer: "Offer",
  passed: "已Pass"
};

const READ_LABEL = {
  delivered: "未读 / 已送达",
  read_no_reply: "已读未回",
  viewed: "已被查看",
  replied: "HR已回复",
  pending_send: "待发送",
  none: "未投"
};

const STAGES_ORDER = ["pending", "greeted", "resume_sent", "replied", "interview", "offer"];

let state = null;
let currentView = "table";
let activeJobId = null;
let cmdkIndex = 0;
let cmdkItems = [];

const $ = (s, root = document) => root.querySelector(s);

function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const now = Date.now();
  const diffMin = Math.floor((now - d.getTime()) / 60000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function toast(msg) {
  const stack = $("#toastStack");
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  stack.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 350);
  }, 2600);
}


/* 通用配置：简历版本、昵称等来自 config.json（经 /api/state 的 config 字段下发） */
function resumeVersions() {
  const list = state?.config?.resumeVersions;
  return Array.isArray(list) && list.length ? list : [{ key: "version-a", label: "方向 A 版", shortLabel: "方向 A", subtitle: "", filename: "" }];
}
function defaultResumeKey() {
  return state?.config?.defaultResumeVersion || resumeVersions()[0].key;
}
function normalizeVer(key) {
  return resumeVersions().some(v => v.key === key) ? key : defaultResumeKey();
}
function verInfo(key) {
  const k = normalizeVer(key);
  return resumeVersions().find(v => v.key === k) || resumeVersions()[0];
}
function verLabel(key, short = false) {
  const v = verInfo(key);
  return short ? (v.shortLabel || v.label) : v.label;
}
function applyBranding() {
  const profile = state?.config?.profile || {};
  const sub = document.getElementById("brandSub");
  if (sub) {
    const bits = [profile.locationBase, profile.subtitle || "本地 AI 求职中枢"].filter(Boolean);
    sub.textContent = bits.join(" · ");
  }
  document.title = profile.displayName ? `要饭指南 · ${profile.displayName}` : "要饭指南 · 本地 AI 求职中枢";
  const setupBanner = document.getElementById("setupBanner");
  if (setupBanner) {
    const dismissed = sessionStorage.getItem("yaofan-setup-banner-dismissed") === "1";
    const completed = Boolean(state?.config?.setupCompleted);
    const hasExistingJobs = Array.isArray(state?.jobs) && state.jobs.length > 0;
    setupBanner.hidden = completed || dismissed || hasExistingJobs;
    const dismissBtn = document.getElementById("btnDismissSetupBanner");
    if (dismissBtn && !dismissBtn.dataset.bound) {
      dismissBtn.dataset.bound = "1";
      dismissBtn.addEventListener("click", () => {
        sessionStorage.setItem("yaofan-setup-banner-dismissed", "1");
        setupBanner.hidden = true;
      });
    }
  }
  // 可选自定义头像：把图片放到 public/avatar.png（或 .jpg）即可替换默认图标；没有就用默认 SVG。
  const mark = document.getElementById("brandMark");
  if (mark && !mark.dataset.customTried) {
    mark.dataset.customTried = "1";
    for (const src of ["/avatar.png", "/avatar.jpg"]) {
      const probe = new Image();
      probe.onload = () => { mark.src = src; };
      probe.src = src;
    }
  }
}

async function fetchState() {
  const revision = discoveryPreferenceRevision;
  const res = await fetch("/api/state");
  const next = await res.json();
  if (revision !== discoveryPreferenceRevision || discoverySaving) return;
  state = next;
  applyBranding();
  renderAll();
}

function renderAll() {
  if (!state) return;
  renderDiscoverySettings();
  renderMonitorPill();
  renderHealth();
  renderTodayActions();
  renderActiveChats();
  renderKpisAndAnalytics();
  renderTabCounts();
  renderWorkspace();
}

function renderHealth() {
  const el = $("#healthStrip");
  const order = ["boss", "liepin", "zhilian", "gmail"];
  el.innerHTML = order.map(k => {
    const p = state.platforms[k] || { name: k, status: "unknown" };
    const statusText = p.status === "online" ? "在线" : p.status === "offline" ? "掉线需扫码" : p.status === "captcha" ? "触发验证" : "未检测";
    return `
      <div class="health-pill" title="${esc(p.note || "")}">
        <span class="dot ${esc(p.status)}"></span>
        <span class="pill-name">${esc(p.name)}</span>
        <span class="pill-meta">${statusText}${p.lastChecked ? " · " + fmtTime(p.lastChecked) : ""}</span>
        ${p.unreadCount > 0 ? `<span class="pill-badge">${p.unreadCount} 未读</span>` : ""}
      </div>
    `;
  }).join("");
}

function renderTodayActions() {
  const { urgentReplies, followUps, pendingEmails, upcomingInterviews } = state.derived.todayActions;
  const grid = $("#todayActionsGrid");

  const replyHtml = urgentReplies.length
    ? urgentReplies.slice(0, 4).map(j => `
      <div class="action-item" data-open-job="${esc(j.id)}">
        <div class="action-item-title">${esc(j.company)} · ${esc(j.title)}</div>
        <div class="action-item-sub">${esc(j.latestReply || "HR 已回复，点击查看并决定下一步")}</div>
      </div>
    `).join("")
    : `<div class="action-empty">暂无新 HR 回复，半小时巡检会自动同步</div>`;

  const followHtml = followUps.length
    ? followUps.slice(0, 4).map(f => `
      <div class="action-item" data-open-job="${esc(f.jobId)}">
        <div class="action-item-title">${esc(f.company)} · ${esc(f.title)}</div>
        <div class="action-item-sub">${esc(f.reason)}</div>
        <button class="btn btn-subtle btn-sm" style="margin-top:6px" data-copy-followup="${esc(f.company)}">复制礼貌跟进短句</button>
      </div>
    `).join("")
    : `<div class="action-empty">目前没有超 48h 已读未回或超 3 天未读的高优岗</div>`;

  const emailHtml = pendingEmails.length
    ? pendingEmails.slice(0, 4).map(e => `
      <div class="action-item" data-open-job="${esc(e.jobId)}">
        <div class="action-item-title">${esc(e.company)} · ${esc(e.title)}</div>
        <div class="action-item-sub">收件人：${esc(e.toEmail)}（待邮箱发送）</div>
      </div>
    `).join("")
    : `<div class="action-empty">待发队列为空，有 HR 邮箱可随时点右上角录入</div>`;

  const ivHtml = upcomingInterviews.length
    ? upcomingInterviews.slice(0, 4).map(j => `
      <div class="action-item" data-open-job="${esc(j.id)}">
        <div class="action-item-title">${esc(j.company)} · ${esc(j.title)}</div>
        <div class="action-item-sub">${esc(j.interview?.time || "待定时间")} ${j.interview?.location ? "· " + esc(j.interview.location) : ""}</div>
      </div>
    `).join("")
    : `<div class="action-empty">暂无已安排面试，进入面试阶段可在详情抽屉记日程</div>`;

  grid.innerHTML = `
    <div class="action-card ${urgentReplies.length ? "urgent" : ""}">
      <div class="action-card-head">
        <span class="action-label">HR 刚回复 / 待发简历</span>
        <span class="action-count">${urgentReplies.length}</span>
      </div>
      <div class="action-list">${replyHtml}</div>
    </div>
    <div class="action-card">
      <div class="action-card-head">
        <span class="action-label">二次跟进提醒</span>
        <span class="action-count">${followUps.length}</span>
      </div>
      <div class="action-list">${followHtml}</div>
    </div>
    <div class="action-card">
      <div class="action-card-head">
        <span class="action-label">待发自荐邮件</span>
        <span class="action-count">${pendingEmails.length}</span>
      </div>
      <div class="action-list">${emailHtml}</div>
    </div>
    <div class="action-card">
      <div class="action-card-head">
        <span class="action-label">近期面试日程</span>
        <span class="action-count">${upcomingInterviews.length}</span>
      </div>
      <div class="action-list">${ivHtml}</div>
    </div>
  `;
}

function renderKpisAndAnalytics() {
  const s = state.derived.stats;
  const readRate = s.totalApplied ? Math.round((s.readCount / s.totalApplied) * 100) : 0;
  const replyRate = s.totalApplied ? Math.round((s.repliedCount / s.totalApplied) * 100) : 0;

  $("#kpiGrid").innerHTML = [
    { label: "今日新投", value: s.todayApplied, sub: "BOSS + 猎聘 + 智联" },
    { label: "累计已投", value: s.totalApplied, sub: "不含已Pass与历史" },
    { label: "对方已读", value: s.readCount, sub: `已读率 ${readRate}%` },
    { label: "HR 已回复", value: s.repliedCount, sub: `回复率 ${replyRate}%` },
    { label: "面试推进", value: s.interviewCount, sub: "面试中 + Offer" },
    { label: "已 Pass / 跳过", value: s.passedCount, sub: "随时可捞回" }
  ].map(k => `
    <div class="kpi-card">
      <div class="kpi-label">${k.label}</div>
      <div class="kpi-value">${k.value}</div>
      <div class="kpi-sub">${k.sub}</div>
    </div>
  `).join("");

  const rs = s.resumeStats || {};
  const pct = (a, b) => b ? `${Math.round((a / b) * 100)}%` : "0%";
  $("#resumeCompare").innerHTML = resumeVersions().map(v => ({
    name: v.label, sub: v.subtitle || "", data: rs[v.key] || { total: 0, read: 0, replied: 0 }
  })).map(r => `
    <div class="resume-row">
      <div>
        <div class="resume-name">${r.name}</div>
        <div class="resume-metric-label">${r.sub}</div>
      </div>
      <div>
        <div class="resume-metric-label">投递数</div>
        <div class="resume-metric-val">${r.data.total}</div>
      </div>
      <div>
        <div class="resume-metric-label">已读率</div>
        <div class="resume-metric-val">${pct(r.data.read, r.data.total)}</div>
      </div>
      <div>
        <div class="resume-metric-label">回复率</div>
        <div class="resume-metric-val">${pct(r.data.replied, r.data.total)}</div>
      </div>
    </div>
  `).join("");

  // Native SVG Funnel
  const steps = [
    { label: "累计投递", val: s.totalApplied, color: "#2563eb" },
    { label: "对方已读", val: s.readCount, color: "#0ea5e9" },
    { label: "HR 已回复", val: s.repliedCount, color: "#10b981" },
    { label: "进入面试", val: s.interviewCount, color: "#8b5cf6" }
  ];
  const maxVal = Math.max(1, s.totalApplied);
  const svgRows = steps.map((st, idx) => {
    const y = 10 + idx * 33;
    const barW = Math.max(8, Math.round((st.val / maxVal) * 280));
    const rate = s.totalApplied ? Math.round((st.val / s.totalApplied) * 100) : 0;
    return `
      <text x="0" y="${y + 16}" fill="currentColor" font-size="12" opacity="0.72">${st.label}</text>
      <rect x="76" y="${y + 3}" width="280" height="18" rx="5" fill="currentColor" opacity="0.06"></rect>
      <rect x="76" y="${y + 3}" width="${barW}" height="18" rx="5" fill="${st.color}" opacity="0.88"></rect>
      <text x="366" y="${y + 16}" fill="currentColor" font-size="12" font-weight="600" style="font-variant-numeric:tabular-nums">${st.val} (${rate}%)</text>
    `;
  }).join("");
  $("#funnelChart").innerHTML = `<svg viewBox="0 0 430 144" role="img" aria-label="投递转化漏斗">${svgRows}</svg>`;
}

function renderTabCounts() {
  $("#cntPassed").textContent = state.derived.stats.passedCount;
  $("#cntHist").textContent = state.derived.stats.historicalCount;
  $("#cntEmail").textContent = (state.emailQueue || []).length;
}

function getFilteredJobs(mode) {
  const plat = $("#fPlatform").value;
  const dateF = $("#fDate").value;
  const stageF = $("#fStage").value;
  const readF = $("#fRead").value;
  const q = ($("#fSearch").value || "").trim().toLowerCase();
  const todayStr = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const weekAgo = Date.now() - 7 * 86400000;

  return (state.jobs || []).filter(j => {
    if (mode === "passed") {
      if (j.isHistorical || j.stage !== "passed") return false;
    } else if (mode === "historical") {
      if (!j.isHistorical) return false;
    } else {
      if (j.isHistorical || j.stage === "passed") return false;
    }
    if (plat !== "all" && j.platform !== plat) return false;
    if (mode === "active" && stageF !== "all" && j.stage !== stageF) return false;
    if (mode === "active" && readF !== "all" && j.readStatus !== readF) return false;
    if (dateF === "today" && !(j.appliedAt || "").startsWith(todayStr)) return false;
    if (dateF === "7d" && (!j.appliedAt || Date.parse(j.appliedAt) < weekAgo)) return false;
    if (q) {
      const hay = [j.company, j.title, j.hrName, j.location, j.notes, j.greeting, j.passReason, (j.riskTags || []).join(" ")].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function readBadge(readStatus) {
  const cls = readStatus === "replied" ? "b-green"
    : readStatus === "read_no_reply" || readStatus === "viewed" ? "b-blue"
    : readStatus === "pending_send" ? "b-amber"
    : "b-neutral";
  return `<span class="badge ${cls}">${READ_LABEL[readStatus] || readStatus}</span>`;
}

function renderWorkspace() {
  const body = $("#workspaceBody");
  const filters = $("#filtersBar");
  const dupSet = new Set(state.derived.duplicateIds || []);

  if (currentView === "email") {
    filters.style.display = "none";
    renderEmailView(body);
    return;
  }
  filters.style.display = "flex";

  if (currentView === "kanban") {
    const jobs = getFilteredJobs("active");
    body.innerHTML = `
      <div class="kanban-grid">
        ${STAGES_ORDER.map(st => {
          const list = jobs.filter(j => j.stage === st);
          return `
            <div class="kanban-col">
              <div class="kanban-head">
                <span class="kanban-title">${STAGE_LABEL[st]}</span>
                <span class="tab-count">${list.length}</span>
              </div>
              ${list.length ? list.map(j => `
                <div class="kanban-card" data-open-job="${esc(j.id)}">
                  <div class="tag-row" style="margin-top:0;margin-bottom:6px">
                    <span class="badge b-${j.platform}">${PLATFORM_LABEL[j.platform]}</span>
                    ${readBadge(j.readStatus)}
                  </div>
                  <div class="cell-company">${esc(j.company)}</div>
                  <div class="cell-title">${esc(j.title)}</div>
                  <div class="cell-meta tabular">${esc(j.salary || "薪资未标")} · ${esc(j.hrName || "HR")}</div>
                </div>
              `).join("") : `<div class="action-empty" style="padding:8px 4px">暂无</div>`}
            </div>
          `;
        }).join("")}
      </div>
    `;
    return;
  }

  const mode = currentView === "passed" ? "passed" : currentView === "historical" ? "historical" : "active";
  const jobs = getFilteredJobs(mode);

  body.innerHTML = `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>平台</th>
            <th>公司与岗位</th>
            <th>薪资 / 区位</th>
            <th>简历版本</th>
            <th>${mode === "passed" ? "未投 / Pass 原因" : "阶段与阅读状态"}</th>
            <th>${mode === "passed" ? "操作" : "最新动态"}</th>
          </tr>
        </thead>
        <tbody>
          ${jobs.length ? jobs.map(j => `
            <tr data-open-job="${esc(j.id)}">
              <td><span class="badge b-${j.platform}">${PLATFORM_LABEL[j.platform] || j.platform}</span></td>
              <td>
                <div class="cell-company">
                  ${esc(j.company)}
                  ${dupSet.has(j.id) ? `<span class="badge b-amber" style="margin-left:6px">跨平台重复</span>` : ""}
                </div>
                <div class="cell-title">${esc(j.title)}${j.hrName ? " · " + esc(j.hrName) : ""}</div>
                ${(j.riskTags || []).length ? `<div class="tag-row">${j.riskTags.map(t => `<span class="badge ${t.includes("英语") || t.includes("太远") || t.includes("巨远") ? "b-red" : "b-amber"}">${esc(t)}</span>`).join("")}</div>` : ""}
              </td>
              <td class="tabular">
                <div>${esc(j.salary || "—")}</div>
                <div class="cell-meta">${esc(j.location || "—")}</div>
              </td>
              <td><span class="badge b-neutral">${esc(verLabel(j.resumeVersion, true))}</span></td>
              <td>
                ${mode === "passed"
                  ? `<div style="max-width:300px;color:var(--text-secondary)">${esc(j.passReason || "初筛跳过")}</div>`
                  : `<div class="tag-row" style="margin-top:0">
                      <span class="badge b-neutral">${STAGE_LABEL[j.stage] || j.stage}</span>
                      ${readBadge(j.readStatus)}
                    </div>
                    <div class="cell-meta tabular">${j.appliedAt ? "投递 " + fmtTime(j.appliedAt) : ""}</div>`
                }
              </td>
              <td>
                ${mode === "passed"
                  ? `<button class="btn btn-ghost btn-sm" data-restore-job="${esc(j.id)}">捞回待投</button>`
                  : `<div style="max-width:260px;color:var(--text-secondary);font-size:12.5px">${esc(j.latestReply || j.notes || "已送达，等待对方查看")}</div>`
                }
              </td>
            </tr>
          `).join("") : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:32px">当前筛选条件下没有记录</td></tr>`}
        </tbody>
      </table>
    </div>
  `;
}

function buildLiveDraft(company, title, rv, notes) {
  const v = verInfo(rv);
  const intro = (v.emailIntro || "").trim();
  const name = state?.config?.profile?.displayName || "";
  return [
    "您好，",
    `关注到贵司（${company || "贵司"}）正在招聘「${title || "相关岗位"}」，非常希望能有机会自荐。`,
    intro && !intro.startsWith("(") && !intro.startsWith("（") ? intro : "",
    notes ? `结合岗位要点（${notes}），我的过往实操经验与团队当前方向非常契合。` : "",
    `附件附上我的最新简历（${v.label}），期待有机会进一步沟通。`,
    "祝工作顺利！",
    name
  ].filter(Boolean).join("\n");
}

function renderEmailView(container) {
  const queue = state.emailQueue || [];
  container.innerHTML = `
    <div class="email-grid">
      <div class="card">
        <div class="card-head">
          <h2 class="card-title">邮箱自荐直投（可选）</h2>
          <span class="muted-tag">按简历版本挂载对应 PDF</span>
        </div>
        <form id="emailForm">
          <div class="form-row">
            <label for="emTo">HR / 招聘邮箱 *</label>
            <input id="emTo" class="input" style="width:100%" type="email" required placeholder="例如：hr@company.com" />
          </div>
          <div class="form-2col form-row">
            <div>
              <label for="emCompany">公司名称</label>
              <input id="emCompany" class="input" style="width:100%" type="text" placeholder="例如：某互联网公司" />
            </div>
            <div>
              <label for="emTitle">目标岗位</label>
              <input id="emTitle" class="input" style="width:100%" type="text" placeholder="例如：活动策划" />
            </div>
          </div>
          <div class="form-row">
            <label for="emResume">挂载附件简历</label>
            <select id="emResume" class="select" style="width:100%">
              ${resumeVersions().map(v => `<option value="${esc(v.key)}">${esc(v.label)}${v.filename ? " — " + esc(v.filename) : ""}</option>`).join("")}
            </select>
          </div>
          <div class="form-row">
            <label for="emNotes">备注 / JD 要点（来源、想强调的方向）</label>
            <textarea id="emNotes" class="textarea" rows="3" placeholder="例如：在公众号看到，强调做过的项目经历"></textarea>
          </div>
          <div class="form-row">
            <label>自动生成的自荐信草稿预览</label>
            <div class="draft-preview" id="emPreview"></div>
          </div>
          <button class="btn btn-primary" type="submit">加入邮箱待发队列并入库台账</button>
        </form>
      </div>

      <div class="card">
        <div class="card-head">
          <h2 class="card-title">自荐直投队列（${queue.length}）</h2>
          <span class="muted-tag">提交后由接入邮箱的 AI 在你确认后发送并回写状态</span>
        </div>
        ${queue.length ? queue.map(e => `
          <div class="action-item" style="margin-bottom:10px" data-open-job="${esc(e.jobId)}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <div class="action-item-title">${esc(e.company)} · ${esc(e.title)}</div>
              <span class="badge ${e.status === "sent" ? "b-green" : "b-amber"}">${e.status === "sent" ? "已发送" : "待邮箱发送"}</span>
            </div>
            <div class="action-item-sub">收件人：${esc(e.toEmail)} · 附件：${esc(e.resumeFilename)}</div>
            <div class="action-item-sub">主题：${esc(e.subject)}</div>
          </div>
        `).join("") : `<div class="action-empty">还没有录入过邮箱直投记录。左侧填好邮箱和备注点提交，就会自动生成自然诚恳的自荐信草稿并同步进主台账。</div>`}
      </div>
    </div>
  `;

  const updatePreview = () => {
    $("#emPreview").textContent = buildLiveDraft(
      $("#emCompany").value.trim(),
      $("#emTitle").value.trim(),
      $("#emResume").value,
      $("#emNotes").value.trim()
    );
  };
  ["emCompany", "emTitle", "emResume", "emNotes"].forEach(id => $("#" + id).addEventListener("input", updatePreview));
  updatePreview();

  $("#emailForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const payload = {
      toEmail: $("#emTo").value.trim(),
      company: $("#emCompany").value.trim(),
      title: $("#emTitle").value.trim(),
      resumeVersion: $("#emResume").value,
      notes: $("#emNotes").value.trim()
    };
    const res = await fetch("/api/email-queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const out = await res.json();
    if (!res.ok) return toast(out.error || "提交失败");
    state = out.state;
    renderAll();
    toast("已加入邮箱自荐待发队列");
  });
}


function isSystemHint(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return true;
  if (/您正在与\s*Bo/i.test(t)) return true;
  if (/您正在与.*沟通/.test(t)) return true;
  if (/你与该职位竞争者PK情况/.test(t)) return true;
  if (/^\[?(系统提示|温馨提示)\]?/.test(t)) return true;
  return false;
}

function hasResumeBeenSent(job) {
  return !!(job && (job.resumeSent || (job.platform === "liepin" && !job.isInboundGreeting && !job.isHistorical) || job.stage === "resume_sent" || job.stage === "sent_resume" || job.stage === "interview" || job.stage === "offer"));
}

function resumeStatusPill(job) {
  const verNameShort = verLabel(job.resumeVersion, true);
  if (hasResumeBeenSent(job)) {
    return `<span class="resume-pill sent">✓ 已发简历 · ${verNameShort}</span>`;
  }
  if (job.resumeRequested) {
    return `<span class="resume-pill requested">● 对方正在索要简历 · 待发</span>`;
  }
  return `<span class="resume-pill none">尚未发简历</span>`;
}

function renderActiveChats() {
  const grid = $("#activeChatsGrid");
  const badge = $("#activeChatsCount");
  if (!grid || !badge) return;
  const list = state?.derived?.activeChats || (state?.jobs || []).filter(j =>
    !j.isHistorical && j.stage !== "passed" && (
      j.stage === "replied" || j.stage === "interview" || j.stage === "offer" ||
      j.readStatus === "replied" || j.resumeRequested || (j.latestReply && !isSystemHint(j.latestReply))
    )
  );
  badge.textContent = String(list.length);
  const hasUrgent = list.some(j => j.resumeRequested);
  badge.className = "live-count-badge" + (hasUrgent ? " has-urgent" : list.length > 0 ? " has-active" : "");

  if (!list.length) {
    grid.innerHTML = `<div class="active-chats-empty">当前还没有建立双向回复的岗位，HR 回复后会第一时间自动出现在这里</div>`;
    return;
  }

  grid.innerHTML = list.map(j => {
    const cleanReply = j.latestReply && !isSystemHint(j.latestReply) ? j.latestReply : "";
    return `
      <article class="chat-card" data-chat-job-id="${esc(j.id)}">
        <div class="chat-card-top">
          <div>
            <div class="chat-card-meta">
              <span class="badge badge-${esc(j.platform)}">${PLATFORM_LABEL[j.platform] || esc(j.platform)}</span>
              ${resumeStatusPill(j)}
            </div>
            <div class="chat-card-title">${esc(j.company)} · ${esc(j.title)}</div>
            <div class="chat-card-sub">${esc(j.salary || "薪资未标")} ｜ HR：${esc(j.hrName || "未标注")}${j.location ? " ｜ " + esc(j.location) : ""}</div>
          </div>
        </div>
        <div class="chat-card-reply">
          <div class="chat-card-reply-label">
            <span>HR 最新回复</span>
            <span>${fmtTime(j.lastStatusChangeAt || j.lastCheckedAt)}</span>
          </div>
          <div>${cleanReply ? esc(cleanReply) : "<span style=\"color:var(--text-muted)\">对方已发来消息，点下方「打开对话回复」拉取最新正文</span>"}</div>
        </div>
        <div class="chat-card-actions">
          <button class="btn btn-primary btn-sm" type="button" data-chat-open="${esc(j.id)}" data-chat-focus="reply">打开对话回复</button>
          ${hasResumeBeenSent(j)
            ? `<button class="btn btn-sent-disabled btn-sm" type="button" disabled>已发简历</button>`
            : `<button class="btn btn-subtle btn-sm" type="button" data-chat-open="${esc(j.id)}" data-chat-focus="resume">一键发简历</button>`}
        </div>
      </article>
    `;
  }).join("");

  grid.querySelectorAll("[data-chat-open]").forEach(btn => {
    btn.addEventListener("click", () => {
      openDrawer(btn.dataset.chatOpen, { focus: btn.dataset.chatFocus });
    });
  });
}

function renderChatMessagesHtml(messages) {
  if (!messages || !messages.length) {
    return `<div class="chat-empty">点击右上角「拉取最新对话」同步该 HR 的真实聊天记录</div>`;
  }
  return messages.map(m => {
    const role = m.role === "me" ? "me" : m.role === "hr" ? "hr" : "system";
    const who = role === "me" ? "我" : role === "hr" ? "HR" : "";
    const meta = [who, m.time].filter(Boolean).join(" · ");
    return `
      <div class="chat-msg ${role}">
        <div class="chat-bubble">${esc(m.text)}</div>
        ${meta && role !== "system" ? `<div class="chat-msg-meta">${esc(meta)}</div>` : ""}
      </div>
    `;
  }).join("");
}

function buildQuickChips(job) {
  const hr = job.hrName ? job.hrName : "您好";
  const verName = verLabel(job.resumeVersion);
  return [
    {
      label: "已发简历约沟通",
      text: `好的${hr}，附件简历已经发您了，麻烦查收。我这边随时方便沟通，如果您看完觉得合适，随时约个时间聊下咱们这边的具体需求。`
    },
    {
      label: "礼貌二次跟进",
      text: `${hr}您好，之前投递过贵司「${job.title}」岗位（已附${verName}简历），想礼貌跟进一下目前招聘进度。我这边可随时配合沟通或面试，打扰了。`
    },
    {
      label: "确认英文/地点",
      text: `${hr}您好，感谢回复！想提前确认两个小问题：这个岗位日常对英语口语的要求高吗？以及办公地点和团队目前大概是什么情况？`
    }
  ];
}

async function loadDrawerChat(jobId, { silent = false } = {}) {
  const thread = $("#dChatThread");
  const btn = $("#btnFetchChat");
  const statusEl = $("#dInteractStatus");
  const banner = $("#dResumeReqBanner");
  if (!thread) return;
  if (btn) { btn.disabled = true; btn.textContent = "拉取中…"; }
  if (!silent && statusEl) { statusEl.className = "interact-status"; statusEl.textContent = "正在从 Chrome 后台同步真实聊天记录…"; }
  try {
    const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/chat`);
    const data = await res.json();
    if (activeJobId !== jobId) return;
    if (!res.ok || !data.ok) {
      const errorStatus = $("#dInteractStatus") || statusEl;
      if (errorStatus) { errorStatus.className = "interact-status err"; errorStatus.textContent = data.error || "拉取对话失败"; }
      return;
    }
    const currentThread = $("#dChatThread") || thread;
    const currentStatus = $("#dInteractStatus") || statusEl;
    const currentBanner = $("#dResumeReqBanner") || banner;
    const messages = Array.isArray(data.messages) ? data.messages : [];
    if (!messages.length) {
      const notice = data.error || "本次没有拉取到对话内容，请确认 Chrome 后台已打开对应招聘平台的消息页，然后重试。";
      const hasExisting = Boolean(currentThread.querySelector('.chat-msg'));
      if (!hasExisting) currentThread.innerHTML = '<div class="chat-empty">' + esc(notice) + '</div>';
      if (currentStatus) {
        currentStatus.className = "interact-status err";
        currentStatus.textContent = notice + (hasExisting ? " 已保留当前显示的内容。" : "");
      }
      return;
    }
    currentThread.innerHTML = renderChatMessagesHtml(messages);
    currentThread.scrollTop = currentThread.scrollHeight;
    const currentJob = data.job || (state.jobs || []).find(j => j.id === jobId);
    if (currentBanner) currentBanner.hidden = !(data.resumeRequested && !hasResumeBeenSent(currentJob));
    if (currentStatus) { currentStatus.className = "interact-status ok"; currentStatus.textContent = "已同步最近 " + messages.length + " 条真实对话"; }
    if (data.job) {
      const idx = (state.jobs || []).findIndex(j => j.id === jobId);
      if (idx >= 0) state.jobs[idx] = data.job;
      if (data.derived) state.derived = data.derived;
      renderActiveChats();
      renderTodayActions();
    }
  } catch (err) {
    if (statusEl) { statusEl.className = "interact-status err"; statusEl.textContent = "拉取失败：" + (err.message || "网络异常"); }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "拉取最新对话"; }
  }
}


/* Detail Drawer */
function openDrawer(jobId, opts = {}) {
  const job = (state.jobs || []).find(j => j.id === jobId);
  if (!job) return;
  activeJobId = jobId;
  $("#dPlatform").textContent = `${PLATFORM_LABEL[job.platform] || job.platform} · ${esc(verLabel(job.resumeVersion))}`;
  $("#dTitle").textContent = `${job.company} · ${job.title}`;
  $("#dSub").textContent = `${job.salary || "薪资未标"} ｜ ${job.location || "地点未标"} ｜ 对接人：${job.hrName || "未标注"}`;
  const link = $("#dExternalLink");
  if (job.url) {
    link.href = job.url;
    link.style.visibility = "visible";
  } else {
    link.style.visibility = "hidden";
  }

  const iv = job.interview || {};
  const isPlatformJob = job.platform !== "email";
  const defaultVer = normalizeVer(job.resumeVersion);
  const chips = buildQuickChips(job);
  const cleanLatest = job.latestReply && !isSystemHint(job.latestReply) ? job.latestReply : "";

  const interactHtml = isPlatformJob ? `
    <div class="interact-workspace" id="dInteractWorkspace">
      <div class="interact-head">
        <div class="d-block-title">平台互动工作区 · ${PLATFORM_LABEL[job.platform] || esc(job.platform)}</div>
        <button id="btnFetchChat" class="btn btn-subtle btn-sm" type="button">拉取最新对话</button>
      </div>

      <div class="resume-req-banner" id="dResumeReqBanner" ${(job.resumeRequested && !hasResumeBeenSent(job)) ? "" : "hidden"}>
        <span>● 对方正在索要附件简历</span>
        <span>可直接选版本一键发送</span>
      </div>

      <div class="chat-thread" id="dChatThread">
        ${cleanLatest
          ? renderChatMessagesHtml([{ role: "hr", time: fmtTime(job.lastStatusChangeAt), text: cleanLatest }])
          : `<div class="chat-empty">点击「拉取最新对话」同步该 HR 的真实聊天记录</div>`}
      </div>

      <div class="resume-send-box" id="dResumeSendBox">
        <div class="d-block-title" style="margin-bottom:0">发送附件简历</div>
        <div class="resume-radio-list" id="dResumeRadioList">
          ${resumeVersions().map(v => `
          <label class="resume-radio-opt ${defaultVer === v.key ? "checked" : ""} ${hasResumeBeenSent(job) ? "disabled" : ""}">
            <input type="radio" name="dResumeVer" value="${esc(v.key)}" ${defaultVer === v.key ? "checked" : ""} ${hasResumeBeenSent(job) ? "disabled" : ""} />
            <div>
              ${esc(v.label)}
              ${v.filename ? `<span class="resume-radio-file">${esc(v.filename)}</span>` : ""}
            </div>
          </label>`).join("")}
        </div>
        <div class="resume-send-row">
          ${resumeStatusPill(job)}
          <button id="btnSendResume" class="btn ${hasResumeBeenSent(job) ? "btn-sent-disabled" : "btn-primary"} btn-sm" type="button" ${hasResumeBeenSent(job) ? "disabled" : ""}>${hasResumeBeenSent(job) ? "已发送附件简历" : "发送附件简历"}</button>
        </div>
      </div>

      <div class="reply-box" id="dReplyBox">
        <div class="d-block-title" style="margin-bottom:0">直接回复 HR</div>
        <div class="quick-chips">
          ${chips.map((c, idx) => `<button class="chip-btn" type="button" data-chip-idx="${idx}">${esc(c.label)}</button>`).join("")}
        </div>
        <textarea id="dReplyInput" class="textarea" rows="3" placeholder="输入回复内容，支持 ⌘ + Enter 直接发送到${PLATFORM_LABEL[job.platform] || "平台"}…"></textarea>
        <div class="reply-foot">
          <span class="reply-hint">⌘ + Enter 快捷发送</span>
          <button id="btnSendReply" class="btn btn-primary btn-sm" type="button">直接发送到平台</button>
        </div>
      </div>

      <div class="interact-status" id="dInteractStatus"></div>
    </div>
  ` : "";

  $("#drawerBody").innerHTML = `
    <div class="form-2col">
      <div>
        <div class="d-block-title">当前阶段</div>
        <select id="dStage" class="select" style="width:100%">
          ${["pending", "greeted", "resume_sent", "replied", "interview", "offer", "passed"].map(st => `<option value="${st}" ${(job.stage === st || (st === "resume_sent" && job.stage === "sent_resume")) ? "selected" : ""}>${STAGE_LABEL[st]}</option>`).join("")}
        </select>
      </div>
      <div>
        <div class="d-block-title">阅读 / 回复细状态</div>
        <select id="dRead" class="select" style="width:100%">
          ${Object.entries(READ_LABEL).map(([k, v]) => `<option value="${k}" ${job.readStatus === k ? "selected" : ""}>${v}</option>`).join("")}
        </select>
      </div>
    </div>

    ${interactHtml}

    <div>
      <div class="d-block-title">发过的开场白 / 自荐正文</div>
      <div class="prose-box">${esc(job.greeting || "（暂无开场白记录）")}</div>
    </div>

    <div>
      <div class="d-block-title">约面与材料备忘</div>
      <div class="form-2col" style="margin-bottom:8px">
        <input id="dIvTime" class="input" placeholder="面试时间（如 1/2 14:00）" value="${esc(iv.time || "")}" />
        <input id="dIvLoc" class="input" placeholder="面试地点 / 腾讯会议" value="${esc(iv.location || "")}" />
      </div>
      <input id="dIvSalary" class="input" style="width:100%;margin-bottom:8px" placeholder="谈到的薪资 / 福利记录" value="${esc(iv.salaryTalk || "")}" />
      <div style="display:flex;gap:16px;font-size:13px;color:var(--text-secondary)">
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
          <input id="dCertSent" type="checkbox" ${iv.certSent ? "checked" : ""} /> 已发送证书 / 资质扫描件
        </label>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
          <input id="dPortfolio" type="checkbox" ${iv.portfolioPending ? "checked" : ""} /> 待发作品集 / 手册样本
        </label>
      </div>
    </div>

    <div>
      <div class="d-block-title">个人备注</div>
      <textarea id="dNotes" class="textarea" rows="3" placeholder="记录沟通重点、通勤评估或跟进计划…">${esc(job.notes || "")}</textarea>
    </div>

  `;

  if (isPlatformJob) {
    $("#btnFetchChat")?.addEventListener("click", () => loadDrawerChat(jobId));

    // Radio active style toggle
    $("#dResumeRadioList")?.addEventListener("change", e => {
      if (e.target.name !== "dResumeVer") return;
      $("#dResumeRadioList").querySelectorAll(".resume-radio-opt").forEach(lbl => {
        lbl.classList.toggle("checked", lbl.querySelector("input")?.checked);
      });
    });

    // Quick-fill chips
    $("#dReplyBox")?.querySelectorAll("[data-chip-idx]").forEach(btn => {
      btn.addEventListener("click", () => {
        const c = chips[Number(btn.dataset.chipIdx)];
        const ta = $("#dReplyInput");
        if (c && ta) {
          ta.value = c.text;
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      });
    });

    // Send resume handler
    $("#btnSendResume")?.addEventListener("click", async () => {
      const checked = document.querySelector('input[name="dResumeVer"]:checked');
      const resumeVersion = checked ? checked.value : defaultVer;
      const verLabelText = verLabel(resumeVersion);
      if (!confirm(`确认向 ${job.company}（${job.hrName || "HR"}）发送「${verLabelText}」附件简历吗？`)) return;

      const btn = $("#btnSendResume");
      const statusEl = $("#dInteractStatus");
      let sendSucceeded = false;
      btn.disabled = true;
      btn.textContent = "后台发送中…";
      statusEl.className = "interact-status";
      statusEl.textContent = `正在后台通过 ${PLATFORM_LABEL[job.platform]} 发送「${verLabelText}」附件简历（约 2–5 秒）…`;
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/send-resume`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resumeVersion })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          statusEl.className = "interact-status err";
          statusEl.textContent = data.error || "发送附件简历失败";
          toast(data.error || "发送失败");
          return;
        }
        sendSucceeded = true;
        job.resumeSent = true;
        statusEl.className = "interact-status ok";
        statusEl.textContent = data.message || "附件简历已发送";
        btn.disabled = true;
        btn.className = "btn btn-sent-disabled btn-sm";
        btn.textContent = "已发送附件简历";
        document.querySelectorAll("#dResumeRadioList .resume-radio-opt").forEach(el => el.classList.add("disabled"));
        document.querySelectorAll("input[name=\"dResumeVer\"]").forEach(el => { el.disabled = true; });
        toast(data.message || "附件简历已发送");
        if (data.messages && $("#dChatThread")) {
          $("#dChatThread").innerHTML = renderChatMessagesHtml(data.messages);
          $("#dChatThread").scrollTop = $("#dChatThread").scrollHeight;
        }
        await fetchState();
        if (activeJobId === jobId) {
          const updated = (state.jobs || []).find(j => j.id === jobId);
          if (updated && $("#dStage")) $("#dStage").value = updated.stage;
          if (updated && $("#dResumeReqBanner")) $("#dResumeReqBanner").hidden = !updated.resumeRequested || hasResumeBeenSent(updated);
          if (updated && $("#dTimeline")) {
            $("#dTimeline").innerHTML = (updated.timeline || []).slice().reverse().map(t => `
              <div class="tl-item"><div class="tl-time">${fmtTime(t.at)}</div><div>${esc(t.text)}</div></div>
            `).join("");
          }
        }
      } catch (err) {
        statusEl.className = "interact-status err";
        statusEl.textContent = "发送失败：" + (err.message || "网络异常");
      } finally {
        if (!sendSucceeded) {
          btn.disabled = false;
          btn.textContent = "发送附件简历";
        }
      }
    });

    // Send reply handler
    const doSendReply = async () => {
      const ta = $("#dReplyInput");
      const text = (ta?.value || "").trim();
      if (!text) { toast("请先输入回复内容"); ta?.focus(); return; }
      const btn = $("#btnSendReply");
      const statusEl = $("#dInteractStatus");
      btn.disabled = true;
      btn.textContent = "发送中…";
      statusEl.className = "interact-status";
      statusEl.textContent = `正在向 ${PLATFORM_LABEL[job.platform]} 发送消息…`;
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/reply`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          statusEl.className = "interact-status err";
          statusEl.textContent = data.error || "发送失败";
          toast(data.error || "发送失败");
          return;
        }
        ta.value = "";
        statusEl.className = "interact-status ok";
        statusEl.textContent = "回复已送达平台";
        toast("已回复 HR");
        if (data.messages && $("#dChatThread")) {
          $("#dChatThread").innerHTML = renderChatMessagesHtml(data.messages);
          $("#dChatThread").scrollTop = $("#dChatThread").scrollHeight;
        }
        await fetchState();
        if (activeJobId === jobId) {
          const updated = (state.jobs || []).find(j => j.id === jobId);
          if (updated && $("#dTimeline")) {
            $("#dTimeline").innerHTML = (updated.timeline || []).slice().reverse().map(t => `
              <div class="tl-item"><div class="tl-time">${fmtTime(t.at)}</div><div>${esc(t.text)}</div></div>
            `).join("");
          }
        }
      } catch (err) {
        statusEl.className = "interact-status err";
        statusEl.textContent = "发送失败：" + (err.message || "网络异常");
      } finally {
        btn.disabled = false;
        btn.textContent = "直接发送到平台";
      }
    };

    $("#btnSendReply")?.addEventListener("click", doSendReply);
    $("#dReplyInput")?.addEventListener("keydown", e => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        doSendReply();
      }
    });

    // Auto read-only chat fetch for HR-replied jobs
    if (job.stage === "replied" || job.readStatus === "replied" || job.resumeRequested) {
      loadDrawerChat(jobId, { silent: true });
    }
  }

  const backdrop = $("#drawerBackdrop");
  const drawer = $("#jobDrawer");
  backdrop.hidden = false;
  requestAnimationFrame(() => {
    backdrop.classList.add("open");
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    if (opts.focus === "reply") {
      const box = $("#dReplyBox");
      if (box) {
        box.scrollIntoView({ behavior: "smooth", block: "center" });
        box.classList.add("drawer-highlight");
        setTimeout(() => box.classList.remove("drawer-highlight"), 1200);
      }
      setTimeout(() => $("#dReplyInput")?.focus(), 220);
    } else if (opts.focus === "resume") {
      const box = $("#dResumeSendBox");
      if (box) {
        box.scrollIntoView({ behavior: "smooth", block: "center" });
        box.classList.add("drawer-highlight");
        setTimeout(() => box.classList.remove("drawer-highlight"), 1200);
      }
    }
  });
}
function closeDrawer() {
  const backdrop = $("#drawerBackdrop");
  const drawer = $("#jobDrawer");
  backdrop.classList.remove("open");
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  setTimeout(() => { backdrop.hidden = true; }, 210);
  activeJobId = null;
}

async function saveDrawer() {
  if (!activeJobId) return;
  const payload = {
    stage: $("#dStage").value,
    readStatus: $("#dRead").value,
    notes: $("#dNotes").value,
    interview: {
      time: $("#dIvTime").value.trim(),
      location: $("#dIvLoc").value.trim(),
      salaryTalk: $("#dIvSalary").value.trim(),
      certSent: $("#dCertSent").checked,
      portfolioPending: $("#dPortfolio").checked
    }
  };
  const res = await fetch(`/api/jobs/${encodeURIComponent(activeJobId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!res.ok) return toast("保存失败");
  await fetchState();
  toast("已保存更新");
  closeDrawer();
}

/* ⌘K Command Palette (Zero animation) */
function openCmdK() {
  $("#cmdkBackdrop").hidden = false;
  const input = $("#cmdkInput");
  input.value = "";
  renderCmdK("");
  input.focus();
}
function closeCmdK() {
  $("#cmdkBackdrop").hidden = true;
}
function renderCmdK(query) {
  const q = query.trim().toLowerCase();
  const list = (state?.jobs || []).filter(j => {
    if (!q) return !j.isHistorical;
    const hay = [j.company, j.title, j.hrName, j.location, j.greeting, j.notes, j.passReason].join(" ").toLowerCase();
    return hay.includes(q);
  }).slice(0, 12);
  cmdkItems = list;
  cmdkIndex = 0;
  $("#cmdkList").innerHTML = list.length ? list.map((j, i) => `
    <div class="cmdk-item ${i === 0 ? "active" : ""}" data-cmdk-idx="${i}">
      <div>
        <div class="cell-company">${esc(j.company)} · ${esc(j.title)}</div>
        <div class="cell-meta">${PLATFORM_LABEL[j.platform] || j.platform} · ${STAGE_LABEL[j.stage] || j.stage} · ${esc(j.salary || "")}</div>
      </div>
      ${readBadge(j.readStatus)}
    </div>
  `).join("") : `<div class="action-empty" style="padding:16px;text-align:center">没有找到匹配岗位</div>`;
}

/* Events */
$("#mainTabs").addEventListener("click", e => {
  const btn = e.target.closest(".tab");
  if (!btn) return;
  currentView = btn.dataset.view;
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t === btn));
  renderWorkspace();
});

["fPlatform", "fDate", "fStage", "fRead", "fSearch"].forEach(id => {
  $("#" + id).addEventListener("input", renderWorkspace);
});

document.addEventListener("click", async e => {
  const followBtn = e.target.closest("[data-copy-followup]");
  if (followBtn) {
    e.stopPropagation();
    const text = "您好，前两天给您发过消息，不知道这个岗位目前还在看人吗？如果方便的话可以发份详细简历给您参考。";
    await navigator.clipboard.writeText(text).catch(() => {});
    return toast("已复制礼貌跟进短句");
  }

  const restoreBtn = e.target.closest("[data-restore-job]");
  if (restoreBtn) {
    e.stopPropagation();
    const id = restoreBtn.dataset.restoreJob;
    const res = await fetch(`/api/jobs/${encodeURIComponent(id)}/restore`, { method: "POST" });
    if (res.ok) {
      await fetchState();
      toast("已捞回至「待投」阶段");
    }
    return;
  }

  const openEl = e.target.closest("[data-open-job]");
  if (openEl) {
    openDrawer(openEl.dataset.openJob);
    return;
  }

  const cmdkEl = e.target.closest("[data-cmdk-idx]");
  if (cmdkEl) {
    const j = cmdkItems[Number(cmdkEl.dataset.cmdkIdx)];
    closeCmdK();
    if (j) openDrawer(j.id);
    return;
  }

  if (!e.target.closest(".export-wrap")) {
    $("#exportPopover").hidden = true;
  }
});

$("#btnCloseDrawer").addEventListener("click", closeDrawer);
$("#drawerBackdrop").addEventListener("click", closeDrawer);
$("#btnSaveDrawer").addEventListener("click", saveDrawer);

$("#btnMonitor").addEventListener("click", async () => {
  const btn = $("#btnMonitor");
  btn.disabled = true;
  btn.querySelector(".btn-label").textContent = "巡检中…";
  try {
    const res = await fetch("/api/monitor/run", { method: "POST" });
    const out = await res.json();
    if (res.status === 409) {
      toast("已有一轮巡检正在进行，稍等片刻");
      await fetchState();
    } else if (res.ok && out.state) {
      state = out.state;
      renderAll();
      const ch = out.summary?.changes || {};
      const msg = ch.newReplies?.length
        ? `巡检完成：发现 ${ch.newReplies.length} 条新回复！`
        : ch.newlyRead?.length
        ? `巡检完成：${ch.newlyRead.length} 家刚刚变已读`
        : "巡检完成：三平台状态已更新";
      toast(msg);
    } else {
      toast("巡检失败：" + (out.error || "未知错误"));
    }
  } finally {
    btn.disabled = false;
    btn.querySelector(".btn-label").textContent = "立即巡检";
  }
});

$("#btnQuickEmail").addEventListener("click", () => {
  currentView = "email";
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.dataset.view === "email"));
  renderWorkspace();
  $("#workspaceBody").scrollIntoView({ behavior: "smooth", block: "start" });
});

$("#btnExportMenu").addEventListener("click", e => {
  e.stopPropagation();
  const pop = $("#exportPopover");
  pop.hidden = !pop.hidden;
});

$("#btnTheme").addEventListener("click", () => {
  const html = document.documentElement;
  const next = html.dataset.theme === "dark" ? "light" : "dark";
  html.dataset.theme = next;
  localStorage.setItem("jobhub-theme", next);
});

const savedTheme = localStorage.getItem("jobhub-theme");
if (savedTheme) document.documentElement.dataset.theme = savedTheme;

$("#btnCmdK").addEventListener("click", openCmdK);
$("#cmdkBackdrop").addEventListener("click", e => {
  if (e.target === $("#cmdkBackdrop")) closeCmdK();
});
$("#cmdkInput").addEventListener("input", e => renderCmdK(e.target.value));

document.addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if ($("#cmdkBackdrop").hidden) openCmdK();
    else closeCmdK();
    return;
  }
  if (e.key === "Escape") {
    if (!$("#cmdkBackdrop").hidden) closeCmdK();
    else if (activeJobId) closeDrawer();
    return;
  }
  if (!$("#cmdkBackdrop").hidden && cmdkItems.length) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      cmdkIndex = (cmdkIndex + 1) % cmdkItems.length;
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      cmdkIndex = (cmdkIndex - 1 + cmdkItems.length) % cmdkItems.length;
    } else if (e.key === "Enter") {
      e.preventDefault();
      const j = cmdkItems[cmdkIndex];
      closeCmdK();
      if (j) openDrawer(j.id);
      return;
    }
    document.querySelectorAll(".cmdk-item").forEach((el, idx) => el.classList.toggle("active", idx === cmdkIndex));
  }
});


/* ===== 巡检实况胶囊：只显示后端真实记录，前端绝不自行判定“已巡检” ===== */
const TRIGGER_LABEL = { auto: "自动", manual: "手动", ai: "AI", ari: "AI" };
const STATUS_SHORT = { online: "在线", offline: "掉线", captcha: "验证码", unknown: "未检测" };
let clockOffsetMs = 0;
let waitingSinceRunId = null;
let waitingSinceMs = 0;
let lastPollAt = 0;

function serverNowMs() { return Date.now() + clockOffsetMs; }

function shFmt(ms, withSeconds) {
  const d = new Date(ms + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, "0");
  const base = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  return withSeconds ? `${base}:${p(d.getUTCSeconds())}` : base;
}
function shDateTime(iso, withSeconds = true) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t + 8 * 3600 * 1000);
  const today = new Date(serverNowMs() + 8 * 3600 * 1000);
  const sameDay = d.getUTCFullYear() === today.getUTCFullYear() && d.getUTCMonth() === today.getUTCMonth() && d.getUTCDate() === today.getUTCDate();
  const p = n => String(n).padStart(2, "0");
  return (sameDay ? "" : `${d.getUTCMonth() + 1}/${d.getUTCDate()} `) + shFmt(t, withSeconds);
}
function fmtCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = n => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}
function fmtDuration(ms) {
  if (!Number.isFinite(ms)) return "—";
  return (ms / 1000).toFixed(1) + "s";
}

function renderMonitorPill() {
  const meta = state?.monitorMeta;
  const lastEl = $("#monitorLast");
  const nextEl = $("#monitorNext");
  const dot = $("#monitorDot");
  if (!lastEl || !meta) return;
  if (meta.serverNow) clockOffsetMs = Date.parse(meta.serverNow) - Date.now();

  const last = meta.lastRun;
  const running = Boolean(meta.isRunning);
  if (running) {
    lastEl.textContent = "巡检中…";
  } else if (last) {
    lastEl.textContent = `上次 ${shDateTime(last.finishedAt)}（${TRIGGER_LABEL[last.trigger] || last.trigger} · ${fmtDuration(last.durationMs)}）`;
  } else {
    lastEl.textContent = "上次巡检 —（尚无真实巡检记录）";
  }

  const nextMs = Date.parse(meta.nextRunAt || "");
  const now = serverNowMs();
  dot.className = "monitor-dot";
  if (Number.isFinite(nextMs)) {
    const remain = nextMs - now;
    if (running) {
      nextEl.textContent = `下次 ${shFmt(nextMs, false)} · 正在刷新三平台`;
      dot.classList.add("running");
    } else if (remain > 0) {
      nextEl.textContent = `下次 ${shFmt(nextMs, false)}（${fmtCountdown(remain)} 后）`;
      if (waitingSinceRunId !== null && last && last.id !== waitingSinceRunId) waitingSinceRunId = null;
    } else {
      // Countdown reached zero: do NOT claim inspected; wait for backend runId to change.
      if (waitingSinceRunId === null) {
        waitingSinceRunId = last ? last.id : "";
        waitingSinceMs = now;
      }
      const waited = now - waitingSinceMs;
      nextEl.textContent = waited > 120000
        ? `计划 ${shFmt(nextMs, false)} 的自动巡检尚未写入记录，请点「立即巡检」或检查服务`
        : `到点 ${shFmt(nextMs, false)} · 等待后端巡检结果…`;
      dot.classList.add(waited > 120000 ? "stale" : "waiting");
    }
  } else {
    nextEl.textContent = "下次 —";
  }

  if (!$("#monitorPopover").hidden) renderMonitorRuns();
}

function platChip(key, label, p) {
  if (!p) return "";
  const st = STATUS_SHORT[p.status] || p.status;
  const cls = p.status === "online" ? "b-green" : p.status === "offline" || p.status === "captcha" ? "b-red" : "b-neutral";
  const reload = p.reloaded ? "已刷新" : "未刷新";
  return `<span class="badge ${cls}">${label} ${st} · 实扫 ${p.scanned ?? 0} 条 · 未读 ${p.unread ?? 0} · ${reload}</span>`;
}

function renderMonitorRuns() {
  const meta = state?.monitorMeta || {};
  const runs = (meta.recentRuns || []).slice(0, 10);
  $("#monitorPopSchedule").textContent = meta.schedule || "";
  $("#monitorRuns").innerHTML = runs.length ? runs.map(r => {
    const reloadProof = r.reloaded
      ? `已静默刷新标签页${r.frontBefore ? ` · 前台应用 ${esc(r.frontBefore)} → ${esc(r.frontAfter || "")}` : ""}`
      : `未刷新${r.reloadSkippedReason ? "（" + esc(r.reloadSkippedReason) + "）" : ""}`;
    return `
      <div class="monitor-run">
        <div class="monitor-run-seq">#${r.seq}</div>
        <div>
          <div class="monitor-run-top">
            <span class="monitor-run-time">${shDateTime(r.finishedAt)}</span>
            <span class="badge b-neutral">${TRIGGER_LABEL[r.trigger] || esc(r.trigger)}</span>
            <span class="muted-tag">耗时 ${fmtDuration(r.durationMs)}</span>
          </div>
          <div class="monitor-run-plats">
            ${platChip("boss", "BOSS", r.platforms?.boss)}
            ${platChip("liepin", "猎聘", r.platforms?.liepin)}
            ${platChip("zhilian", "智联", r.platforms?.zhilian)}
          </div>
          <div class="monitor-run-sum">${esc(r.summary || "")}</div>
          <div class="monitor-run-proof">${reloadProof}</div>
        </div>
      </div>`;
  }).join("") : `<div class="action-empty">还没有带验真信息的巡检记录，点「立即巡检」跑一次即可生成</div>`;
}

function toggleMonitorPopover(force) {
  const pop = $("#monitorPopover");
  const open = force !== undefined ? force : pop.hidden;
  pop.hidden = !open;
  $("#btnMonitorPill").setAttribute("aria-expanded", String(open));
  if (open) renderMonitorRuns();
}

$("#btnMonitorPill").addEventListener("click", e => {
  e.stopPropagation();
  toggleMonitorPopover();
});
document.addEventListener("click", e => {
  if (!e.target.closest("#monitorWrap")) toggleMonitorPopover(false);
});

// 1s tick: only updates the countdown text from backend nextRunAt.
setInterval(() => {
  if (!state?.monitorMeta) return;
  renderMonitorPill();
  const meta = state.monitorMeta;
  const nextMs = Date.parse(meta.nextRunAt || "");
  const lastId = meta.lastRun?.id || "";
  const due = Number.isFinite(nextMs) && serverNowMs() >= nextMs;
  const waitingForNewRun = waitingSinceRunId !== null && lastId === waitingSinceRunId;
  if ((due || waitingForNewRun || meta.isRunning) && Date.now() - lastPollAt > 2000) {
    lastPollAt = Date.now();
    fetchStateQuiet();
  }
}, 1000);

// 20s light poll: pick up background auto runs without manual refresh.
setInterval(() => { lastPollAt = Date.now(); fetchStateQuiet(); }, 20000);

async function fetchStateQuiet() {
  try {
    const revision = discoveryPreferenceRevision;
    const res = await fetch("/api/state", { cache: "no-store" });
    if (!res.ok) return;
    const next = await res.json();
    if (revision !== discoveryPreferenceRevision || discoverySaving) return;
    const prevId = state?.monitorMeta?.lastRun?.id;
    state = next;
    const newId = state?.monitorMeta?.lastRun?.id;
    if (waitingSinceRunId !== null && newId && newId !== waitingSinceRunId) waitingSinceRunId = null;
    // Avoid wiping an open detail drawer while the user is editing it.
    if (activeJobId && prevId === newId) {
      renderMonitorPill();
      renderHealth();
      return;
    }
    renderAll();
  } catch {}
}

function positionSettingsPopover() {
  const pop = $("#settingsPopover");
  const btn = $("#btnSettings");
  pop.style.marginLeft = "";
  pop.style.top = "";
  if (window.innerWidth <= 480) {
    pop.style.top = (btn.getBoundingClientRect().bottom + 8) + "px";
  } else {
    const rect = pop.getBoundingClientRect();
    if (rect.left < 12) pop.style.marginLeft = (12 - rect.left) + "px";
  }
}

function setSettingsOpen(open, keyboard = false) {
  const pop = $("#settingsPopover");
  const btn = $("#btnSettings");
  if (open) {
    $("#exportPopover").hidden = true;
    toggleMonitorPopover(false);
    renderDiscoverySettings();
  }
  pop.classList.toggle("instant", keyboard);
  pop.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  if (open) positionSettingsPopover();
  else if (keyboard) btn.focus();
}

$("#btnSettings").addEventListener("click", e => {
  e.stopPropagation();
  setSettingsOpen($("#settingsPopover").hidden, e.detail === 0);
});

document.addEventListener("click", e => {
  if (!$("#settingsPopover").hidden && !e.target.closest("#settingsWrap")) setSettingsOpen(false);
}, true);

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !$("#settingsPopover").hidden) {
    e.preventDefault();
    e.stopImmediatePropagation();
    setSettingsOpen(false, true);
  }
}, true);

window.addEventListener("resize", () => {
  if (!$("#settingsPopover").hidden) positionSettingsPopover();
});
window.addEventListener("scroll", () => {
  if (!$("#settingsPopover").hidden) positionSettingsPopover();
}, { passive: true });


/* ===== 定时广撒网设置 ===== */
const DISCOVERY_DEFAULTS = {
  discoveryEnabled: true,
  discoveryFrequency: "twice_daily",
  discoveryMorningTime: "10:00",
  discoveryAfternoonTime: "15:00",
  discoveryTimezone: "Asia/Shanghai"
};
let discoverySaving = false;
let discoveryEditing = false;
let discoveryPreferenceRevision = 0;

function discoveryValues() {
  return { ...DISCOVERY_DEFAULTS, ...(state?.settings || {}) };
}

function renderDiscoverySettings() {
  const v = discoveryValues();
  const active = v.discoveryEnabled && v.discoveryFrequency !== "manual";
  document.querySelectorAll("[data-discovery-setting]").forEach(input => {
    const key = input.dataset.discoverySetting;
    if (input.type === "checkbox") input.checked = Boolean(active);
    else if (document.activeElement !== input || !discoveryEditing) input.value = v[key];
    const unusedTime =
      (key === "discoveryMorningTime" && !active) ||
      (key === "discoveryAfternoonTime" && (!active || v.discoveryFrequency !== "twice_daily"));
    input.disabled = discoverySaving || unusedTime;
  });
  $("#discoveryMorningLabel").textContent = v.discoveryFrequency === "twice_daily" ? "上午收集时间" : "收集时间";
  $("#discoveryAfternoonRow").hidden = v.discoveryFrequency !== "twice_daily";
  let summary;
  if (!active) {
    summary = v.discoveryFrequency === "manual"
      ? "当前仅手动收集。也可随时让 AI 助手手动收集新岗位。"
      : "定时广撒网已关闭，仍可让 AI 助手随时手动收集。";
  } else if (v.discoveryFrequency === "twice_daily") {
    summary = "每天 " + v.discoveryMorningTime + " 和 " + v.discoveryAfternoonTime + " 各收集一次（北京时间）。";
  } else if (v.discoveryFrequency === "daily") {
    summary = "每天 " + v.discoveryMorningTime + " 收集一次（北京时间）。";
  } else {
    summary = "每两天在 " + v.discoveryMorningTime + " 收集一次（北京时间，以 2026-12-30 为起始日）。";
  }
  $("#discoverySummary").textContent = summary + " 由配置好定时任务的 AI 助手执行。";
}

async function saveDiscoverySettings(patch) {
  discoverySaving = true;
  discoveryEditing = false;
  discoveryPreferenceRevision++;
  if (typeof preferenceRevision !== "undefined") preferenceRevision++;
  renderDiscoverySettings();
  const save = async () => {
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch)
      });
      const out = await res.json();
      if (!res.ok || !out.settings) throw new Error(out.error || "保存失败");
      discoveryPreferenceRevision++;
      if (typeof preferenceRevision !== "undefined") preferenceRevision++;
      state = { ...(state || {}), settings: out.settings, derived: out.derived };
      toast("广撒网设置已保存");
    } catch (err) {
      discoveryPreferenceRevision++;
      if (typeof preferenceRevision !== "undefined") preferenceRevision++;
      toast("设置未保存：" + (err.message || "请重试"));
    } finally {
      discoverySaving = false;
      discoveryEditing = false;
      // Restore the saved values even if the edited field still has focus.
      document.querySelectorAll("[data-discovery-setting]").forEach(input => {
        const value = discoveryValues()[input.dataset.discoverySetting];
        if (input.type === "checkbox") input.checked = Boolean(value);
        else input.value = value;
      });
      renderDiscoverySettings();
    }
  };
  if (typeof settingsQueue !== "undefined") {
    settingsQueue = settingsQueue.then(save);
    await settingsQueue;
  } else {
    await save();
  }
}

document.querySelectorAll("[data-discovery-setting]").forEach(input => {
  input.addEventListener("input", () => { discoveryEditing = true; });
  input.addEventListener("blur", () => {
    discoveryEditing = false;
    if (!discoverySaving) renderDiscoverySettings();
  });
  input.addEventListener("change", () => {
    const key = input.dataset.discoverySetting;
    const v = discoveryValues();
    const value = input.type === "checkbox" ? input.checked : input.value;
    let patch = { [key]: value };
    if (input.type === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
      discoveryEditing = false;
      input.value = v[key];
      renderDiscoverySettings();
      toast("请选择有效的时间");
      return;
    }
    if (key === "discoveryFrequency") {
      patch.discoveryEnabled = value !== "manual";
    } else if (key === "discoveryEnabled" && value && v.discoveryFrequency === "manual") {
      patch.discoveryFrequency = "twice_daily";
    }
    saveDiscoverySettings(patch);
  });
});



fetchState();
