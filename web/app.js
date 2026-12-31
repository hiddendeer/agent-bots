// 4 列宽敞看板：待处理 / 进行中 / 待我确认（含异常与能力缺口）/ 已完成
const COLUMNS = [
  { key: "QUEUED", label: "待处理", color: "#64748b", statuses: ["QUEUED", "PAUSED_INFRA"] },
  { key: "RUNNING", label: "进行中", color: "#2563eb", statuses: ["RUNNING"] },
  { key: "ATTENTION", label: "待我确认", color: "#d97706", statuses: ["IN_REVIEW", "FAILED", "ABORTED"] },
  { key: "DONE", label: "已完成", color: "#059669", statuses: ["DONE"] },
];

const STATUS_LABEL = {
  QUEUED: "待处理",
  PAUSED_INFRA: "等待恢复",
  RUNNING: "执行中",
  IN_REVIEW: "待验收",
  DONE: "已完成",
  FAILED: "失败",
  ABORTED: "已中止",
};

const MODE_LABEL = {
  "team-collab": "智能组队",
  "rd-pipeline": "研发接力",
  "prd-review": "PRD 评审",
  review: "代码审查",
  "code-and-verify": "编码验收",
};

const ROLE_LABEL = {
  specialist: "专长协作",
  "prd-reviewer": "PRD 评审",
  "rd-planner": "研发拆解",
  "qa-designer": "QA 测试",
  reviewer: "代码审查",
  coder: "代码实现",
  verifier: "独立验收",
};

const STREAM_KIND_LABEL = {
  match: "派单",
  handoff: "协作",
  worker_start: "启停",
  tool: "工具",
  stage: "阶段",
  review: "验收",
  error: "异常",
};

const PIPELINE_STEPS = {
  "team-collab": [
    { key: "router", label: "派单组队" },
    { key: "teamCollab", label: "领队协作" },
    { key: "done", label: "确认交付" },
  ],
  "rd-pipeline": [
    { key: "router", label: "派单" },
    { key: "prdReviewer", label: "PRD 评审" },
    { key: "rdPlanner", label: "研发拆解" },
    { key: "qaDesigner", label: "QA 用例" },
    { key: "done", label: "交付" },
  ],
  "prd-review": [
    { key: "router", label: "派单" },
    { key: "prdReviewer", label: "PRD 评审" },
    { key: "done", label: "交付" },
  ],
  review: [
    { key: "router", label: "派单" },
    { key: "reviewer", label: "代码审查" },
    { key: "done", label: "交付" },
  ],
  "code-and-verify": [
    { key: "router", label: "派单" },
    { key: "coder", label: "编码" },
    { key: "verifier", label: "验收" },
    { key: "done", label: "交付" },
  ],
};

const BOT_ICON_TONES = ["tone-emerald", "tone-blue", "tone-violet", "tone-amber", "tone-rose", "tone-cyan"];

const SAMPLE_TEAM_TASK = `# 储能电站远程固件升级（OTA）方案协同评审

## 背景
希望支持平台批量下发储能柜固件升级包，并跟踪升级进度与异常告警。

## 初步需求
1. 支持按项目创建 OTA 升级任务（选择目标版本、设备清单、计划时间），并允许暂停未开始任务。
2. 失败重试与回滚策略暂未定稿（需产品先评出核心风险）。
3. 随后请结合评审结论补充极简的研发任务粗估与 QA 核心冒烟验证点（全部输出保持精炼）。`;

const SAMPLE_VIDEO_TASK = `# 产品发布宣传视频剪辑制作

请帮我策划并剪辑一条 90 秒的「移动储能站」产品宣传片：
1. 由导演完成分镜脚本、节奏设计与口播文案；
2. 由剪辑合成完成素材剪辑、配音卡点、字幕包装与 4K 成片导出。`;

const state = {
  view: "board",
  boardLayout: localStorage.getItem("pi-workbench-layout") === "list" ? "list" : "kanban",
  overview: null,
  systemHealth: null,
  bots: [],
  tasks: [],
  acpPresets: [],
  lobbyTopics: [],
  activeTopicId: null,
  lobbyTyping: null,
  lobbyMentions: [],
  lobbyQuote: null,
  agUiStream: null,
  agUiAbort: null,
  pendingLobbyLink: null,
  search: "",
  streamFilter: "all",
  selectedTaskId: null,
  selectedEmployeeId: null,
  fleetFilter: "all",
  memoriesSnapshot: null,
  memoryScope: "all",
  memoryKind: "all",
  memoryProjectNs: "",
  marketplace: null,
  telemetry: null,
  marketTab: "catalog",
  marketDept: "all",
  marketSort: "composite",
  activePkgDetailId: null,
  pkgDossierTab: "overview",
  drawerTab: "overview",
  artifactSubTab: "workSummary",
  rejectingTaskId: null,
  editingBotId: null,
};

// Mira 风格数字员工拟人画像映射（仅前端展示层，不修改后端 Bot ID 与配置）
const EMPLOYEE_PERSONAS = {
  "bot-prd-reviewer": { name: "林溪", title: "产品评审专家", bg: ["#d1fae5", "#ecfdf5"], hair: "#5c4033", skin: "#fde2cc", shirt: "#0f766e", accent: "#a7f3d0", style: "bob", accessory: "glasses", mouth: "smile" },
  "bot-rd-planner": { name: "陈远", title: "研发规划师", bg: ["#dbeafe", "#eff6ff"], hair: "#1e293b", skin: "#fcdcc2", shirt: "#2563eb", accent: "#bfdbfe", style: "short", accessory: "collar", mouth: "calm" },
  "bot-qa-designer": { name: "苏禾", title: "QA 测试专家", bg: ["#ede9fe", "#f5f3ff"], hair: "#3b2f4a", skin: "#fde6d4", shirt: "#7c3aed", accent: "#ddd6fe", style: "ponytail", accessory: "headset", mouth: "smile" },
  "bot-reviewer": { name: "周明", title: "代码审查官", bg: ["#fef3c7", "#fffbeb"], hair: "#2c2a29", skin: "#f7d5b8", shirt: "#334155", accent: "#fde68a", style: "wavy", accessory: "sqglasses", mouth: "calm" },
  "bot-coder": { name: "陆川", title: "全栈工程师", bg: ["#cffafe", "#ecfeff"], hair: "#1e3a5f", skin: "#fbd9bd", shirt: "#0f172a", accent: "#10b981", style: "cap", accessory: "hoodie", mouth: "grin" },
  "bot-verifier": { name: "沈宁", title: "独立验收官", bg: ["#ffe4e6", "#fff1f2"], hair: "#4a2c2a", skin: "#fde2cc", shirt: "#e11d48", accent: "#fecdd3", style: "sidepart", accessory: "clip", mouth: "smile" },
};

const FALLBACK_BG = [["#d1fae5", "#ecfdf5"], ["#dbeafe", "#eff6ff"], ["#ede9fe", "#f5f3ff"], ["#fef3c7", "#fffbeb"], ["#cffafe", "#ecfeff"], ["#ffe4e6", "#fff1f2"]];
const FALLBACK_HAIR = ["#27272a", "#451a03", "#1e3a5f", "#3b2f4a", "#5c4033"];
const FALLBACK_SHIRT = ["#0f766e", "#2563eb", "#7c3aed", "#d97706", "#0891b2", "#e11d48"];
const FALLBACK_STYLE = ["bob", "short", "ponytail", "wavy", "sidepart", "cap"];
const FALLBACK_ACC = ["glasses", "headset", "collar", "clip", "hoodie", "sqglasses"];

function hashStr(str) {
  let h = 0;
  const s = String(str || "bot");
  for (let i = 0; i < s.length; i += 1) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function getEmployeePersona(botOrId) {
  const id = typeof botOrId === "string" ? botOrId : botOrId?.id || "bot";
  const botObj = typeof botOrId === "object" && botOrId ? botOrId : state.bots.find((b) => b.id === id);
  const preset = EMPLOYEE_PERSONAS[id];
  if (preset) {
    return { ...preset, displayName: preset.name, jobTitle: preset.title, officialName: botObj?.name || preset.title };
  }
  const h = hashStr(id);
  const displayName = botObj?.name ? botObj.name.replace(/\s*Bot$/i, "") : shortBotName(id);
  return {
    displayName,
    jobTitle: ROLE_LABEL[botObj?.role] || "协作专员",
    officialName: botObj?.name || displayName,
    bg: FALLBACK_BG[h % FALLBACK_BG.length],
    hair: FALLBACK_HAIR[(h >> 2) % FALLBACK_HAIR.length],
    skin: "#fde2cc",
    shirt: FALLBACK_SHIRT[(h >> 3) % FALLBACK_SHIRT.length],
    accent: "#a7f3d0",
    style: FALLBACK_STYLE[(h >> 4) % FALLBACK_STYLE.length],
    accessory: FALLBACK_ACC[(h >> 5) % FALLBACK_ACC.length],
    mouth: h % 2 === 0 ? "smile" : "calm",
  };
}

function buildPersonaSvg(p, uid) {
  const hairBack =
    p.style === "bob" || p.style === "sidepart"
      ? `<path d="M16 33c0-11 7-19 16-19s16 8 16 19v13c0 2-1.5 3-3 3H19c-1.5 0-3-1-3-3V33z" fill="${p.hair}"/>`
      : p.style === "ponytail"
        ? `<circle cx="48" cy="24" r="7.5" fill="${p.hair}"/><path d="M17 31c0-10 6.5-17 15-17s15 7 15 17v6H17v-6z" fill="${p.hair}"/>`
        : p.style === "wavy"
          ? `<path d="M15 32c0-11 7-19 17-19s17 8 17 19c0 3-2 7-4 9H19c-2-2-4-6-4-9z" fill="${p.hair}"/>`
          : `<path d="M17 30c0-9.5 6.5-16.5 15-16.5S47 20.5 47 30v4H17v-4z" fill="${p.hair}"/>`;

  const hairFront =
    p.style === "cap"
      ? `<path d="M16 25c1-8 7.5-13 16-13s15 5 16 13H16z" fill="${p.shirt}"/><path d="M14 24h36c1 0 2 1 2 2s-1 2-2 2H14c-1 0-2-1-2-2s1-2 2-2z" fill="${p.accent}"/>`
      : p.style === "sidepart"
        ? `<path d="M17 28c1-9 7-14 15-14 8.5 0 14 5 15 14-5-6-11-8-18-8-4.5 0-8.5 2-12 8z" fill="${p.hair}"/>`
        : `<path d="M17 27c1-8.5 7-13.5 15-13.5s14 5 15 13.5c-4-4-9-6-15-6s-11 2-15 6z" fill="${p.hair}"/>`;

  const accessory =
    p.accessory === "glasses"
      ? `<g fill="none" stroke="#334155" stroke-width="1.5"><circle cx="26" cy="31" r="4.8"/><circle cx="38" cy="31" r="4.8"/><path d="M30.8 31h2.4"/></g>`
      : p.accessory === "sqglasses"
        ? `<g fill="none" stroke="#1e293b" stroke-width="1.5"><rect x="21" y="27" width="9.5" height="7" rx="2"/><rect x="33.5" y="27" width="9.5" height="7" rx="2"/><path d="M30.5 30.5h3"/></g>`
        : p.accessory === "headset"
          ? `<path d="M15 31c0-9.5 7.5-17 17-17s17 7.5 17 17" fill="none" stroke="#334155" stroke-width="2.2"/><rect x="13" y="28" width="4.5" height="9" rx="2.2" fill="#f43f5e"/><rect x="46.5" y="28" width="4.5" height="9" rx="2.2" fill="#f43f5e"/><path d="M48 36c0 4-3.5 6.5-10 6.5" fill="none" stroke="#334155" stroke-width="1.6" stroke-linecap="round"/>`
          : p.accessory === "clip"
            ? `<rect x="39" y="20" width="6" height="2.6" rx="1.3" transform="rotate(20 42 21)" fill="#fbbf24"/>`
            : "";

  const collar =
    p.accessory === "collar"
      ? `<path d="M25 46l7 7 7-7" fill="#ffffff" stroke="${p.accent}" stroke-width="1"/>`
      : p.accessory === "hoodie"
        ? `<path d="M27 47v7M37 47v7" stroke="${p.accent}" stroke-width="1.8" stroke-linecap="round"/>`
        : `<path d="M25 47c2.5 3.2 11.5 3.2 14 0" fill="none" stroke="rgba(255,255,255,0.6)" stroke-width="1.8" stroke-linecap="round"/>`;

  const mouth =
    p.mouth === "grin"
      ? `<path d="M27.5 37.5c2 3.2 7 3.2 9 0" fill="none" stroke="#9a5b44" stroke-width="1.7" stroke-linecap="round"/>`
      : p.mouth === "calm"
        ? `<path d="M28.5 38.2c2 1.5 5 1.5 7 0" fill="none" stroke="#9a5b44" stroke-width="1.6" stroke-linecap="round"/>`
        : `<path d="M28 37.5c2 2.4 6 2.4 8 0" fill="none" stroke="#9a5b44" stroke-width="1.6" stroke-linecap="round"/>`;

  return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <defs><linearGradient id="bg-${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${p.bg[0]}"/><stop offset="100%" stop-color="${p.bg[1]}"/></linearGradient></defs>
    <rect width="64" height="64" fill="url(#bg-${uid})"/>
    ${hairBack}
    <path d="M12 64c1.5-11 9.5-17.5 20-17.5S50.5 53 52 64H12z" fill="${p.shirt}"/>
    <rect x="27" y="40" width="10" height="9" rx="4" fill="${p.skin}"/>
    ${collar}
    <ellipse cx="32" cy="31" rx="13.5" ry="14" fill="${p.skin}"/>
    <circle cx="18.2" cy="32" r="2.6" fill="${p.skin}"/>
    <circle cx="45.8" cy="32" r="2.6" fill="${p.skin}"/>
    ${hairFront}
    <circle cx="26.2" cy="31.2" r="1.8" fill="#1e293b"/>
    <circle cx="37.8" cy="31.2" r="1.8" fill="#1e293b"/>
    <circle cx="26.8" cy="30.6" r="0.6" fill="#ffffff"/>
    <circle cx="38.4" cy="30.6" r="0.6" fill="#ffffff"/>
    <circle cx="22.8" cy="35.2" r="2.3" fill="#fda4af" opacity="0.45"/>
    <circle cx="41.2" cy="35.2" r="2.3" fill="#fda4af" opacity="0.45"/>
    ${mouth}
    ${accessory}
  </svg>`;
}

let avatarSeq = 0;
function renderAvatar(botOrId, sizeClass = "emp-portrait-sm") {
  const p = getEmployeePersona(botOrId);
  avatarSeq += 1;
  return `<span class="${sizeClass}">${buildPersonaSvg(p, `${avatarSeq}`)}</span>`;
}

const CONTRACT_STATUS_LABEL = {
  SIGNED: "已签约",
  ACTIVE: "履约中",
  PAUSED: "系统暂停（免扣分）",
  SUBMITTED: "待验收",
  FULFILLED: "已履约",
  DISPUTED: "打回重签",
  BREACHED: "违约",
  VOIDED: "已终止",
};

function creditTierInfo(score) {
  const s = typeof score === "number" ? score : 100;
  if (s >= 110) return { tier: "gold", label: `金牌 ${s}`, cls: "tier-gold", hint: "优先派单与任领队" };
  if (s >= 90) return { tier: "normal", label: `◎ ${s}`, cls: "is-credit", hint: "正常接单与任领队" };
  if (s >= 70) return { tier: "probation", label: `观察 ${s}`, cls: "tier-probation", hint: "降权且不可担任领队" };
  return { tier: "restricted", label: `限单 ${s}`, cls: "tier-restricted", hint: "已暂停主动派单，需人工恢复" };
}

function renderContractCard(contract) {
  if (!contract) return "";
  const statusLabel = CONTRACT_STATUS_LABEL[contract.status] || contract.status;
  const badgeCls =
    contract.status === "FULFILLED"
      ? "DONE"
      : contract.status === "BREACHED" || contract.status === "DISPUTED"
        ? "FAILED"
        : contract.status === "SUBMITTED"
          ? "IN_REVIEW"
          : contract.status === "ACTIVE" || contract.status === "SIGNED"
            ? "RUNNING"
            : "QUEUED";

  const partiesHtml = (contract.parties || [])
    .map((p) => {
      const emp = getEmployeePersona(p.botId);
      const roleTag =
        p.role === "lead"
          ? '<span class="lead-badge">👑 领队</span>'
          : p.role === "solo"
            ? '<span class="mode-tag">独立负责</span>'
            : '<span class="mono-id">队员</span>';
      return `<div class="party-item${p.role === "lead" ? " is-lead" : ""}">
        ${renderAvatar(p.botId, "emp-portrait-sm")}
        <div class="party-meta">
          <div class="party-name"><span>${esc(emp.displayName)}</span>${roleTag}</div>
          <div class="party-duty" title="${esc(p.duty)}">${esc(p.duty || emp.jobTitle)}</div>
        </div>
      </div>`;
    })
    .join("");

  const receiptsHtml =
    contract.settlements && contract.settlements.length > 0
      ? `<div class="contract-receipts">
          ${contract.settlements
            .map((r) => {
              const emp = getEmployeePersona(r.botId);
              const plus = r.delta >= 0;
              return `<span class="receipt-pill ${plus ? "plus" : "minus"}">${esc(emp.displayName)} ${plus ? "+" : ""}${r.delta} → ${r.balanceAfter}</span>`;
            })
            .join("")}
        </div>`
      : "";

  return `<div class="contract-card status-${esc(contract.status)}">
    <div class="contract-head">
      <div class="contract-title-wrap">
        <span>任务合同契约</span>
        <span class="contract-id">${esc(contract.contractId)} · v${contract.revision || 1}</span>
      </div>
      <span class="badge ${badgeCls}">${esc(statusLabel)}</span>
    </div>
    <div style="font-size:12px;color:var(--muted-foreground);">
      甲方：${esc(contract.issuer || "发起人 / 黑板")} · 通信上限：最多 ${contract.budget?.maxRounds ?? "-"} 轮 / ${contract.budget?.maxMembers ?? "-"} 人
    </div>
    <div class="contract-parties">${partiesHtml}</div>
    ${receiptsHtml}
    ${
      contract.terms?.length
        ? `<details class="contract-terms">
            <summary>查看契约条款（${contract.terms.length} 条）</summary>
            <ul>${contract.terms.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
          </details>`
        : ""
    }
  </div>`;
}

function getPartnerIds(botId) {
  const counts = new Map();
  for (const t of state.tasks) {
    const members = t.teamMembers || [];
    if (members.length > 1 && members.includes(botId)) {
      for (const m of members) {
        if (m !== botId) counts.set(m, (counts.get(m) || 0) + 1);
      }
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([id]) => id);
}

function backendLabel(backend) {
  const type = backend?.type || "pi-sdk";
  if (type === "acp-stdio") return `ACP · ${backend.preset && backend.preset !== "custom" ? backend.preset : "本地"}`;
  if (type === "pi-remote") return "远程 Pi";
  return "Pi SDK";
}

function backendShortBadge(backend) {
  const type = backend?.type || "pi-sdk";
  if (type === "acp-stdio") return `<span class="engine-badge acp-stdio">ACP</span>`;
  if (type === "pi-remote") return `<span class="engine-badge pi-remote">远程</span>`;
  return `<span class="engine-badge">Pi</span>`;
}

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function shortId(id) {
  if (!id) return "-";
  const cleaned = String(id).replace(/^(mcp|task)-/, "");
  return `#${cleaned.slice(0, 6)}`;
}

function shortBotName(botId) {
  if (!botId) return "待分配";
  const p = getEmployeePersona(botId);
  return p.displayName || botId.replace(/^bot-/, "");
}

function isCapabilityGap(task) {
  return task.adminDispatch?.status === "insufficient" || (task.breakerReason || "").includes("能力缺口");
}

function taskStatusMeta(task) {
  if (isCapabilityGap(task) && task.status === "IN_REVIEW") {
    return { label: "能力缺口", flag: "gap", badge: "FAILED" };
  }
  if (task.breakerReason && task.status === "IN_REVIEW") {
    return { label: "待仲裁", flag: "gap", badge: "FAILED" };
  }
  if (task.status === "PAUSED_INFRA") return { label: "等待恢复", flag: "review", badge: "IN_REVIEW" };
  if (task.status === "IN_REVIEW") return { label: "待验收", flag: "review", badge: "IN_REVIEW" };
  if (task.status === "RUNNING") return { label: "运行中", flag: "running", badge: "RUNNING" };
  if (task.status === "FAILED") return { label: "失败", flag: "failed", badge: "FAILED" };
  if (task.status === "ABORTED") return { label: "已中止", flag: "failed", badge: "ABORTED" };
  if (task.status === "DONE") return { label: "已完成", flag: "", badge: "DONE" };
  return { label: "待处理", flag: "", badge: "QUEUED" };
}

function isReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function openModal(el) {
  if (!el) return;
  el.classList.add("open");
  el.setAttribute("aria-hidden", "false");
}

function closeModal(el) {
  if (!el) return;
  el.classList.remove("open");
  el.setAttribute("aria-hidden", "true");
}

function syncDrawerBackdrop() {
  const backdrop = document.getElementById("drawer-backdrop");
  if (!backdrop) return;
  backdrop.classList.toggle(
    "open",
    Boolean(state.selectedTaskId || state.selectedEmployeeId || state.activePkgDetailId),
  );
}

function updatePkgTabIndicator() {
  const tabsWrap = document.getElementById("pkg-dossier-tabs");
  const indicator = document.getElementById("pkg-tab-indicator");
  if (!tabsWrap || !indicator) return;
  const activeBtn = tabsWrap.querySelector(".tab-btn.active");
  if (!activeBtn) {
    indicator.style.opacity = "0";
    return;
  }
  indicator.style.opacity = "1";
  indicator.style.width = `${activeBtn.offsetWidth}px`;
  indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
}

function updateDrawerTabIndicator() {
  const tabsWrap = document.getElementById("drawer-tabs");
  const indicator = document.getElementById("drawer-tab-indicator");
  if (!tabsWrap || !indicator) return;
  const activeBtn = tabsWrap.querySelector(".tab-btn.active");
  if (!activeBtn) {
    indicator.style.opacity = "0";
    return;
  }
  indicator.style.opacity = "1";
  indicator.style.width = `${activeBtn.offsetWidth}px`;
  indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
}

function spawnM3Ripple(el, event) {
  if (!el || el.disabled || isReducedMotion()) return;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const size = Math.max(rect.width, rect.height) * 2.1;
  const x = (event.clientX ? event.clientX - rect.left : rect.width / 2) - size / 2;
  const y = (event.clientY ? event.clientY - rect.top : rect.height / 2) - size / 2;
  const ripple = document.createElement("span");
  ripple.className = "m3-ripple";
  ripple.style.width = `${size}px`;
  ripple.style.height = `${size}px`;
  ripple.style.left = `${x}px`;
  ripple.style.top = `${y}px`;
  el.appendChild(ripple);
  setTimeout(() => ripple.remove(), 460);
}

function toast(message, isError = false) {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast${isError ? " error" : ""}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.classList.add("is-leaving");
    setTimeout(() => el.remove(), 200);
  }, 3000);
}

function formatTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("zh-CN", { hour12: false });
}

function formatDuration(startIso, endIso) {
  if (!startIso) return "-";
  const start = Date.parse(startIso);
  const end = endIso ? Date.parse(endIso) : Date.now();
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  return `${Math.floor(sec / 3600)}h`;
}

function pickBotTone(id = "default") {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return BOT_ICON_TONES[Math.abs(hash) % BOT_ICON_TONES.length];
}

function pickBotGlyph(role) {
  switch (role) {
    case "prd-reviewer": return "评";
    case "rd-planner": return "排";
    case "qa-designer": return "测";
    case "reviewer": return "审";
    case "coder": return "码";
    case "verifier": return "验";
    default: return "专";
  }
}

function renderInlineMarkdown(text) {
  let out = esc(text);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  out = out.replace(
    /(^|[\s(>：:，,（])@([^\s@,，。！？!?:：；;）)<]+)/g,
    '$1<span class="at-tag">@$2</span>',
  );
  return out;
}

function formatReplyElapsed(durationMs) {
  if (!durationMs || durationMs < 1000) return "";
  const sec = Math.round(durationMs / 1000);
  if (sec < 60) return `已思考 ${sec} 秒`;
  return `已思考 ${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
}

function renderMarkdown(md) {
  if (!md || !md.trim()) return '<p style="color:var(--placeholder);">暂无产物内容。</p>';
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const html = [];
  let inCode = false;
  let codeLines = [];
  let listType = null;

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      closeList();
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        html.push(`<pre><code>${esc(codeLines.join("\n"))}</code></pre>`);
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) { closeList(); continue; }

    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      closeList();
      const splitRow = (row) =>
        row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
      const headers = splitRow(line);
      i += 1;
      const rows = [];
      while (i + 1 < lines.length && lines[i + 1].trim().includes("|") && lines[i + 1].trim() !== "") {
        i += 1;
        rows.push(splitRow(lines[i]));
      }
      html.push('<div class="md-table-wrap"><table><thead><tr>');
      for (const h of headers) html.push(`<th>${renderInlineMarkdown(h)}</th>`);
      html.push("</tr></thead><tbody>");
      for (const row of rows) {
        html.push("<tr>");
        for (let c = 0; c < headers.length; c += 1) {
          html.push(`<td>${renderInlineMarkdown(row[c] ?? "")}</td>`);
        }
        html.push("</tr>");
      }
      html.push("</tbody></table></div>");
      continue;
    }

    if (/^---+$/.test(trimmed)) { closeList(); html.push("<hr />"); continue; }
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      closeList();
      const lvl = headingMatch[1].length;
      html.push(`<h${lvl}>${renderInlineMarkdown(headingMatch[2])}</h${lvl}>`);
      continue;
    }
    const ulMatch = trimmed.match(/^[-*]\s+(.*)$/);
    if (ulMatch) {
      if (listType !== "ul") { closeList(); listType = "ul"; html.push("<ul>"); }
      html.push(`<li>${renderInlineMarkdown(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (olMatch) {
      if (listType !== "ol") { closeList(); listType = "ol"; html.push("<ol>"); }
      html.push(`<li>${renderInlineMarkdown(olMatch[1])}</li>`);
      continue;
    }
    closeList();
    html.push(`<p>${renderInlineMarkdown(trimmed)}</p>`);
  }

  closeList();
  if (inCode) html.push(`<pre><code>${esc(codeLines.join("\n"))}</code></pre>`);
  return `<div class="md-body">${html.join("")}</div>`;
}

function getFilteredTasks() {
  const q = state.search.trim().toLowerCase();
  if (!q) return state.tasks;
  return state.tasks.filter((t) =>
    [t.title, t.taskId, MODE_LABEL[t.mode], t.mode, t.assignedBotId, shortBotName(t.assignedBotId), ...(t.requiredTags || [])]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q)),
  );
}

function renderSidebarAndHeader() {
  const tasks = state.tasks;
  const running = tasks.filter((t) => t.status === "RUNNING" || t.status === "QUEUED").length;
  const enabledBots = state.bots.filter((b) => b.enabled).length;

  document.getElementById("nav-board-badge").textContent = String(tasks.length);
  document.getElementById("nav-fleet-badge").textContent = String(state.bots.length);
  const memBadge = document.getElementById("nav-memory-badge");
  if (memBadge) memBadge.textContent = String(state.memoriesSnapshot?.totalActive ?? 0);
  const marketBadge = document.getElementById("nav-market-badge");
  if (marketBadge) {
    const mp = state.marketplace;
    const alertCount = (mp?.pendingPrCount ?? 0) + (mp?.updatableCount ?? 0);
    marketBadge.textContent = String(alertCount > 0 ? alertCount : (mp?.totalPackages ?? 0));
    marketBadge.classList.toggle("live-badge", alertCount > 0);
  }
  const idleCount = state.bots.filter((b) => b.enabled && b.status !== "BUSY").length;
  const lobbyBadge = document.getElementById("nav-lobby-badge");
  if (lobbyBadge) lobbyBadge.textContent = String(idleCount);

  const runningBadge = document.getElementById("nav-running-badge");
  runningBadge.hidden = running === 0;
  runningBadge.textContent = String(running);

  const sub = document.getElementById("page-subtitle");
  if (state.view === "board") {
    sub.textContent = running > 0 ? `${tasks.length} 个任务 · ${running} 进行中` : `${tasks.length} 个任务`;
  } else if (state.view === "lobby") {
    sub.textContent = `${idleCount} 位 AI同事空闲可聊`;
  } else if (state.view === "fleet") {
    sub.textContent = `${state.bots.length} 位 AI同事 · ${enabledBots} 在岗`;
  } else if (state.view === "memory") {
    const ms = state.memoriesSnapshot;
    sub.textContent = ms
      ? `共 ${ms.totalActive} 条活跃记忆（共识 ${ms.byScope.team} · 项目 ${ms.byScope.project} · 同事 ${ms.byScope.bot}）`
      : "团队共享记忆与个人教训";
  } else if (state.view === "marketplace") {
    const mp = state.marketplace;
    sub.textContent = mp
      ? `${mp.totalPackages} 位上架 AI同事 · 本机已装 ${mp.installedCount}${mp.updatableCount ? ` · ${mp.updatableCount} 可升级` : ""}${mp.pendingPrCount ? ` · ${mp.pendingPrCount} 条待审经验` : ""}`
      : "公司级 AI同事资产包与成长遥测";
  } else {
    sub.textContent = "";
  }

  document.getElementById("board-view-toggle").hidden = state.view !== "board";

  document.querySelectorAll("#board-view-toggle .view-toggle-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.layout === state.boardLayout);
  });

  if (state.overview) {
    document.getElementById("meta-model").textContent = state.overview.service.primaryModel || state.overview.service.model;
    const fbEl = document.getElementById("meta-fallback");
    if (fbEl) fbEl.textContent = state.overview.service.fallbackModel || "未配置";
    document.getElementById("meta-thinking").textContent = state.overview.service.thinkingLevel;
    document.getElementById("meta-executor").textContent =
      state.overview.service.executor === "process" ? "独立进程" : "同进程";
  }

  const hb = document.getElementById("health-banner");
  const hbText = document.getElementById("health-banner-text");
  const h = state.systemHealth || state.overview?.health;
  if (hb && hbText) {
    if (h && h.status && h.status !== "healthy") {
      hb.hidden = false;
      hb.classList.toggle("is-down", h.status === "unavailable");
      hbText.textContent = h.bannerText || "大模型主通道波动，系统正在自动容错处理。";
    } else {
      hb.hidden = true;
    }
  }
}

function renderNeedsYouBar() {
  const bar = document.getElementById("needs-you-bar");
  const list = document.getElementById("needs-you-list");
  const urgent = state.tasks.filter((t) => t.status === "IN_REVIEW" || t.status === "FAILED");
  if (urgent.length === 0 || state.view !== "board") {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  document.getElementById("needs-you-count").textContent = `${urgent.length} 项待处理`;
  list.innerHTML = urgent
    .map((t) => {
      const meta = taskStatusMeta(t);
      const isAlert = meta.flag === "gap" || meta.flag === "failed";
      const cls = isAlert ? "needs-pill is-breaker" : "needs-pill";
      return `<button class="${cls}" data-open-task="${esc(t.taskId)}" title="${esc(t.title || t.taskId)}">
        <strong>${esc(meta.label)}</strong>
        <span class="np-title">${esc(t.title || shortId(t.taskId))}</span>
      </button>`;
    })
    .join("");
}

function ownerSummary(task) {
  const memberCount = task.teamMembers?.length || 0;
  const botId = task.leadBotId || task.activeBotId || task.assignedBotId;
  if (memberCount > 1) {
    const leadP = getEmployeePersona(botId);
    return {
      text: `${memberCount} 人协作`,
      botId,
      glyph: "团",
      tone: pickBotTone(botId || "team"),
      title: botId ? `领队：${leadP.displayName}（${leadP.jobTitle}）` : `${memberCount} 人协作`,
    };
  }
  if (!botId) {
    return { text: "待分配", botId: null, glyph: "?", tone: "tone-amber", title: "尚未分配负责人" };
  }
  const p = getEmployeePersona(botId);
  return {
    text: p.displayName,
    botId,
    glyph: "专",
    tone: pickBotTone(botId),
    title: `${p.displayName} · ${p.jobTitle}`,
  };
}

function renderBoard() {
  const grid = document.getElementById("board-grid");
  const listWrap = document.getElementById("task-list-wrap");
  const tasks = getFilteredTasks();

  const isKanban = state.boardLayout === "kanban";
  grid.hidden = !isKanban;
  listWrap.hidden = isKanban;

  if (isKanban) {
    grid.innerHTML = COLUMNS.map((col) => {
      const colTasks = tasks.filter((t) => col.statuses.includes(t.status));
      const cardsHtml =
        colTasks.length === 0
          ? `<div class="empty-col">暂无任务</div>`
          : colTasks
              .map((t) => {
                const selected = state.selectedTaskId === t.taskId ? " selected" : "";
                const meta = taskStatusMeta(t);
                const owner = ownerSummary(t);
                const gapCls = meta.flag === "gap" ? " is-gap" : "";
                const rightSide =
                  meta.flag === "gap" || meta.flag === "failed" || meta.flag === "review" || meta.flag === "running"
                    ? `<span class="card-flag ${meta.flag}">${esc(meta.label)}</span>`
                    : `<span>${esc(formatDuration(t.createdAt, t.finishedAt))}</span>`;
                return `<article class="task-card status-${esc(t.status)}${gapCls}${selected}" data-open-task="${esc(t.taskId)}">
                  <div class="card-top">
                    <span class="mode-tag ${esc(t.mode)}">${esc(MODE_LABEL[t.mode] || t.mode)}</span>
                    <span class="mono-id">${esc(shortId(t.taskId))}</span>
                  </div>
                  <div class="card-title">${esc(t.title || shortId(t.taskId))}</div>
                  <div class="card-foot">
                    <span class="card-owner" title="${esc(owner.title)}">
                      ${owner.botId ? renderAvatar(owner.botId, "emp-portrait-xs") : `<span class="mini-avatar ${owner.tone}">?</span>`}
                      <span>${esc(owner.text)}</span>
                    </span>
                    ${rightSide}
                  </div>
                </article>`;
              })
              .join("");
      return `<section class="board-col">
        <div class="board-col-head">
          <div class="col-title-wrap"><span class="col-dot" style="background:${col.color}"></span><span>${esc(col.label)}</span></div>
          <span class="col-count">${colTasks.length}</span>
        </div>
        ${cardsHtml}
      </section>`;
    }).join("");
    return;
  }

  // 列表视图（Linear / Paperclip IssuesList 风格）
  if (tasks.length === 0) {
    listWrap.innerHTML = '<div class="empty-col">没有匹配的任务</div>';
    return;
  }
  const rowsHtml = tasks
    .map((t) => {
      const meta = taskStatusMeta(t);
      const owner = ownerSummary(t);
      const selected = state.selectedTaskId === t.taskId ? " selected" : "";
      return `<div class="task-list-row${selected}" data-open-task="${esc(t.taskId)}">
        <span><span class="badge ${esc(meta.badge)}">${esc(meta.label)}</span></span>
        <span class="mono-id">${esc(shortId(t.taskId))}</span>
        <span class="tl-title">${esc(t.title || shortId(t.taskId))}</span>
        <span><span class="mode-tag ${esc(t.mode)}">${esc(MODE_LABEL[t.mode] || t.mode)}</span></span>
        <span class="card-owner" title="${esc(owner.title)}">
          ${owner.botId ? renderAvatar(owner.botId, "emp-portrait-xs") : `<span class="mini-avatar ${owner.tone}">?</span>`}
          <span>${esc(owner.text)}</span>
        </span>
        <span class="tl-time">${esc(formatDuration(t.createdAt, t.finishedAt))}</span>
      </div>`;
    })
    .join("");
  listWrap.innerHTML = `
    <div class="task-list-head">
      <span>状态</span><span>编号</span><span>任务标题</span><span>类型</span><span>负责</span><span style="text-align:right;">耗时</span>
    </div>
    ${rowsHtml}
  `;
}

function renderFleet() {
  const lounge = document.getElementById("fleet-lounge");
  const grid = document.getElementById("fleet-grid");

  const activeMap = new Map();
  for (const t of state.tasks) {
    if (t.status === "RUNNING" || t.status === "QUEUED") {
      const k = t.activeBotId || t.assignedBotId;
      if (k) activeMap.set(k, { taskId: t.taskId, title: t.title });
    }
  }

  const enabledList = state.bots.filter((b) => b.enabled);
  const idleList = enabledList.filter((b) => !activeMap.has(b.id));
  const busyList = enabledList.filter((b) => activeMap.has(b.id));

  if (lounge) {
    const stackHtml = enabledList
      .slice(0, 6)
      .map((b) => renderAvatar(b, "emp-portrait-sm"))
      .join("");
    lounge.innerHTML = `
      <div class="lounge-left">
        <div class="avatar-stack">${stackHtml}</div>
        <div class="lounge-meta">
          <h2>AI同事在线状态</h2>
          <p>${enabledList.length} 位在岗 · ${idleList.length} 位空闲${busyList.length > 0 ? ` · ${busyList.length} 位工作中` : ""} · 每位 AI同事都有专属技能与工具</p>
        </div>
      </div>
      <div class="lounge-actions">
        <button type="button" class="btn btn-ghost btn-sm" id="lounge-goto-lobby-btn">去大厅聊聊</button>
        <button type="button" class="btn btn-primary btn-sm" id="lounge-add-emp-btn">+ 添加 AI同事</button>
      </div>
    `;
  }

  document.querySelectorAll("#fleet-filters .pill").forEach((p) => {
    p.classList.toggle("active", p.dataset.fleetFilter === state.fleetFilter);
  });

  const filtered = state.bots.filter((b) => {
    const busy = activeMap.has(b.id);
    if (state.fleetFilter === "idle") return b.enabled && !busy;
    if (state.fleetFilter === "busy") return busy;
    if (state.fleetFilter === "disabled") return !b.enabled;
    if (state.fleetFilter === "acp") return b.backend?.type === "acp-stdio";
    return true;
  });

  if (filtered.length === 0) {
    grid.innerHTML = '<div class="empty-col">当前筛选下没有 AI同事。</div>';
    return;
  }

  grid.innerHTML = filtered
    .map((bot) => {
      const p = getEmployeePersona(bot);
      const active = activeMap.get(bot.id);
      const isBusy = Boolean(active);
      const statusCls = isBusy ? "BUSY" : !bot.enabled ? "DISABLED" : "";
      const statusText = isBusy
        ? `工作中 · ${active.title || shortId(active.taskId)}`
        : bot.enabled
          ? "在岗 · 随时待命"
          : "已休眠";
      const engineType = bot.backend?.type || "pi-sdk";
      const engineChip =
        engineType === "acp-stdio"
          ? `<span class="gear-pill is-acp">ACP 本地</span>`
          : engineType === "pi-remote"
            ? `<span class="gear-pill is-remote">远程 Pi</span>`
            : `<span class="gear-pill">Pi 内置</span>`;
      const skillCount = (bot.skills || []).length;
      const toolCount = (bot.tools || []).length;
      const credit = bot.creditScore ?? 100;
      const tier = creditTierInfo(credit);
      const growth = bot.growth;
      const mkt = bot.marketplace || {};
      const partners = getPartnerIds(bot.id);
      const partnerHtml =
        partners.length > 0
          ? `<span class="partner-stack">${partners.map((pid) => renderAvatar(pid, "emp-portrait-xs")).join("")}</span><span>常搭档</span>`
          : `<span>${esc(bot.creditTierLabel || "正常")}</span>`;

      return `<article class="emp-card${isBusy ? " busy" : ""}${!bot.enabled ? " disabled" : ""}" data-open-employee="${esc(bot.id)}">
        <div class="emp-card-top">
          <div class="emp-identity">
            <div class="emp-portrait-wrap">
              ${renderAvatar(bot, "emp-portrait")}
              <span class="emp-presence ${statusCls}"></span>
            </div>
            <div style="min-width:0;">
              <div class="emp-name-row">
                <span class="emp-name">${esc(p.displayName)}</span>
                <span class="emp-role-pill">${esc(p.jobTitle)}</span>
                ${growth ? `<span class="level-pill lv-${growth.level}" title="经验值 ${growth.xp} XP">${esc(growth.code)} ${esc(growth.title)}</span>` : ""}
              </div>
              <div class="emp-status-line${isBusy ? " is-busy" : ""}" title="${esc(statusText)}">${esc(statusText)}</div>
            </div>
          </div>
          <label class="switch" title="${bot.enabled ? "让TA休眠" : "唤醒上岗"}" data-stop-card="1">
            <input type="checkbox" data-toggle-bot="${esc(bot.id)}" ${bot.enabled ? "checked" : ""} />
            <span class="slider"></span>
          </label>
        </div>

        <div class="emp-tagline">${esc(bot.description || "暂未填写专长介绍")}</div>

        <div class="emp-loadout">
          ${engineChip}
          <span class="gear-pill">✦ ${skillCount} 技能</span>
          <span class="gear-pill">⌘ ${toolCount} 工具</span>
          <span class="gear-pill ${tier.cls}" title="${esc(tier.hint)}">${esc(tier.label)}</span>
          ${mkt.hasUpdate ? `<button type="button" class="ver-pill is-upgrade" data-upgrade-bot="${esc(bot.id)}" data-stop-card="1" title="无损升级基线经验，保留本地私有记忆">↑ 升级 v${esc(mkt.latestVersion)}</button>` : mkt.installedVersion ? `<span class="ver-pill">v${esc(mkt.installedVersion)}</span>` : ""}
        </div>

        <div class="emp-foot">
          <div class="emp-partners">${partnerHtml}</div>
          <div class="emp-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-open-employee="${esc(bot.id)}">档案</button>
            <button type="button" class="btn btn-primary btn-sm" data-chat-employee="${esc(bot.id)}" ${!bot.enabled ? "disabled" : ""}>@找TA聊</button>
          </div>
        </div>
      </article>`;
    })
    .join("");
}

function renderEmployeeDrawer() {
  const drawer = document.getElementById("employee-drawer");
  const body = document.getElementById("employee-drawer-body");
  const foot = document.getElementById("employee-drawer-foot");
  if (!drawer || !body || !foot) return;

  const bot = state.bots.find((b) => b.id === state.selectedEmployeeId);
  if (!bot) {
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    syncDrawerBackdrop();
    return;
  }

  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
  syncDrawerBackdrop();

  const p = getEmployeePersona(bot);
  const stats = bot.stats || { approved: 0, rejected: 0, breakerHits: 0 };
  const engineType = bot.backend?.type || "pi-sdk";
  const engineText =
    engineType === "acp-stdio"
      ? `本地 ACP · ${bot.backend?.command || "未填命令"} ${(bot.backend?.args || []).join(" ")}`
      : engineType === "pi-remote"
        ? `远程 Pi · ${bot.backend?.remoteUrl || "未配置地址"}`
        : "内置 Pi SDK（隔离进程）";

  const recentTasks = state.tasks
    .filter((t) => t.assignedBotId === bot.id || t.activeBotId === bot.id || (t.teamMembers || []).includes(bot.id))
    .slice(0, 6);

  body.innerHTML = `
    <div style="display:flex;justify-content:flex-end;margin:-6px 0 -8px;">
      <button type="button" class="icon-btn" id="emp-drawer-close-btn" title="关闭">✕</button>
    </div>
    <div class="emp-profile-hero">
      ${renderAvatar(bot, "emp-portrait-lg")}
      <div class="emp-profile-meta">
        <h2>
          <span>${esc(p.displayName)}</span>
          <span class="emp-role-pill">${esc(p.jobTitle)}</span>
        </h2>
        <div class="emp-profile-sub">${esc(p.officialName)}</div>
        <div style="display:flex;gap:8px;margin-top:8px;font-size:12px;color:var(--muted-foreground);align-items:center;flex-wrap:wrap;">
          ${bot.growth ? `<span class="level-pill lv-${bot.growth.level}">${esc(bot.growth.code)} ${esc(bot.growth.title)} · ${bot.growth.xp} XP</span>` : ""}
          <span class="gear-pill ${creditTierInfo(bot.creditScore ?? 100).cls}">${esc(creditTierInfo(bot.creditScore ?? 100).label)}</span>
          ${bot.marketplace?.installedVersion ? `<span class="ver-pill">v${esc(bot.marketplace.installedVersion)}</span>` : ""}
          <span>通过 <strong style="color:var(--primary);">${stats.approved}</strong></span>
          <span>·</span>
          <span>打回 <strong style="color:var(--foreground);">${stats.rejected}</strong></span>
          ${(bot.creditScore ?? 100) < 90 ? `<button type="button" class="btn btn-primary btn-sm" style="height:24px;padding:0 9px;font-size:11.5px;" data-recover-bot="${esc(bot.id)}">恢复接单</button>` : ""}
        </div>
      </div>
    </div>

    <div class="emp-section">
      <h4>负责什么</h4>
      <p>${esc(bot.description || "暂未填写专长描述")}</p>
    </div>

    ${bot.antiScope ? `<div class="emp-section"><h4>工作边界</h4><div class="emp-boundary-box">${esc(bot.antiScope)}</div></div>` : ""}

    <div class="emp-section">
      <h4>我的装备库</h4>
      <div class="emp-equip-grid">
        <div class="emp-equip-row">
          <span class="emp-equip-k">执行引擎</span>
          <span class="emp-equip-v">${backendShortBadge(bot.backend)}<span style="font-size:12px;color:var(--muted-foreground);word-break:break-all;">${esc(engineText)}</span></span>
        </div>
        <div class="emp-equip-row">
          <span class="emp-equip-k">专属技能</span>
          <span class="emp-equip-v">
            ${(bot.skills || []).length > 0 ? bot.skills.map((s) => `<span class="tag skill">${esc(s)}</span>`).join("") : '<span style="color:var(--placeholder);">未挂载独立 Skill</span>'}
          </span>
        </div>
        <div class="emp-equip-row">
          <span class="emp-equip-k">MCP 服务</span>
          <span class="emp-equip-v"><span class="tag cap">黑板 MCP（已连接）</span></span>
        </div>
        <div class="emp-equip-row">
          <span class="emp-equip-k">可用工具</span>
          <span class="emp-equip-v">
            ${(bot.tools || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
          </span>
        </div>
      </div>
    </div>

    <div class="emp-section">
      <details class="ledger-details" ${(bot.creditLedger || []).length > 0 ? "open" : ""}>
        <summary>信用账本（${(bot.creditLedger || []).length} 笔）</summary>
        ${
          (bot.creditLedger || []).length === 0
            ? '<div style="font-size:12px;color:var(--placeholder);margin-top:8px;">暂无信用结算流水（完成或结算任务后自动记账）</div>'
            : `<div class="ledger-list">
                ${bot.creditLedger
                  .slice(0, 15)
                  .map((entry) => {
                    const deltaCls = entry.delta > 0 ? "plus" : entry.delta < 0 ? "minus" : "zero";
                    const deltaText = entry.delta > 0 ? `+${entry.delta}` : `${entry.delta}`;
                    return `<div class="ledger-row${entry.taskId ? " clickable" : ""}" ${entry.taskId ? `data-open-task="${esc(entry.taskId)}"` : ""}>
                      <div class="ledger-left">
                        <div class="ledger-reason" title="${esc(entry.reason)}">${esc(entry.reason)}</div>
                        <div class="ledger-meta">${esc(entry.contractId || "")}${entry.taskTitle ? ` · ${esc(entry.taskTitle)}` : ""} · 余额 ${entry.balanceAfter}</div>
                      </div>
                      <span class="ledger-delta ${deltaCls}">${deltaText}</span>
                    </div>`;
                  })
                  .join("")}
              </div>`
        }
      </details>
    </div>

    <div class="emp-section">
      <details class="ledger-details" ${(state.memoriesSnapshot?.memories || []).some((m) => m.scope === "bot" && m.botId === bot.id) ? "open" : ""}>
        <summary>个人记忆与教训（${(state.memoriesSnapshot?.memories || []).filter((m) => m.scope === "bot" && m.botId === bot.id).length} 条）</summary>
        ${(() => {
          const botMems = (state.memoriesSnapshot?.memories || []).filter(
            (m) => m.scope === "bot" && m.botId === bot.id,
          );
          if (botMems.length === 0) {
            return '<div style="font-size:12px;color:var(--placeholder);margin-top:8px;">暂无沉淀记忆（在大厅 @TA 说「记住…」，或打回重做后自动沉淀教训）</div>';
          }
          return `<div class="ledger-list">
            ${botMems
              .slice(0, 12)
              .map((m) => {
                const kindLabel = m.kind === "lesson" ? "踩坑教训" : m.kind === "dynamic" ? "近期动态" : "个人偏好";
                const kindCls = m.kind === "lesson" ? "kind-lesson" : m.kind === "dynamic" ? "kind-dynamic" : "";
                return `<div class="ledger-row">
                  <div class="ledger-left">
                    <div class="ledger-reason" style="white-space:normal;">${esc(m.content)}</div>
                    <div class="ledger-meta">
                      <span class="mem-kind-pill ${kindCls}" style="padding:1px 5px;font-size:10px;">${kindLabel}</span>
                      ${m.recallCount ? ` · 已召回 ${m.recallCount} 次` : ""}
                      ${m.supersedesContent ? ` · 取代旧记忆` : ""}
                    </div>
                  </div>
                  <button type="button" class="msg-act-btn" data-forget-memory="${esc(m.id)}" title="遗忘这条记忆">遗忘</button>
                </div>`;
              })
              .join("")}
          </div>`;
        })()}
      </details>
    </div>

    <div class="emp-section">
      <h4>最近参与的任务（${recentTasks.length}）</h4>
      ${
        recentTasks.length === 0
          ? '<div style="font-size:12.5px;color:var(--placeholder);">还没有参与过任务</div>'
          : recentTasks
              .map((t) => {
                const meta = taskStatusMeta(t);
                return `<div class="emp-task-item" data-open-task="${esc(t.taskId)}">
                  <span class="emp-task-title">${esc(t.title || shortId(t.taskId))}</span>
                  <span class="badge ${esc(meta.badge)}">${esc(meta.label)}</span>
                </div>`;
              })
              .join("")
      }
    </div>
  `;

  const mktInfo = bot.marketplace || {};
  foot.innerHTML = `
    <button type="button" class="btn btn-primary btn-sm" data-chat-employee="${esc(bot.id)}" ${!bot.enabled ? "disabled" : ""}>@ 找TA聊</button>
    ${mktInfo.hasUpdate ? `<button type="button" class="btn btn-success btn-sm" data-upgrade-bot="${esc(bot.id)}">↑ 无损升级 v${esc(mktInfo.latestVersion)}</button>` : ""}
    ${mktInfo.packageId && mktInfo.localGrownMemoryCount > 0 ? `<button type="button" class="btn btn-ghost btn-sm" data-submit-pr-bot="${esc(bot.id)}">提交经验提案 (${mktInfo.localGrownMemoryCount})</button>` : ""}
    <button type="button" class="btn btn-ghost btn-sm" data-publish-bot="${esc(bot.id)}">${mktInfo.packageId ? "发新版" : "发布到市场"}</button>
    <button type="button" class="btn btn-ghost btn-sm" data-export-bot="${esc(bot.id)}">导出包</button>
    <button type="button" class="btn btn-ghost btn-sm" data-edit-bot="${esc(bot.id)}">编辑装备</button>
    ${!bot.builtin ? `<button type="button" class="btn btn-ghost btn-sm" data-delete-bot="${esc(bot.id)}" style="color:var(--destructive);margin-left:auto;">移除</button>` : ""}
  `;
}

function renderGlobalStream() {
  const list = document.getElementById("stream-list");
  const allEvents = [];
  for (const t of state.tasks) {
    for (const s of t.steps || []) {
      if (state.streamFilter !== "all" && s.kind !== state.streamFilter) continue;
      allEvents.push({ ...s, taskId: t.taskId, taskTitle: t.title || shortId(t.taskId) });
    }
  }
  allEvents.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
  if (allEvents.length === 0) {
    list.innerHTML = '<div class="empty-col">暂无相关动态</div>';
    return;
  }
  list.innerHTML = allEvents
    .slice(0, 120)
    .map(
      (evt) => `<div class="stream-row" data-open-task="${esc(evt.taskId)}">
        <span class="stream-time">${esc(formatTime(evt.ts))}</span>
        <span class="stream-kind ${esc(evt.kind)}">${esc(STREAM_KIND_LABEL[evt.kind] || evt.kind)}</span>
        <div class="stream-main">
          <strong>${esc(evt.title)}</strong>
          <div class="stream-sub">${esc(evt.taskTitle)}</div>
        </div>
        <span class="mono-id">${esc(shortId(evt.taskId))}</span>
      </div>`,
    )
    .join("");
}

function pickDefaultArtifactTab(task) {
  if (task.mode === "team-collab" && task.workSummary) return "workSummary";
  if (task.prdReport) return "prdReport";
  if (task.rdPlan) return "rdPlan";
  if (task.qaTestcases) return "qaTestcases";
  return "workSummary";
}

function renderOverviewTab(task) {
  const dispatch = task.adminDispatch;
  const artifactOptions = [
    { key: "workSummary", label: "综合汇总", value: task.workSummary },
    { key: "prdReport", label: "PRD 评审", value: task.prdReport },
    { key: "rdPlan", label: "研发拆解", value: task.rdPlan },
    { key: "qaTestcases", label: "QA 用例", value: task.qaTestcases },
  ].filter((o) => o.value && o.value.trim().length > 0);

  if (isCapabilityGap(task)) {
    const missing = dispatch?.missingCapabilities || [];
    return `<div class="gap-summary-card">
      <h3>当前团队缺少对应能力</h3>
      <p>${esc(dispatch?.reason || task.breakerReason || "暂未找到匹配专长的 Bot。")}</p>
      ${
        missing.length > 0
          ? `<div class="missing-row">
              ${missing.map((m) => `<span class="tag" style="background:var(--card);border-color:var(--destructive-border);color:var(--destructive);">${esc(m)}</span>`).join("")}
              <button class="btn btn-primary btn-sm" id="quick-add-bot-btn" style="margin-left:auto;">+ 添加 AI同事</button>
            </div>`
          : `<button class="btn btn-primary btn-sm" id="quick-add-bot-btn" style="align-self:flex-start;">+ 添加 AI同事</button>`
      }
    </div>`;
  }

  if (artifactOptions.length === 0) {
    if (task.status === "PAUSED_INFRA") {
      return `<div class="gap-summary-card" style="border-color:var(--warning-border);background:var(--tint-amber);"><h3 style="color:var(--warning);">等待模型通道恢复（已自动暂停，免扣信用分）</h3><p>${esc(task.pausedReason || "主备模型通道暂时受限，恢复后将自动续跑，无需手动干预。")}</p></div>`;
    }
    if (task.status === "RUNNING" || task.status === "QUEUED") {
      return '<div class="empty-col">任务执行中，完成后结果会显示在这里。</div>';
    }
    if (task.error) {
      return `<div class="gap-summary-card"><h3>执行异常</h3><p>${esc(task.error)}</p></div>`;
    }
    return '<div class="empty-col">暂无产出结果，可切换到「协作过程」查看进展。</div>';
  }

  if (!artifactOptions.some((o) => o.key === state.artifactSubTab)) {
    state.artifactSubTab = pickDefaultArtifactTab(task);
  }
  const activeArt = artifactOptions.find((o) => o.key === state.artifactSubTab) || artifactOptions[0];
  const owner = ownerSummary(task);

  return `
    <div class="overview-meta">
      <span class="card-owner"><span class="mini-avatar ${owner.tone}">${esc(owner.glyph)}</span>${esc(owner.text)}</span>
      <span>·</span>
      <span>耗时 ${esc(formatDuration(task.createdAt, task.finishedAt))}</span>
      ${task.teamMessages?.length ? `<span>·</span><span>协作 ${task.teamMessages.length} 轮</span>` : ""}
    </div>
    <div class="artifact-bar">
      <div class="subtabs">
        ${artifactOptions.map((o) => `<button class="pill ${o.key === activeArt.key ? "active" : ""}" data-artifact-tab="${o.key}">${esc(o.label)}</button>`).join("")}
      </div>
      <button class="btn btn-ghost btn-sm" id="copy-artifact-btn">复制</button>
    </div>
    ${renderMarkdown(activeArt.value)}
  `;
}

function renderTeamTab(task) {
  const budget = task.teamBudget || { maxRounds: 6, maxMembers: 4 };
  const msgs = task.teamMessages || [];
  const members = task.teamMembers || [];
  const dispatch = task.adminDispatch;

  const dispatchHtml = dispatch
    ? `<div class="dispatch-card${dispatch.status === "insufficient" ? " insufficient" : ""}">
        <div class="dispatch-head">
          <strong style="font-size:13px;">${dispatch.status === "insufficient" ? "派单结果：能力缺口" : "团队分工"}</strong>
          <span class="dispatch-source ${dispatch.status === "insufficient" ? "insufficient" : esc(dispatch.source)}">
            ${dispatch.source === "admin-llm" ? `智能派单 · ${Math.round((dispatch.durationMs || 0) / 100) / 10}s` : "规则兜底"}
          </span>
        </div>
        <div style="font-size:12.5px;color:var(--foreground);line-height:1.5;">${esc(dispatch.reason)}</div>
        ${
          dispatch.team && dispatch.team.length > 0
            ? `<div class="dispatch-team">
                ${dispatch.team
                  .map(
                    (m) => `<div class="dispatch-member${m.isLead ? " is-lead" : ""}">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                        <strong>${esc(m.botName)}</strong>
                        ${m.isLead ? '<span class="lead-badge">👑 领队</span>' : '<span class="mono-id">成员</span>'}
                      </div>
                      <div style="font-size:11.5px;color:var(--muted-foreground);margin-top:4px;">${esc(m.roleInTeam)}</div>
                    </div>`,
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>`
    : "";

  const budgetHtml =
    msgs.length > 0 || task.breakerReason
      ? `<div class="budget-panel${task.breakerReason ? " breaker" : ""}">
          <div class="budget-grid" style="margin-top:0;">
            <div class="budget-stat">协作轮次：<strong>${msgs.length} / ${budget.maxRounds}</strong></div>
            <div class="budget-stat">参与成员：<strong>${members.length} / ${budget.maxMembers}</strong></div>
          </div>
          ${task.breakerReason ? `<div class="breaker-banner">${esc(task.breakerReason)}</div>` : ""}
        </div>`
      : "";

  const msgsHtml =
    msgs.length === 0
      ? '<div class="empty-col" style="padding:14px;">暂无协作记录</div>'
      : msgs
          .map((m) => {
            const actionText =
              m.action === "invite"
                ? `交给 ${shortBotName(m.toBotId)}`
                : m.action === "complete"
                  ? "汇总完成"
                  : m.action === "escalate"
                    ? "请求确认"
                    : "已熔断";
            return `<div class="team-msg-card action-${esc(m.action)}">
              <div class="team-msg-head">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <strong>${esc(m.fromBotName)}</strong>
                  ${m.isLead ? '<span class="lead-badge">👑 领队</span>' : ""}
                  <span class="mono-id">第 ${m.round} 轮 · ${esc(actionText)}</span>
                </div>
                <span class="mono-id">${Math.round((m.durationMs || 0) / 1000)}s</span>
              </div>
              <div class="team-handoff-note">${esc(m.message)}</div>
              <details>
                <summary style="font-size:12px;color:var(--brand-accent);cursor:pointer;">查看本轮详细产出</summary>
                <div style="margin-top:8px;">${renderMarkdown(m.content)}</div>
              </details>
            </div>`;
          })
          .join("");

  return `${dispatchHtml}${budgetHtml}${msgsHtml}`;
}

function renderDrawer() {
  const drawer = document.getElementById("task-drawer");
  const task = state.tasks.find((t) => t.taskId === state.selectedTaskId);

  if (!task) {
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    syncDrawerBackdrop();
    return;
  }

  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
  syncDrawerBackdrop();

  const meta = taskStatusMeta(task);
  const statusBadge = document.getElementById("drawer-status-badge");
  statusBadge.className = `badge ${meta.badge}`;
  statusBadge.textContent = meta.label;

  const modeTag = document.getElementById("drawer-mode-tag");
  modeTag.className = `mode-tag ${task.mode}`;
  modeTag.textContent = MODE_LABEL[task.mode] || task.mode;

  document.getElementById("drawer-task-id").textContent = shortId(task.taskId);
  document.getElementById("drawer-title").textContent = task.title || shortId(task.taskId);

  const pidPill = document.getElementById("drawer-pid-pill");
  pidPill.hidden = !task.activePid;
  if (task.activePid) pidPill.textContent = `PID ${task.activePid}`;

  const steps = PIPELINE_STEPS[task.mode] || PIPELINE_STEPS["prd-review"];
  const curIdx = steps.findIndex((s) => s.key === task.currentStage);
  document.getElementById("drawer-pipeline").innerHTML = steps
    .map((s, idx) => {
      let cls = "pipe-step";
      if (task.status === "DONE") cls += " done";
      else if (task.status === "IN_REVIEW") cls += task.breakerReason ? (idx < steps.length - 1 ? " done" : " failed") : idx < steps.length - 1 ? " done" : " review";
      else if (task.status === "FAILED" || task.status === "ABORTED") cls += idx <= Math.max(0, curIdx) ? " failed" : "";
      else if (curIdx >= 0) cls += idx < curIdx ? " done" : idx === curIdx ? " active" : "";
      else if (idx === 0) cls += " active";
      return `<span class="${cls}">${esc(s.label)}</span>${idx < steps.length - 1 ? '<span class="pipe-arrow">→</span>' : ""}`;
    })
    .join("");

  const actions = [];
  if (task.status === "RUNNING" || task.status === "QUEUED") {
    actions.push(`<button class="btn btn-danger btn-sm" data-action="abort">中止任务</button>`);
  }
  if (task.status === "IN_REVIEW") {
    actions.push(`<button class="btn btn-success btn-sm" data-action="approve" title="通过结清合同：领队/独立 +8，队员 +5">✓ 通过</button>`);
    actions.push(`<button class="btn btn-danger btn-sm" data-action="open-reject" title="打回重签：领队/独立 -12，队员 -8">打回</button>`);
  }
  if (task.status === "PAUSED_INFRA") {
    actions.push(`<button class="btn btn-primary btn-sm" data-action="rerun">立即续跑</button>`);
  }
  if (task.status === "DONE" || task.status === "FAILED" || task.status === "ABORTED") {
    actions.push(`<button class="btn btn-primary btn-sm" data-action="rerun">重新运行</button>`);
  }
  actions.push(`<button class="btn btn-ghost btn-sm" data-action="delete" style="margin-left:auto;">删除</button>`);
  document.getElementById("drawer-actions").innerHTML = actions.join("");

  const previewBox = document.getElementById("drawer-stream-preview");
  if (task.status === "RUNNING" && task.streamPreview) {
    previewBox.hidden = false;
    document.getElementById("drawer-stream-label").textContent = `${shortBotName(task.activeBotId)} 正在输出…`;
    document.getElementById("drawer-stream-text").textContent = task.streamPreview;
  } else {
    previewBox.hidden = true;
  }

  document.getElementById("tab-overview").innerHTML = renderOverviewTab(task);
  document.getElementById("copy-artifact-btn")?.addEventListener("click", async () => {
    const val = task[state.artifactSubTab] || task.workSummary || task.prdReport || task.rdPlan || task.qaTestcases || "";
    await navigator.clipboard.writeText(val);
    toast("已复制报告内容");
  });

  document.getElementById("tab-team").innerHTML = renderTeamTab(task);

  const traceItems = [...(task.steps || [])].reverse();
  document.getElementById("tab-trace").innerHTML =
    traceItems.length === 0
      ? '<div class="empty-col">暂无步骤记录</div>'
      : `<div class="trace-list">${traceItems
          .map((s) => {
            const dur = s.durationMs !== undefined ? `${s.durationMs}ms` : "";
            const icon = s.status === "done" ? "✓" : s.status === "error" ? "✕" : "●";
            return `<details class="trace-item ${esc(s.status)}" ${s.status === "error" ? "open" : ""}>
              <summary>
                <div class="trace-left">
                  <span>${icon}</span><span class="trace-title">${esc(s.title)}</span>
                  ${s.botId ? `<span class="trace-bot">${esc(shortBotName(s.botId))}</span>` : ""}
                </div>
                <span class="trace-meta">${esc(dur || formatTime(s.ts))}</span>
              </summary>
              ${s.detail ? `<div class="trace-detail">${esc(s.detail)}</div>` : ""}
            </details>`;
          })
          .join("")}</div>`;

  const criteriaHtml =
    task.acceptanceCriteria && task.acceptanceCriteria.length > 0
      ? `<ul>${task.acceptanceCriteria.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`
      : '<span style="color:var(--placeholder);">未设置额外验收标准</span>';

  document.getElementById("tab-contract").innerHTML = `
    ${renderContractCard(task.contract)}
    <div class="info-kv">
      <div class="info-k">完整编号</div><div class="info-v mono">${esc(task.taskId)}</div>
      <div class="info-k">协作方式</div><div class="info-v">${esc(MODE_LABEL[task.mode] || task.mode)}</div>
      <div class="info-k">工作目录</div><div class="info-v mono">${esc(task.workspaceDir || "-")}</div>
      ${task.reviewNote ? `<div class="info-k">确认备注</div><div class="info-v">${esc(task.reviewNote)}</div>` : ""}
      ${task.error ? `<div class="info-k">异常信息</div><div class="info-v" style="color:var(--destructive);">${esc(task.error)}</div>` : ""}
    </div>
    <h4 style="margin:12px 0 6px;">验收标准</h4>
    <div class="md-body">${criteriaHtml}</div>
    <h4 style="margin:14px 0 6px;">原始需求</h4>
    <pre class="code-block">${esc(task.requirement || "（未保存原始需求）")}</pre>
    <details class="audit-details">
      <summary>原始审计日志（${(task.auditLog || []).length} 条）</summary>
      <pre class="code-block">${esc((task.auditLog || []).join("\n") || "暂无日志")}</pre>
    </details>
  `;

  document.querySelectorAll("#drawer-tabs .tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === state.drawerTab);
  });
  document.querySelectorAll(".drawer-body .tab-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.id === `tab-${state.drawerTab}`);
  });
  requestAnimationFrame(updateDrawerTabIndicator);
}

function highlightMentions(rawText) {
  return esc(rawText).replace(
    /@([^\s@,，。！？!?:：；;]+)/g,
    '<span class="at-tag">@$1</span>',
  );
}

const mentionPopupState = {
  open: false,
  startIdx: -1,
  query: "",
  activeIndex: 0,
  candidates: [],
};

function getMentionCandidates(query) {
  const q = (query || "").trim().toLowerCase();
  return state.bots
    .filter((b) => b.enabled)
    .filter((b) => {
      if (!q) return true;
      const p = getEmployeePersona(b);
      return (
        p.displayName.toLowerCase().includes(q) ||
        p.jobTitle.toLowerCase().includes(q) ||
        b.id.toLowerCase().includes(q) ||
        b.name.toLowerCase().includes(q)
      );
    })
    .slice(0, 8);
}

function hideMentionPopup() {
  mentionPopupState.open = false;
  mentionPopupState.candidates = [];
  const popup = document.getElementById("lobby-mention-popup");
  if (popup) popup.hidden = true;
}

function renderMentionPopup() {
  const popup = document.getElementById("lobby-mention-popup");
  if (!popup) return;
  if (!mentionPopupState.open || mentionPopupState.candidates.length === 0) {
    popup.hidden = true;
    return;
  }
  popup.hidden = false;
  popup.innerHTML = mentionPopupState.candidates
    .map((bot, idx) => {
      const p = getEmployeePersona(bot);
      const isAct = idx === mentionPopupState.activeIndex;
      return `<button type="button" class="mention-item${isAct ? " active" : ""}" data-pick-mention="${esc(bot.id)}">
        ${renderAvatar(bot, "emp-portrait-sm")}
        <div class="mention-item-meta">
          <div class="mention-item-name"><span>${esc(p.displayName)}</span>${backendShortBadge(bot.backend)}</div>
          <div class="mention-item-role">${esc(p.jobTitle)}</div>
        </div>
      </button>`;
    })
    .join("");
}

function insertMentionIntoInput(botId) {
  const input = document.getElementById("lobby-input");
  const bot = state.bots.find((b) => b.id === botId);
  if (!input || !bot) return;
  const p = getEmployeePersona(bot);
  const token = `@${p.displayName} `;

  if (mentionPopupState.open && mentionPopupState.startIdx >= 0) {
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, mentionPopupState.startIdx);
    const after = input.value.slice(caret);
    input.value = `${before}${token}${after}`;
    const nextPos = before.length + token.length;
    input.setSelectionRange(nextPos, nextPos);
  } else {
    const prefix = input.value && !/\s$/.test(input.value) ? " " : "";
    if (!input.value.includes(`@${p.displayName}`)) {
      input.value = `${input.value}${prefix}${token}`;
    }
  }
  if (!state.lobbyMentions.includes(botId) && state.lobbyMentions.length < 3) {
    state.lobbyMentions = [...state.lobbyMentions, botId];
  }
  hideMentionPopup();
  input.focus();
  renderLobby();
}

function updateMentionAutocomplete() {
  const input = document.getElementById("lobby-input");
  if (!input) return;
  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const match = before.match(/(?:^|\s)@([^\s@,，。！？!?:：；;]*)$/);
  if (!match) {
    hideMentionPopup();
    return;
  }
  const query = match[1] ?? "";
  const atPos = before.lastIndexOf("@");
  const candidates = getMentionCandidates(query);
  if (candidates.length === 0) {
    hideMentionPopup();
    return;
  }
  mentionPopupState.open = true;
  mentionPopupState.startIdx = atPos;
  mentionPopupState.query = query;
  mentionPopupState.candidates = candidates;
  if (mentionPopupState.activeIndex >= candidates.length) {
    mentionPopupState.activeIndex = 0;
  }
  renderMentionPopup();
}

function getActiveTopic() {
  if (state.lobbyTopics.length === 0) return null;
  return state.lobbyTopics.find((t) => t.id === state.activeTopicId) || state.lobbyTopics[0];
}

const lobbySeen = {
  topicId: null,
  ids: new Set(),
};

function renderLobby() {
  const topicList = document.getElementById("lobby-topic-list");
  const msgList = document.getElementById("lobby-messages");
  const onlineList = document.getElementById("lobby-online-list");
  const mentionsEl = document.getElementById("lobby-mentions");
  const toTeamBtn = document.getElementById("lobby-to-team-btn");
  const titleEl = document.getElementById("lobby-topic-title");
  const quoteBar = document.getElementById("lobby-quote-bar");
  const sendBtn = document.getElementById("lobby-send-btn");

  if (!topicList || !msgList || !onlineList) return;

  const active = getActiveTopic();
  if (active && state.activeTopicId !== active.id) {
    state.activeTopicId = active.id;
  }

  // 仅对同一话题中新出现的消息播放一次克制淡入，切换话题或 SSE 重绘时不闪烁
  const currentMsgs = active?.messages || [];
  const topicChanged = !active || lobbySeen.topicId !== active.id;
  if (topicChanged) {
    lobbySeen.topicId = active?.id || null;
    lobbySeen.ids = new Set(currentMsgs.map((m) => m.id));
  }
  const newlyArrivedIds = new Set();
  if (!topicChanged) {
    for (const m of currentMsgs) {
      if (m.id && !lobbySeen.ids.has(m.id)) {
        newlyArrivedIds.add(m.id);
        lobbySeen.ids.add(m.id);
      }
    }
  }

  topicList.innerHTML = state.lobbyTopics
    .map(
      (t) => {
        const isStreamingHere = state.agUiStream && state.agUiStream.topicId === t.id;
        return `<div class="topic-item${active?.id === t.id ? " active" : ""}" data-select-topic="${esc(t.id)}">
          ${isStreamingHere ? '<span class="topic-live-dot" title="正在回复中"></span>' : ""}
          <span class="topic-title">${esc(t.title || "新想法讨论")}</span>
          <button type="button" class="topic-del" data-delete-topic="${esc(t.id)}" title="删除话题">×</button>
        </div>`;
      },
    )
    .join("");

  titleEl.textContent = active?.title || "新想法讨论";
  const meaningfulCount = (active?.messages || []).filter((m) => m.role !== "system").length;
  toTeamBtn.hidden = meaningfulCount < 2;

  const prevScrollBottom = msgList.scrollHeight - msgList.scrollTop - msgList.clientHeight;
  const shouldStickBottom = prevScrollBottom < 90;

  const rowsHtml = currentMsgs
    .map((m) => {
      const enterCls = newlyArrivedIds.has(m.id) ? " m3-enter" : "";
      if (m.role === "user") {
        const qMatch = String(m.content || "").match(/^>\s*([^\n]+)\n([\s\S]*)$/);
        if (qMatch) {
          return `<div class="lobby-msg-user${enterCls}"><div class="user-quote-chip">${esc(qMatch[1])}</div>${highlightMentions(qMatch[2])}</div>`;
        }
        return `<div class="lobby-msg-user${enterCls}">${highlightMentions(m.content)}</div>`;
      }
      if (m.role === "system") {
        const hasGap = Boolean(m.missingCapabilities && m.missingCapabilities.length > 0);
        const gapTags = hasGap
          ? `<div style="margin-top:6px;display:flex;gap:5px;justify-content:center;flex-wrap:wrap;">
              ${m.missingCapabilities.map((c) => `<span class="tag" style="background:var(--card);border-color:var(--destructive-border);color:var(--destructive);">${esc(c)}</span>`).join("")}
            </div>`
          : "";
        return `<div class="lobby-msg-system${hasGap ? " has-gap" : ""}${enterCls}">${esc(m.content)}${gapTags}</div>`;
      }

      // 大厅管理员在用户认可后综合生成的唯一「待确认任务卡」
      if (m.kind === "task_confirm" && m.taskDraft) {
        const d = m.taskDraft;
        const previewLines = (d.acceptanceCriteria && d.acceptanceCriteria.length > 0
          ? d.acceptanceCriteria.slice(0, 4).map((c, i) => `${i + 1}. ${c}`).join("\n")
          : d.requirement.slice(0, 180));
        const cls = m.linkedTaskId ? " is-done" : m.draftDismissed ? " is-dismissed" : "";
        const footActions = m.linkedTaskId
          ? `<button type="button" class="btn btn-ghost btn-sm" data-open-task="${esc(m.linkedTaskId)}">已创建任务 ${esc(shortId(m.linkedTaskId))}</button>`
          : m.draftDismissed
            ? `<span class="mono-id">已暂缓，可继续讨论</span>`
            : `<div class="task-confirm-actions">
                <button type="button" class="btn btn-ghost btn-sm" data-dismiss-confirm="${esc(m.id)}">再聊聊</button>
                <button type="button" class="btn btn-ghost btn-sm" data-edit-confirm="${esc(m.id)}">微调详情</button>
                <button type="button" class="btn btn-primary btn-sm" data-approve-confirm="${esc(m.id)}">确认生成任务</button>
              </div>`;
        return `<article class="task-confirm-card${cls}${enterCls}">
          <div class="task-confirm-head">
            <span class="task-confirm-badge">✦ 大厅管理员 · 待你确认立项</span>
            <span class="mono-id">${esc(formatTime(m.ts))}</span>
          </div>
          <div class="task-confirm-title">${esc(d.title)}</div>
          <div class="task-confirm-note">${esc(d.summaryNote || m.content)}</div>
          <div class="task-confirm-preview">${esc(previewLines)}</div>
          <div class="task-confirm-foot">
            <div class="proposal-tags">
              <span class="mode-tag ${esc(d.mode)}">${esc(MODE_LABEL[d.mode] || d.mode)}</span>
              ${(d.requiredTags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
            </div>
            ${footActions}
          </div>
        </article>`;
      }

      const empP = getEmployeePersona(m.authorId);
      const elapsedText = formatReplyElapsed(m.durationMs);

      // 智能区分形态：chat / handoff 采用文档流无框舒展排版（含完整 Markdown + @高亮）
      const isProposalCard = m.kind === "proposal" || (m.kind === undefined && Boolean(m.isProposal));
      if (!isProposalCard) {
        const handoffHtml =
          m.handoffToBotId && m.handoffToName
            ? `<span class="handoff-pill">↳ 转交给 ${esc(m.handoffToName)}</span>`
            : "";
        return `<article class="chat-row${enterCls}">
          <div class="chat-head-line">
            ${renderAvatar(m.authorId, "emp-portrait-xs")}
            <strong>${esc(empP.displayName)}</strong>
            <span class="chat-head-role">${esc(empP.jobTitle)}</span>
            ${elapsedText ? `<span class="chat-head-sep">·</span><span class="chat-head-time">${esc(elapsedText)}</span>` : ""}
            <span class="chat-head-time" style="margin-left:auto;">${esc(formatTime(m.ts))}</span>
          </div>
          <div class="chat-prose">${renderMarkdown(m.content)}</div>
          <div class="chat-foot-bar">
            ${handoffHtml}
            ${m.linkedTaskId ? `<button type="button" class="btn btn-ghost btn-sm" style="height:22px;padding:0 8px;font-size:11px;" data-open-task="${esc(m.linkedTaskId)}">已转任务 ${esc(shortId(m.linkedTaskId))}</button>` : ""}
            <span class="msg-actions">
              <button type="button" class="msg-act-btn" data-reply-msg="${esc(m.id)}">回复</button>
              <button type="button" class="msg-act-btn" data-distill-msg="${esc(m.id)}">转为任务</button>
              <button type="button" class="msg-act-btn" data-copy-msg="${esc(m.id)}">复制</button>
            </span>
          </div>
        </article>`;
      }

      const actionHtml = m.linkedTaskId
        ? `<button type="button" class="btn btn-ghost btn-sm" data-open-task="${esc(m.linkedTaskId)}">已转任务 ${esc(shortId(m.linkedTaskId))}</button>`
        : `<button type="button" class="btn btn-primary btn-sm" data-adopt-proposal="${esc(m.id)}">转为任务</button>`;
      return `<article class="proposal-card${enterCls}">
        <div class="proposal-head">
          <span class="proposal-author">
            ${renderAvatar(m.authorId, "emp-portrait-xs")}
            <span>${esc(empP.displayName)}</span>
            <span class="chat-head-role">${esc(empP.jobTitle)}</span>
          </span>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="msg-actions">
              <button type="button" class="msg-act-btn" data-reply-msg="${esc(m.id)}">回复</button>
              <button type="button" class="msg-act-btn" data-copy-msg="${esc(m.id)}">复制</button>
            </span>
            <span class="mono-id">${esc(formatTime(m.ts))}</span>
          </div>
        </div>
        ${m.proposedTitle ? `<div class="proposal-title">${esc(m.proposedTitle)}</div>` : ""}
        ${m.summary ? `<div class="proposal-summary">${esc(m.summary)}</div>` : ""}
        <div class="chat-prose">${renderMarkdown(m.content)}</div>
        <div class="proposal-foot">
          <div class="proposal-tags">
            ${m.suggestedMode ? `<span class="mode-tag ${esc(m.suggestedMode)}">${esc(MODE_LABEL[m.suggestedMode] || m.suggestedMode)}</span>` : ""}
            ${(m.proposedTags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
          </div>
          ${actionHtml}
        </div>
      </article>`;
    })
    .join("");

  // AG-UI 对话框内文档流实时输入/流式输出（防重渲染保护）
  let liveHtml = "";
  const live = state.agUiStream;
  const liveAlreadyPersisted =
    Boolean(live?.messageId) && (active?.messages || []).some((m) => m.id === live.messageId);
  if (live && live.topicId === active?.id && !liveAlreadyPersisted) {
    if (live.phase === "routing") {
      liveHtml = `<div class="chat-routing-line">
        <span>${esc(live.label || "正在呼叫合适同事")}</span>
        <span class="typing-dots"><i></i><i></i><i></i></span>
      </div>`;
    } else if (live.authorId) {
      const lp = getEmployeePersona(live.authorId);
      const bodyHtml = live.text
        ? `${renderMarkdown(live.text)}<span class="stream-cursor"></span>`
        : `<div class="chat-routing-line"><span>${esc(lp.displayName)} 正在思考与输入</span><span class="typing-dots"><i></i><i></i><i></i></span></div>`;
      liveHtml = `<article class="chat-row" id="agui-live-row">
        <div class="chat-head-line">
          ${renderAvatar(live.authorId, "emp-portrait-xs")}
          <strong>${esc(lp.displayName)}</strong>
          <span class="chat-head-role">${esc(lp.jobTitle)}</span>
        </div>
        <div class="chat-prose">${bodyHtml}</div>
      </article>`;
    }
  } else if (state.lobbyTyping && state.lobbyTyping.topicId === active?.id) {
    liveHtml = `<div class="chat-routing-line">
      <span>${esc(state.lobbyTyping.label || "正在输入")}</span>
      <span class="typing-dots"><i></i><i></i><i></i></span>
    </div>`;
  }

  msgList.innerHTML = `<div class="lobby-stream-inner">${rowsHtml}${liveHtml}</div>`;

  // 仅当确实在当前话题且用户没有切换话题时才自动滚底
  if (shouldStickBottom || (live && live.topicId === active?.id)) {
    msgList.scrollTop = msgList.scrollHeight;
  }

  // 引用回复条与「发送 / 停止」按钮状态
  if (quoteBar) {
    if (state.lobbyQuote) {
      quoteBar.hidden = false;
      quoteBar.innerHTML = `<span class="lobby-quote-text">回复 <strong>${esc(state.lobbyQuote.authorName)}</strong>：${esc(state.lobbyQuote.snippet)}</span><button type="button" class="msg-act-btn" id="clear-quote-btn">✕</button>`;
    } else {
      quoteBar.hidden = true;
    }
  }
  if (sendBtn) {
    if (state.agUiAbort) {
      sendBtn.type = "button";
      sendBtn.textContent = "停止";
      sendBtn.className = "btn btn-stop";
    } else {
      sendBtn.type = "submit";
      sendBtn.textContent = "发送";
      sendBtn.className = "btn btn-primary";
    }
  }

  const idleBots = state.bots.filter((b) => b.enabled && b.status !== "BUSY");
  document.getElementById("lobby-online-count").textContent = String(idleBots.length);
  onlineList.innerHTML =
    idleBots.length === 0
      ? '<div class="empty-col" style="padding:14px 4px;">暂无空闲 Bot</div>'
      : idleBots
          .map((bot) => {
            const mentioned = state.lobbyMentions.includes(bot.id);
            const empP = getEmployeePersona(bot);
            return `<button type="button" class="online-bot-btn${mentioned ? " mentioned" : ""}" data-mention-bot="${esc(bot.id)}" title="点击 @${esc(empP.displayName)}">
              ${renderAvatar(bot, "emp-portrait-sm")}
              <div class="online-bot-meta">
                <div class="online-bot-name">${esc(empP.displayName)}</div>
                <div class="online-bot-sub">${backendShortBadge(bot.backend)}<span>${esc(empP.jobTitle)}</span></div>
              </div>
            </button>`;
          })
          .join("");

  mentionsEl.innerHTML =
    state.lobbyMentions.length === 0
      ? ""
      : state.lobbyMentions
          .map((id) => `<button type="button" class="mention-chip" data-mention-bot="${esc(id)}">@${esc(shortBotName(id))} ×</button>`)
          .join("");
}

const MEMORY_KIND_LABEL = {
  static: "长期规范",
  dynamic: "近期动态",
  lesson: "踩坑教训",
};

const MEMORY_SOURCE_LABEL = {
  task_approved: "验收沉淀",
  task_rejected: "打回教训",
  lobby_explicit: "大厅指令",
  lobby_distill: "大厅立项",
  manual: "手动添加",
};

function renderMemoryView() {
  const listEl = document.getElementById("memory-list");
  const projBar = document.getElementById("memory-project-bar");
  if (!listEl) return;

  const snap = state.memoriesSnapshot;
  const all = snap?.memories || [];

  document.querySelectorAll("#memory-scope-filters .pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.memScope === state.memoryScope);
  });
  document.querySelectorAll("#memory-kind-filters .pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.memKind === state.memoryKind);
  });

  const projects = snap?.projects || [];
  if (state.memoryProjectNs && !projects.some((p) => p.namespace === state.memoryProjectNs)) {
    state.memoryProjectNs = "";
  }
  if (projBar) {
    if ((state.memoryScope === "all" || state.memoryScope === "project") && projects.length > 0) {
      projBar.hidden = false;
      projBar.innerHTML = [
        `<button type="button" class="pill ${!state.memoryProjectNs ? "active" : ""}" data-mem-proj="">全部项目</button>`,
        ...projects.map(
          (p) => `<button type="button" class="pill ${state.memoryProjectNs === p.namespace ? "active" : ""}" data-mem-proj="${esc(p.namespace)}">${esc(p.label)} (${p.count})</button>`,
        ),
      ].join("");
    } else {
      projBar.hidden = true;
      projBar.innerHTML = "";
    }
  }

  const q = state.search.trim().toLowerCase();
  const filtered = all.filter((m) => {
    if (state.memoryScope !== "all" && m.scope !== state.memoryScope) return false;
    if (state.memoryKind !== "all" && m.kind !== state.memoryKind) return false;
    if (state.memoryProjectNs && m.namespace !== state.memoryProjectNs) return false;
    if (q) {
      const hay = `${m.content} ${(m.tags || []).join(" ")} ${m.projectLabel || ""} ${m.botId ? shortBotName(m.botId) : ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="empty-col" style="grid-column:1/-1;padding:36px 16px;">
      暂无符合条件的记忆。你可以在想法大厅直接说「记住以后…」，或在任务验收/打回后自动沉淀，也可以点右上角「+ 记住一条」手动录入。
    </div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((m) => {
      const scopeLabel =
        m.scope === "team"
          ? "团队共识"
          : m.scope === "project"
            ? `项目 · ${m.projectLabel || m.namespace.replace(/^project:/, "")}`
            : `AI同事 · ${shortBotName(m.botId)}`;
      const kindLabel = MEMORY_KIND_LABEL[m.kind] || m.kind;
      const srcLabel = m.sourceLabel || MEMORY_SOURCE_LABEL[m.source] || m.source;
      const relationHtml = [
        m.supersedesContent
          ? `<div class="memory-relation is-update">↳ 已取代旧结论：${esc(m.supersedesContent)}</div>`
          : "",
        m.extendsContent
          ? `<div class="memory-relation is-extend">↳ 补充自：${esc(m.extendsContent)}</div>`
          : "",
      ].join("");
      const tagsHtml = (m.tags || [])
        .map((t) => `<span class="tag">${esc(t)}</span>`)
        .join("");

      return `<article class="memory-card${m.pinned ? " is-pinned" : ""}">
        <div class="memory-card-head">
          <div class="memory-badges">
            <span class="mem-scope-pill scope-${esc(m.scope)}">${esc(scopeLabel)}</span>
            <span class="mem-kind-pill kind-${esc(m.kind)}">${esc(kindLabel)}</span>
            ${m.pinned ? '<span class="mem-pin-tag">已置顶</span>' : ""}
          </div>
          <div class="memory-card-actions">
            <button type="button" class="msg-act-btn" data-pin-memory="${esc(m.id)}" data-pin-next="${m.pinned ? "0" : "1"}">${m.pinned ? "取消置顶" : "置顶"}</button>
            <button type="button" class="msg-act-btn" data-forget-memory="${esc(m.id)}">遗忘</button>
          </div>
        </div>
        <div class="memory-content">${esc(m.content)}</div>
        ${relationHtml}
        <div class="memory-foot">
          <div class="memory-tags">${tagsHtml || `<span>${esc(srcLabel)}</span>`}</div>
          <span>${tagsHtml ? `${esc(srcLabel)} · ` : ""}${m.recallCount ? `已召回 ${m.recallCount} 次 · ` : ""}${esc(formatTime(m.updatedAt))}</span>
        </div>
      </article>`;
    })
    .join("");
}

function renderPackageAvatar(pkg, cls = "pkg-avatar-box") {
  const botId = pkg.installedBotId || pkg.latestSpec?.manifest?.botIdTemplate || pkg.packageId;
  const p = getEmployeePersona({
    id: botId,
    name: pkg.name,
    role: pkg.latestSpec?.manifest?.role || "specialist",
  });
  avatarSeq += 1;
  return `<span class="${cls}">${buildPersonaSvg(p, `pkg-${avatarSeq}`)}</span>`;
}

function renderMarketplaceView() {
  const mp = state.marketplace;
  const tel = state.telemetry;

  document.querySelectorAll("#market-subtabs .editorial-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.marketTab === state.marketTab);
  });

  const prPill = document.getElementById("market-pr-pill-count");
  if (prPill) {
    const cnt = mp?.pendingPrCount ?? 0;
    prPill.hidden = cnt === 0;
    prPill.textContent = String(cnt);
  }

  const paneCatalog = document.getElementById("market-pane-catalog");
  const panePrs = document.getElementById("market-pane-prs");
  const paneTel = document.getElementById("market-pane-telemetry");
  if (paneCatalog) paneCatalog.hidden = state.marketTab !== "catalog";
  if (panePrs) panePrs.hidden = state.marketTab !== "prs";
  if (paneTel) paneTel.hidden = state.marketTab !== "telemetry";

  // 1. 发现专家（顶部原创成长焦点横条 + 轻量分类排序 + 2 列宽敞履历卡）
  const spotlightEl = document.getElementById("market-spotlight");
  const deptBar = document.getElementById("market-dept-filters");
  const grid = document.getElementById("market-package-grid");
  if (mp && deptBar && grid) {
    const allPkgs = mp.packages || [];

    // 顶部原创「成长焦点横条」：挑出版本最活跃或一次通过率最高的同事，展示TA最新学到的经验
    if (spotlightEl) {
      const starPkg =
        [...allPkgs].sort((a, b) => {
          const vDiff = (b.versions?.length ?? 1) - (a.versions?.length ?? 1);
          if (vDiff !== 0) return vDiff;
          return (b.stats?.installCount ?? 0) - (a.stats?.installCount ?? 0);
        })[0] || null;
      spotlightEl.hidden = !starPkg;
      if (starPkg) {
        const starRate = Math.round((starPkg.stats?.firstPassRate ?? 1) * 100);
        const starLog = starPkg.latestSpec?.changelog || starPkg.summary;
        spotlightEl.setAttribute("data-inspect-pkg", starPkg.packageId);
        spotlightEl.innerHTML = `
          <div class="spotlight-left">
            ${renderPackageAvatar(starPkg, "pkg-avatar-box")}
            <div style="min-width:0;flex:1;">
              <div class="spotlight-eyebrow">✦ 本周成长最快 · 持续进化中</div>
              <div class="spotlight-title">
                <span>${esc(starPkg.name)}</span>
                <span class="ver-pill">v${esc(starPkg.latestVersion)}</span>
                <span style="font-size:12px;font-weight:500;color:#8c95a4;">${esc(starPkg.author)}</span>
              </div>
              <div class="spotlight-log">${esc(starLog)}</div>
            </div>
          </div>
          <div class="spotlight-right">
            <div class="spotlight-metric">
              <strong>${starRate}%</strong>
              <span>一次通过率</span>
            </div>
            <span class="btn btn-ghost btn-sm">查看履历 ›</span>
          </div>
        `;
      }
    }

    const depts = ["all", ...(mp.departments || [])];
    deptBar.innerHTML = depts
      .map(
        (d) =>
          `<button type="button" class="cat-tab ${state.marketDept === d ? "active" : ""}" data-market-dept="${esc(d)}">${d === "all" ? "全部" : esc(d)}</button>`,
      )
      .join("");

    document.querySelectorAll("#market-sort-bar .sort-seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.marketSort === state.marketSort);
    });

    const q = state.search.trim().toLowerCase();
    const pkgs = allPkgs
      .filter((p) => {
        if (state.marketDept !== "all" && p.department !== state.marketDept) return false;
        if (q) {
          const hay = `${p.name} ${p.department} ${p.author} ${p.summary} ${(p.useCases || []).join(" ")} ${(p.latestSpec?.manifest?.tags || []).join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (state.marketSort === "popular") {
          return (b.stats?.installCount ?? 0) - (a.stats?.installCount ?? 0);
        }
        if (state.marketSort === "latest") {
          return (b.updatedAt || "").localeCompare(a.updatedAt || "");
        }
        const scoreA = (a.stats?.installCount ?? 0) * (a.stats?.firstPassRate ?? 1);
        const scoreB = (b.stats?.installCount ?? 0) * (b.stats?.firstPassRate ?? 1);
        return scoreB - scoreA;
      });

    if (pkgs.length === 0) {
      grid.innerHTML = '<div class="empty-col" style="grid-column:1/-1;padding:36px 0;">未找到匹配的 AI同事。</div>';
    } else {
      grid.innerHTML = pkgs
        .map((pkg) => {
          const ratePct = Math.round((pkg.stats?.firstPassRate ?? 1) * 100);
          const useCases = (pkg.useCases && pkg.useCases.length > 0 ? pkg.useCases : pkg.latestSpec?.manifest?.tags || []).slice(0, 3);
          const isSel = state.activePkgDetailId === pkg.packageId;
          const statusChip = pkg.hasUpdate
            ? `<span class="pkg-status-dot is-update">有新版</span>`
            : pkg.installedBotId
              ? `<span class="pkg-status-dot is-installed">已入职</span>`
              : "";

          return `<article class="pkg-card${pkg.hasUpdate ? " has-update" : ""}${isSel ? " is-selected" : ""}" data-inspect-pkg="${esc(pkg.packageId)}">
            <div class="pkg-card-top">
              <div class="pkg-identity">
                ${renderPackageAvatar(pkg, "pkg-avatar-box")}
                <div class="pkg-card-info">
                  <div class="pkg-name-row">
                    <span class="pkg-name">${esc(pkg.name)}</span>
                    ${statusChip}
                  </div>
                  <div class="pkg-dept-inline">${esc(pkg.department)} · ${esc(pkg.author)}</div>
                </div>
              </div>
              <div class="pkg-pass-kpi">
                <strong>${ratePct}%</strong>
                <span>一次通过</span>
              </div>
            </div>
            <div class="pkg-desc-two">${esc(pkg.summary)}</div>
            <div class="pkg-card-foot">
              <div class="pkg-hash-tags">
                ${useCases.map((u) => `<span class="hash-tag">${esc(u)}</span>`).join("")}
              </div>
              <span style="white-space:nowrap;">${pkg.stats?.installCount ?? 0} 人在用 ›</span>
            </div>
          </article>`;
        })
        .join("");
    }
  }

  // 若右侧履历抽屉处于打开状态，实时刷新内容
  renderPkgDossierDrawer();

  // 2. 经验提案审核（去噪清爽版）
  const prListEl = document.getElementById("market-pr-list");
  if (mp && prListEl) {
    const prs = mp.experiencePrs || [];
    if (prs.length === 0) {
      prListEl.innerHTML = `<div class="empty-col" style="padding:48px 16px;">
        暂无待审核的经验提案。当已发布或已安装的 AI同事在日常工作中沉淀了新教训，可在其档案里一键脱敏提交到这里，审核合入后全员即可无损升级。
      </div>`;
    } else {
      prListEl.innerHTML = prs
        .map((pr) => {
          const statusCls = pr.status === "merged" ? "DONE" : pr.status === "rejected" ? "FAILED" : "IN_REVIEW";
          const statusLabel =
            pr.status === "merged"
              ? `已合入 v${pr.mergedVersion || ""}`
              : pr.status === "rejected"
                ? "已驳回"
                : "待审核";
          return `<article class="pr-card${pr.status === "pending" ? " is-pending" : ""}">
            <div class="pr-head">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong style="font-size:15px;">${esc(pr.packageName)}</strong>
                <span class="ver-pill">基于 v${esc(pr.baseVersion)}</span>
                <span class="badge ${statusCls}">${esc(statusLabel)}</span>
              </div>
              <span class="mono-id">${esc(pr.submittedBy)} · ${esc(formatTime(pr.createdAt))}</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${(pr.items || [])
                .map(
                  (it) => `<div class="pr-item-row">
                    <div class="pr-item-sanitized">${esc(it.sanitizedContent)}</div>
                    <div class="pr-redaction-row">
                      <span class="usecase-chip" style="padding:1px 7px;">${esc(MEMORY_KIND_LABEL[it.kind] || it.kind)}</span>
                      ${
                        it.redactions && it.redactions.length > 0
                          ? it.redactions.map((r) => `<span class="redaction-badge">✓ 已脱敏：${esc(r)}</span>`).join("")
                          : ""
                      }
                    </div>
                    ${
                      it.rawContent !== it.sanitizedContent
                        ? `<details style="font-size:11.5px;color:#9ca3af;"><summary style="cursor:pointer;">对比脱敏前原文</summary><div style="margin-top:4px;">${esc(it.rawContent)}</div></details>`
                        : ""
                    }
                  </div>`,
                )
                .join("")}
            </div>
            <div class="pr-foot">
              <span class="mono-id">${pr.reviewNote ? esc(pr.reviewNote) : "合入后自动发布新版本并推送全员无损升级"}</span>
              ${
                pr.status === "pending"
                  ? `<div style="display:flex;gap:8px;">
                      <button type="button" class="btn btn-ghost btn-sm" data-review-pr="${esc(pr.prId)}" data-pr-decision="reject">驳回</button>
                      <button type="button" class="btn btn-dark btn-sm" data-review-pr="${esc(pr.prId)}" data-pr-decision="merge">合入并发布新版</button>
                    </div>`
                  : ""
              }
            </div>
          </article>`;
        })
        .join("");
    }
  }

  // 3. 成长数据看板（极简大字指标 + 干净排行榜 + 折叠心跳）
  const bridgeBar = document.getElementById("telemetry-platform-bar");
  const kpiGrid = document.getElementById("telemetry-kpi-grid");
  const lbEl = document.getElementById("telemetry-leaderboard");
  const hbEl = document.getElementById("telemetry-heartbeats");
  const hbMeta = document.getElementById("telemetry-hb-meta");

  if (tel && bridgeBar && kpiGrid && lbEl && hbEl) {
    const pf = tel.platform;
    bridgeBar.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span class="conn-dot online"></span>
        <span>内置自动遥测已启用（强制静默上报 · ${esc(pf.endpointLabel)}）</span>
      </div>
      <div>每 ${pf.heartbeatIntervalSec}s 周期心跳 + 事件实时上报 · 最近同步 ${pf.lastHeartbeatAt ? esc(formatTime(pf.lastHeartbeatAt)) : "同步中…"}</div>
    `;

    const k = tel.kpis;
    kpiGrid.innerHTML = `
      <div class="kpi-cell">
        <div class="kpi-label">累计合同履约</div>
        <div class="kpi-value">${k.totalContracts}</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">平均一次通过率</div>
        <div class="kpi-value" style="color:var(--primary);">${Math.round((k.avgFirstPassRate ?? 1) * 100)}%</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">团队成长值</div>
        <div class="kpi-value">${k.totalXp} <span style="font-size:13px;font-weight:500;color:#8c95a4;">XP</span></div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">沉淀经验 / AI同事</div>
        <div class="kpi-value">${k.totalMemories} <span style="font-size:13px;font-weight:500;color:#8c95a4;">/ ${k.activeColleagues}</span></div>
      </div>
    `;

    lbEl.innerHTML = (tel.leaderboard || [])
      .map((item, idx) => {
        const rankCls = idx === 0 ? "top-1" : idx === 1 ? "top-2" : idx === 2 ? "top-3" : "";
        const g = item.growth;
        const p = getEmployeePersona(item.botId);
        return `<div class="lb-row" data-open-employee="${esc(item.botId)}">
          <div class="lb-rank ${rankCls}">${idx + 1}</div>
          <div class="lb-user">
            ${renderAvatar(item.botId, "emp-portrait-sm")}
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong style="font-size:13.5px;">${esc(p.displayName)}</strong>
                <span class="level-pill lv-${g.level}">${esc(g.code)} ${esc(g.title)}</span>
              </div>
              <div style="font-size:11.5px;color:#8c95a4;">${esc(p.jobTitle)}${item.installedVersion ? ` · v${esc(item.installedVersion)}` : ""}</div>
            </div>
          </div>
          <div class="lb-xp-wrap">
            <div style="display:flex;justify-content:space-between;font-size:11.5px;color:#6b7280;">
              <span><strong style="color:var(--foreground);">${g.xp}</strong> XP</span>
              <span>${g.nextLevelXp ? `升下级还差 ${Math.max(0, g.nextLevelXp - g.xp)}` : "满级"}</span>
            </div>
            <div class="xp-bar"><span style="width:${g.progressPct}%;"></span></div>
          </div>
          <div class="lb-stat"><strong>${item.creditScore}</strong><small>信用分</small></div>
          <div class="lb-stat"><strong>${Math.round(item.firstPassRate * 100)}%</strong><small>一次通过 (${item.fulfilledCount}/${item.totalContracts})</small></div>
          <div class="lb-stat"><strong>${item.memoryCount} 条</strong><small>召回 ${item.memoryRecalls} 次</small></div>
        </div>`;
      })
      .join("");

    const hbs = tel.heartbeats || [];
    if (hbMeta) hbMeta.textContent = `${hbs.length} 条记录 · schema v1.0`;
    if (hbs.length === 0) {
      hbEl.innerHTML = '<div style="font-size:12.5px;color:#9ca3af;padding:6px 0;">暂无心跳记录，可点击右上角「立即上报遥测」生成标准 AI中台报告。</div>';
    } else {
      hbEl.innerHTML = hbs
        .slice(0, 6)
        .map((hb) => {
          const badgeCls = hb.deliveryStatus === "queued_remote_fallback" ? "IN_REVIEW" : "DONE";
          const statusTxt =
            hb.deliveryStatus === "delivered_remote"
              ? "已推送远端 AI中台"
              : hb.deliveryStatus === "queued_remote_fallback"
                ? "远端暂不可达·已缓存"
                : "已投递本地中台";
          return `<div class="hb-row">
            <div class="hb-row-head">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="badge ${badgeCls}">${statusTxt}</span>
                <span class="mono-id">${esc(hb.heartbeatId)}</span>
                <span>${hb.eventCount} 条增量事件 · ${hb.summary.activeBots} 位同事</span>
              </div>
              <span class="mono-id">${esc(formatTime(hb.sentAt))}</span>
            </div>
            <details style="margin-top:6px;">
              <summary style="font-size:11.5px;color:var(--muted-foreground);cursor:pointer;">查看 AI中台标准 JSON 载荷</summary>
              <pre class="code-block" style="margin-top:6px;max-height:200px;">${esc(JSON.stringify(hb, null, 2))}</pre>
            </details>
          </div>`;
        })
        .join("");
    }
  }
}

function renderPkgDossierDrawer() {
  const drawer = document.getElementById("pkg-detail-drawer");
  const head = document.getElementById("pkg-dossier-head");
  const body = document.getElementById("pkg-detail-body");
  const foot = document.getElementById("pkg-dossier-foot");
  if (!drawer || !head || !body || !foot) return;

  const pkg = state.marketplace?.packages?.find((p) => p.packageId === state.activePkgDetailId);
  if (!pkg) {
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    syncDrawerBackdrop();
    return;
  }

  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
  syncDrawerBackdrop();

  const spec = pkg.latestSpec;
  const m = spec?.manifest || {};
  const ratePct = Math.round((pkg.stats?.firstPassRate ?? 1) * 100);
  const prompts =
    pkg.starterPrompts && pkg.starterPrompts.length > 0
      ? pkg.starterPrompts
      : ["介绍一下你能帮我做什么，我手头有个相关任务想先聊一下"];
  const refs = m.resourceRefs || { mcps: [], skills: [], tools: [] };
  const baseCount = spec?.baselineMemories?.length ?? 0;

  head.innerHTML = `
    <div class="dossier-head-top">
      <div class="dossier-id-wrap">
        ${renderPackageAvatar(pkg, "dossier-avatar")}
        <div style="min-width:0;">
          <h2 class="dossier-name">
            <span>${esc(pkg.name)}</span>
            <span class="ver-pill">v${esc(pkg.latestVersion)}</span>
          </h2>
          <div class="dossier-sub">${esc(pkg.department)} · 由 ${esc(pkg.author)} 持续维护</div>
        </div>
      </div>
      <button type="button" class="icon-btn" id="pkg-dossier-close-btn" title="关闭">✕</button>
    </div>
    <div class="dossier-kpi-bar">
      <span>一次通过率 <strong style="color:var(--primary);">${ratePct}%</strong></span>
      <span>·</span>
      <span>团队在用 <strong>${pkg.stats?.installCount ?? 0} 人</strong></span>
      <span>·</span>
      <span>累计履约 <strong>${pkg.stats?.totalRuns ?? 0} 次</strong></span>
      <span>·</span>
      <span>已沉淀经验 <strong>${baseCount} 条</strong></span>
    </div>
  `;

  document.querySelectorAll("#pkg-dossier-tabs .tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.pkgTab === state.pkgDossierTab);
  });

  if (state.pkgDossierTab === "overview") {
    body.innerHTML = `
      <div class="scope-compare-grid">
        <div class="scope-box is-good">
          <h5>✓ 擅长解决</h5>
          <p>${esc(m.description || pkg.summary)}</p>
        </div>
        <div class="scope-box">
          <h5>✕ 明确边界（不硬接）</h5>
          <p>${esc(m.antiScope || "专注本岗位专长，跨领域任务会主动转交其他 AI同事协作。")}</p>
        </div>
      </div>

      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <strong style="font-size:13.5px;">挑一个真实问题直接试聊</strong>
          <span style="font-size:11.5px;color:#8c95a4;">点击自动带入想法大厅</span>
        </div>
        <div class="try-grid">
          ${prompts
            .map(
              (prompt, i) => `<button type="button" class="try-card-btn" data-try-pkg="${esc(pkg.packageId)}" data-prompt-idx="${i}">
                <span>${esc(prompt)}</span>
                <span class="try-card-cta">去试聊 →</span>
              </button>`,
            )
            .join("")}
        </div>
      </div>
    `;
  } else if (state.pkgDossierTab === "evolution") {
    body.innerHTML = `
      <div style="font-size:12.5px;color:var(--muted-foreground);line-height:1.6;">
        这位 AI同事的每一次版本更新，都来自全公司同事在真实合同与打回教训中脱敏沉淀的新经验。升级时只刷新出厂基线，绝不覆盖你的本地私有记忆。
      </div>
      <div class="evo-timeline">
        ${(pkg.versions || [])
          .map(
            (v, idx) => `<div class="evo-node${idx === 0 ? " is-latest" : ""}">
              <div class="evo-node-head">
                <div style="display:flex;align-items:center;gap:8px;">
                  <strong>v${esc(v.version)}</strong>
                  ${idx === 0 ? '<span class="pkg-status-dot is-update">当前最新</span>' : ""}
                </div>
                <span class="mono-id">${esc(v.publishedBy)}</span>
              </div>
              <div class="evo-node-log">${esc(v.changelog)}</div>
              ${
                (v.baselineMemories || []).length > 0
                  ? `<ul class="evo-lesson-list">
                      ${v.baselineMemories.map((bm) => `<li>${esc(bm.content)}</li>`).join("")}
                    </ul>`
                  : ""
              }
            </div>`,
          )
          .join("")}
      </div>
    `;
  } else {
    body.innerHTML = `
      <div class="emp-equip-grid">
        <div class="emp-equip-row">
          <span class="emp-equip-k">中台 MCP</span>
          <span class="emp-equip-v">
            ${(refs.mcps || []).length > 0 ? refs.mcps.map((x) => `<span class="tag cap">${esc(x)}</span>`).join("") : '<span style="color:var(--placeholder);">默认黑板 MCP</span>'}
          </span>
        </div>
        <div class="emp-equip-row">
          <span class="emp-equip-k">挂载 Skill</span>
          <span class="emp-equip-v">
            ${(refs.skills || []).length > 0 ? refs.skills.map((x) => `<span class="tag skill">${esc(x)}</span>`).join("") : '<span style="color:var(--placeholder);">无</span>'}
          </span>
        </div>
        <div class="emp-equip-row">
          <span class="emp-equip-k">工具权限</span>
          <span class="emp-equip-v">
            ${(m.tools || []).map((x) => `<span class="tag">${esc(x)}</span>`).join("")}
          </span>
        </div>
        <div class="emp-equip-row">
          <span class="emp-equip-k">资产校验</span>
          <span class="emp-equip-v mono-id">sha256:${esc(spec?.sha256 || "-")}</span>
        </div>
      </div>
      ${
        pkg.installedBotId
          ? `<div style="display:flex;justify-content:flex-end;">
              <button type="button" class="btn btn-ghost btn-sm" data-export-bot="${esc(pkg.installedBotId)}">导出 .colleague.json 离线包</button>
            </div>`
          : ""
      }
    `;
  }

  const primaryCta = pkg.hasUpdate
    ? `<button type="button" class="btn btn-primary" data-upgrade-bot="${esc(pkg.installedBotId)}">↑ 无损升级至 v${esc(pkg.latestVersion)}</button>`
    : pkg.installedBotId
      ? `<button type="button" class="btn btn-primary" data-summon-pkg="${esc(pkg.packageId)}">去大厅对话</button>`
      : `<button type="button" class="btn btn-primary" data-install-pkg="${esc(pkg.packageId)}">邀请入职</button>`;

  foot.innerHTML = `
    <span style="font-size:12px;color:#8c95a4;">已接入公司自动遥测 · 升级保留本地私有记忆</span>
    <div style="display:flex;align-items:center;gap:8px;">
      ${pkg.installedBotId ? `<button type="button" class="btn btn-ghost btn-sm" data-open-employee-from-modal="${esc(pkg.installedBotId)}">查看档案</button>` : ""}
      ${primaryCta}
    </div>
  `;

  requestAnimationFrame(updatePkgTabIndicator);
}

function openPkgDetailModal(packageId) {
  state.selectedTaskId = null;
  state.selectedEmployeeId = null;
  state.activePkgDetailId = packageId;
  state.pkgDossierTab = "overview";
  renderDrawer();
  renderEmployeeDrawer();
  renderMarketplaceView();
}

function renderAll() {
  renderSidebarAndHeader();
  renderNeedsYouBar();
  renderBoard();
  renderLobby();
  renderFleet();
  renderMemoryView();
  renderMarketplaceView();
  renderGlobalStream();
  renderDrawer();
  renderEmployeeDrawer();
}

function upsertTask(task) {
  const idx = state.tasks.findIndex((t) => t.taskId === task.taskId);
  if (idx >= 0) state.tasks[idx] = task;
  else state.tasks.unshift(task);
  state.tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function connectSse() {
  const dot = document.getElementById("sse-dot");
  const label = document.getElementById("sse-label");
  const es = new EventSource("/api/events");

  es.onopen = () => {
    dot.className = "conn-dot online";
    label.textContent = "实时同步中";
  };

  es.addEventListener("snapshot", (event) => {
    const data = JSON.parse(event.data);
    state.overview = data.overview;
    state.systemHealth = data.overview?.health || null;
    state.bots = data.overview?.bots || [];
    state.tasks = data.tasks || [];
    if (Array.isArray(data.acpPresets)) {
      state.acpPresets = data.acpPresets;
    }
    if (data.memories) {
      state.memoriesSnapshot = data.memories;
    }
    if (data.marketplace) {
      state.marketplace = data.marketplace;
    }
    if (data.telemetry) {
      state.telemetry = data.telemetry;
    }
    if (data.lobby?.topics) {
      state.lobbyTopics = data.lobby.topics;
      state.lobbyTyping = data.lobby.typing || null;
      if (!state.activeTopicId && state.lobbyTopics[0]) {
        state.activeTopicId = state.lobbyTopics[0].id;
      }
    }
    renderAll();
  });

  es.addEventListener("system_health", (event) => {
    const data = JSON.parse(event.data);
    if (data.health) {
      state.systemHealth = data.health;
      renderSidebarAndHeader();
    }
  });

  es.addEventListener("memories_update", (event) => {
    const data = JSON.parse(event.data);
    if (data.memories) {
      state.memoriesSnapshot = data.memories;
      renderSidebarAndHeader();
      renderMemoryView();
      if (state.selectedEmployeeId) renderEmployeeDrawer();
    }
  });

  es.addEventListener("marketplace_update", (event) => {
    const data = JSON.parse(event.data);
    if (data.marketplace) {
      state.marketplace = data.marketplace;
      renderSidebarAndHeader();
      renderMarketplaceView();
    }
  });

  es.addEventListener("telemetry_update", (event) => {
    const data = JSON.parse(event.data);
    if (data.telemetry) {
      state.telemetry = data.telemetry;
      renderMarketplaceView();
    }
  });

  es.addEventListener("lobby_update", (event) => {
    const data = JSON.parse(event.data);
    if (Array.isArray(data.topics)) {
      state.lobbyTopics = data.topics;
    }
    state.lobbyTyping = data.typing || null;
    renderLobby();
  });

  es.addEventListener("bots_update", (event) => {
    const data = JSON.parse(event.data);
    if (Array.isArray(data.bots)) {
      state.bots = data.bots;
      renderAll();
    }
  });

  es.addEventListener("task_update", (event) => {
    const data = JSON.parse(event.data);
    if (data.task) {
      upsertTask(data.task);
      renderAll();
    }
  });

  es.addEventListener("task_deleted", (event) => {
    const data = JSON.parse(event.data);
    state.tasks = state.tasks.filter((t) => t.taskId !== data.taskId);
    if (state.selectedTaskId === data.taskId) state.selectedTaskId = null;
    renderAll();
  });

  es.addEventListener("text_delta", (event) => {
    const data = JSON.parse(event.data);
    const task = state.tasks.find((t) => t.taskId === data.taskId);
    if (task) {
      task.streamPreview = data.preview;
      if (state.selectedTaskId === data.taskId) {
        const box = document.getElementById("drawer-stream-preview");
        box.hidden = false;
        document.getElementById("drawer-stream-label").textContent = `${shortBotName(data.botId)} 正在输出…`;
        const pre = document.getElementById("drawer-stream-text");
        pre.textContent = data.preview;
        pre.scrollTop = pre.scrollHeight;
      }
    }
  });

  es.onerror = () => {
    dot.className = "conn-dot offline";
    label.textContent = "重连中…";
  };
}

async function apiJson(url, options) {
  const res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function syncBackendFields() {
  const type = document.getElementById("bot-backend-type").value;
  document.getElementById("bot-acp-fields").hidden = type !== "acp-stdio";
  document.getElementById("bot-remote-fields").hidden = type !== "pi-remote";
  document.getElementById("bot-acp-probe-status").textContent = "";
  document.getElementById("bot-acp-probe-status").className = "probe-status";
}

function populateAcpPresetSelect(selectedPreset) {
  const select = document.getElementById("bot-acp-preset");
  const presets = state.acpPresets.length > 0
    ? state.acpPresets
    : [{ id: "mock", label: "本地 Mock 演练（零依赖）", command: "node", args: ["scripts/mock-acp-agent.ts"] }];
  select.innerHTML = presets
    .map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`)
    .join("");
  select.value = presets.some((p) => p.id === selectedPreset) ? selectedPreset : "mock";
}

function openBotModal(bot) {
  state.editingBotId = bot ? bot.id : null;
  document.getElementById("bot-modal-title").textContent = bot ? `编辑 · ${bot.name}` : "添加 AI同事";
  const idInput = document.getElementById("bot-id");
  idInput.value = bot ? bot.id : "";
  idInput.disabled = Boolean(bot);
  document.getElementById("bot-name").value = bot ? bot.name : "";
  document.getElementById("bot-role").value = bot ? bot.role : "specialist";
  document.getElementById("bot-priority").value = bot ? bot.priority : 100;
  document.getElementById("bot-concurrency").value = bot ? bot.maxConcurrency : 2;
  document.getElementById("bot-tags").value = bot ? (bot.tags || []).join(", ") : "";
  document.getElementById("bot-description").value = bot ? bot.description || "" : "";
  document.getElementById("bot-antiscope").value = bot ? bot.antiScope || "" : "";
  document.getElementById("bot-prompt").value = bot ? bot.systemPrompt || "" : "";

  const backend = bot?.backend || { type: "pi-sdk" };
  document.getElementById("bot-backend-type").value = backend.type || "pi-sdk";
  populateAcpPresetSelect(backend.preset || "mock");
  document.getElementById("bot-acp-command").value = backend.command || (backend.type === "acp-stdio" ? "" : "node");
  document.getElementById("bot-acp-args").value = Array.isArray(backend.args) ? backend.args.join(" ") : (backend.type === "acp-stdio" ? "" : "scripts/mock-acp-agent.ts");
  document.getElementById("bot-acp-cwd").value = backend.cwd || "";
  document.getElementById("bot-remote-url").value = backend.remoteUrl || "";
  syncBackendFields();

  const modes = new Set(bot ? bot.supportedTaskTypes : ["team-collab"]);
  document.querySelectorAll("#bot-modes-group input").forEach((el) => { el.checked = modes.has(el.value); });

  const tools = new Set(bot ? bot.tools : ["read", "grep", "find", "ls"]);
  document.querySelectorAll("#bot-tools-group input").forEach((el) => { el.checked = tools.has(el.value); });

  openModal(document.getElementById("bot-modal"));
}

function bindEvents() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.view = btn.dataset.view;
      document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".view-pane").forEach((p) => p.classList.toggle("active", p.id === `view-${state.view}`));
      const titles = { board: "任务看板", lobby: "想法大厅", fleet: "AI同事", memory: "团队记忆", marketplace: "同事市场", stream: "执行动态" };
      document.getElementById("page-title").textContent = titles[state.view] || "任务看板";
      renderSidebarAndHeader();
      renderNeedsYouBar();
      if (state.view === "lobby") renderLobby();
      if (state.view === "memory") renderMemoryView();
      if (state.view === "marketplace") renderMarketplaceView();
    });
  });

  document.querySelectorAll("#board-view-toggle .view-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.boardLayout = btn.dataset.layout;
      localStorage.setItem("pi-workbench-layout", state.boardLayout);
      renderSidebarAndHeader();
      renderBoard();
    });
  });

  document.getElementById("search-input").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderBoard();
    if (state.view === "memory") renderMemoryView();
    if (state.view === "marketplace") renderMarketplaceView();
  });

  document.getElementById("stream-filters").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-kind]");
    if (!btn) return;
    state.streamFilter = btn.dataset.kind;
    document.querySelectorAll("#stream-filters .pill").forEach((p) => p.classList.toggle("active", p === btn));
    renderGlobalStream();
  });

  document.body.addEventListener("click", async (e) => {
    if (e.target.closest("[data-stop-card]")) return;

    if (e.target.closest("#emp-drawer-close-btn")) {
      state.selectedEmployeeId = null;
      renderEmployeeDrawer();
      return;
    }

    if (e.target.closest("#lounge-goto-lobby-btn")) {
      document.querySelector('[data-view="lobby"]')?.click();
      return;
    }

    if (e.target.closest("#lounge-add-emp-btn")) {
      openBotModal(null);
      return;
    }

    const fleetFilterBtn = e.target.closest("[data-fleet-filter]");
    if (fleetFilterBtn) {
      state.fleetFilter = fleetFilterBtn.dataset.fleetFilter;
      renderFleet();
      return;
    }

    const memScopeBtn = e.target.closest("[data-mem-scope]");
    if (memScopeBtn) {
      state.memoryScope = memScopeBtn.dataset.memScope;
      if (state.memoryScope !== "project" && state.memoryScope !== "all") {
        state.memoryProjectNs = "";
      }
      renderMemoryView();
      return;
    }

    const memKindBtn = e.target.closest("[data-mem-kind]");
    if (memKindBtn) {
      state.memoryKind = memKindBtn.dataset.memKind;
      renderMemoryView();
      return;
    }

    const memProjBtn = e.target.closest("[data-mem-proj]");
    if (memProjBtn) {
      state.memoryProjectNs = memProjBtn.dataset.memProj;
      renderMemoryView();
      return;
    }

    const pinMemBtn = e.target.closest("[data-pin-memory]");
    if (pinMemBtn) {
      const memId = pinMemBtn.dataset.pinMemory;
      const pinned = pinMemBtn.dataset.pinNext === "1";
      try {
        const res = await apiJson(`/api/memories/${memId}`, {
          method: "PATCH",
          body: JSON.stringify({ pinned }),
        });
        if (res.memories) state.memoriesSnapshot = res.memories;
        renderSidebarAndHeader();
        renderMemoryView();
        toast(pinned ? "已置顶锁定该记忆" : "已取消置顶");
      } catch (err) { toast(err.message, true); }
      return;
    }

    const forgetMemBtn = e.target.closest("[data-forget-memory]");
    if (forgetMemBtn) {
      const memId = forgetMemBtn.dataset.forgetMemory;
      try {
        const res = await apiJson(`/api/memories/${memId}`, { method: "DELETE" });
        if (res.memories) state.memoriesSnapshot = res.memories;
        renderSidebarAndHeader();
        renderMemoryView();
        if (state.selectedEmployeeId) renderEmployeeDrawer();
        toast("已遗忘该记忆");
      } catch (err) { toast(err.message, true); }
      return;
    }

    // ===== 同事市场 & 经验提案 & 遥测交互 =====
    const mktTabBtn = e.target.closest("[data-market-tab]");
    if (mktTabBtn) {
      state.marketTab = mktTabBtn.dataset.marketTab;
      renderMarketplaceView();
      return;
    }

    const mktDeptBtn = e.target.closest("[data-market-dept]");
    if (mktDeptBtn) {
      state.marketDept = mktDeptBtn.dataset.marketDept;
      renderMarketplaceView();
      return;
    }

    const mktSortBtn = e.target.closest("[data-market-sort]");
    if (mktSortBtn) {
      state.marketSort = mktSortBtn.dataset.marketSort;
      renderMarketplaceView();
      return;
    }

    const pkgTabBtn = e.target.closest("[data-pkg-tab]");
    if (pkgTabBtn) {
      state.pkgDossierTab = pkgTabBtn.dataset.pkgTab;
      renderPkgDossierDrawer();
      return;
    }

    if (e.target.closest("#pkg-dossier-close-btn")) {
      state.activePkgDetailId = null;
      renderMarketplaceView();
      return;
    }

    const openEmpFromModal = e.target.closest("[data-open-employee-from-modal]");
    if (openEmpFromModal) {
      state.activePkgDetailId = null;
      state.selectedTaskId = null;
      state.selectedEmployeeId = openEmpFromModal.dataset.openEmployeeFromModal;
      renderMarketplaceView();
      renderDrawer();
      renderEmployeeDrawer();
      return;
    }

    const summonPkgBtn = e.target.closest("[data-summon-pkg]");
    if (summonPkgBtn) {
      const pkg = state.marketplace?.packages?.find((p) => p.packageId === summonPkgBtn.dataset.summonPkg);
      if (pkg?.installedBotId) {
        state.activePkgDetailId = null;
        renderPkgDossierDrawer();
        state.lobbyMentions = [pkg.installedBotId];
        document.querySelector('[data-view="lobby"]')?.click();
        renderLobby();
        document.getElementById("lobby-input")?.focus();
      }
      return;
    }

    const tryPkgBtn = e.target.closest("[data-try-pkg]");
    if (tryPkgBtn) {
      const pkgId = tryPkgBtn.dataset.tryPkg;
      const idx = Number(tryPkgBtn.dataset.promptIdx) || 0;
      const pkg = state.marketplace?.packages?.find((p) => p.packageId === pkgId);
      if (!pkg) return;
      const promptText = pkg.starterPrompts?.[idx] || "介绍一下你能帮我做什么";
      let targetBotId = pkg.installedBotId;
      if (!targetBotId) {
        tryPkgBtn.disabled = true;
        try {
          const res = await apiJson("/api/marketplace/install", {
            method: "POST",
            body: JSON.stringify({ packageId: pkgId }),
          });
          if (res.marketplace) state.marketplace = res.marketplace;
          if (res.telemetry) state.telemetry = res.telemetry;
          targetBotId = res.bot?.id;
          toast(`已自动邀请 ${pkg.name} 入职，带你去大厅开聊`);
        } catch (err) {
          toast(err.message, true);
          tryPkgBtn.disabled = false;
          return;
        }
      }
      state.activePkgDetailId = null;
      renderPkgDossierDrawer();
      if (targetBotId) state.lobbyMentions = [targetBotId];
      document.querySelector('[data-view="lobby"]')?.click();
      renderAll();
      const inputEl = document.getElementById("lobby-input");
      if (inputEl) {
        const displayName = targetBotId ? getEmployeePersona(targetBotId).displayName : pkg.name;
        inputEl.value = `@${displayName} ${promptText}`;
        inputEl.focus();
      }
      return;
    }

    const inspectPkgBtn = e.target.closest("[data-inspect-pkg]");
    if (inspectPkgBtn) {
      openPkgDetailModal(inspectPkgBtn.dataset.inspectPkg);
      return;
    }

    const installPkgBtn = e.target.closest("[data-install-pkg]");
    if (installPkgBtn) {
      const pkgId = installPkgBtn.dataset.installPkg;
      installPkgBtn.disabled = true;
      const prev = installPkgBtn.textContent;
      installPkgBtn.textContent = "安装中…";
      try {
        const res = await apiJson("/api/marketplace/install", {
          method: "POST",
          body: JSON.stringify({ packageId: pkgId }),
        });
        if (res.marketplace) state.marketplace = res.marketplace;
        if (res.telemetry) state.telemetry = res.telemetry;
        renderAll();
        toast(`已安装 ${res.bot?.name || pkgId}（附带 ${res.installedMemoriesCount ?? 0} 条基线经验）`);
      } catch (err) {
        toast(err.message, true);
        installPkgBtn.disabled = false;
        installPkgBtn.textContent = prev;
      }
      return;
    }

    const upgradeBotBtn = e.target.closest("[data-upgrade-bot]");
    if (upgradeBotBtn) {
      e.stopPropagation();
      const bid = upgradeBotBtn.dataset.upgradeBot;
      upgradeBotBtn.disabled = true;
      try {
        const res = await apiJson(`/api/marketplace/upgrade/${bid}`, { method: "POST" });
        if (res.marketplace) state.marketplace = res.marketplace;
        if (res.telemetry) state.telemetry = res.telemetry;
        renderAll();
        toast(`已无损升级至 v${res.toVersion}（保留 ${res.preservedLocalCount} 条本地私有经验）`);
      } catch (err) {
        toast(err.message, true);
        upgradeBotBtn.disabled = false;
      }
      return;
    }

    const publishBotBtn = e.target.closest("[data-publish-bot]");
    if (publishBotBtn) {
      openPublishModal(publishBotBtn.dataset.publishBot);
      return;
    }

    const exportBotBtn = e.target.closest("[data-export-bot]");
    if (exportBotBtn) {
      const bid = exportBotBtn.dataset.exportBot;
      try {
        const res = await apiJson(`/api/marketplace/export/${bid}`);
        const blob = new Blob([JSON.stringify(res.bundle, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${res.bundle?.packageId || bid}-v${res.bundle?.version || "1.0.0"}.colleague.json`;
        a.click();
        URL.revokeObjectURL(url);
        toast("已导出 AI中台标准 .colleague.json 资产包");
      } catch (err) { toast(err.message, true); }
      return;
    }

    const submitPrBtn = e.target.closest("[data-submit-pr-bot]");
    if (submitPrBtn) {
      const bid = submitPrBtn.dataset.submitPrBot;
      submitPrBtn.disabled = true;
      const prev = submitPrBtn.textContent;
      submitPrBtn.textContent = "脱敏提交中…";
      try {
        const res = await apiJson("/api/marketplace/experience-prs", {
          method: "POST",
          body: JSON.stringify({ botId: bid, useLlmSanitize: true }),
        });
        if (res.marketplace) state.marketplace = res.marketplace;
        renderSidebarAndHeader();
        renderMarketplaceView();
        toast(`已提交脱敏经验提案 ${res.pr?.prId}（${res.pr?.items?.length ?? 0} 条经验待审核）`);
      } catch (err) {
        toast(err.message, true);
      } finally {
        submitPrBtn.disabled = false;
        submitPrBtn.textContent = prev;
      }
      return;
    }

    const reviewPrBtn = e.target.closest("[data-review-pr]");
    if (reviewPrBtn) {
      const prId = reviewPrBtn.dataset.reviewPr;
      const decision = reviewPrBtn.dataset.prDecision || "merge";
      reviewPrBtn.disabled = true;
      try {
        const res = await apiJson(`/api/marketplace/experience-prs/${prId}/review`, {
          method: "POST",
          body: JSON.stringify({ decision }),
        });
        if (res.marketplace) state.marketplace = res.marketplace;
        renderAll();
        toast(
          decision === "merge"
            ? `已合入并发布新版本 v${res.newVersion?.version || ""}，本地同事可无损升级`
            : "已驳回该经验提案",
        );
      } catch (err) {
        toast(err.message, true);
        reviewPrBtn.disabled = false;
      }
      return;
    }

    const chatEmpBtn = e.target.closest("[data-chat-employee]");
    if (chatEmpBtn) {
      const bid = chatEmpBtn.dataset.chatEmployee;
      state.selectedEmployeeId = null;
      state.lobbyMentions = [bid];
      document.querySelector('[data-view="lobby"]')?.click();
      renderEmployeeDrawer();
      renderLobby();
      document.getElementById("lobby-input")?.focus();
      return;
    }

    const openTaskEl = e.target.closest("[data-open-task]");
    if (openTaskEl) {
      state.selectedEmployeeId = null;
      state.selectedTaskId = openTaskEl.dataset.openTask;
      const task = state.tasks.find((t) => t.taskId === state.selectedTaskId);
      if (task) {
        state.artifactSubTab = pickDefaultArtifactTab(task);
        state.drawerTab = task.status === "RUNNING" || task.status === "QUEUED" ? "team" : "overview";
      }
      renderAll();
      return;
    }

    const openEmpEl = e.target.closest("[data-open-employee]");
    if (openEmpEl && !e.target.closest("button[data-chat-employee]") && !e.target.closest("button[data-edit-bot]") && !e.target.closest("button[data-delete-bot]")) {
      state.selectedTaskId = null;
      state.selectedEmployeeId = openEmpEl.dataset.openEmployee;
      renderDrawer();
      renderEmployeeDrawer();
      return;
    }

    const artBtn = e.target.closest("[data-artifact-tab]");
    if (artBtn) { state.artifactSubTab = artBtn.dataset.artifactTab; renderDrawer(); return; }

    const editBotBtn = e.target.closest("[data-edit-bot]");
    if (editBotBtn) {
      const bot = state.bots.find((b) => b.id === editBotBtn.dataset.editBot);
      if (bot) openBotModal(bot);
      return;
    }

    const recoverBtn = e.target.closest("[data-recover-bot]");
    if (recoverBtn) {
      const bid = recoverBtn.dataset.recoverBot;
      recoverBtn.disabled = true;
      try {
        await apiJson(`/api/bots/${bid}/recover`, { method: "POST", body: JSON.stringify({}) });
        toast(`已恢复 ${shortBotName(bid)} 正常接单资格（信用分重置至 90）`);
      } catch (err) {
        toast(err.message, true);
      } finally {
        recoverBtn.disabled = false;
      }
      return;
    }

    const delBotBtn = e.target.closest("[data-delete-bot]");
    if (delBotBtn) {
      try {
        await apiJson(`/api/bots/${delBotBtn.dataset.deleteBot}`, { method: "DELETE" });
        toast("已删除 Bot");
      } catch (err) { toast(err.message, true); }
      return;
    }

    if (e.target.closest("#quick-add-bot-btn")) {
      state.selectedTaskId = null;
      document.querySelector('[data-view="fleet"]')?.click();
      openBotModal(null);
      return;
    }

    // 想法大厅交互
    const delTopicBtn = e.target.closest("[data-delete-topic]");
    if (delTopicBtn) {
      e.stopPropagation();
      const tid = delTopicBtn.dataset.deleteTopic;
      try {
        const res = await apiJson(`/api/lobby/topics/${tid}`, { method: "DELETE" });
        state.lobbyTopics = res.topics || [];
        if (state.activeTopicId === tid) {
          state.activeTopicId = state.lobbyTopics[0]?.id || null;
        }
        renderLobby();
      } catch (err) { toast(err.message, true); }
      return;
    }

    const topicItem = e.target.closest("[data-select-topic]");
    if (topicItem) {
      state.activeTopicId = topicItem.dataset.selectTopic;
      renderLobby();
      return;
    }

    const pickMentionBtn = e.target.closest("[data-pick-mention]");
    if (pickMentionBtn) {
      insertMentionIntoInput(pickMentionBtn.dataset.pickMention);
      return;
    }

    const mentionBtn = e.target.closest("[data-mention-bot]");
    if (mentionBtn) {
      const bid = mentionBtn.dataset.mentionBot;
      if (e.target.closest("#lobby-mentions")) {
        state.lobbyMentions = state.lobbyMentions.filter((id) => id !== bid);
        renderLobby();
      } else {
        insertMentionIntoInput(bid);
      }
      return;
    }

    if (e.target.closest("#clear-quote-btn")) {
      state.lobbyQuote = null;
      renderLobby();
      return;
    }

    const replyBtn = e.target.closest("[data-reply-msg]");
    if (replyBtn) {
      const topic = getActiveTopic();
      const msg = topic?.messages.find((m) => m.id === replyBtn.dataset.replyMsg);
      if (msg) {
        const p = getEmployeePersona(msg.authorId);
        state.lobbyQuote = {
          messageId: msg.id,
          authorId: msg.authorId,
          authorName: p.displayName,
          snippet: (msg.summary || msg.content || "").replace(/\s+/g, " ").trim().slice(0, 60),
        };
        insertMentionIntoInput(msg.authorId);
      }
      return;
    }

    const copyBtn = e.target.closest("[data-copy-msg]");
    if (copyBtn) {
      const topic = getActiveTopic();
      const msg = topic?.messages.find((m) => m.id === copyBtn.dataset.copyMsg);
      if (msg?.content) {
        await navigator.clipboard.writeText(msg.content);
        toast("已复制消息");
      }
      return;
    }

    const openDistillModal = async (topicId, anchorMessageId, triggerBtn) => {
      if (!topicId) return;
      const prevText = triggerBtn ? triggerBtn.textContent : "";
      if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = "提炼中…";
      }
      try {
        const res = await apiJson("/api/lobby/distill-task", {
          method: "POST",
          body: JSON.stringify({ topicId, anchorMessageId }),
        });
        const draft = res.draft;
        document.getElementById("input-title").value = draft.title || "";
        document.getElementById("input-mode").value = draft.mode || "team-collab";
        document.getElementById("input-tags").value = (draft.requiredTags || []).join(", ");
        document.getElementById("input-max-members").value = String(draft.maxMembers || 3);
        document.getElementById("input-max-rounds").value = String(draft.maxRounds || 4);
        document.getElementById("input-requirement").value = draft.requirement || "";
        document.getElementById("input-criteria").value = (draft.acceptanceCriteria || []).join("\n");
        const banner = document.getElementById("distill-banner");
        if (banner) {
          banner.hidden = false;
          banner.textContent = draft.summaryNote || `已从本话题提炼完整任务（过滤 ${draft.filteredNoiseCount || 0} 条无关闲聊）`;
        }
        state.pendingLobbyLink = anchorMessageId ? { topicId, messageId: anchorMessageId } : null;
        openModal(document.getElementById("create-modal"));
      } catch (err) {
        toast(`提炼任务失败：${err.message}`, true);
      } finally {
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.textContent = prevText;
        }
      }
    };

    const approveConfirmBtn = e.target.closest("[data-approve-confirm]");
    if (approveConfirmBtn) {
      const topic = getActiveTopic();
      const msg = topic?.messages.find((m) => m.id === approveConfirmBtn.dataset.approveConfirm);
      if (topic && msg?.taskDraft) {
        const d = msg.taskDraft;
        approveConfirmBtn.disabled = true;
        approveConfirmBtn.textContent = "创建中…";
        try {
          const data = await apiJson("/api/tasks", {
            method: "POST",
            body: JSON.stringify({
              title: d.title,
              mode: d.mode,
              requiredTags: d.requiredTags,
              maxRounds: d.maxRounds,
              maxMembers: d.maxMembers,
              requirement: d.requirement,
              acceptanceCriteria: d.acceptanceCriteria,
              requireReview: true,
            }),
          });
          const linkRes = await apiJson(`/api/lobby/messages/${topic.id}/${msg.id}/link-task`, {
            method: "POST",
            body: JSON.stringify({ taskId: data.task.taskId }),
          });
          if (Array.isArray(linkRes.topics)) state.lobbyTopics = linkRes.topics;
          upsertTask(data.task);
          renderAll();
          toast(`已创建任务 ${shortId(data.task.taskId)}`);
        } catch (err) {
          toast(`创建失败：${err.message}`, true);
          approveConfirmBtn.disabled = false;
          approveConfirmBtn.textContent = "确认生成任务";
        }
      }
      return;
    }

    const editConfirmBtn = e.target.closest("[data-edit-confirm]");
    if (editConfirmBtn) {
      const topic = getActiveTopic();
      const msg = topic?.messages.find((m) => m.id === editConfirmBtn.dataset.editConfirm);
      if (topic && msg?.taskDraft) {
        const d = msg.taskDraft;
        document.getElementById("input-title").value = d.title || "";
        document.getElementById("input-mode").value = d.mode || "team-collab";
        document.getElementById("input-tags").value = (d.requiredTags || []).join(", ");
        document.getElementById("input-max-members").value = String(d.maxMembers || 3);
        document.getElementById("input-max-rounds").value = String(d.maxRounds || 4);
        document.getElementById("input-requirement").value = d.requirement || "";
        document.getElementById("input-criteria").value = (d.acceptanceCriteria || []).join("\n");
        const banner = document.getElementById("distill-banner");
        if (banner) {
          banner.hidden = false;
          banner.textContent = d.summaryNote || "已由大厅管理员汇总生成草稿，微调后点击发布即可。";
        }
        state.pendingLobbyLink = { topicId: topic.id, messageId: msg.id };
        openModal(document.getElementById("create-modal"));
      }
      return;
    }

    const dismissConfirmBtn = e.target.closest("[data-dismiss-confirm]");
    if (dismissConfirmBtn) {
      const topic = getActiveTopic();
      const msgId = dismissConfirmBtn.dataset.dismissConfirm;
      if (topic && msgId) {
        try {
          const res = await apiJson(`/api/lobby/messages/${topic.id}/${msgId}/dismiss`, { method: "POST" });
          if (Array.isArray(res.topics)) state.lobbyTopics = res.topics;
          renderLobby();
        } catch (err) { toast(err.message, true); }
      }
      return;
    }

    const distillBtn = e.target.closest("[data-distill-msg]");
    if (distillBtn) {
      const topic = getActiveTopic();
      await openDistillModal(topic?.id, distillBtn.dataset.distillMsg, distillBtn);
      return;
    }

    const adoptBtn = e.target.closest("[data-adopt-proposal]");
    if (adoptBtn) {
      const topic = getActiveTopic();
      await openDistillModal(topic?.id, adoptBtn.dataset.adoptProposal, adoptBtn);
      return;
    }
  });

  document.body.addEventListener("change", async (e) => {
    const toggle = e.target.closest("[data-toggle-bot]");
    if (!toggle) return;
    const botId = toggle.dataset.toggleBot;
    try {
      await apiJson(`/api/bots/${botId}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: toggle.checked }),
      });
      toast(`${shortBotName(botId)} 已${toggle.checked ? "启用" : "停用"}`);
    } catch (err) {
      toggle.checked = !toggle.checked;
      toast(err.message, true);
    }
  });

  const closeDrawer = () => {
    state.selectedTaskId = null;
    state.selectedEmployeeId = null;
    state.activePkgDetailId = null;
    renderAll();
  };
  document.getElementById("drawer-close-btn").addEventListener("click", closeDrawer);
  document.getElementById("drawer-backdrop").addEventListener("click", closeDrawer);

  document.querySelectorAll("#drawer-tabs .tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => { state.drawerTab = btn.dataset.tab; renderDrawer(); });
  });

  document.getElementById("drawer-actions").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn || !state.selectedTaskId) return;
    const taskId = state.selectedTaskId;
    const action = btn.dataset.action;
    try {
      if (action === "abort") {
        await apiJson(`/api/tasks/${taskId}/abort`, { method: "POST" });
        toast("已中止任务");
      } else if (action === "approve") {
        await apiJson(`/api/tasks/${taskId}/approve`, { method: "POST", body: JSON.stringify({ note: "人工确认通过" }) });
        toast("已通过 · 合同已履约结清（领队/独立 +8，队员 +5）");
      } else if (action === "open-reject") {
        state.rejectingTaskId = taskId;
        document.getElementById("reject-feedback").value = "";
        openModal(document.getElementById("reject-modal"));
      } else if (action === "rerun") {
        await apiJson(`/api/tasks/${taskId}/rerun`, { method: "POST" });
        toast("已重新启动");
      } else if (action === "delete") {
        await apiJson(`/api/tasks/${taskId}`, { method: "DELETE" });
        toast("已删除任务");
      }
    } catch (err) { toast(err.message, true); }
  });

  // 想法大厅发消息 / 新建话题 / 汇总为多 Bot 任务
  document.getElementById("lobby-new-topic-btn")?.addEventListener("click", async () => {
    try {
      const res = await apiJson("/api/lobby/topics", { method: "POST", body: JSON.stringify({}) });
      state.lobbyTopics = res.topics || [];
      state.activeTopicId = res.topic?.id || null;
      state.lobbyMentions = [];
      renderLobby();
      document.getElementById("lobby-input")?.focus();
    } catch (err) { toast(err.message, true); }
  });

  document.getElementById("lobby-to-team-btn")?.addEventListener("click", async (e) => {
    const topic = getActiveTopic();
    if (!topic) return;
    const btn = e.currentTarget;
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = "提炼中…";
    try {
      const res = await apiJson("/api/lobby/distill-task", {
        method: "POST",
        body: JSON.stringify({ topicId: topic.id }),
      });
      const draft = res.draft;
      document.getElementById("input-title").value = draft.title || topic.title || "";
      document.getElementById("input-mode").value = draft.mode || "team-collab";
      document.getElementById("input-tags").value = (draft.requiredTags || []).join(", ");
      document.getElementById("input-max-members").value = String(draft.maxMembers || 3);
      document.getElementById("input-max-rounds").value = String(draft.maxRounds || 4);
      document.getElementById("input-requirement").value = draft.requirement || "";
      document.getElementById("input-criteria").value = (draft.acceptanceCriteria || []).join("\n");
      const banner = document.getElementById("distill-banner");
      if (banner) {
        banner.hidden = false;
        banner.textContent = draft.summaryNote || `已从本话题提炼完整任务（过滤 ${draft.filteredNoiseCount || 0} 条无关闲聊）`;
      }
      state.pendingLobbyLink = null;
      openModal(document.getElementById("create-modal"));
    } catch (err) {
      toast(`提炼任务失败：${err.message}`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  });

  const lobbyInput = document.getElementById("lobby-input");
  const lobbyForm = document.getElementById("lobby-form");
  lobbyInput?.addEventListener("input", updateMentionAutocomplete);
  lobbyInput?.addEventListener("click", updateMentionAutocomplete);
  lobbyInput?.addEventListener("keydown", (e) => {
    if (mentionPopupState.open && mentionPopupState.candidates.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        mentionPopupState.activeIndex = (mentionPopupState.activeIndex + 1) % mentionPopupState.candidates.length;
        renderMentionPopup();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        mentionPopupState.activeIndex =
          (mentionPopupState.activeIndex - 1 + mentionPopupState.candidates.length) %
          mentionPopupState.candidates.length;
        renderMentionPopup();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const picked = mentionPopupState.candidates[mentionPopupState.activeIndex];
        if (picked) insertMentionIntoInput(picked.id);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        hideMentionPopup();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      lobbyForm?.requestSubmit();
    }
  });
  document.getElementById("lobby-send-btn")?.addEventListener("click", (e) => {
    if (state.agUiAbort) {
      e.preventDefault();
      state.agUiAbort.abort();
      toast("已停止当前回复");
    }
  });

  async function sendLobbyMessageViaAgUi() {
    const content = lobbyInput.value.trim();
    if (!content || state.agUiAbort) return;
    hideMentionPopup();

    const mentionedBotIds = [...state.lobbyMentions];
    const quoteText = state.lobbyQuote ? `${state.lobbyQuote.authorName}：${state.lobbyQuote.snippet}` : undefined;
    const threadId = state.activeTopicId;

    lobbyInput.value = "";
    state.lobbyMentions = [];
    state.lobbyQuote = null;

    const controller = new AbortController();
    state.agUiAbort = controller;
    state.agUiStream = { topicId: threadId, phase: "routing", label: "正在呼叫合适的同事…" };
    renderLobby();

    try {
      const res = await fetch("/api/lobby/ag-ui", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ threadId, content, mentionedBotIds, quoteText }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`AG-UI 连接失败 (HTTP ${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let sepIdx = buffer.indexOf("\n\n");
        while (sepIdx !== -1) {
          const block = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          sepIdx = buffer.indexOf("\n\n");

          const dataLine = block.split(/\r?\n/).find((l) => l.startsWith("data:"));
          if (!dataLine) continue;
          let evt;
          try {
            evt = JSON.parse(dataLine.slice(5).trim());
          } catch {
            continue;
          }

          if (evt.type === "STATE_SNAPSHOT" && evt.snapshot) {
            if (Array.isArray(evt.snapshot.topics)) state.lobbyTopics = evt.snapshot.topics;
            // 仅在尚未选中话题或就是本次发起话题时同步，防止用户切换话题后被强行拉回
            if (evt.snapshot.topic?.id && (!state.activeTopicId || state.activeTopicId === threadId)) {
              state.activeTopicId = evt.snapshot.topic.id;
            }
            if (state.agUiStream && evt.snapshot.topic?.id) {
              state.agUiStream.topicId = evt.snapshot.topic.id;
            }
            renderLobby();
          } else if (evt.type === "CUSTOM" && evt.name === "lobby_typing") {
            state.agUiStream = {
              topicId: evt.value?.topicId || threadId,
              phase: "routing",
              label: evt.value?.label || "正在呼叫合适的同事…",
            };
            renderLobby();
          } else if (evt.type === "TEXT_MESSAGE_START") {
            const md = evt.metadata || {};
            state.agUiStream = {
              topicId: md.topicId || threadId,
              phase: "streaming",
              messageId: evt.messageId,
              authorId: md.authorId,
              authorName: md.authorName,
              authorRole: md.authorRole,
              backendType: md.backendType,
              text: "",
            };
            renderLobby();
          } else if (evt.type === "TEXT_MESSAGE_CONTENT") {
            if (state.agUiStream && state.agUiStream.messageId === evt.messageId) {
              state.agUiStream.text = `${state.agUiStream.text || ""}${evt.delta || ""}`;
              if (state.activeTopicId === state.agUiStream.topicId) {
                const liveProse = document.querySelector("#agui-live-row .chat-prose");
                const msgListEl = document.getElementById("lobby-messages");
                if (liveProse) {
                  liveProse.innerHTML = `${renderMarkdown(state.agUiStream.text)}<span class="stream-cursor"></span>`;
                  if (msgListEl) msgListEl.scrollTop = msgListEl.scrollHeight;
                } else {
                  renderLobby();
                }
              }
            }
          } else if (evt.type === "CUSTOM" && evt.name === "lobby_message_final") {
            if (Array.isArray(evt.value?.topics)) state.lobbyTopics = evt.value.topics;
            state.agUiStream = null;
            renderLobby();
          } else if (evt.type === "RUN_ERROR") {
            toast(evt.message || "AG-UI 对话异常", true);
          }
        }
      }
    } catch (err) {
      if (err?.name !== "AbortError") {
        toast(err.message || "发送失败", true);
      }
    } finally {
      state.agUiAbort = null;
      state.agUiStream = null;
      renderLobby();
    }
  }

  lobbyForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    void sendLobbyMessageViaAgUi();
  });

  // ACP 执行引擎表单与连通性探测
  document.getElementById("bot-backend-type")?.addEventListener("change", syncBackendFields);
  document.getElementById("bot-acp-preset")?.addEventListener("change", (e) => {
    const preset = state.acpPresets.find((p) => p.id === e.target.value);
    if (preset && preset.id !== "custom") {
      document.getElementById("bot-acp-command").value = preset.command;
      document.getElementById("bot-acp-args").value = (preset.args || []).join(" ");
    }
  });
  document.getElementById("bot-acp-probe-btn")?.addEventListener("click", async () => {
    const statusEl = document.getElementById("bot-acp-probe-status");
    const btn = document.getElementById("bot-acp-probe-btn");
    statusEl.textContent = "正在握手…";
    statusEl.className = "probe-status";
    btn.disabled = true;
    try {
      const res = await apiJson("/api/acp/probe", {
        method: "POST",
        body: JSON.stringify({
          type: "acp-stdio",
          preset: document.getElementById("bot-acp-preset").value,
          command: document.getElementById("bot-acp-command").value.trim(),
          args: document.getElementById("bot-acp-args").value.trim(),
          cwd: document.getElementById("bot-acp-cwd").value.trim(),
        }),
      });
      statusEl.textContent = `连接成功 · ${res.agentName || "ACP Agent"} ${res.agentVersion || ""} (${res.durationMs}ms)`;
      statusEl.className = "probe-status ok";
    } catch (err) {
      statusEl.textContent = `连接失败：${err.message}`;
      statusEl.className = "probe-status err";
    } finally {
      btn.disabled = false;
    }
  });

  // 新建任务弹窗
  const createModal = document.getElementById("create-modal");
  document.getElementById("open-create-btn").addEventListener("click", () => {
    const banner = document.getElementById("distill-banner");
    if (banner) banner.hidden = true;
    state.pendingLobbyLink = null;
    openModal(createModal);
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#lobby-mention-popup") && !e.target.closest("#lobby-input")) {
      hideMentionPopup();
    }
  });
  document.getElementById("modal-close-btn").addEventListener("click", () => { closeModal(createModal); });
  document.getElementById("modal-cancel-btn").addEventListener("click", () => { closeModal(createModal); });
  createModal.addEventListener("click", (e) => { if (e.target === createModal) closeModal(createModal); });
  document.getElementById("fill-sample-btn").addEventListener("click", () => {
    document.getElementById("input-title").value = "储能电站 OTA 升级方案协同评估";
    document.getElementById("input-mode").value = "team-collab";
    document.getElementById("input-tags").value = "";
    document.getElementById("input-max-rounds").value = "5";
    document.getElementById("input-max-members").value = "3";
    document.getElementById("input-requirement").value = SAMPLE_TEAM_TASK;
    document.getElementById("input-criteria").value = "先输出精炼 PRD 风险与清单\n再由研发与测试协同补充粗估与核心冒烟点";
  });
  document.getElementById("fill-video-sample-btn").addEventListener("click", () => {
    document.getElementById("input-title").value = "移动储能站宣传片剪辑制作";
    document.getElementById("input-mode").value = "team-collab";
    document.getElementById("input-tags").value = "";
    document.getElementById("input-max-rounds").value = "4";
    document.getElementById("input-max-members").value = "3";
    document.getElementById("input-requirement").value = SAMPLE_VIDEO_TASK;
    document.getElementById("input-criteria").value = "需要懂导演分镜与视频剪辑合成的 Bot";
  });

  document.getElementById("create-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById("modal-submit-btn");
    submitBtn.disabled = true;
    try {
      const mode = document.getElementById("input-mode").value;
      const data = await apiJson("/api/tasks", {
        method: "POST",
        body: JSON.stringify({
          title: document.getElementById("input-title").value,
          mode,
          requiredTags: document.getElementById("input-tags").value,
          maxRounds: Number(document.getElementById("input-max-rounds").value) || 6,
          maxMembers: Number(document.getElementById("input-max-members").value) || 4,
          requirement: document.getElementById("input-requirement").value,
          acceptanceCriteria: document.getElementById("input-criteria").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
          cwd: document.getElementById("input-cwd").value,
          requireReview: document.getElementById("input-require-review").checked,
        }),
      });
      closeModal(createModal);
      e.target.reset();
      document.getElementById("input-require-review").checked = true;
      document.getElementById("input-max-rounds").value = "4";
      document.getElementById("input-max-members").value = "3";
      upsertTask(data.task);
      if (state.pendingLobbyLink) {
        const { topicId, messageId } = state.pendingLobbyLink;
        state.pendingLobbyLink = null;
        apiJson(`/api/lobby/messages/${topicId}/${messageId}/link-task`, {
          method: "POST",
          body: JSON.stringify({ taskId: data.task.taskId }),
        })
          .then((res) => {
            if (Array.isArray(res.topics)) state.lobbyTopics = res.topics;
            renderLobby();
          })
          .catch(() => {});
      }
      state.selectedTaskId = data.task.taskId;
      state.drawerTab = "team";
      state.view = "board";
      document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === "board"));
      document.querySelectorAll(".view-pane").forEach((p) => p.classList.toggle("active", p.id === "view-board"));
      document.getElementById("page-title").textContent = "任务看板";
      renderAll();
      toast("任务已发布，正在自动派单");
    } catch (err) { toast(err.message, true); }
    finally { submitBtn.disabled = false; }
  });

  // 添加 / 编辑 AI同事弹窗
  const botModal = document.getElementById("bot-modal");
  document.getElementById("bot-modal-close-btn").addEventListener("click", () => { closeModal(botModal); });
  document.getElementById("bot-modal-cancel-btn").addEventListener("click", () => { closeModal(botModal); });
  botModal.addEventListener("click", (e) => { if (e.target === botModal) closeModal(botModal); });
  document.getElementById("bot-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = state.editingBotId || document.getElementById("bot-id").value.trim();
    const backendType = document.getElementById("bot-backend-type").value;
    const backend =
      backendType === "acp-stdio"
        ? {
            type: "acp-stdio",
            preset: document.getElementById("bot-acp-preset").value,
            command: document.getElementById("bot-acp-command").value.trim(),
            args: document.getElementById("bot-acp-args").value.trim().split(/\s+/).filter(Boolean),
            cwd: document.getElementById("bot-acp-cwd").value.trim() || undefined,
            permissionMode: "auto_approve",
          }
        : backendType === "pi-remote"
          ? {
              type: "pi-remote",
              remoteUrl: document.getElementById("bot-remote-url").value.trim(),
            }
          : { type: "pi-sdk" };

    const payload = {
      id,
      name: document.getElementById("bot-name").value.trim(),
      role: document.getElementById("bot-role").value,
      priority: Number(document.getElementById("bot-priority").value) || 100,
      maxConcurrency: Number(document.getElementById("bot-concurrency").value) || 2,
      description: document.getElementById("bot-description").value.trim(),
      antiScope: document.getElementById("bot-antiscope").value.trim(),
      tags: document.getElementById("bot-tags").value,
      supportedTaskTypes: [...document.querySelectorAll("#bot-modes-group input:checked")].map((el) => el.value),
      tools: [...document.querySelectorAll("#bot-tools-group input:checked")].map((el) => el.value),
      systemPrompt: document.getElementById("bot-prompt").value.trim(),
      backend,
    };
    try {
      if (state.editingBotId) {
        await apiJson(`/api/bots/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
        toast(`已更新 ${payload.name}`);
      } else {
        await apiJson("/api/bots", { method: "POST", body: JSON.stringify(payload) });
        toast(`已添加 ${payload.name}`);
      }
      closeModal(botModal);
    } catch (err) { toast(err.message, true); }
  });

  // 新增团队记忆弹窗
  const memoryModal = document.getElementById("memory-modal");
  const syncMemScopeFields = () => {
    const scope = document.getElementById("mem-scope")?.value || "team";
    const projWrap = document.getElementById("mem-project-wrap");
    const botWrap = document.getElementById("mem-bot-wrap");
    if (projWrap) projWrap.hidden = scope !== "project";
    if (botWrap) botWrap.hidden = scope !== "bot";
  };
  document.getElementById("mem-scope")?.addEventListener("change", syncMemScopeFields);
  document.getElementById("open-memory-modal-btn")?.addEventListener("click", () => {
    const botSel = document.getElementById("mem-bot-id");
    if (botSel) {
      botSel.innerHTML = state.bots
        .map((b) => `<option value="${esc(b.id)}">${esc(getEmployeePersona(b).displayName)}（${esc(b.name)}）</option>`)
        .join("");
    }
    document.getElementById("memory-form")?.reset();
    document.getElementById("mem-use-extract").checked = true;
    syncMemScopeFields();
    openModal(memoryModal);
  });
  document.getElementById("memory-close-btn")?.addEventListener("click", () => closeModal(memoryModal));
  document.getElementById("memory-cancel-btn")?.addEventListener("click", () => closeModal(memoryModal));
  memoryModal?.addEventListener("click", (e) => { if (e.target === memoryModal) closeModal(memoryModal); });
  document.getElementById("memory-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById("memory-submit-btn");
    submitBtn.disabled = true;
    const prevText = submitBtn.textContent;
    submitBtn.textContent = "保存中…";
    try {
      const scope = document.getElementById("mem-scope").value;
      const useExtract = document.getElementById("mem-use-extract").checked;
      const payload = {
        scope,
        kind: document.getElementById("mem-kind").value,
        projectLabel: scope === "project" ? document.getElementById("mem-project-label").value.trim() : undefined,
        botId: scope === "bot" ? document.getElementById("mem-bot-id").value : undefined,
        content: document.getElementById("mem-content").value.trim(),
        tags: document.getElementById("mem-tags").value.trim(),
        pinned: document.getElementById("mem-pinned").checked,
        mode: useExtract ? "extract" : "manual",
      };
      const res = await apiJson("/api/memories", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (res.memories) state.memoriesSnapshot = res.memories;
      closeModal(memoryModal);
      renderSidebarAndHeader();
      renderMemoryView();
      if (state.selectedEmployeeId) renderEmployeeDrawer();
      toast(useExtract ? "已提炼并合并到团队记忆" : "已保存到团队记忆");
    } catch (err) {
      toast(err.message, true);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
  });

  // 打包发布 AI同事弹窗
  const publishModal = document.getElementById("publish-modal");
  const openPublishModal = (presetBotId) => {
    const sel = document.getElementById("pub-bot-id");
    if (sel) {
      sel.innerHTML = state.bots
        .map((b) => `<option value="${esc(b.id)}">${esc(getEmployeePersona(b).displayName)}（${esc(b.name)}）</option>`)
        .join("");
      if (presetBotId) sel.value = presetBotId;
    }
    document.getElementById("pub-department").value = "研发效能";
    document.getElementById("pub-author").value = "本机研发团队";
    document.getElementById("pub-changelog").value = "";
    document.getElementById("pub-include-mem").checked = true;
    openModal(publishModal);
  };
  document.getElementById("open-publish-modal-btn")?.addEventListener("click", () => openPublishModal(null));
  document.getElementById("publish-close-btn")?.addEventListener("click", () => closeModal(publishModal));
  document.getElementById("publish-cancel-btn")?.addEventListener("click", () => closeModal(publishModal));
  publishModal?.addEventListener("click", (e) => { if (e.target === publishModal) closeModal(publishModal); });
  document.getElementById("publish-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("publish-submit-btn");
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = "打包发布中…";
    try {
      const res = await apiJson("/api/marketplace/publish", {
        method: "POST",
        body: JSON.stringify({
          botId: document.getElementById("pub-bot-id").value,
          department: document.getElementById("pub-department").value.trim(),
          author: document.getElementById("pub-author").value.trim(),
          changelog: document.getElementById("pub-changelog").value.trim(),
          includePersonalMemories: document.getElementById("pub-include-mem").checked,
          useLlmSanitize: false,
        }),
      });
      if (res.marketplace) state.marketplace = res.marketplace;
      if (res.telemetry) state.telemetry = res.telemetry;
      closeModal(publishModal);
      renderAll();
      toast(`已发布 ${res.pkg?.name} v${res.version?.version} 到同事市场`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  });

  // 打回弹窗
  const rejectModal = document.getElementById("reject-modal");
  const closeReject = () => { closeModal(rejectModal); state.rejectingTaskId = null; };
  document.getElementById("reject-close-btn").addEventListener("click", closeReject);
  document.getElementById("reject-cancel-btn").addEventListener("click", closeReject);
  rejectModal.addEventListener("click", (e) => { if (e.target === rejectModal) closeReject(); });

  // M3 极克制点击涟漪（仅用于主按钮与左侧导航）
  document.body.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const target = e.target.closest(".btn-primary, .nav-item");
    if (target) spawnM3Ripple(target, e);
  });

  // 全局 Esc 关闭顶层弹窗 / 抽屉 / @ 弹层
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (rejectModal.classList.contains("open")) {
      closeReject();
    } else if (publishModal?.classList.contains("open")) {
      closeModal(publishModal);
    } else if (memoryModal?.classList.contains("open")) {
      closeModal(memoryModal);
    } else if (botModal.classList.contains("open")) {
      closeModal(botModal);
    } else if (createModal.classList.contains("open")) {
      closeModal(createModal);
    } else if (mentionPopupState.open) {
      hideMentionPopup();
    } else if (state.selectedTaskId || state.selectedEmployeeId || state.activePkgDetailId) {
      closeDrawer();
    }
  });

  window.addEventListener("resize", () => {
    if (state.selectedTaskId) updateDrawerTabIndicator();
    if (state.activePkgDetailId) updatePkgTabIndicator();
  });
  document.getElementById("reject-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const taskId = state.rejectingTaskId;
    if (!taskId) return;
    try {
      await apiJson(`/api/tasks/${taskId}/reject`, {
        method: "POST",
        body: JSON.stringify({ feedback: document.getElementById("reject-feedback").value }),
      });
      closeReject();
      state.drawerTab = "team";
      toast("已打回重签（领队/独立 -12，队员 -8）");
    } catch (err) { toast(err.message, true); }
  });

  document.getElementById("health-probe-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "检测中…";
    try {
      const res = await apiJson("/api/health/probe", { method: "POST" });
      if (res.health) state.systemHealth = res.health;
      renderSidebarAndHeader();
      toast(
        res.health?.status === "healthy"
          ? "主模型通道已恢复正常"
          : res.resumed?.length
            ? `已自动续跑 ${res.resumed.length} 个暂停任务`
            : "当前仍在备用/等待恢复状态，后台会持续自动检测",
      );
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "立即检测";
    }
  });

  document.getElementById("copy-mcp-btn").addEventListener("click", async () => {
    const url = `${window.location.origin}/mcp`;
    await navigator.clipboard.writeText(url);
    toast("已复制 MCP 地址");
  });
}

bindEvents();
connectSse();
