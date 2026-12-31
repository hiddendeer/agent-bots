import type { BotBackendConfig, BotRole } from "../blackboard/bot-store.ts";
import type { TaskType } from "../blackboard/state.ts";
import type { MemoryKind } from "../memory/types.ts";

/**
 * AI同事市场与资产包协议（对标 Adyen/agent-marketplace + SkillX + AI中台资源引用模型）：
 * - AI中台统一维护 MCP / Skill / Tools 底座，资产包通过 `resourceRefs` 声明引用，不重复耦合实现；
 * - 每次发布产出不可变 semver 版本 + SHA-256 校验和 + 脱敏基线经验（baselineMemories）；
 * - 本机通过 lock 文件区分「官方基线记忆」与「本地增量记忆」，热升级时 100% 保护本地私有经验。
 */

export interface PlatformResourceRefs {
  readonly mcps: string[];
  readonly skills: string[];
  readonly tools: string[];
}

export interface BaselineMemoryItem {
  readonly kind: MemoryKind;
  readonly content: string;
  readonly tags: string[];
}

export interface ColleagueManifest {
  readonly botIdTemplate: string;
  readonly name: string;
  readonly role: BotRole;
  readonly description: string;
  readonly antiScope: string;
  readonly tags: string[];
  readonly supportedTaskTypes: TaskType[];
  readonly tools: string[];
  readonly systemPrompt: string;
  readonly backend: BotBackendConfig;
  readonly resourceRefs: PlatformResourceRefs;
}

export interface ColleaguePackageVersion {
  readonly version: string;
  readonly sha256: string;
  readonly changelog: string;
  readonly publishedAt: string;
  readonly publishedBy: string;
  readonly manifest: ColleagueManifest;
  readonly baselineMemories: BaselineMemoryItem[];
}

export interface ColleaguePackageStats {
  installCount: number;
  totalRuns: number;
  firstPassRate: number;
  avgCreditScore: number;
}

export interface ColleaguePackage {
  readonly packageId: string;
  readonly slug: string;
  name: string;
  department: string;
  author: string;
  summary: string;
  /** 面向普通用户的 3 个场景短标签（如「越权排查」「脱敏审计」），替代底层技术术语 */
  useCases?: string[];
  /** 点击即可带去想法大厅开聊的真实场景话术 */
  starterPrompts?: string[];
  latestVersion: string;
  readonly versions: ColleaguePackageVersion[];
  readonly stats: ColleaguePackageStats;
  readonly createdAt: string;
  updatedAt: string;
}

/**
 * 本地安装锁（对标 Adyen lock.yaml）：
 * 追踪本机 AI同事对应的市场包版本与基线记忆 ID，确保无损热升级。
 */
export interface MarketplaceLockEntry {
  readonly botId: string;
  readonly packageId: string;
  installedVersion: string;
  sha256: string;
  readonly installedAt: string;
  updatedAt: string;
  baselineMemoryIds: string[];
}

export interface ExperiencePrItem {
  readonly rawMemoryId: string;
  readonly rawContent: string;
  readonly sanitizedContent: string;
  readonly kind: MemoryKind;
  readonly tags: string[];
  readonly redactions: string[];
}

export interface ExperiencePr {
  readonly prId: string;
  readonly packageId: string;
  readonly packageName: string;
  readonly fromBotId: string;
  readonly fromBotName: string;
  readonly baseVersion: string;
  readonly submittedBy: string;
  status: "pending" | "merged" | "rejected";
  readonly items: ExperiencePrItem[];
  readonly summary: string;
  mergedVersion?: string;
  reviewNote?: string;
  readonly createdAt: string;
  reviewedAt?: string;
}

export interface MarketplacePackageView extends ColleaguePackage {
  readonly installedBotId?: string;
  readonly installedVersion?: string;
  readonly hasUpdate: boolean;
  readonly pendingPrCount: number;
  readonly latestSpec: ColleaguePackageVersion;
}

export interface MarketplaceSnapshot {
  readonly registryMode: "local-hub" | "remote-ai-platform";
  readonly registryUrl: string;
  readonly totalPackages: number;
  readonly installedCount: number;
  readonly updatableCount: number;
  readonly pendingPrCount: number;
  readonly departments: string[];
  readonly packages: MarketplacePackageView[];
  readonly experiencePrs: ExperiencePr[];
  readonly locks: MarketplaceLockEntry[];
}
