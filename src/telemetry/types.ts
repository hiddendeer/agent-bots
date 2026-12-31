/**
 * AI同事遥测与双轨成长模型（对标 Langfuse / OpenTelemetry GenAI + AI中台标准上报协议）：
 * - 短期口碑与派单资格：沿用现有合同信用分（creditScore）
 * - 长期成长经验（XP）与职级（L1–L5）：由合同履约、领队带队、踩坑教训沉淀、有效记忆召回与大厅协作持续累计
 * - 上报协议：默认写入本地遥测中心（.runtime/telemetry.json），配置 AI_PLATFORM_BASE_URL 后自动按标准 JSON 协议推送至远端 AI中台
 */

export type TelemetryEventType =
  | "contract_fulfilled"
  | "contract_rejected"
  | "contract_breached"
  | "lobby_assist"
  | "memory_recalled"
  | "lesson_learned"
  | "package_installed"
  | "package_upgraded"
  | "package_published";

export interface TelemetryEvent {
  readonly id: string;
  readonly ts: string;
  readonly botId: string;
  readonly botName?: string;
  readonly packageId?: string;
  readonly packageVersion?: string;
  readonly eventType: TelemetryEventType;
  readonly approved?: boolean;
  readonly isLead?: boolean;
  readonly durationMs?: number;
  readonly creditDelta?: number;
  readonly xpDelta: number;
  readonly taskId?: string;
  readonly note?: string;
  readonly syncedToPlatform: boolean;
}

export interface GrowthLevelInfo {
  readonly level: number;
  readonly code: string; // L1 .. L5
  readonly title: string; // 见习 / 正式 / 骨干 / 资深 / 专家
  readonly xp: number;
  readonly currentLevelMinXp: number;
  readonly nextLevelXp: number | null;
  readonly progressPct: number; // 0..100
}

export interface BotGrowthMetric {
  readonly botId: string;
  readonly botName: string;
  readonly role: string;
  readonly packageId?: string;
  readonly installedVersion?: string;
  readonly creditScore: number;
  readonly creditTier: string;
  readonly growth: GrowthLevelInfo;
  readonly totalContracts: number;
  readonly fulfilledCount: number;
  readonly rejectedCount: number;
  readonly breachedCount: number;
  readonly firstPassRate: number; // 0..1
  readonly avgDurationMs: number;
  readonly lobbyAssists: number;
  readonly memoryCount: number;
  readonly memoryRecalls: number;
  readonly lastActiveAt?: string;
}

/**
 * 面向远端 AI中台的标准遥测心跳上报载荷（schemaVersion = "1.0"）
 */
export interface TelemetryHeartbeatReport {
  readonly heartbeatId: string;
  readonly schemaVersion: "1.0";
  readonly clientId: string;
  readonly tenantId: string;
  readonly sentAt: string;
  readonly targetMode: "local-hub" | "remote-ai-platform";
  readonly targetUrl: string;
  readonly deliveryStatus: "delivered_local" | "delivered_remote" | "queued_remote_fallback";
  readonly errorMessage?: string;
  readonly eventCount: number;
  readonly summary: {
    readonly activeBots: number;
    readonly totalContracts: number;
    readonly avgFirstPassRate: number;
    readonly totalXpGained: number;
    readonly totalMemories: number;
  };
  readonly botSnapshots: Array<{
    readonly botId: string;
    readonly packageId?: string;
    readonly version?: string;
    readonly level: string;
    readonly xp: number;
    readonly creditScore: number;
    readonly firstPassRate: number;
    readonly fulfilledCount: number;
    readonly memoryCount: number;
  }>;
}

export interface PlatformBridgeStatus {
  readonly mode: "local-hub" | "remote-ai-platform";
  readonly policy: "mandatory_builtin";
  readonly endpointLabel: string;
  readonly configuredUrl?: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly heartbeatIntervalSec: number;
  readonly lastHeartbeatAt?: string;
  readonly pendingEventCount: number;
}

export interface TelemetryDashboardSnapshot {
  readonly platform: PlatformBridgeStatus;
  readonly kpis: {
    readonly totalContracts: number;
    readonly avgFirstPassRate: number;
    readonly totalXp: number;
    readonly totalMemories: number;
    readonly activeColleagues: number;
    readonly pendingEvents: number;
  };
  readonly leaderboard: BotGrowthMetric[];
  readonly recentEvents: TelemetryEvent[];
  readonly heartbeats: TelemetryHeartbeatReport[];
}
