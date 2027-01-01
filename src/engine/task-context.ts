import { AsyncLocalStorage } from "node:async_hooks";
import type { ProjectRecord } from "../blackboard/project-store.ts";
import type { AdminDispatchDecision } from "../blackboard/admin-dispatcher.ts";
import type { BotMatchCandidate } from "../blackboard/bot-store.ts";
import type { TeamMessage } from "../blackboard/state.ts";
import type { PiProgressEvent } from "./pi-runner.ts";

export interface MatchTraceEntry {
  readonly ts: string;
  readonly stage: string;
  readonly requiredTags: string[];
  readonly chosenBotId: string | null;
  readonly reason: string;
  readonly candidates: BotMatchCandidate[];
}

export interface ExecutionContext {
  readonly taskId: string;
  readonly project?: ProjectRecord;
  readonly targetBotId?: string;
  readonly allowWrite?: boolean;
  readonly implementation?: boolean;
  readonly useDefaults?: boolean;
  readonly questions?: Readonly<Record<string, number>>;
  readonly onQuestion?: (stepKey: string, question: string) => void;
  readonly reworkLead?: string;
  readonly botId?: string;
  readonly signal?: AbortSignal;
  readonly onEvent?: (botId: string, event: PiProgressEvent) => void;
  readonly onWorkerStart?: (botId: string, pid: number) => void;
  readonly onWorkerExit?: (botId: string, pid: number) => void;
  readonly onDispatch?: (decision: AdminDispatchDecision) => void;
  readonly onMatch?: (entry: MatchTraceEntry) => void;
  readonly onTeamMessage?: (msg: TeamMessage, members: string[]) => void;
  readonly onBreaker?: (reason: string) => void;
}

const executionStorage = new AsyncLocalStorage<ExecutionContext>();

export function runWithExecutionContext<T>(
  ctx: ExecutionContext,
  fn: () => Promise<T>,
): Promise<T> {
  return executionStorage.run(ctx, fn);
}

export function getExecutionContext(): ExecutionContext | undefined {
  return executionStorage.getStore();
}
