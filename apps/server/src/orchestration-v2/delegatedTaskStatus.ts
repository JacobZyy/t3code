import {
  type OrchestrationV2Run,
  OrchestratorMcpTerminalDelegatedTaskStatus,
} from "@t3tools/contracts";

export const ACTIVE_RUN_STATUSES = [
  "preparing",
  "starting",
  "running",
  "waiting",
] as const satisfies ReadonlyArray<OrchestrationV2Run["status"]>;

export const CHILD_BUSY_RUN_STATUSES = [...ACTIVE_RUN_STATUSES, "queued"] as const;
export const TERMINAL_TASK_STATUSES = OrchestratorMcpTerminalDelegatedTaskStatus.literals;

export function isTerminalTaskStatus(
  status: string,
): status is OrchestratorMcpTerminalDelegatedTaskStatus {
  return TERMINAL_TASK_STATUSES.some((terminal) => terminal === status);
}
