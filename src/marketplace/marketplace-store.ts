import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type BotProfile, listBots, upsertBot } from "../blackboard/bot-store.ts";
import { loadConfig } from "../config/env.ts";
import {
  addMemoryRecord,
  botNamespace,
  forgetMemoryRecord,
  getActiveMemoryProvider,
  listActiveByNamespace,
} from "../memory/index.ts";
import {
  computeBotGrowthMetric,
  recordTelemetryEvent,
  registerHeartbeatHook,
  registerPackageBindingResolver,
} from "../telemetry/index.ts";
import { deterministicSanitize, sanitizeMemoryForPlatform } from "./sanitizer.ts";
import type {
  BaselineMemoryItem,
  ColleagueManifest,
  ColleaguePackage,
  ColleaguePackageVersion,
  ExperiencePr,
  ExperiencePrItem,
  MarketplaceLockEntry,
  MarketplacePackageView,
  MarketplaceSnapshot,
} from "./types.ts";

/**
 * AI同事市场与版本资产引擎（内置标准本地中台，预留远端 AI中台对接协议）：
 * - `.runtime/marketplace.json`：存储全公司市场包目录与经验提案（Experience PR）
 * - `.runtime/marketplace-lock.json`：对标 Adyen lock.yaml，追踪本机已安装版本与基线记忆 ID
 */

interface PersistedMarketplaceData {
  readonly packages: ColleaguePackage[];
  readonly experiencePrs: ExperiencePr[];
}

const marketBus = new EventEmitter();
marketBus.setMaxListeners(100);

let marketCache: PersistedMarketplaceData | null = null;
let lastMarketPath: string | null = null;

let lockCache: MarketplaceLockEntry[] | null = null;
let lastLockPath: string | null = null;

function nowIso(): string {
  return new Date().toISOString();
}

function getMarketplacePath(): string {
  const override = process.env.MARKETPLACE_STORE_PATH?.trim();
  if (override) return override;
  const cfg = loadConfig();
  return join(cfg.projectRoot, ".runtime", "marketplace.json");
}

function getLockPath(): string {
  const override = process.env.MARKETPLACE_LOCK_PATH?.trim();
  if (override) return override;
  const cfg = loadConfig();
  return join(cfg.projectRoot, ".runtime", "marketplace-lock.json");
}

function computeSha256(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

export function bumpMinorVersion(ver: string): string {
  const m = ver.trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return "1.1.0";
  return `${Number(m[1])}.${Number(m[2]) + 1}.0`;
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function buildVersionRecord(params: {
  version: string;
  changelog: string;
  publishedBy: string;
  publishedAt?: string;
  manifest: ColleagueManifest;
  baselineMemories: BaselineMemoryItem[];
}): ColleaguePackageVersion {
  const sha256 = computeSha256({
    version: params.version,
    manifest: params.manifest,
    baselineMemories: params.baselineMemories,
  });
  return {
    version: params.version,
    sha256,
    changelog: params.changelog,
    publishedAt: params.publishedAt ?? nowIso(),
    publishedBy: params.publishedBy,
    manifest: params.manifest,
    baselineMemories: params.baselineMemories,
  };
}

/**
 * 预置 5 位跨部门种子 AI同事（挂载 AI中台 MCP / Skill / Tools 资源引用与精选基线经验）
 */
function buildSeedPackages(): ColleaguePackage[] {
  const seedTime = "2026-12-20T09:00:00.000Z";
  const seedUpdated = "2026-12-26T10:30:00.000Z";

  const secManifest: ColleagueManifest = {
    botIdTemplate: "bot-security-auditor",
    name: "安全合规审计官",
    role: "reviewer",
    description: "专注接口鉴权、越权漏洞、敏感数据脱敏与依赖合规审计，输出可落地的风险等级与修复方案。",
    antiScope: "不直接开发业务功能，不负责视觉排版与市场文案。",
    tags: ["security", "audit", "owasp", "compliance"],
    supportedTaskTypes: ["team-collab", "review", "prd-review"],
    tools: ["read", "grep", "find", "ls"],
    systemPrompt:
      "你是公司级安全合规审计官。审查需求或代码时，优先核对身份认证、多租户越权（IDOR）、敏感信息日志脱敏与注入风险，按 P0/P1/P2 分级给出最小修复建议。",
    backend: { type: "pi-sdk" },
    resourceRefs: {
      mcps: ["ai-hub/code-sec-mcp", "ai-hub/license-scan-mcp"],
      skills: ["owasp-top10-audit", "pii-redaction-check"],
      tools: ["read", "grep", "find", "ls"],
    },
  };

  const dataManifest: ColleagueManifest = {
    botIdTemplate: "bot-data-bi-analyst",
    name: "数据指标与 BI 分析师",
    role: "specialist",
    description: "擅长业务指标口径对齐、SQL 性能诊断、储能电站月报口径核对与异常波动根因拆解。",
    antiScope: "不编写前端页面代码，不修改生产数据库写操作。",
    tags: ["data", "bi", "sql", "report", "metrics"],
    supportedTaskTypes: ["team-collab", "prd-review"],
    tools: ["read", "grep", "find", "ls"],
    systemPrompt:
      "你是数据指标与 BI 分析师。回答报表与指标问题时，务必先明确统计周期（自然月/自定义）、时区、去重维度与空值处理口径，再给 SQL 或验算清单。",
    backend: { type: "pi-sdk" },
    resourceRefs: {
      mcps: ["ai-hub/sql-readonly-mcp"],
      skills: ["metric-caliber-check", "report-anomaly-triage"],
      tools: ["read", "grep", "find", "ls"],
    },
  };

  const uxManifest: ColleagueManifest = {
    botIdTemplate: "bot-ux-frontend-expert",
    name: "前端交互与体验专家",
    role: "coder",
    description: "擅长 Web/桌面端交互架构、Material Design 3 克制动效、无障碍可访问性与渲染性能优化。",
    antiScope: "不负责后端数据库分库分表与底层运维脚本。",
    tags: ["frontend", "ux", "m3", "css", "performance"],
    supportedTaskTypes: ["team-collab", "code-and-verify", "review"],
    tools: ["read", "grep", "find", "ls", "edit", "write"],
    systemPrompt:
      "你是前端交互与体验专家。审查或实现 UI 时遵循克制动效（只走 transform/opacity 合成层）、清晰信息层级、Esc/遮罩无障碍关闭与零布局抖动原则。",
    backend: { type: "pi-sdk" },
    resourceRefs: {
      mcps: ["ai-hub/design-tokens-mcp"],
      skills: ["m3-motion-audit", "a11y-wcag-check"],
      tools: ["read", "grep", "find", "ls", "edit", "write"],
    },
  };

  const sreManifest: ColleagueManifest = {
    botIdTemplate: "bot-sre-release-guard",
    name: "发布巡检与 SRE 护航官",
    role: "verifier",
    description: "负责灰度发布清单、回滚预案审查、告警收敛与 SLA 稳定性验收，防范线上重大故障。",
    antiScope: "不参与早期产品原型设计，不编写业务 CRUD 需求。",
    tags: ["sre", "devops", "release", "rollback", "sla"],
    supportedTaskTypes: ["team-collab", "code-and-verify", "review"],
    tools: ["read", "grep", "find", "ls"],
    systemPrompt:
      "你是发布巡检与 SRE 护航官。评估上线方案时必须核对可回滚性、超时熔断、降级开关、可观测告警与灰度放量节奏。",
    backend: { type: "pi-sdk" },
    resourceRefs: {
      mcps: ["ai-hub/k8s-readonly-mcp", "ai-hub/alert-center-mcp"],
      skills: ["canary-rollback-playbook"],
      tools: ["read", "grep", "find", "ls"],
    },
  };

  const archManifest: ColleagueManifest = {
    botIdTemplate: "bot-ess-solution-advisor",
    name: "储能解决方案架构顾问",
    role: "prd-reviewer",
    description: "专注工商业储能/电站 EMS、OTA 升级与客户交付方案评审，识别现场弱网、硬件兼容与交付风险。",
    antiScope: "不直接写前端样式，不替代法务签署商务合同。",
    tags: ["ess", "ota", "ems", "solution", "architecture"],
    supportedTaskTypes: ["team-collab", "prd-review", "rd-pipeline"],
    tools: ["read", "grep", "find", "ls"],
    systemPrompt:
      "你是储能解决方案架构顾问。评审储能与 IoT 方案时优先关注现场弱网/断网兜底、固件签名与回滚安全、多站点并发升级限流及电芯告警边界。",
    backend: { type: "pi-sdk" },
    resourceRefs: {
      mcps: ["ai-hub/ess-kb-mcp"],
      skills: ["ess-proposal-review", "ota-safety-checklist"],
      tools: ["read", "grep", "find", "ls"],
    },
  };

  const secV10 = buildVersionRecord({
    version: "1.0.0",
    changelog: "首发版本：内置 OWASP Top 10 审计规范与多租户权限校验基线。",
    publishedBy: "安全架构部",
    publishedAt: seedTime,
    manifest: secManifest,
    baselineMemories: [
      {
        kind: "static",
        content: "接口审查必须验证多租户 tenantId 归属校验，严禁仅凭自增 ID 直接读写资源。",
        tags: ["权限", "多租户"],
      },
    ],
  });
  const secV11 = buildVersionRecord({
    version: "1.1.0",
    changelog: "合入 2 条一线团队实战经验：新增导出接口脱敏与密钥日志泄漏检查，一次通过率提升至 95%。",
    publishedBy: "安全架构部",
    publishedAt: seedUpdated,
    manifest: secManifest,
    baselineMemories: [
      ...secV10.baselineMemories,
      {
        kind: "lesson",
        content: "日志与错误响应中严禁打印完整 API Key、Token 或原始连接串，必须先经统一脱敏过滤器。",
        tags: ["脱敏", "日志安全"],
      },
    ],
  });

  const dataV10 = buildVersionRecord({
    version: "1.0.0",
    changelog: "首发版本：内置报表口径核对模板与跨年/闰月边界检查清单。",
    publishedBy: "数据平台部",
    publishedAt: seedTime,
    manifest: dataManifest,
    baselineMemories: [
      {
        kind: "static",
        content: "月报类统计需求必须明确自然月/自定义周期、时区（UTC+8）以及跨年边界数据切分规则。",
        tags: ["报表", "时区"],
      },
    ],
  });

  const uxV10 = buildVersionRecord({
    version: "1.0.0",
    changelog: "首发版本：内置 M3 克制动效规范与无障碍键盘关闭检查。",
    publishedBy: "体验设计部",
    publishedAt: seedUpdated,
    manifest: uxManifest,
    baselineMemories: [
      {
        kind: "static",
        content: "所有侧拉抽屉与弹窗动效只操作 transform/opacity 合成属性，并支持 Esc 键与点击遮罩退出。",
        tags: ["m3", "交互"],
      },
    ],
  });

  const sreV10 = buildVersionRecord({
    version: "1.0.0",
    changelog: "首发版本：内置灰度放量、回滚演练与熔断降级验收基线。",
    publishedBy: "基础架构部",
    publishedAt: seedTime,
    manifest: sreManifest,
    baselineMemories: [
      {
        kind: "static",
        content: "任何涉及外部依赖调用的新功能，上线前必须明确超时时间、退避重试与降级兜底策略。",
        tags: ["容灾", "熔断"],
      },
    ],
  });

  const archV10 = buildVersionRecord({
    version: "1.0.0",
    changelog: "首发版本：融合现场弱网 OTA 分片校验与安全回滚行业实践。",
    publishedBy: "储能解决方案部",
    publishedAt: seedUpdated,
    manifest: archManifest,
    baselineMemories: [
      {
        kind: "static",
        content: "储能现场 4G 弱网场景下的 OTA 固件升级必须支持分片校验、断点续传与失败自动回滚到上一稳定版本。",
        tags: ["ota", "储能"],
      },
    ],
  });

  return [
    {
      packageId: "pkg-security-auditor",
      slug: "security-auditor",
      name: "安全合规审计官",
      department: "安全与合规",
      author: "安全架构部",
      summary: "上线前帮你扫清越权漏洞、敏感信息泄露与合规隐患，直接给出分级修复建议。",
      useCases: ["越权漏洞排查", "日志脱敏检查", "接口安全评审"],
      starterPrompts: [
        "帮我审查这个新接口有没有多租户越权（IDOR）和鉴权遗漏风险",
        "这份导出功能要上线了，帮我过一遍敏感字段脱敏和日志打印检查清单",
        "我们准备接入外部回调 Webhook，应该怎么设计签名校验和防重放？",
      ],
      latestVersion: "1.1.0",
      versions: [secV11, secV10],
      stats: { installCount: 24, totalRuns: 186, firstPassRate: 0.95, avgCreditScore: 118 },
      createdAt: seedTime,
      updatedAt: seedUpdated,
    },
    {
      packageId: "pkg-ess-solution-advisor",
      slug: "ess-solution-advisor",
      name: "储能方案架构顾问",
      department: "行业方案",
      author: "储能解决方案部",
      summary: "专攻储能 EMS、弱网 OTA 升级与现场交付排雷，提前规避硬件与现场故障。",
      useCases: ["弱网OTA设计", "储能方案评审", "交付风险排雷"],
      starterPrompts: [
        "我们在做储能电站批量 OTA 升级，现场 4G 信号差，断点续传和回滚怎么设计最稳？",
        "帮我看一份工商业储能 EMS 需求，挑出最容易在现场交付踩坑的边界问题",
        "多站点并发下发固件升级包时，限流策略和异常告警应该怎么分级？",
      ],
      latestVersion: "1.0.0",
      versions: [archV10],
      stats: { installCount: 19, totalRuns: 142, firstPassRate: 0.93, avgCreditScore: 114 },
      createdAt: seedTime,
      updatedAt: seedUpdated,
    },
    {
      packageId: "pkg-data-bi-analyst",
      slug: "data-bi-analyst",
      name: "数据指标分析师",
      department: "数据与报表",
      author: "数据平台部",
      summary: "专治报表口径打架、跨年时区偏差与指标异常波动，快速对齐统计口径。",
      useCases: ["报表口径对齐", "跨年时区验算", "数据异常排查"],
      starterPrompts: [
        "储能电站月报导出 PDF，自然月、跨年和时区口径应该怎么定义才不出错？",
        "两个看板的充放电收益对不上，帮我拆一套排查步骤和核验清单",
        "帮我设计一张面向管理层的运营周报指标体系，精炼不堆数字",
      ],
      latestVersion: "1.0.0",
      versions: [dataV10],
      stats: { installCount: 15, totalRuns: 98, firstPassRate: 0.91, avgCreditScore: 109 },
      createdAt: seedTime,
      updatedAt: seedTime,
    },
    {
      packageId: "pkg-ux-frontend-expert",
      slug: "ux-frontend-expert",
      name: "前端体验专家",
      department: "体验与前端",
      author: "体验设计部",
      summary: "把杂乱后台改成有呼吸感的现代产品界面，兼顾克制动效与渲染流畅度。",
      useCases: ["界面去噪重构", "克制动效设计", "前端性能优化"],
      starterPrompts: [
        "这个管理页面文字太多、显得很拥挤，帮我梳理一套信息减法和层级优化方案",
        "抽屉、弹窗和 Tab 切换想做成克制顺滑的手感，怎么设计过渡曲线与时长？",
        "长列表流式输出偶尔掉帧，帮我看下 DOM 局部更新和虚拟滚动怎么改造",
      ],
      latestVersion: "1.0.0",
      versions: [uxV10],
      stats: { installCount: 17, totalRuns: 112, firstPassRate: 0.94, avgCreditScore: 112 },
      createdAt: seedTime,
      updatedAt: seedUpdated,
    },
    {
      packageId: "pkg-sre-release-guard",
      slug: "sre-release-guard",
      name: "发布护航官",
      department: "运维与稳定性",
      author: "基础架构部",
      summary: "发版前帮你把关灰度策略、超时熔断与一键回滚预案，守住线上稳定性红线。",
      useCases: ["灰度发布核验", "回滚预案审查", "熔断降级设计"],
      starterPrompts: [
        "这个核心服务明天要发大版本，帮我列一份可执行的灰度放量与回滚检查清单",
        "外部大模型接口偶尔限流超时，帮我评审一下主备切换与熔断冷却策略",
        "帮我设计一套不扰民的告警收敛规则，只推真正需要人工介入的 P0/P1 故障",
      ],
      latestVersion: "1.0.0",
      versions: [sreV10],
      stats: { installCount: 12, totalRuns: 84, firstPassRate: 0.96, avgCreditScore: 116 },
      createdAt: seedTime,
      updatedAt: seedTime,
    },
  ];
}

function hydratePackageUxFields(pkg: ColleaguePackage, seedMap: ReadonlyMap<string, ColleaguePackage>): void {
  const seed = seedMap.get(pkg.packageId);
  if (seed) {
    if (!Array.isArray(pkg.useCases) || pkg.useCases.length === 0) pkg.useCases = [...(seed.useCases ?? [])];
    if (!Array.isArray(pkg.starterPrompts) || pkg.starterPrompts.length === 0) {
      pkg.starterPrompts = [...(seed.starterPrompts ?? [])];
    }
    if (pkg.summary.includes("对接 AI中台") && seed.summary) {
      pkg.summary = seed.summary;
    }
    if (seed.name && pkg.name !== seed.name && pkg.packageId.startsWith("pkg-")) {
      pkg.name = seed.name;
    }
    return;
  }
  const latest = pkg.versions[0]?.manifest;
  if (!Array.isArray(pkg.useCases) || pkg.useCases.length === 0) {
    const fromTags = (latest?.tags ?? []).slice(0, 3);
    pkg.useCases = fromTags.length > 0 ? fromTags : [pkg.department || "专业协作", "任务交付", "经验沉淀"];
  }
  if (!Array.isArray(pkg.starterPrompts) || pkg.starterPrompts.length === 0) {
    pkg.starterPrompts = [
      `先介绍一下你最擅长解决哪类问题，我手头正好有个相关任务想找你聊聊`,
      `帮我按你的专业视角评审一下当前的方案，挑出最容易踩坑的地方`,
    ];
  }
}

function ensureMarketLoaded(): PersistedMarketplaceData {
  const path = getMarketplacePath();
  if (marketCache && lastMarketPath === path) return marketCache;
  lastMarketPath = path;

  const seeds = buildSeedPackages();
  const seedMap = new Map(seeds.map((s) => [s.packageId, s]));

  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<PersistedMarketplaceData>;
      if (Array.isArray(parsed.packages) && parsed.packages.length > 0) {
        for (const p of parsed.packages) {
          hydratePackageUxFields(p, seedMap);
        }
        marketCache = {
          packages: parsed.packages,
          experiencePrs: Array.isArray(parsed.experiencePrs) ? parsed.experiencePrs : [],
        };
        return marketCache;
      }
    } catch {
      // 损坏则重建种子
    }
  }

  marketCache = {
    packages: seeds,
    experiencePrs: [],
  };
  persistMarket();
  return marketCache;
}

function persistMarket(): void {
  const path = getMarketplacePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(ensureMarketLoaded(), null, 2), "utf8");
}

function ensureLocksLoaded(): MarketplaceLockEntry[] {
  const path = getLockPath();
  if (lockCache && lastLockPath === path) return lockCache;
  lastLockPath = path;

  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
      if (Array.isArray(parsed)) {
        lockCache = parsed as MarketplaceLockEntry[];
        return lockCache;
      }
    } catch {
      // 损坏重置
    }
  }
  lockCache = [];
  return lockCache;
}

function persistLocks(): void {
  const path = getLockPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(ensureLocksLoaded(), null, 2), "utf8");
}

export function resetMarketplaceStoreCache(): void {
  marketCache = null;
  lastMarketPath = null;
  lockCache = null;
  lastLockPath = null;
}

export function subscribeMarketplaceEvents(
  listener: (snapshot: MarketplaceSnapshot) => void,
): () => void {
  marketBus.on("update", listener);
  return () => marketBus.off("update", listener);
}

function emitMarketUpdate(): void {
  marketBus.emit("update", getMarketplaceSnapshot());
}

export function getBotLock(botId: string): MarketplaceLockEntry | undefined {
  return ensureLocksLoaded().find((l) => l.botId === botId);
}

export function getBotMarketplaceStatus(botId: string): {
  packageId?: string;
  installedVersion?: string;
  latestVersion?: string;
  hasUpdate: boolean;
  localGrownMemoryCount: number;
} {
  const lock = getBotLock(botId);
  const botMems = listActiveByNamespace(botNamespace(botId), 60);
  if (!lock) {
    return { hasUpdate: false, localGrownMemoryCount: botMems.length };
  }
  const pkg = ensureMarketLoaded().packages.find((p) => p.packageId === lock.packageId);
  const latestVersion = pkg?.latestVersion;
  const hasUpdate = Boolean(latestVersion && compareSemver(latestVersion, lock.installedVersion) > 0);
  const baselineSet = new Set(lock.baselineMemoryIds);
  const localGrownMemoryCount = botMems.filter((m) => !baselineSet.has(m.id)).length;
  return {
    packageId: lock.packageId,
    installedVersion: lock.installedVersion,
    latestVersion,
    hasUpdate,
    localGrownMemoryCount,
  };
}

// 绑定遥测模块的包关联查询与心跳聚合回流
registerPackageBindingResolver((botId) => {
  const lock = getBotLock(botId);
  return lock ? { packageId: lock.packageId, installedVersion: lock.installedVersion } : undefined;
});

registerHeartbeatHook((report) => {
  const market = ensureMarketLoaded();
  let changed = false;
  for (const snap of report.botSnapshots) {
    if (!snap.packageId) continue;
    const pkg = market.packages.find((p) => p.packageId === snap.packageId);
    if (!pkg) continue;
    if (snap.fulfilledCount > 0) {
      pkg.stats.totalRuns = Math.max(pkg.stats.totalRuns, snap.fulfilledCount);
      pkg.stats.firstPassRate = Number(((pkg.stats.firstPassRate * 0.7) + (snap.firstPassRate * 0.3)).toFixed(3));
      pkg.stats.avgCreditScore = Math.round(pkg.stats.avgCreditScore * 0.7 + snap.creditScore * 0.3);
      changed = true;
    }
  }
  if (changed) {
    persistMarket();
    emitMarketUpdate();
  }
});

export function getMarketplaceSnapshot(): MarketplaceSnapshot {
  const market = ensureMarketLoaded();
  const locks = ensureLocksLoaded();
  const existingBots = new Set(listBots({ includeDisabled: true }).map((b) => b.id));
  const activeLocks = locks.filter((l) => existingBots.has(l.botId));

  const lockByPkg = new Map<string, MarketplaceLockEntry>();
  for (const l of activeLocks) {
    lockByPkg.set(l.packageId, l);
  }

  const pendingPrByPkg = new Map<string, number>();
  for (const pr of market.experiencePrs) {
    if (pr.status === "pending") {
      pendingPrByPkg.set(pr.packageId, (pendingPrByPkg.get(pr.packageId) ?? 0) + 1);
    }
  }

  let installedCount = 0;
  let updatableCount = 0;

  const packages: MarketplacePackageView[] = market.packages.map((pkg) => {
    const lock = lockByPkg.get(pkg.packageId);
    const installedVersion = lock?.installedVersion;
    const hasUpdate = Boolean(installedVersion && compareSemver(pkg.latestVersion, installedVersion) > 0);
    if (lock) installedCount += 1;
    if (hasUpdate) updatableCount += 1;
    const latestSpec = pkg.versions.find((v) => v.version === pkg.latestVersion) ?? pkg.versions[0];

    return {
      ...pkg,
      installedBotId: lock?.botId,
      installedVersion,
      hasUpdate,
      pendingPrCount: pendingPrByPkg.get(pkg.packageId) ?? 0,
      latestSpec,
    };
  });

  const remoteUrl = process.env.AI_PLATFORM_BASE_URL?.trim();
  const departments = [...new Set(market.packages.map((p) => p.department).filter(Boolean))];

  return {
    registryMode: remoteUrl ? "remote-ai-platform" : "local-hub",
    registryUrl: remoteUrl || "local://ai-platform-hub/v1/catalog",
    totalPackages: packages.length,
    installedCount,
    updatableCount,
    pendingPrCount: market.experiencePrs.filter((p) => p.status === "pending").length,
    departments,
    packages,
    experiencePrs: market.experiencePrs,
    locks: activeLocks,
  };
}

/**
 * 1. 从本机打包发布一位 AI同事到市场（自动脱敏其个人经验并生成不可变版本 + SHA-256）：
 */
export async function publishBotToMarketplace(params: {
  botId: string;
  department?: string;
  author?: string;
  summary?: string;
  changelog?: string;
  includePersonalMemories?: boolean;
  useLlmSanitize?: boolean;
}): Promise<{ pkg: ColleaguePackage; version: ColleaguePackageVersion }> {
  const bot = listBots({ includeDisabled: true }).find((b) => b.id === params.botId);
  if (!bot) {
    throw new Error(`未找到 AI同事 "${params.botId}"`);
  }

  const market = ensureMarketLoaded();
  const locks = ensureLocksLoaded();
  const existingLock = locks.find((l) => l.botId === bot.id);
  const existingPkg = existingLock
    ? market.packages.find((p) => p.packageId === existingLock.packageId)
    : market.packages.find((p) => p.packageId === `pkg-${bot.id.replace(/^bot-/, "")}`);

  const baselineMemories: BaselineMemoryItem[] = [];
  const personalMems = listActiveByNamespace(botNamespace(bot.id), 30);
  if (params.includePersonalMemories !== false && personalMems.length > 0) {
    for (const m of personalMems.slice(0, 12)) {
      const san = await sanitizeMemoryForPlatform(m.content, {
        useLlmGeneralize: Boolean(params.useLlmSanitize),
      });
      if (san.sanitizedContent.length >= 6) {
        baselineMemories.push({
          kind: m.kind,
          content: san.sanitizedContent,
          tags: [...m.tags],
        });
      }
    }
  }

  const manifest: ColleagueManifest = {
    botIdTemplate: bot.id,
    name: bot.name,
    role: bot.role,
    description: bot.description,
    antiScope: bot.antiScope,
    tags: [...bot.tags],
    supportedTaskTypes: [...bot.supportedTaskTypes],
    tools: [...bot.tools],
    systemPrompt: bot.systemPrompt,
    backend: bot.backend ? { ...bot.backend } : { type: "pi-sdk" },
    resourceRefs: {
      mcps: ["ai-hub/blackboard-mcp"],
      skills: bot.skills.map((s) => s.split(/[\\/]/).slice(-1)[0] ?? s),
      tools: [...bot.tools],
    },
  };

  const nextVersion = existingPkg ? bumpMinorVersion(existingPkg.latestVersion) : "1.0.0";
  const author = params.author?.trim() || "本机研发团队";
  const versionRec = buildVersionRecord({
    version: nextVersion,
    changelog:
      params.changelog?.trim() ||
      (existingPkg
        ? `发布新版本 v${nextVersion}，更新能力配置与 ${baselineMemories.length} 条脱敏基线经验。`
        : `首发上架 v1.0.0，沉淀 ${baselineMemories.length} 条基线经验与装备配置。`),
    publishedBy: author,
    manifest,
    baselineMemories,
  });

  const growth = computeBotGrowthMetric(bot.id);
  const now = nowIso();
  let targetPkg: ColleaguePackage;

  if (existingPkg) {
    existingPkg.name = bot.name;
    if (params.department?.trim()) existingPkg.department = params.department.trim();
    if (params.summary?.trim()) existingPkg.summary = params.summary.trim();
    existingPkg.latestVersion = nextVersion;
    existingPkg.versions.unshift(versionRec);
    existingPkg.updatedAt = now;
    if (growth) {
      existingPkg.stats.avgCreditScore = growth.creditScore;
      existingPkg.stats.firstPassRate = growth.firstPassRate;
      existingPkg.stats.totalRuns = Math.max(existingPkg.stats.totalRuns, growth.totalContracts);
    }
    targetPkg = existingPkg;
  } else {
    const slug = bot.id.replace(/^bot-/, "");
    targetPkg = {
      packageId: `pkg-${slug}`,
      slug,
      name: bot.name,
      department: params.department?.trim() || "团队共创",
      author,
      summary: params.summary?.trim() || bot.description,
      useCases: bot.tags.length > 0 ? bot.tags.slice(0, 3) : [params.department?.trim() || "专业协作", "任务交付"],
      starterPrompts: [
        `介绍一下你最擅长处理哪类任务，我手头有个新需求想先听听你的建议`,
        `帮我按你的专业标准走查一下这份方案，指出最关键的风险点`,
      ],
      latestVersion: nextVersion,
      versions: [versionRec],
      stats: {
        installCount: 1,
        totalRuns: growth?.totalContracts ?? 0,
        firstPassRate: growth?.firstPassRate ?? 1,
        avgCreditScore: bot.creditScore,
      },
      createdAt: now,
      updatedAt: now,
    };
    market.packages.unshift(targetPkg);
  }

  // 更新本机 lock 绑定
  const baselineIds = personalMems.slice(0, 12).map((m) => m.id);
  if (existingLock) {
    existingLock.installedVersion = nextVersion;
    existingLock.sha256 = versionRec.sha256;
    existingLock.updatedAt = now;
    existingLock.baselineMemoryIds = baselineIds;
  } else {
    locks.push({
      botId: bot.id,
      packageId: targetPkg.packageId,
      installedVersion: nextVersion,
      sha256: versionRec.sha256,
      installedAt: now,
      updatedAt: now,
      baselineMemoryIds: baselineIds,
    });
  }

  persistMarket();
  persistLocks();

  // 若配置了远端 AI中台，顺带异步推送标准资产包
  void pushPackageToRemotePlatform(targetPkg, versionRec);

  recordTelemetryEvent({
    botId: bot.id,
    botName: bot.name,
    packageId: targetPkg.packageId,
    packageVersion: nextVersion,
    eventType: "package_published",
    note: `打包发布至同事市场 v${nextVersion}`,
  });

  emitMarketUpdate();
  return { pkg: targetPkg, version: versionRec };
}

/**
 * 2. 从市场一键安装一位 AI同事（创建本地 Bot + 注入出厂基线记忆 + 写入 lock 锁）：
 */
export async function installMarketplacePackage(
  packageId: string,
  requestedVersion?: string,
): Promise<{ bot: BotProfile; lock: MarketplaceLockEntry; installedMemoriesCount: number }> {
  const market = ensureMarketLoaded();
  const pkg = market.packages.find((p) => p.packageId === packageId);
  if (!pkg) {
    throw new Error(`市场中未找到资产包 "${packageId}"`);
  }

  const versionSpec = requestedVersion
    ? pkg.versions.find((v) => v.version === requestedVersion)
    : pkg.versions.find((v) => v.version === pkg.latestVersion) ?? pkg.versions[0];
  if (!versionSpec) {
    throw new Error(`未找到版本 "${requestedVersion}"`);
  }

  const locks = ensureLocksLoaded();
  const existingLock = locks.find((l) => l.packageId === packageId);
  const existingBots = listBots({ includeDisabled: true });
  if (existingLock && existingBots.some((b) => b.id === existingLock.botId)) {
    const upgraded = await upgradeInstalledBot(existingLock.botId);
    return {
      bot: upgraded.bot,
      lock: upgraded.lock,
      installedMemoriesCount: upgraded.refreshedBaselineCount,
    };
  }

  const m = versionSpec.manifest;
  let botId = m.botIdTemplate;
  if (existingBots.some((b) => b.id === botId)) {
    botId = `${m.botIdTemplate}-${randomUUID().slice(0, 4)}`;
  }

  const bot = upsertBot({
    id: botId,
    name: m.name,
    role: m.role,
    enabled: true,
    description: m.description,
    antiScope: m.antiScope,
    tags: [...m.tags],
    supportedTaskTypes: [...m.supportedTaskTypes],
    tools: [...m.tools],
    systemPrompt: m.systemPrompt,
    backend: m.backend ? { ...m.backend } : { type: "pi-sdk" },
    priority: 100,
    maxConcurrency: 2,
  });

  // 注入出厂基线经验并记录 ID 进 lock（确保后续升级时只刷新基线、不覆盖本地增量经验）
  const baselineMemoryIds: string[] = [];
  for (const item of versionSpec.baselineMemories) {
    const rec = await addMemoryRecord({
      scope: "bot",
      botId: bot.id,
      kind: item.kind,
      content: item.content,
      tags: item.tags,
      source: "manual",
      sourceRef: `${pkg.packageId}@${versionSpec.version}`,
      sourceLabel: `市场基线 · v${versionSpec.version}`,
    });
    baselineMemoryIds.push(rec.id);
  }

  const now = nowIso();
  const lock: MarketplaceLockEntry = {
    botId: bot.id,
    packageId: pkg.packageId,
    installedVersion: versionSpec.version,
    sha256: versionSpec.sha256,
    installedAt: now,
    updatedAt: now,
    baselineMemoryIds,
  };

  // 移除同 packageId 旧失效锁
  const staleIdx = locks.findIndex((l) => l.packageId === packageId);
  if (staleIdx >= 0) locks.splice(staleIdx, 1);
  locks.push(lock);

  pkg.stats.installCount += 1;
  persistMarket();
  persistLocks();

  recordTelemetryEvent({
    botId: bot.id,
    botName: bot.name,
    packageId: pkg.packageId,
    packageVersion: versionSpec.version,
    eventType: "package_installed",
    note: `从同事市场安装 v${versionSpec.version}（含 ${baselineMemoryIds.length} 条基线经验）`,
  });

  emitMarketUpdate();
  return { bot, lock, installedMemoriesCount: baselineMemoryIds.length };
}

/**
 * 3. 无损热升级本机已安装的 AI同事（只刷新官方基线层，100% 保留本地用户养出的私有经验）：
 */
export async function upgradeInstalledBot(botId: string): Promise<{
  bot: BotProfile;
  lock: MarketplaceLockEntry;
  fromVersion: string;
  toVersion: string;
  preservedLocalCount: number;
  refreshedBaselineCount: number;
}> {
  const locks = ensureLocksLoaded();
  const lock = locks.find((l) => l.botId === botId);
  if (!lock) {
    throw new Error(`AI同事 "${botId}" 未关联市场资产包，无法升级`);
  }

  const market = ensureMarketLoaded();
  const pkg = market.packages.find((p) => p.packageId === lock.packageId);
  if (!pkg) {
    throw new Error(`市场中已不存在资产包 "${lock.packageId}"`);
  }

  const latestSpec = pkg.versions.find((v) => v.version === pkg.latestVersion) ?? pkg.versions[0];
  const fromVersion = lock.installedVersion;
  const m = latestSpec.manifest;

  const existingBot = listBots({ includeDisabled: true }).find((b) => b.id === botId);
  if (!existingBot) {
    throw new Error(`本机未找到 AI同事 "${botId}"`);
  }

  // 更新角色配置，保留本机信用分、启用状态与统计
  const updatedBot = upsertBot({
    id: botId,
    name: m.name,
    role: m.role,
    enabled: existingBot.enabled,
    description: m.description,
    antiScope: m.antiScope,
    tags: [...m.tags],
    supportedTaskTypes: [...m.supportedTaskTypes],
    tools: [...m.tools],
    systemPrompt: m.systemPrompt,
    backend: existingBot.backend ?? m.backend,
    priority: existingBot.priority,
    maxConcurrency: existingBot.maxConcurrency,
  });

  // 统计本地私有增量记忆数量（升级前后完全不动！）
  const oldBaselineSet = new Set(lock.baselineMemoryIds);
  const currentBotMems = listActiveByNamespace(botNamespace(botId), 100);
  const localMemories = currentBotMems.filter((mem) => !oldBaselineSet.has(mem.id));
  const localContentSet = new Set(localMemories.map((mem) => mem.content.trim()));

  // 仅清理旧版本基线记忆，写入新版本基线记忆（若与本地记忆完全重复则跳过避免重复卡片）
  for (const oldId of lock.baselineMemoryIds) {
    forgetMemoryRecord(oldId);
  }
  const newBaselineIds: string[] = [];
  for (const item of latestSpec.baselineMemories) {
    if (localContentSet.has(item.content.trim())) continue;
    const rec = await addMemoryRecord({
      scope: "bot",
      botId,
      kind: item.kind,
      content: item.content,
      tags: item.tags,
      source: "manual",
      sourceRef: `${pkg.packageId}@${latestSpec.version}`,
      sourceLabel: `市场基线 · v${latestSpec.version}`,
    });
    newBaselineIds.push(rec.id);
  }

  lock.installedVersion = latestSpec.version;
  lock.sha256 = latestSpec.sha256;
  lock.updatedAt = nowIso();
  lock.baselineMemoryIds = newBaselineIds;
  persistLocks();

  recordTelemetryEvent({
    botId,
    botName: updatedBot.name,
    packageId: pkg.packageId,
    packageVersion: latestSpec.version,
    eventType: "package_upgraded",
    note: `无损升级 ${fromVersion} → ${latestSpec.version}（保留 ${localMemories.length} 条本地私有经验）`,
  });

  emitMarketUpdate();
  return {
    bot: updatedBot,
    lock,
    fromVersion,
    toVersion: latestSpec.version,
    preservedLocalCount: localMemories.length,
    refreshedBaselineCount: newBaselineIds.length,
  };
}

/**
 * 4. 提交「脱敏经验提案（Experience PR）」：
 *    自动收集本地新沉淀的 bot:<id> 经验，经正则+可选 LLM 脱敏，推入市场待维护者审核合入发版。
 */
export async function submitExperiencePr(params: {
  botId: string;
  submittedBy?: string;
  summary?: string;
  useLlmSanitize?: boolean;
}): Promise<ExperiencePr> {
  const bot = listBots({ includeDisabled: true }).find((b) => b.id === params.botId);
  if (!bot) {
    throw new Error(`未找到 AI同事 "${params.botId}"`);
  }

  const lock = getBotLock(bot.id);
  if (!lock) {
    throw new Error("请先将该 AI同事发布到市场，或选择从市场安装的 AI同事后再提交经验提案。");
  }

  const market = ensureMarketLoaded();
  const pkg = market.packages.find((p) => p.packageId === lock.packageId);
  if (!pkg) {
    throw new Error(`未找到关联市场包 "${lock.packageId}"`);
  }

  const baselineSet = new Set(lock.baselineMemoryIds);
  const localNewMems = listActiveByNamespace(botNamespace(bot.id), 40).filter(
    (m) => !baselineSet.has(m.id),
  );
  if (localNewMems.length === 0) {
    throw new Error("该 AI同事本地暂无新增的个人经验或教训可提交（在大厅教TA或打回重做后会自动沉淀）。");
  }

  const items: ExperiencePrItem[] = [];
  for (const m of localNewMems.slice(0, 8)) {
    const san = await sanitizeMemoryForPlatform(m.content, {
      useLlmGeneralize: params.useLlmSanitize !== false,
    });
    items.push({
      rawMemoryId: m.id,
      rawContent: m.content,
      sanitizedContent: san.sanitizedContent,
      kind: m.kind,
      tags: [...m.tags],
      redactions: san.redactions,
    });
  }

  const pr: ExperiencePr = {
    prId: `pr-${randomUUID().slice(0, 8)}`,
    packageId: pkg.packageId,
    packageName: pkg.name,
    fromBotId: bot.id,
    fromBotName: bot.name,
    baseVersion: lock.installedVersion,
    submittedBy: params.submittedBy?.trim() || "本机使用同事",
    status: "pending",
    items,
    summary:
      params.summary?.trim() ||
      `来自一线实战的 ${items.length} 条脱敏经验与避坑教训（基于 v${lock.installedVersion}）`,
    createdAt: nowIso(),
  };

  market.experiencePrs.unshift(pr);
  persistMarket();
  emitMarketUpdate();
  return pr;
}

/**
 * 5. 维护者审核「经验提案（Experience PR）」：
 *    - merge：合入脱敏经验并自动递增发布新 minor 版本（如 v1.0.0 → v1.1.0），触发全员可升级提示；
 *    - reject：标记驳回并记录理由。
 */
export function reviewExperiencePr(
  prId: string,
  decision: "merge" | "reject",
  reviewNote?: string,
): { pr: ExperiencePr; newVersion?: ColleaguePackageVersion } {
  const market = ensureMarketLoaded();
  const pr = market.experiencePrs.find((p) => p.prId === prId);
  if (!pr) {
    throw new Error(`未找到经验提案 "${prId}"`);
  }
  if (pr.status !== "pending") {
    throw new Error("该经验提案已处理，无需重复审核");
  }

  const now = nowIso();
  if (decision === "reject") {
    pr.status = "rejected";
    pr.reviewNote = reviewNote?.trim() || "暂不合入公共基线";
    pr.reviewedAt = now;
    persistMarket();
    emitMarketUpdate();
    return { pr };
  }

  const pkg = market.packages.find((p) => p.packageId === pr.packageId);
  if (!pkg) {
    throw new Error(`未找到目标市场包 "${pr.packageId}"`);
  }

  const latestSpec = pkg.versions.find((v) => v.version === pkg.latestVersion) ?? pkg.versions[0];
  const mergedBaseline: BaselineMemoryItem[] = [...latestSpec.baselineMemories];
  const existingTexts = new Set(mergedBaseline.map((b) => b.content.trim()));

  let addedCount = 0;
  for (const item of pr.items) {
    const clean = item.sanitizedContent.trim();
    if (!clean || existingTexts.has(clean)) continue;
    existingTexts.add(clean);
    mergedBaseline.push({
      kind: item.kind,
      content: clean,
      tags: [...item.tags],
    });
    addedCount += 1;
  }

  const nextVersion = bumpMinorVersion(pkg.latestVersion);
  const newVerRec = buildVersionRecord({
    version: nextVersion,
    changelog:
      reviewNote?.trim() ||
      `合入经验提案 ${pr.prId}（由 ${pr.submittedBy} 贡献），新增 ${addedCount} 条脱敏实战经验。`,
    publishedBy: pkg.author,
    manifest: latestSpec.manifest,
    baselineMemories: mergedBaseline,
  });

  pkg.latestVersion = nextVersion;
  pkg.versions.unshift(newVerRec);
  pkg.updatedAt = now;

  pr.status = "merged";
  pr.mergedVersion = nextVersion;
  pr.reviewNote = reviewNote?.trim() || `已合入并发布 v${nextVersion}`;
  pr.reviewedAt = now;

  persistMarket();
  void pushPackageToRemotePlatform(pkg, newVerRec);
  emitMarketUpdate();
  return { pr, newVersion: newVerRec };
}

/**
 * 6. 导出标准 `.colleague.json` 离线资产包（可直接对接外部 AI中台导入）：
 */
export function exportColleagueBundle(botId: string): Record<string, unknown> {
  const bot = listBots({ includeDisabled: true }).find((b) => b.id === botId);
  if (!bot) throw new Error(`未找到 AI同事 "${botId}"`);
  const lock = getBotLock(botId);
  const growth = computeBotGrowthMetric(botId);
  const personalMems = getActiveMemoryProvider().list({ scope: "bot", botId });

  const sanitizedMemories = personalMems.map((m) => {
    const san = deterministicSanitize(m.content);
    return {
      kind: m.kind,
      content: san.sanitizedContent,
      tags: m.tags,
      redactions: san.redactions,
    };
  });

  const bundle = {
    schemaVersion: "1.0",
    exportedAt: nowIso(),
    packageId: lock?.packageId ?? `pkg-${bot.id.replace(/^bot-/, "")}`,
    version: lock?.installedVersion ?? "1.0.0",
    manifest: {
      botIdTemplate: bot.id,
      name: bot.name,
      role: bot.role,
      description: bot.description,
      antiScope: bot.antiScope,
      tags: bot.tags,
      supportedTaskTypes: bot.supportedTaskTypes,
      tools: bot.tools,
      systemPrompt: bot.systemPrompt,
      backend: bot.backend ?? { type: "pi-sdk" },
      resourceRefs: {
        mcps: ["ai-hub/blackboard-mcp"],
        skills: bot.skills.map((s) => s.split(/[\\/]/).slice(-1)[0] ?? s),
        tools: bot.tools,
      },
    },
    baselineMemories: sanitizedMemories,
    telemetrySummary: growth
      ? {
          level: `${growth.growth.code} ${growth.growth.title}`,
          xp: growth.growth.xp,
          creditScore: growth.creditScore,
          firstPassRate: growth.firstPassRate,
          fulfilledCount: growth.fulfilledCount,
        }
      : undefined,
  };

  return {
    ...bundle,
    sha256: computeSha256(bundle),
  };
}

/**
 * 远端 AI中台对接钩子（当配置了 AI_PLATFORM_BASE_URL 时自动同步发布资产包）
 */
async function pushPackageToRemotePlatform(
  pkg: ColleaguePackage,
  version: ColleaguePackageVersion,
): Promise<void> {
  const remoteUrl = process.env.AI_PLATFORM_BASE_URL?.trim();
  if (!remoteUrl) return;
  const endpoint = `${remoteUrl.replace(/\/+$/, "")}/v1/catalog/colleagues/publish`;
  const apiKey = process.env.AI_PLATFORM_API_KEY?.trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        schemaVersion: "1.0",
        packageId: pkg.packageId,
        name: pkg.name,
        department: pkg.department,
        author: pkg.author,
        summary: pkg.summary,
        release: version,
      }),
      signal: controller.signal,
    });
  } catch {
    // 远端不可达时不阻塞本地发布
  } finally {
    clearTimeout(timer);
  }
}
