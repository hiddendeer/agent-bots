import { Annotation } from "@langchain/langgraph";
import type { TeamAssignmentMember } from "./admin-dispatcher.ts";

export type TaskType =
  | "prd-review"
  | "rd-pipeline"
  | "review"
  | "code-and-verify"
  | "team-collab";

export type TaskStatus =
  | "OPEN"
  | "LEASED"
  | "IN_PROGRESS"
  | "VERIFYING"
  | "DONE"
  | "FAILED";

export type VerifyVerdict = "PENDING" | "PASS" | "REJECT";

export interface TeamBudget {
  readonly maxRounds: number;
  readonly maxMembers: number;
}

export interface TeamMessage {
  readonly round: number;
  readonly ts: string;
  readonly fromBotId: string;
  readonly fromBotName: string;
  readonly isLead?: boolean;
  readonly toBotId?: string;
  readonly action: "invite" | "complete" | "escalate" | "breaker";
  readonly message: string;
  readonly content: string;
  readonly workerPid?: number;
  readonly durationMs: number;
}

/**
 * 黑板共享状态（Blackboard State）：
 * 所有任务元数据、合同验收条款、能力标签、组队消息与熔断预算集中沉淀在此。
 */
export const BlackboardState = Annotation.Root({
  taskId: Annotation<string>(),
  taskType: Annotation<TaskType>(),
  workspaceDir: Annotation<string>(),
  artifactDir: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  requirement: Annotation<string>(),
  requiredTags: Annotation<string[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  acceptanceCriteria: Annotation<string[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  teamBudget: Annotation<TeamBudget>({
    reducer: (_prev, next) => next,
    default: () => ({ maxRounds: 6, maxMembers: 4 }),
  }),
  status: Annotation<TaskStatus>({
    reducer: (_prev, next) => next,
    default: () => "OPEN",
  }),
  assignedBotId: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  attempt: Annotation<number>({
    reducer: (_prev, next) => next,
    default: () => 0,
  }),
  maxRetries: Annotation<number>({
    reducer: (_prev, next) => next,
    default: () => 2,
  }),
  prdReport: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  rdPlan: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  qaTestcases: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  workSummary: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  teamMembers: Annotation<string[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  leadBotId: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  teamPlan: Annotation<TeamAssignmentMember[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  teamMessages: Annotation<TeamMessage[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  breakerReason: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  verifyVerdict: Annotation<VerifyVerdict>({
    reducer: (_prev, next) => next,
    default: () => "PENDING",
  }),
  verifyFeedback: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  auditLog: Annotation<string[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
});

export type BlackboardStateValue = typeof BlackboardState.State;
export type BlackboardStateUpdate = typeof BlackboardState.Update;
