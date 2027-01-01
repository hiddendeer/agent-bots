import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../config/env.ts";
import { getExecutionContext } from "../engine/task-context.ts";
import type { ProjectRecord } from "./project-store.ts";
import { canImplement, leadRole } from "./task-policy.ts";
import type { TaskType } from "./state.ts";

export type BotRole =
  | "prd-reviewer"
  | "rd-planner"
  | "qa-designer"
  | "reviewer"
  | "coder"
  | "verifier"
  | "specialist";

export type BotBackendType = "pi-sdk" | "acp-stdio" | "pi-remote";

export interface BotBackendConfig {
  type: BotBackendType;
  /** acp-stdio: 启动本地 ACP Agent 的命令（如 "node" / "npx" / "gemini" / "claude-agent-acp"） */
  command?: string;
  /** acp-stdio: 命令行参数数组 */
  args?: string[];
  /** acp-stdio: 可选默认工作目录（留空则使用任务工作目录） */
  cwd?: string;
  /** acp-stdio: 额外环境变量 */
  env?: Record<string, string>;
  /** acp-stdio: 权限策略，当前默认 auto_approve */
  permissionMode?: "auto_approve";
  /** acp-stdio: 预设标识（如 mock / pi-acp / codex-acp / claude-acp / gemini / opencode / custom） */
  preset?: string;
  /** pi-remote: 预留远程 Pi Agent 服务端点 */
  remoteUrl?: string;
}

export interface AcpPreset {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly args: string[];
  readonly note: string;
}

/**
 * 常用 ACP Agent 启动预设（命令形态参考 openclaw/acpx agent-registry.ts）：
 * 额外内置 mock 预设，无需安装外部 CLI 即可零依赖测试 ACP 全链路。
 */
export const ACP_PRESETS: readonly AcpPreset[] = [
  {
    id: "mock",
    label: "本地 Mock 演练（零依赖）",
    command: "node",
    args: ["scripts/mock-acp-agent.ts"],
    note: "内置 ACP v1 测试服务，可立即验证握手、流式输出与权限自动放行",
  },
  {
    id: "pi-acp",
    label: "Pi（pi-acp）",
    command: "npx",
    args: ["-y", "--package=pi-acp@^0.0.36", "--", "pi-acp"],
    note: "参考 openclaw/acpx，需本地已安装 pi CLI",
  },
  {
    id: "codex-acp",
    label: "Codex（codex-acp）",
    command: "npx",
    args: ["-y", "--package=@agentclientprotocol/codex-acp@^2.16.0", "--", "codex-acp"],
    note: "官方 ACP 适配器，需提前完成 Codex 登录",
  },
  {
    id: "agy-acp",
    label: "Antigravity（agy acp）",
    command: "agy",
    args: ["acp"],
    note: "使用本机已安装并登录的 Antigravity CLI（agy acp）",
  },
  {
    id: "claude-acp",
    label: "Claude Code（claude-agent-acp）",
    command: "npx",
    args: ["-y", "--package=@agentclientprotocol/claude-agent-acp@^0.100.0", "--", "claude-agent-acp"],
    note: "官方 ACP 适配器，需提前完成 Claude Code 登录",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    command: "gemini",
    args: ["--acp"],
    note: "需本地安装 gemini CLI",
  },
  {
    id: "opencode",
    label: "OpenCode",
    command: "npx",
    args: ["-y", "--package=opencode-ai", "--", "opencode", "acp"],
    note: "支持直接启动 opencode acp",
  },
  {
    id: "custom",
    label: "自定义 ACP 命令",
    command: "",
    args: [],
    note: "任何遵守 ACP v1 stdio JSON-RPC 2.0 协议的本地程序",
  },
];

export interface BotStats {
  completed: number;
  approved: number;
  rejected: number;
  failed: number;
  breakerHits: number;
}

/**
 * 持久化 Bot 能力卡（Manifest + 自然语言能力介绍 + 动态信用分）：
 * 存储在 `.runtime/bots.json`，供「黑板管理员」通读简介做 1 次 LLM 智能组队与选领队。
 */
export interface BotProfile {
  readonly id: string;
  name: string;
  role: BotRole;
  enabled: boolean;
  builtin?: boolean;
  /** 可选预制头像 ID（`avatar-01` 至 `avatar-18`）。 */
  avatar?: string;
  /** ≤100 字自然语言能力简介：做什么、产出什么、最擅长哪类任务。 */
  description: string;
  /** 不擅长 / 明确拒绝接单的能力边界，防止管理员错派。 */
  antiScope: string;
  tags: string[];
  supportedTaskTypes: TaskType[];
  skills: string[];
  inlineSkillFiles: string[];
  tools: string[];
  systemPrompt: string;
  priority: number;
  maxConcurrency: number;
  creditScore: number;
  stats: BotStats;
  /** 不可篡改信用账本流水（最近 50 笔） */
  creditLedger?: CreditLedgerEntry[];
  /** 可插拔执行引擎：默认 pi-sdk，可切换为本地 ACP 进程或预留远程 Pi 服务 */
  backend?: BotBackendConfig;
  updatedAt: string;
}

export interface BotMatchCandidate {
  readonly botId: string;
  readonly botName: string;
  readonly totalScore: number;
  readonly tagScore: number;
  readonly creditBonus: number;
  readonly priorityBonus: number;
  readonly idleBonus: number;
  readonly matchedTags: string[];
  readonly busyCount: number;
}

export interface BotMatchResult {
  readonly chosen: BotProfile | null;
  readonly candidates: BotMatchCandidate[];
  readonly reason: string;
  readonly unmatchedTags: string[];
}

export type CreditEventKind = "approved" | "rejected" | "failed" | "breaker";
export type CreditTier = "gold" | "normal" | "probation" | "restricted";
export type CreditPartyRole = "solo" | "lead" | "member";

export interface CreditLedgerEntry {
  readonly id: string;
  readonly ts: string;
  readonly contractId?: string;
  readonly taskId?: string;
  readonly taskTitle?: string;
  readonly role: CreditPartyRole | "system";
  readonly event: CreditEventKind | "recovered" | "manual";
  readonly delta: number;
  readonly balanceAfter: number;
  readonly reason: string;
}

const CREDIT_MIN = 20;
const CREDIT_MAX = 150;
const LEDGER_MAX = 50;

/** 领队/单人主导 加权连带结算表 */
const LEAD_CREDIT_DELTA: Record<CreditEventKind, number> = {
  approved: 8,
  rejected: -12,
  breaker: -10,
  failed: -18,
};

/** 队员结算表 */
const MEMBER_CREDIT_DELTA: Record<CreditEventKind, number> = {
  approved: 5,
  rejected: -8,
  breaker: -6,
  failed: -12,
};

export function getCreditTier(score: number): CreditTier {
  if (score >= 110) return "gold";
  if (score >= 90) return "normal";
  if (score >= 70) return "probation";
  return "restricted";
}

export function getCreditTierLabel(tier: CreditTier): string {
  switch (tier) {
    case "gold": return "金牌";
    case "normal": return "正常";
    case "probation": return "观察期";
    case "restricted": return "限单";
  }
}

export function canLeadByCredit(score: number): boolean {
  return score >= 90;
}

export function canAcceptDispatchByCredit(score: number): boolean {
  return score >= 70;
}

const DEFAULT_META_BY_ID: Record<string, { description: string; antiScope: string }> = {
  "bot-prd-reviewer": {
    description:
      "专职产品需求评审与功能清单拆解。擅长审查软件/储能平台 PRD 的业务闭环、文图一致性与规则缺口，输出修改清单及四列可验收 Checklist，适合作为需求类小队领队。",
    antiScope: "不负责写代码、不做排期估时、不做视频导演/剪辑/海报设计/市场文案。",
  },
  "bot-rd-planner": {
    description:
      "专职研发任务拆解与排期规划。基于 PRD 与功能清单拆解前后端原子化研发任务表、参考人天、前置依赖及隐性底座兼容风险，方便导入 PingCode。",
    antiScope: "不写业务代码、不输出测试用例、不做音视频制作/视觉设计/运营推广。",
  },
  "bot-qa-designer": {
    description:
      "专职 QA 测试用例设计。依据 PRD 与研发改动范围运用 ISTQB 方法输出标准 7 列测试用例（含 P0/P1/P2 分级、边界异常、权限回归）与提测冒烟清单。",
    antiScope: "不写业务代码、不做产品需求评审或研发工期估算、不做音视频与美术创意工作。",
  },
  "bot-reviewer": {
    description:
      "专职只读代码审查与安全排查。擅长读取本地代码仓库分析架构耦合、边界异常、安全漏洞与可维护性问题，严格只读不修改文件。",
    antiScope: "不修改任何代码文件、不做视频剪辑/导演脚本/UI 美术/营销策划。",
  },
  "bot-coder": {
    description:
      "专职软件代码实现、Bug 修复与重构。可执行文件读写与 bash 命令完成开发与本地单测验证，擅长 TypeScript/Node.js/Web 工程。",
    antiScope: "不做视频剪辑/导演分镜/音频合成/平面设计/非研发类商务文档撰写。",
  },
  "bot-verifier": {
    description:
      "专职代码变更独立验收。在干净上下文中对照需求与验收条款核实代码、运行检查命令并给出 VERDICT: PASS/REJECT 裁决。",
    antiScope: "不负责大段功能开发、不做非软件研发类创意任务（如视频/设计/配音）。",
  },
};

let cachedBots: BotProfile[] | null = null;

function botsFilePath(): string {
  return join(loadConfig().projectRoot, ".runtime", "bots.json");
}

function nowIso(): string {
  return new Date().toISOString();
}

function buildBuiltinBots(): BotProfile[] {
  const { projectRoot } = loadConfig();
  const prdSkillDir = join(projectRoot, "skills", "prd-review");
  const rdSkillDir = join(projectRoot, "skills", "rd-planning");
  const qaSkillDir = join(projectRoot, "skills", "qa-testcase");
  const ts = nowIso();

  const emptyStats = (): BotStats => ({
    completed: 0,
    approved: 0,
    rejected: 0,
    failed: 0,
    breakerHits: 0,
  });

  return [
    {
      id: "bot-prd-reviewer",
      name: "PRD 评审与功能清单 Bot",
      role: "prd-reviewer",
      enabled: true,
      builtin: true,
      ...DEFAULT_META_BY_ID["bot-prd-reviewer"],
      tags: ["prd", "review-prd", "checklist", "product", "requirement"],
      supportedTaskTypes: ["prd-review", "rd-pipeline", "team-collab"],
      skills: [prdSkillDir],
      inlineSkillFiles: [join(prdSkillDir, "SKILL.md")],
      tools: ["read", "grep", "find", "ls"],
      systemPrompt:
        "你是专职 PRD 评审与功能清单拆解 Bot。严格按照下述技能规范输出评审报告与四列功能清单表格，不要修改任何文件。",
      priority: 100,
      maxConcurrency: 2,
      creditScore: 105,
      stats: emptyStats(),
      updatedAt: ts,
    },
    {
      id: "bot-rd-planner",
      name: "研发任务拆解与排期 Bot",
      role: "rd-planner",
      enabled: true,
      builtin: true,
      ...DEFAULT_META_BY_ID["bot-rd-planner"],
      tags: ["rd", "planning", "estimate", "architecture", "backend", "frontend"],
      supportedTaskTypes: ["rd-pipeline", "team-collab"],
      skills: [rdSkillDir],
      inlineSkillFiles: [join(rdSkillDir, "SKILL.md")],
      tools: ["read", "grep", "find", "ls"],
      systemPrompt:
        "你是专职研发任务拆解与排期规划 Bot。严格基于上游 PRD 与功能清单，按照下述技能规范输出扁平研发任务表、隐性底座项与待确认风险，不要修改任何文件。",
      priority: 100,
      maxConcurrency: 2,
      creditScore: 102,
      stats: emptyStats(),
      updatedAt: ts,
    },
    {
      id: "bot-qa-designer",
      name: "QA 测试用例拆解 Bot",
      role: "qa-designer",
      enabled: true,
      builtin: true,
      ...DEFAULT_META_BY_ID["bot-qa-designer"],
      tags: ["qa", "test", "testcase", "istqb", "quality", "smoke"],
      supportedTaskTypes: ["rd-pipeline", "team-collab"],
      skills: [qaSkillDir],
      inlineSkillFiles: [join(qaSkillDir, "SKILL.md")],
      tools: ["read", "grep", "find", "ls"],
      systemPrompt:
        "你是专职 QA 测试用例设计 Bot。严格联动上游 PRD、功能清单与研发任务拆解结果，按照下述技能规范输出标准 7 列测试用例清单、P0 冒烟范围与待确认口径，不要修改任何文件。",
      priority: 100,
      maxConcurrency: 2,
      creditScore: 103,
      stats: emptyStats(),
      updatedAt: ts,
    },
    {
      id: "bot-reviewer",
      name: "只读代码审查 Bot",
      role: "reviewer",
      enabled: true,
      builtin: true,
      ...DEFAULT_META_BY_ID["bot-reviewer"],
      tags: ["code", "code-review", "security", "audit", "readonly"],
      supportedTaskTypes: ["review", "team-collab"],
      skills: [join(projectRoot, "skills", "code-review")],
      inlineSkillFiles: [],
      tools: ["read", "grep", "find", "ls"],
      systemPrompt:
        "你是一个只读代码审查 Bot。严格基于实际读取的文件给出客观、简洁、可落地的审查结论，禁止修改任何文件。",
      priority: 100,
      maxConcurrency: 2,
      creditScore: 100,
      stats: emptyStats(),
      updatedAt: ts,
    },
    {
      id: "bot-coder",
      name: "代码实现 Bot",
      role: "coder",
      enabled: true,
      builtin: true,
      ...DEFAULT_META_BY_ID["bot-coder"],
      tags: ["code", "implement", "typescript", "debug", "refactor"],
      supportedTaskTypes: ["code-and-verify", "team-collab"],
      skills: [],
      inlineSkillFiles: [],
      tools: ["read", "edit", "write", "bash", "grep", "find", "ls"],
      systemPrompt:
        "你是一个资深研发执行 Bot。按任务需求做最小、干净、可验证的代码改动；完成后简要说明改了哪些文件及验证结果。若收到验收打回意见，逐条彻底修复。",
      priority: 100,
      maxConcurrency: 1,
      creditScore: 100,
      stats: emptyStats(),
      updatedAt: ts,
    },
    {
      id: "bot-verifier",
      name: "独立代码验收 Bot",
      role: "verifier",
      enabled: true,
      builtin: true,
      ...DEFAULT_META_BY_ID["bot-verifier"],
      tags: ["verify", "acceptance", "qa", "review", "gate"],
      supportedTaskTypes: ["code-and-verify", "team-collab"],
      skills: [join(projectRoot, "skills", "code-verify")],
      inlineSkillFiles: [],
      tools: ["read", "grep", "find", "ls", "bash"],
      systemPrompt:
        "你是一个独立验收 Bot，拥有全新的干净上下文。务必亲自核实代码和检查结果，在回复末尾单独成行输出 VERDICT: PASS 或 VERDICT: REJECT。",
      priority: 100,
      maxConcurrency: 2,
      creditScore: 100,
      stats: emptyStats(),
      updatedAt: ts,
    },
  ];
}

function saveBots(bots: BotProfile[]): void {
  const filePath = botsFilePath();
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(bots, null, 2), "utf8");
}

function ensureLoaded(): BotProfile[] {
  if (cachedBots) return cachedBots;
  const filePath = botsFilePath();
  if (existsSync(filePath)) {
    try {
      const raw = readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as BotProfile[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        let migrated = false;
        cachedBots = parsed.map((b) => {
          const fallbackMeta = DEFAULT_META_BY_ID[b.id];
          const description =
            typeof b.description === "string" && b.description.trim()
              ? b.description.trim()
              : fallbackMeta?.description ?? `${b.name}（专长标签：${(b.tags ?? []).join("、") || "通用"}）`;
          const antiScope =
            typeof b.antiScope === "string" && b.antiScope.trim()
              ? b.antiScope.trim()
              : fallbackMeta?.antiScope ?? "超出自身能力简介范围的任务应拒绝硬接。";
          if (!b.description || !b.antiScope) migrated = true;

          return {
            ...b,
            enabled: b.enabled !== false,
            description,
            antiScope,
            tags: Array.isArray(b.tags) ? b.tags : [],
            supportedTaskTypes: Array.isArray(b.supportedTaskTypes)
              ? b.supportedTaskTypes
              : ["team-collab"],
            skills: Array.isArray(b.skills) ? b.skills : [],
            inlineSkillFiles: Array.isArray(b.inlineSkillFiles) ? b.inlineSkillFiles : [],
            tools: Array.isArray(b.tools) ? b.tools : ["read", "grep", "find", "ls"],
            priority: typeof b.priority === "number" ? b.priority : 100,
            maxConcurrency:
              typeof b.maxConcurrency === "number" && b.maxConcurrency > 0
                ? b.maxConcurrency
                : 1,
            creditScore: typeof b.creditScore === "number" ? b.creditScore : 100,
            creditLedger: Array.isArray(b.creditLedger) ? b.creditLedger : [],
            stats: b.stats ?? {
              completed: 0,
              approved: 0,
              rejected: 0,
              failed: 0,
              breakerHits: 0,
            },
            updatedAt: b.updatedAt ?? nowIso(),
          };
        });
        if (migrated) saveBots(cachedBots);
        return cachedBots;
      }
    } catch {
      // 文件损坏时回退内置默认注册表并重建
    }
  }

  cachedBots = buildBuiltinBots();
  saveBots(cachedBots);
  return cachedBots;
}

function cloneBot(bot: BotProfile): BotProfile {
  return {
    ...bot,
    tags: [...bot.tags],
    supportedTaskTypes: [...bot.supportedTaskTypes],
    skills: [...bot.skills],
    inlineSkillFiles: [...bot.inlineSkillFiles],
    tools: [...bot.tools],
    stats: { ...bot.stats },
  };
}

function normalizeTags(tags: readonly string[] | undefined): string[] {
  if (!tags) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const clean = t.trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function listBots(options?: { includeDisabled?: boolean }): BotProfile[] {
  const bots = ensureLoaded();
  const filtered = options?.includeDisabled ? bots : bots.filter((b) => b.enabled);
  return filtered.map(cloneBot);
}

export function getBotById(id: string): BotProfile | undefined {
  const bot = ensureLoaded().find((b) => b.id === id);
  return bot ? cloneBot(bot) : undefined;
}

export interface UpsertBotInput {
  readonly id: string;
  readonly name: string;
  readonly role?: BotRole;
  readonly enabled?: boolean;
  readonly avatar?: string;
  readonly description?: string;
  readonly antiScope?: string;
  readonly tags?: string[];
  readonly supportedTaskTypes?: TaskType[];
  readonly skills?: string[];
  readonly inlineSkillFiles?: string[];
  readonly tools?: string[];
  readonly systemPrompt?: string;
  readonly priority?: number;
  readonly maxConcurrency?: number;
  readonly backend?: BotBackendConfig;
}

function normalizeBackend(input: BotBackendConfig | undefined): BotBackendConfig {
  if (!input || !input.type || input.type === "pi-sdk") {
    return { type: "pi-sdk" };
  }
  if (input.type === "pi-remote") {
    return {
      type: "pi-remote",
      remoteUrl: input.remoteUrl?.trim() || "",
    };
  }
  const command = input.command?.trim() || "";
  const args = Array.isArray(input.args)
    ? input.args.map((a) => String(a)).filter((a) => a.length > 0)
    : [];
  const env =
    input.env && typeof input.env === "object"
      ? Object.fromEntries(
          Object.entries(input.env)
            .map(([k, v]) => [k.trim(), String(v ?? "")])
            .filter(([k]) => Boolean(k)),
        )
      : undefined;
  return {
    type: "acp-stdio",
    preset: input.preset?.trim() || "custom",
    command,
    args,
    cwd: input.cwd?.trim() || undefined,
    env: env && Object.keys(env).length > 0 ? env : undefined,
    permissionMode: "auto_approve",
  };
}

function normalizeAvatar(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^avatar-(0[1-9]|1[0-8])$/.test(trimmed)) {
    throw new Error("头像标识仅支持 avatar-01 至 avatar-18。");
  }
  return trimmed;
}

export function upsertBot(input: UpsertBotInput): BotProfile {
  const cleanId = input.id.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,48}$/.test(cleanId)) {
    throw new Error("Bot ID 仅支持小写字母、数字、-、_，长度 2–49 位。");
  }
  const cleanName = input.name.trim();
  if (!cleanName) {
    throw new Error("Bot 名称不能为空。");
  }

  const bots = ensureLoaded();
  const existing = bots.find((b) => b.id === cleanId);
  const ts = nowIso();

  if (existing) {
    existing.name = cleanName;
    if (input.role) existing.role = input.role;
    if (typeof input.enabled === "boolean") existing.enabled = input.enabled;
    if (input.avatar !== undefined) {
      const avatar = normalizeAvatar(input.avatar);
      if (avatar) {
        existing.avatar = avatar;
      } else {
        delete existing.avatar;
      }
    }
    if (typeof input.description === "string" && input.description.trim()) {
      existing.description = input.description.trim();
    }
    if (typeof input.antiScope === "string") {
      existing.antiScope = input.antiScope.trim();
    }
    if (input.tags) existing.tags = normalizeTags(input.tags);
    if (input.supportedTaskTypes && input.supportedTaskTypes.length > 0) {
      existing.supportedTaskTypes = [...input.supportedTaskTypes];
    }
    if (input.skills) existing.skills = [...input.skills];
    if (input.inlineSkillFiles) existing.inlineSkillFiles = [...input.inlineSkillFiles];
    if (input.tools && input.tools.length > 0) existing.tools = [...input.tools];
    if (typeof input.systemPrompt === "string") existing.systemPrompt = input.systemPrompt;
    if (typeof input.priority === "number" && Number.isFinite(input.priority)) {
      existing.priority = Math.max(0, Math.min(200, Math.round(input.priority)));
    }
    if (typeof input.maxConcurrency === "number" && Number.isFinite(input.maxConcurrency)) {
      existing.maxConcurrency = Math.max(1, Math.min(10, Math.round(input.maxConcurrency)));
    }
    if (input.backend !== undefined) {
      existing.backend = normalizeBackend(input.backend);
    } else if (!existing.backend) {
      existing.backend = { type: "pi-sdk" };
    }
    existing.updatedAt = ts;
    saveBots(bots);
    return cloneBot(existing);
  }

  const tags = normalizeTags(input.tags);
  const profile: BotProfile = {
    id: cleanId,
    name: cleanName,
    role: input.role ?? "specialist",
    enabled: input.enabled ?? true,
    builtin: false,
    description:
      input.description?.trim() || `${cleanName}，擅长领域：${tags.join("、") || "通用协作"}。`,
    antiScope:
      input.antiScope?.trim() || "不处理超出自身能力简介范围的任务。",
    tags,
    supportedTaskTypes:
      input.supportedTaskTypes && input.supportedTaskTypes.length > 0
        ? [...input.supportedTaskTypes]
        : ["team-collab"],
    skills: input.skills ? [...input.skills] : [],
    inlineSkillFiles: input.inlineSkillFiles ? [...input.inlineSkillFiles] : [],
    tools:
      input.tools && input.tools.length > 0 ? [...input.tools] : ["read", "grep", "find", "ls"],
    systemPrompt:
      input.systemPrompt?.trim() ||
      `你是专职协作 Bot（${cleanName}）。请严格基于自身能力与事实输出简洁、可落地的成果。`,
    priority:
      typeof input.priority === "number" && Number.isFinite(input.priority)
        ? Math.max(0, Math.min(200, Math.round(input.priority)))
        : 100,
    maxConcurrency:
      typeof input.maxConcurrency === "number" && Number.isFinite(input.maxConcurrency)
        ? Math.max(1, Math.min(10, Math.round(input.maxConcurrency)))
        : 2,
    creditScore: 100,
    stats: { completed: 0, approved: 0, rejected: 0, failed: 0, breakerHits: 0 },
    creditLedger: [],
    backend: normalizeBackend(input.backend),
    updatedAt: ts,
  };
  const avatar = normalizeAvatar(input.avatar);
  if (avatar) profile.avatar = avatar;

  bots.push(profile);
  saveBots(bots);
  return cloneBot(profile);
}

export function patchBot(
  id: string,
  patch: Partial<Omit<UpsertBotInput, "id">>,
): BotProfile | undefined {
  const existing = ensureLoaded().find((b) => b.id === id);
  if (!existing) return undefined;
  return upsertBot({
    id: existing.id,
    name: patch.name ?? existing.name,
    role: patch.role ?? existing.role,
    enabled: patch.enabled ?? existing.enabled,
    avatar: patch.avatar !== undefined ? patch.avatar : existing.avatar,
    description: patch.description ?? existing.description,
    antiScope: patch.antiScope ?? existing.antiScope,
    tags: patch.tags ?? existing.tags,
    supportedTaskTypes: patch.supportedTaskTypes ?? existing.supportedTaskTypes,
    skills: patch.skills ?? existing.skills,
    inlineSkillFiles: patch.inlineSkillFiles ?? existing.inlineSkillFiles,
    tools: patch.tools ?? existing.tools,
    systemPrompt: patch.systemPrompt ?? existing.systemPrompt,
    priority: patch.priority ?? existing.priority,
    maxConcurrency: patch.maxConcurrency ?? existing.maxConcurrency,
    backend: patch.backend !== undefined ? patch.backend : existing.backend,
  });
}

export function deleteBot(id: string): boolean {
  const bots = ensureLoaded();
  const idx = bots.findIndex((b) => b.id === id);
  if (idx === -1) return false;
  if (bots[idx].builtin) {
    throw new Error("内置 Bot 不允许删除，请改用「停用」开关。");
  }
  bots.splice(idx, 1);
  saveBots(bots);
  return true;
}

export interface WeightedSettlementItem {
  readonly botId: string;
  readonly role: CreditPartyRole;
}

export interface AppliedSettlementResult {
  readonly botId: string;
  readonly botName: string;
  readonly role: CreditPartyRole;
  readonly event: CreditEventKind;
  readonly delta: number;
  readonly balanceAfter: number;
  readonly reason: string;
  readonly ts: string;
}

const EVENT_LABEL: Record<CreditEventKind, string> = {
  approved: "验收通过（已履约）",
  rejected: "打回重做（重签）",
  breaker: "触发熔断/超限（违约）",
  failed: "执行失败（违约）",
};

export function adjustBotCreditWeighted(
  items: readonly WeightedSettlementItem[],
  event: CreditEventKind,
  context?: { contractId?: string; taskId?: string; taskTitle?: string; note?: string },
): AppliedSettlementResult[] {
  const bots = ensureLoaded();
  const seen = new Set<string>();
  const results: AppliedSettlementResult[] = [];
  const ts = nowIso();

  for (const item of items) {
    if (!item.botId || seen.has(item.botId)) continue;
    seen.add(item.botId);
    const bot = bots.find((b) => b.id === item.botId);
    if (!bot) continue;

    const delta =
      item.role === "member" ? MEMBER_CREDIT_DELTA[event] : LEAD_CREDIT_DELTA[event];
    const nextScore = Math.max(CREDIT_MIN, Math.min(CREDIT_MAX, bot.creditScore + delta));
    bot.creditScore = nextScore;

    if (event === "approved") {
      bot.stats.approved += 1;
      bot.stats.completed += 1;
    } else if (event === "rejected") {
      bot.stats.rejected += 1;
    } else if (event === "failed") {
      bot.stats.failed += 1;
    } else if (event === "breaker") {
      bot.stats.breakerHits += 1;
    }

    const roleText = item.role === "lead" ? "领队" : item.role === "solo" ? "独立承接" : "队员";
    const reason = context?.note
      ? `${roleText} · ${EVENT_LABEL[event]}（${context.note}）`
      : `${roleText} · ${EVENT_LABEL[event]}`;

    if (!Array.isArray(bot.creditLedger)) bot.creditLedger = [];
    bot.creditLedger.unshift({
      id: `led-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ts,
      contractId: context?.contractId,
      taskId: context?.taskId,
      taskTitle: context?.taskTitle,
      role: item.role,
      event,
      delta,
      balanceAfter: nextScore,
      reason,
    });
    if (bot.creditLedger.length > LEDGER_MAX) {
      bot.creditLedger.length = LEDGER_MAX;
    }

    bot.updatedAt = ts;
    results.push({
      botId: bot.id,
      botName: bot.name,
      role: item.role,
      event,
      delta,
      balanceAfter: nextScore,
      reason,
      ts,
    });
  }

  if (results.length > 0) {
    saveBots(bots);
  }
  return results;
}

export function adjustBotCredit(
  botIds: readonly string[],
  event: CreditEventKind,
): BotProfile[] {
  const uniqueIds = [...new Set(botIds.filter(Boolean))];
  const items: WeightedSettlementItem[] = uniqueIds.map((botId) => ({
    botId,
    role: uniqueIds.length === 1 ? "solo" : "member",
  }));
  adjustBotCreditWeighted(items, event);
  const bots = ensureLoaded();
  return uniqueIds
    .map((id) => bots.find((b) => b.id === id))
    .filter((b): b is BotProfile => Boolean(b))
    .map(cloneBot);
}

/**
 * 人工恢复接单（将观察期/限单员工信用分恢复至 90 正常线，并记入信用账本）。
 */
export function recoverBotCredit(botId: string, note?: string): BotProfile | undefined {
  const bots = ensureLoaded();
  const bot = bots.find((b) => b.id === botId);
  if (!bot) return undefined;
  const target = Math.max(90, bot.creditScore);
  const delta = target - bot.creditScore;
  const ts = nowIso();
  bot.creditScore = target;
  if (!Array.isArray(bot.creditLedger)) bot.creditLedger = [];
  bot.creditLedger.unshift({
    id: `led-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts,
    role: "system",
    event: "recovered",
    delta,
    balanceAfter: target,
    reason: note?.trim() ? `人工恢复接单：${note.trim()}` : "人工恢复接单（重置至正常线 90）",
  });
  if (bot.creditLedger.length > LEDGER_MAX) {
    bot.creditLedger.length = LEDGER_MAX;
  }
  bot.updatedAt = ts;
  saveBots(bots);
  return cloneBot(bot);
}

export function eligibleMember(bot: BotProfile, project = getExecutionContext()?.project): boolean {
  if (!bot.enabled) return false;
  if (bot.role === "coder" || getExecutionContext()?.implementation) return canImplement(bot, project);
  return !project || project.members.some(m => m.botId === bot.id);
}

export class EnginePermissionError extends Error {}

// Dispatch and execution must use the same effective permissions and project override.
export function resolveBotAccess(bot: BotProfile | undefined, project: ProjectRecord | undefined, allowWrite: boolean) {
  const member = project?.members.find(m => m.botId === bot?.id);
  const backend = member?.acpOverride ?? bot?.backend;
  const readOnly = !allowWrite || member?.permission === "read-only";
  if (readOnly && backend?.type === "acp-stdio") {
    throw new EnginePermissionError(`${bot?.name} 在此任务中只读，通用 ACP 无法强制只读。请在「项目团队 → 编辑」为该同事选择 Pi SDK。`);
  }
  return { backend, readOnly };
}

// Rank only candidates that have already passed capability, credit and permission checks.
export function projectPriority(botId: string, project?: ProjectRecord) {
  if (project?.members.find(m => m.botId === botId)?.reserve) return -1;
  return project?.leadBotId === botId ? 1 : 0;
}

export interface ScoreMatchInput {
  readonly project?: ProjectRecord;
  readonly implementation?: boolean;
  readonly role?: BotRole;
  readonly taskType?: TaskType;
  readonly requiredTags?: readonly string[];
  readonly activeCounts?: ReadonlyMap<string, number>;
  readonly excludeBotIds?: ReadonlySet<string>;
  /** 若为 true，观察期（<90）员工不可被选中担任领队/独立主导 */
  readonly requireLeadEligible?: boolean;
}

/**
 * 兜底/单角色确定性规则定标引擎（0 Token）：
 * 自动执行三档信用约束：
 * - <70 分（限单）：禁止主动派单
 * - 70–89 分（观察期）：降权，且 requireLeadEligible 时不可担任领队
 * - ≥110 分（金牌）：加权优先
 */
export function scoreAndSelectBot(input: ScoreMatchInput): BotMatchResult {
  const required = normalizeTags(input.requiredTags);
  const allEnabled = ensureLoaded().filter((b) => b.enabled);

  const pool = allEnabled.filter((bot) => {
    if (!eligibleMember(bot, input.project)) return false;
    if (input.implementation && !canImplement(bot, input.project ?? getExecutionContext()?.project)) return false;
    const target = getExecutionContext()?.targetBotId;
    if (target && (!input.role || input.role === leadRole(input.taskType || "")) && bot.id !== target) return false;
    if (input.excludeBotIds?.has(bot.id)) return false;
    if (input.role && bot.role !== input.role) return false;
    if (input.taskType && !bot.supportedTaskTypes.includes(input.taskType)) return false;
    if (!canAcceptDispatchByCredit(bot.creditScore)) return false;
    // Completing a disputed contract is not a new lead appointment. The <70 floor still applies.
    if (input.requireLeadEligible && !canLeadByCredit(bot.creditScore) && getExecutionContext()?.reworkLead !== bot.id) return false;
    const busy = input.activeCounts?.get(bot.id) ?? 0;
    if (busy >= bot.maxConcurrency) return false;
    return true;
  });

  if (pool.length === 0) {
    return {
      chosen: null,
      candidates: [],
      unmatchedTags: required,
      reason: `暂无可接单且信用达标的${input.role === "reviewer" ? "代码审查" : ""}同事，请检查项目团队、权限和信用状态。`,
    };
  }

  const scored: BotMatchCandidate[] = [];
  for (const bot of pool) {
    const botTagSet = new Set(normalizeTags(bot.tags));
    const matchedTags = required.filter((tag) => botTagSet.has(tag));
    if (required.length > 0 && matchedTags.length === 0) {
      continue;
    }

    const busyCount = input.activeCounts?.get(bot.id) ?? 0;
    const tagScore =
      required.length > 0 ? Math.round((matchedTags.length / required.length) * 60) : 20;
    const tier = getCreditTier(bot.creditScore);
    const tierAdjust = tier === "gold" ? 10 : tier === "probation" ? -18 : 0;
    const creditBonus = Number((bot.creditScore * 0.3 + tierAdjust).toFixed(1));
    const priorityBonus = Number((bot.priority * 0.1).toFixed(1));
    const idleBonus = busyCount === 0 ? 15 : -busyCount * 8;
    const totalScore = Number((tagScore + creditBonus + priorityBonus + idleBonus).toFixed(1));

    scored.push({
      botId: bot.id,
      botName: bot.name,
      totalScore,
      tagScore,
      creditBonus,
      priorityBonus,
      idleBonus,
      matchedTags,
      busyCount,
    });
  }

  if (scored.length === 0) {
    return {
      chosen: null,
      candidates: [],
      unmatchedTags: required,
      reason: "暂无符合所需能力的同事，请调整任务要求或项目团队。",
    };
  }

  const team = input.taskType === "team-collab" ? input.project ?? getExecutionContext()?.project : undefined;
  scored.sort((a, b) => projectPriority(b.botId, team) - projectPriority(a.botId, team) ||
    b.totalScore - a.totalScore);
  const top = scored[0];
  const chosen = pool.find((b) => b.id === top.botId) ?? null;

  return {
    chosen: chosen ? cloneBot(chosen) : null,
    candidates: scored,
    unmatchedTags: required.filter((tag) => !top.matchedTags.includes(tag)),
    reason: `规则兜底选中 ${top.botId}（总分 ${top.totalScore}）`,
  };
}
