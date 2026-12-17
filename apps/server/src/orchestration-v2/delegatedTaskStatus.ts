import {
  type OrchestrationV2ThreadProjection,
  type OrchestratorMcpDelegateTaskInput,
  type ThreadId,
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

type Thread = OrchestrationV2ThreadProjection["thread"];

export function appOwnedChildTasks(
  tasks: OrchestrationV2ThreadProjection["subagents"],
  childId: ThreadId,
) {
  return tasks.filter((task) => task.origin === "app_owned" && task.childThreadId === childId);
}

export function isOwnedChild(parentId: ThreadId, child: Thread) {
  return (
    child.lineage.parentThreadId === parentId &&
    child.lineage.relationshipToParent === "subagent" &&
    child.archivedAt === null &&
    child.deletedAt == null
  );
}

export type ChildConstraints = Pick<
  OrchestratorMcpDelegateTaskInput,
  "isolation" | "runtimeMode" | "interactionMode" | "target"
> & {
  readonly driverInstances?: readonly string[];
};

export const CHILD_CONFIG_CONFLICT =
  "Omit continueThreadId to change checkout, provider, model, options or mode.";

export function matchesChildConstraints(parent: Thread, child: Thread, input: ChildConstraints) {
  const target = input.target;
  const { modelSelection, runtimeMode, interactionMode, worktreePath } = child;
  const isolation = worktreePath === parent.worktreePath ? "shared" : "worktree";
  return !(
    (input.isolation !== undefined && input.isolation !== isolation) ||
    (input.runtimeMode !== undefined &&
      (input.runtimeMode === "inherit" ? parent.runtimeMode : input.runtimeMode) !== runtimeMode) ||
    (input.interactionMode !== undefined &&
      (input.interactionMode === "inherit" ? parent.interactionMode : input.interactionMode) !==
        interactionMode) ||
    (target?.projectId !== undefined && target.projectId !== child.projectId) ||
    (target?.providerInstanceId !== undefined &&
      target.providerInstanceId !== modelSelection.instanceId) ||
    (target?.model !== undefined && target.model !== modelSelection.model) ||
    (input.driverInstances !== undefined &&
      !input.driverInstances.includes(modelSelection.instanceId)) ||
    (target?.options !== undefined &&
      (target.options.length === 0
        ? modelSelection.options?.length
        : target.options.some(
            (option) =>
              !modelSelection.options?.some(
                (current) => current.id === option.id && current.value === option.value,
              ),
          )))
  );
}
