import type { CreditEventKind } from "./bot-store.ts";

/**
 * 合同网契约（Contract-Net Contract）数据模型：
 * 参考 Paperclip policy -> incident/settlement -> audit 模式，
 * 为每一次单 Bot 或多 Bot 协作建立全生命周期可追溯的正式契约并绑定信用结算。
 */

export type ContractStatus =
  | "SIGNED"     // 已签约
  | "ACTIVE"     // 履约中
  | "PAUSED"     // 因系统/模型原因暂停（不计违约、不扣分）
  | "SUBMITTED"  // 待验收
  | "FULFILLED"  // 已履约
  | "DISPUTED"   // 打回重签
  | "BREACHED"   // 违约（熔断 / 失败）
  | "VOIDED";    // 已终止（人工取消）

export type ContractPartyRole = "solo" | "lead" | "member";

export interface ContractParty {
  readonly botId: string;
  readonly botName: string;
  readonly role: ContractPartyRole;
  readonly duty: string;
  readonly signedCreditScore: number;
}

export interface ContractSettlement {
  readonly ts: string;
  readonly botId: string;
  readonly botName: string;
  readonly role: ContractPartyRole;
  readonly event: CreditEventKind;
  readonly delta: number;
  readonly balanceAfter: number;
  readonly reason: string;
  readonly revision: number;
}

export interface TaskContract {
  readonly contractId: string;
  status: ContractStatus;
  revision: number;
  readonly signedAt: string;
  updatedAt: string;
  settledAt?: string;
  readonly issuer: string;
  readonly parties: ContractParty[];
  readonly leadBotId: string | null;
  readonly scopeSummary: string;
  readonly acceptanceCriteria: readonly string[];
  readonly budget: {
    readonly maxRounds: number;
    readonly maxMembers: number;
  };
  readonly terms: readonly string[];
  readonly settlements: ContractSettlement[];
}

function nowIso(): string {
  return new Date().toISOString();
}

export function buildContractId(taskId: string): string {
  const short = taskId.replace(/^(mcp|task)-/, "").slice(0, 8).toUpperCase();
  return `CT-${short}`;
}

export function createTaskContract(input: {
  taskId: string;
  parties: ContractParty[];
  leadBotId: string | null;
  scopeSummary: string;
  acceptanceCriteria: readonly string[];
  maxRounds: number;
  maxMembers: number;
}): TaskContract {
  const ts = nowIso();
  const isTeam = input.parties.length > 1;
  const terms = isTeam
    ? [
        "领队负统筹与收口连带责任：验收通过 +8，打回 -12，熔断 -10，失败 -18。",
        "队员按职责协作交付：验收通过 +5，打回 -8，熔断 -6，失败 -12。",
        "因大模型额度、网络波动或本地环境故障导致的暂停不计违约，不扣信用分。",
        `硬性通信预算上限：最多 ${input.maxRounds} 轮互 @，最多 ${input.maxMembers} 人小队。`,
        "信用低于 90 分进入观察期（禁当领队）；低于 70 分自动暂停主动派单。",
      ]
    : [
        "单人独立承接按主导责任结算：验收通过 +8，打回 -12，熔断 -10，失败 -18。",
        "须在约束边界内完成交付并进入人工验收确认（或自动验收结清）。",
        "信用低于 90 分进入观察期（禁当领队）；低于 70 分自动暂停主动派单。",
      ];

  return {
    contractId: buildContractId(input.taskId),
    status: "SIGNED",
    revision: 1,
    signedAt: ts,
    updatedAt: ts,
    issuer: "发起人 / 黑板",
    parties: input.parties.map((p) => ({ ...p })),
    leadBotId: input.leadBotId,
    scopeSummary: input.scopeSummary.slice(0, 200),
    acceptanceCriteria: [...input.acceptanceCriteria],
    budget: {
      maxRounds: input.maxRounds,
      maxMembers: input.maxMembers,
    },
    terms,
    settlements: [],
  };
}

export function updateContractStatus(
  contract: TaskContract | undefined,
  status: ContractStatus,
  options?: { bumpRevision?: boolean; settled?: boolean },
): void {
  if (!contract) return;
  const ts = nowIso();
  contract.status = status;
  contract.updatedAt = ts;
  if (options?.bumpRevision) {
    contract.revision += 1;
  }
  if (options?.settled) {
    contract.settledAt = ts;
  }
}

export function appendContractSettlements(
  contract: TaskContract | undefined,
  entries: readonly ContractSettlement[],
): void {
  if (!contract || entries.length === 0) return;
  for (const e of entries) {
    contract.settlements.push(e);
  }
  contract.updatedAt = nowIso();
}
