import type { MarketplacePackageView } from "../../src/marketplace/types";
import { time, title, type Bot, type Task } from "./data";
import {
  isArbitrationTask,
  isPseudoWorkSummary,
  resolveBotOfficeStatus,
  type BotOfficeStatus,
} from "./squads";

export type UnifiedTone = "decision" | "running" | "blocked" | "idle" | "off";

export interface UnifiedBotStatus {
  tone: UnifiedTone;
  dotColor: string;
  label: string;
  sentence: string;
  office: BotOfficeStatus;
}

export const STATUS_DOT_COLOR: Record<UnifiedTone, string> = {
  decision: "#e8a13a",
  running: "#1e9e5a",
  blocked: "#d93025",
  idle: "#9a9a9a",
  off: "#c9c9c4",
};

/**
 * 全站唯一状态口径（团队页 / 黑板 / 成员条 / 待我决策 / 消息列表 / 办公室 / 详情抽屉共用）。
 * 优先级严格为：等你决策 > 执行中 > 阻塞 > 空闲（已停用单列）。
 * 状态完全从真实 tasks 推导，绝不使用硬编码假状态。
 */
export function getUnifiedBotStatus(
  bot: Bot,
  tasks: readonly Task[],
  projectId?: string,
): UnifiedBotStatus {
  const office = resolveBotOfficeStatus(bot, tasks as Task[], projectId);

  if (!bot.enabled) {
    return {
      tone: "off",
      dotColor: STATUS_DOT_COLOR.off,
      label: "已停用",
      sentence: "已停用，需要时可在详情里重新启用",
      office,
    };
  }

  if (office.task?.status === "PAUSED_INFRA" || office.label === "阻塞") {
    const taskTitle = office.task ? title(office.task) : office.taskText;
    return {
      tone: "blocked",
      dotColor: STATUS_DOT_COLOR.blocked,
      label: "阻塞",
      sentence: office.task ? `执行受阻（通道暂停）：${taskTitle}` : office.taskText,
      office,
    };
  }

  if (office.state === "wait") {
    const taskTitle = office.task ? title(office.task) : office.taskText;
    const isArb = office.task ? isArbitrationTask(office.task) : false;
    return {
      tone: "decision",
      dotColor: STATUS_DOT_COLOR.decision,
      label: isArb ? "等你拍板" : "等你决策",
      sentence: office.task
        ? `${isArb ? "有一处要你确认" : "已交付，等你验收"}：${taskTitle}`
        : office.taskText,
      office,
    };
  }

  if (office.task?.status === "QUEUED" || office.label === "排队中") {
    const taskTitle = office.task ? title(office.task) : office.taskText;
    return {
      tone: "blocked",
      dotColor: STATUS_DOT_COLOR.blocked,
      label: "排队待派",
      sentence: office.task ? `正在等待派活或资源：${taskTitle}` : office.taskText,
      office,
    };
  }

  if (office.state === "work") {
    const taskTitle = office.task ? title(office.task) : office.taskText;
    return {
      tone: "running",
      dotColor: STATUS_DOT_COLOR.running,
      label: "执行中",
      sentence: office.task ? `正在处理：${taskTitle}` : office.taskText,
      office,
    };
  }

  return {
    tone: "idle",
    dotColor: STATUS_DOT_COLOR.idle,
    label: "空闲",
    sentence: "空闲",
    office,
  };
}

export function getBotDisplayTime(
  bot: Bot,
  status: UnifiedBotStatus,
  topics: { updatedAt: string; messages: { authorId?: string; authorName: string; ts: string; content: string }[] }[],
): string {
  if (status.office.task?.updatedAt) {
    return time(status.office.task.updatedAt);
  }
  let latest = "";
  for (const tp of topics) {
    for (const m of tp.messages || []) {
      if (m.authorId === bot.id || m.authorName === bot.name || m.content?.includes("@" + bot.name)) {
        if (m.ts > latest) latest = m.ts;
      }
    }
  }
  return latest ? time(latest) : "";
}

export function getBotSortTimestamp(
  bot: Bot,
  status: UnifiedBotStatus,
  topics: { updatedAt: string; messages: { authorId?: string; authorName: string; ts: string; content: string }[] }[],
): string {
  if (status.office.task?.updatedAt) return status.office.task.updatedAt;
  let latest = "";
  for (const tp of topics) {
    for (const m of tp.messages || []) {
      if (m.authorId === bot.id || m.authorName === bot.name) {
        if (m.ts > latest) latest = m.ts;
      }
    }
  }
  return latest;
}

export interface BotPersonaGuide {
  shortRole: string;
  tagline: string;
  whatIDo: string;
  willAskBeforeStart: string;
  samplePrompts: string[];
}

const ROLE_GUIDES: Record<Bot["role"], BotPersonaGuide> = {
  "prd-reviewer": {
    shortRole: "PRD 评审",
    tagline: "盯需求闭环和规则缺口",
    whatIDo:
      "要评审需求、查规则缺口时找我：业务闭环、图文一致性、验收清单，我先过一遍再交给你。",
    willAskBeforeStart: "要评审的文档或需求说明；没有成文的话先发我几句背景也行。",
    samplePrompts: [
      "评审一份需求文档",
      "这份 PRD 有什么缺口？",
      "帮我列一份验收清单",
    ],
  },
  "rd-planner": {
    shortRole: "研发拆解",
    tagline: "拆任务、估工作量、标依赖",
    whatIDo:
      "需求定了找我：我会把目标拆成前后端子任务、估算工作量、标出前后依赖和风险点，让你直接照着排期推进。",
    willAskBeforeStart: "需求文档、目标时间范围，以及有哪些需要避开的现有系统改动。",
    samplePrompts: [
      "把这个需求拆成开发任务",
      "帮我标出前后端依赖顺序",
      "估算这批改动的工作量",
    ],
  },
  "qa-designer": {
    shortRole: "QA 测试",
    tagline: "用例、边界异常、冒烟回归",
    whatIDo:
      "提测前找我：标准用例、边界异常、权限回归和冒烟清单，我一次帮你列齐，少漏线上坑。",
    willAskBeforeStart: "改动范围、关键业务规则，以及你最担心的边界场景。",
    samplePrompts: [
      "帮我出这份功能的测试用例",
      "列出容易漏掉的边界异常",
      "给我一份提测冒烟清单",
    ],
  },
  coder: {
    shortRole: "代码实现",
    tagline: "写代码、修 Bug、跑自测",
    whatIDo:
      "要写代码、修 Bug、做小改造时找我：我会先看清现有代码结构，做最小干净的改动，改完自己跑测试再交给你。",
    willAskBeforeStart: "问题现象或需求目标、相关项目目录，以及有没有不能动的接口或约定。",
    samplePrompts: [
      "帮我定位并修复这个 Bug",
      "实现这个小功能并补单测",
      "看看这段代码能不能简化",
    ],
  },
  reviewer: {
    shortRole: "代码审查",
    tagline: "只读审查，不动你的代码",
    whatIDo:
      "合并前找我：只读审查你的改动，绝不动代码。我会重点看逻辑隐患、边界遗漏和安全风险，并按严重程度标清楚。",
    willAskBeforeStart: "要审查的文件、分支或改动说明，以及本次最想重点核查的地方。",
    samplePrompts: [
      "帮我审查这次改动有没有隐患",
      "这里有没有越权或安全风险？",
      "按严重程度列出改进建议",
    ],
  },
  verifier: {
    shortRole: "独立验收",
    tagline: "按标准逐条验收并给出结论",
    whatIDo:
      "做完功能找我核验：我会对照验收标准逐条检查、跑验证命令，客观告诉你通过还是哪里需要补。",
    willAskBeforeStart: "验收标准和刚才改完的目录；没有写明标准的话我可以先帮你对照需求检查。",
    samplePrompts: [
      "按验收标准核查这次交付",
      "跑一遍测试并汇总结果",
      "帮我确认这次修复是否彻底",
    ],
  },
  specialist: {
    shortRole: "专项协作",
    tagline: "方案讨论、梳理资料与专项支持",
    whatIDo:
      "有临时想梳理的事、方案比较或跨领域问题时找我，我陪你把思路理清再落地。",
    willAskBeforeStart: "你想达成的目标、手头已有的参考资料，以及最在意的约束条件。",
    samplePrompts: [
      "帮我梳理这个想法的利弊",
      "把这段背景整理成清晰要点",
      "给下一步一个可执行的建议",
    ],
  },
};

export function getBotPersonaGuide(bot: Bot): BotPersonaGuide {
  const base = ROLE_GUIDES[bot.role] || ROLE_GUIDES.specialist;
  const sig = `${bot.id} ${bot.name}`.toLowerCase();
  const customDesc = (bot.description || "").trim();

  // 如果用户自己写了不错的描述，就自然融入第一人称介绍，但过滤生硬术语
  const cleanCustom = customDesc
    .replace(/\bvar\b/gi, "")
    .replace(/二阶段/g, "后续")
    .trim();

  if (/security|安全|合规|审计/.test(sig)) {
    return {
      shortRole: "安全审计",
      tagline: "盯权限漏洞、敏感信息与合规风险",
      whatIDo:
        cleanCustom ||
        "上线前或改权限时找我：我会只读检查越权风险、敏感数据暴露和合规缺口，把严重问题标在最前面。",
      willAskBeforeStart: "要审查的代码范围或接口说明，以及是否涉及对外暴露或账号权限。",
      samplePrompts: [
        "检查这组接口有没有越权风险",
        "排查代码里有没有敏感信息泄露",
        "给出一份安全上线检查清单",
      ],
    };
  }

  if (/git|仓库|运维|devops/.test(sig)) {
    return {
      shortRole: "仓库运维",
      tagline: "分支、提交、发布与环境检查",
      whatIDo:
        cleanCustom ||
        "理顺分支、检查提交规范、排查环境或构建问题时找我，避免手误踩坑。",
      willAskBeforeStart: "当前分支名称、想执行的仓库操作，以及是否需要保留本地未提交改动。",
      samplePrompts: [
        "帮我梳理当前分支的改动",
        "排查构建为什么失败",
        "生成一段清晰的提交说明",
      ],
    };
  }

  const isKnownBuiltin = bot.id in KNOWN_PERSONAS;
  const customTagline = (() => {
    if (isKnownBuiltin || !cleanCustom) return base.tagline;
    const first = cleanCustom.split(/[。！？\n]/)[0].trim();
    if (!first) return base.tagline;
    return first.length > 26 ? first.slice(0, 26) + "…" : first;
  })();

  return {
    shortRole: base.shortRole,
    tagline: customTagline,
    whatIDo: cleanCustom || base.whatIDo,
    willAskBeforeStart: base.willAskBeforeStart,
    samplePrompts: base.samplePrompts,
  };
}

export interface BotShortDisplay {
  displayName: string;
  firstName: string;
  badgeChar: string;
}

const KNOWN_PERSONAS: Record<string, { firstName: string; label: string }> = {
  "bot-prd-reviewer": { firstName: "林溪", label: "林溪 · PRD评审" },
  "bot-rd-planner": { firstName: "陈远", label: "陈远 · 研发拆解" },
  "bot-qa-designer": { firstName: "苏禾", label: "苏禾 · QA测试" },
  "bot-reviewer": { firstName: "周明", label: "周明 · 代码审查" },
  "bot-coder": { firstName: "陆川", label: "陆川 · 代码实现" },
  "bot-verifier": { firstName: "沈宁", label: "沈宁 · 独立验收" },
};

export function getBotDisplayTitle(bot: Bot): BotShortDisplay {
  const known = KNOWN_PERSONAS[bot.id];
  if (known) {
    return {
      displayName: known.label,
      firstName: known.firstName,
      badgeChar: known.firstName.slice(0, 1),
    };
  }
  const raw = (bot.name || "").trim() || "同事";
  const cleaned = raw.replace(/\s*(?:bot|助手)$/i, "").trim() || raw;
  const firstName = cleaned.split(/[·\s]/)[0] || cleaned;
  return {
    displayName: cleaned,
    firstName,
    badgeChar: firstName.slice(0, 1),
  };
}

export function botMatchesMessage(
  bot: Bot,
  msg: { authorId?: string; authorName: string; content?: string },
): boolean {
  const { firstName, displayName } = getBotDisplayTitle(bot);
  const content = msg.content || "";
  return (
    msg.authorId === bot.id ||
    msg.authorName === bot.name ||
    msg.authorName === firstName ||
    msg.authorName === displayName ||
    content.includes("@" + bot.name) ||
    content.includes("@" + firstName)
  );
}

export function botPermissionPlainText(bot: Bot): string {
  const hasEdit = bot.tools.some((t) => t === "edit" || t === "write");
  const hasBash = bot.tools.some((t) => t === "bash");
  if (hasEdit) return "可修改项目文件";
  if (hasBash) return "只读 · 可运行检查命令";
  return "只读 · 不改你的代码";
}

export const MARKET_INTENTS = [
  "全部",
  "做产品与评审",
  "写代码与排查",
  "保质量与审查",
  "安全与合规",
  "协作与效率",
] as const;

export type MarketIntent = (typeof MARKET_INTENTS)[number];

export const MARKET_INTENT_META: Record<
  Exclude<MarketIntent, "全部">,
  { title: string; starter: string }
> = {
  做产品与评审: {
    title: "做产品、评需求",
    starter: "从评审一份需求文档、设计界面或梳理方案架构开始",
  },
  写代码与排查: {
    title: "写代码、管仓库",
    starter: "从实现功能、定位 Bug 或理顺分支提交开始",
  },
  保质量与审查: {
    title: "保质量、做审查",
    starter: "从生成测试用例、独立验收到只读代码审查",
  },
  安全与合规: {
    title: "查安全、看合规",
    starter: "上线前扫清越权漏洞、敏感信息与合规风险",
  },
  协作与效率: {
    title: "看数据、提效率",
    starter: "从对齐报表口径、整理纪要或分析指标波动开始",
  },
};

export function classifyPackageIntent(pkg: MarketplacePackageView): Exclude<MarketIntent, "全部"> {
  const text = `${pkg.name} ${pkg.summary} ${pkg.department} ${(pkg.useCases || []).join(" ")}`.toLowerCase();
  if (/安全|合规|审计|脱敏|越权|security|audit|contract|合同/.test(text)) {
    return "安全与合规";
  }
  if (/prd|产品|需求|规划|拆解|设计|ui|ux|文案|内容/.test(text)) {
    return "做产品与评审";
  }
  if (/测试|用例|qa|验收|审查|review|verify/.test(text)) {
    return "保质量与审查";
  }
  if (/开发|代码|编码|全栈|前端|后端|bug|修复|coder|git|运维/.test(text)) {
    return "写代码与排查";
  }
  return "协作与效率";
}

export interface LibraryArtifactItem {
  id: string;
  kind: "artifact";
  label: string;
  taskTitle: string;
  taskId: string;
  projectId?: string;
  body: string;
  updatedAt: string;
}

export function extractLibraryArtifacts(tasks: readonly Task[]): LibraryArtifactItem[] {
  const items: LibraryArtifactItem[] = [];
  for (const t of tasks) {
    const realSummary = isPseudoWorkSummary(t) ? "" : t.workSummary || "";
    const candidates: [string, string | undefined][] = [
      ["需求评审", t.prdReport],
      ["研发计划", t.rdPlan],
      ["测试用例", t.qaTestcases],
      ["交付总结", realSummary],
      ["验证反馈", t.verifyFeedback],
    ];
    const seenBodies = new Set<string>();
    for (const [label, body] of candidates) {
      const clean = (body || "").trim();
      if (!clean || seenBodies.has(clean)) continue;
      seenBodies.add(clean);
      items.push({
        id: `${t.taskId}::${label}`,
        kind: "artifact",
        label,
        taskTitle: title(t),
        taskId: t.taskId,
        projectId: t.projectId,
        body: clean,
        updatedAt: t.updatedAt,
      });
    }
  }
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function plainSummaryText(raw?: string, maxLen = 84): string {
  const clean = (raw || "")
    .replace(/^#+\s*/gm, "")
    .replace(/[*_`~>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  return clean.length > maxLen ? clean.slice(0, maxLen) + "…" : clean;
}

export type ThemePref = "light" | "dark" | "system";
const THEME_KEY = "guse-theme-pref";

export function loadThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // 忽略存储受限
  }
  return "light";
}

export function saveThemePref(pref: ThemePref) {
  try {
    localStorage.setItem(THEME_KEY, pref);
  } catch {
    // 忽略存储受限
  }
  applyThemePref(pref);
}

export function applyThemePref(pref: ThemePref) {
  const isDark =
    pref === "dark" ||
    (pref === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
  document.documentElement.style.colorScheme = isDark ? "dark" : "light";
}
