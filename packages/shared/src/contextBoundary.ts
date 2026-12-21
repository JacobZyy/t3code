import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ContextTransfer,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  ScheduledTaskId,
} from "@t3tools/contracts";

export function emptyThreadProjection<
  Init extends Pick<
    Extract<OrchestrationV2DomainEvent, { readonly type: "thread.created" }>,
    "payload" | "occurredAt"
  >,
>(event: Init): OrchestrationV2ThreadProjection {
  return {
    thread: event.payload,
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: event.occurredAt,
  };
}

export type ContextBoundaryRun = Pick<
  OrchestrationV2Run,
  | "id"
  | "ordinal"
  | "status"
  | "freshContext"
  | "userMessageId"
  | "startedAt"
  | "restartContinuationOfRunId"
>;

export type ContextBoundaryTurnItem =
  | Pick<
      Extract<OrchestrationV2ThreadProjection["turnItems"][number], { type: "user_message" }>,
      "type" | "runId" | "ordinal" | "messageId" | "scheduledTaskId"
    >
  | {
      readonly type: Exclude<
        OrchestrationV2ThreadProjection["turnItems"][number]["type"],
        "user_message"
      >;
      readonly runId?: OrchestrationV2Run["id"] | null;
    };

type UserMessageTurnItem = Extract<ContextBoundaryTurnItem, { readonly type: "user_message" }>;

interface ScheduledRunPromptIndex {
  readonly firstByRunId: ReadonlyMap<OrchestrationV2Run["id"], UserMessageTurnItem>;
  readonly firstByMessageId: ReadonlyMap<OrchestrationV2Run["userMessageId"], UserMessageTurnItem>;
}

function buildScheduledRunPromptIndex(
  turnItems: ReadonlyArray<ContextBoundaryTurnItem>,
): ScheduledRunPromptIndex {
  const firstByRunId = new Map<OrchestrationV2Run["id"], UserMessageTurnItem>();
  const firstByMessageId = new Map<OrchestrationV2Run["userMessageId"], UserMessageTurnItem>();
  for (const item of turnItems) {
    if (item.type !== "user_message") continue;
    if (item.runId !== null) {
      const existing = firstByRunId.get(item.runId);
      if (existing === undefined || item.ordinal < existing.ordinal) {
        firstByRunId.set(item.runId, item);
      }
    }
    if (!firstByMessageId.has(item.messageId)) {
      firstByMessageId.set(item.messageId, item);
    }
  }
  return { firstByRunId, firstByMessageId };
}

/** Monotonic max over two optional integer watermarks. */
export function maxOptionalInt(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

type ProviderThread = OrchestrationV2ThreadProjection["providerThreads"][number];

export function preserveProviderThreadContextRevision(
  existing: Pick<ProviderThread, "contextRevision"> | undefined,
  incoming: ProviderThread,
): ProviderThread {
  const contextRevision = maxOptionalInt(existing?.contextRevision, incoming.contextRevision);
  return contextRevision === incoming.contextRevision ? incoming : { ...incoming, contextRevision };
}

/** Keeps thread context watermarks monotonic when a stale thread payload arrives. */
export function preserveThreadContextFields<
  T extends Pick<
    OrchestrationV2ThreadProjection["thread"],
    "contextClearedAfterRunOrdinal" | "contextRevision"
  >,
>(current: T, next: T): T {
  const contextClearedAfterRunOrdinal = maxOptionalInt(
    current.contextClearedAfterRunOrdinal,
    next.contextClearedAfterRunOrdinal,
  );
  const contextRevision = maxOptionalInt(current.contextRevision, next.contextRevision);
  if (
    contextClearedAfterRunOrdinal === next.contextClearedAfterRunOrdinal &&
    contextRevision === next.contextRevision
  ) {
    return next;
  }
  return {
    ...next,
    ...(contextClearedAfterRunOrdinal === undefined ? {} : { contextClearedAfterRunOrdinal }),
    ...(contextRevision === undefined ? {} : { contextRevision }),
  };
}

/** Restart-cancelled unstarted runs supersede nothing; user-stopped unstarted runs do. */
function isCancelledBeforeStart(
  run: Pick<OrchestrationV2Run, "status" | "startedAt" | "restartContinuationOfRunId">,
): boolean {
  return (
    run.status === "cancelled" &&
    run.startedAt === null &&
    run.restartContinuationOfRunId === undefined
  );
}

/** The schedule that sent the run's prompt, when one did. */
export function scheduledRunTaskId(
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
  turnItems: ReadonlyArray<ContextBoundaryTurnItem>,
): ScheduledTaskId | undefined {
  // A steering restart replaces userMessageId; the run's first prompt still records its origin.
  // A command read loads these prompts for every fresh-context run and the thread's first run.
  let prompt: UserMessageTurnItem | undefined;
  for (const item of turnItems) {
    if (item.type !== "user_message") continue;
    if (item.runId === run.id) {
      if (prompt?.runId !== run.id || item.ordinal < prompt.ordinal) prompt = item;
    } else if (prompt === undefined && item.messageId === run.userMessageId) {
      prompt = item;
    }
  }
  return prompt?.scheduledTaskId;
}

/** A fresh-session schedule run starts a side conversation; the thread's own one continues past it. */
export function isScheduledFreshRun(
  run: Pick<OrchestrationV2Run, "id" | "freshContext" | "userMessageId">,
  turnItems: ReadonlyArray<ContextBoundaryTurnItem>,
): boolean {
  return run.freshContext === true && scheduledRunTaskId(run, turnItems) !== undefined;
}

/** Whether a turn item marks a context clear boundary in timeline rendering. */
export function isContextClearTurnItem(
  item:
    | { readonly type: "context_cleared" }
    | {
        readonly type: "user_message";
        readonly scheduledTaskId?: ScheduledTaskId | undefined;
        readonly freshContext?: boolean | undefined;
      }
    | { readonly type: string },
): boolean {
  return (
    item.type === "context_cleared" ||
    (item.type === "user_message" &&
      "freshContext" in item &&
      item.freshContext === true &&
      !("scheduledTaskId" in item && item.scheduledTaskId !== undefined))
  );
}

/** Ordinal of the latest started fresh-context run. Runs before it never reach a provider again. */
export function contextBoundaryOrdinal(projection: {
  readonly runs: ReadonlyArray<ContextBoundaryRun>;
  readonly turnItems: ReadonlyArray<ContextBoundaryTurnItem>;
  readonly thread?: Pick<
    OrchestrationV2ThreadProjection["thread"],
    "contextClearedAfterRunOrdinal"
  >;
}): number {
  let boundary = (projection.thread?.contextClearedAfterRunOrdinal ?? -1) + 1;
  let promptIndex: ScheduledRunPromptIndex | undefined;
  for (const run of projection.runs) {
    if (
      run.freshContext === true &&
      run.status !== "queued" &&
      !isCancelledBeforeStart(run) &&
      run.ordinal > boundary
    ) {
      promptIndex ??= buildScheduledRunPromptIndex(projection.turnItems);
      const prompt =
        promptIndex.firstByRunId.get(run.id) ?? promptIndex.firstByMessageId.get(run.userMessageId);
      if (prompt?.scheduledTaskId === undefined) {
        boundary = run.ordinal;
      }
    }
  }
  return boundary;
}

export type ClearContextThread = {
  readonly contextClearedAfterRunOrdinal?: number | undefined;
  readonly forkedFrom?: OrchestrationV2AppThread["forkedFrom"] | null | undefined;
  readonly lineage?:
    | Pick<OrchestrationV2AppThread["lineage"], "parentThreadId" | "relationshipToParent">
    | null
    | undefined;
  readonly historyOrigin?: OrchestrationV2AppThread["historyOrigin"] | null | undefined;
  readonly deletedAt?: OrchestrationV2AppThread["deletedAt"] | string | null | undefined;
};

/** Whether a thread has inherited, forked, or imported context that has not yet been cleared. */
export function hasUnclearedInheritedContext(
  thread: ClearContextThread | null | undefined,
  options?: {
    readonly contextTransfers?: ReadonlyArray<
      Pick<OrchestrationV2ContextTransfer, "type" | "targetThreadId" | "status">
    >;
    readonly threadId?: OrchestrationV2AppThread["id"];
    readonly hasPendingForkContext?: boolean;
  },
): boolean {
  if (!thread || thread.contextClearedAfterRunOrdinal !== undefined) return false;
  if (options?.hasPendingForkContext === true) return true;
  if (
    options?.contextTransfers?.some(
      (transfer) =>
        transfer.type === "fork" &&
        transfer.status === "pending" &&
        (options.threadId === undefined || transfer.targetThreadId === options.threadId),
    )
  ) {
    return true;
  }
  return (
    thread.forkedFrom != null ||
    thread.lineage?.relationshipToParent === "fork" ||
    thread.historyOrigin === "v1_import"
  );
}

export type ClearContextShell = ClearContextThread & {
  readonly latestRun?: { readonly ordinal?: number | undefined } | null | undefined;
  readonly latestRunOrdinal?: number | null | undefined;
};

/** Whether a thread shell has at least one local run newer than its last context clear. */
export function hasEligibleShellContextRuns(thread: ClearContextShell | null | undefined): boolean {
  if (!thread) return false;
  const latestRunOrdinal = thread.latestRunOrdinal ?? thread.latestRun?.ordinal;
  if (latestRunOrdinal != null) {
    return latestRunOrdinal > (thread.contextClearedAfterRunOrdinal ?? 0);
  }
  return thread.latestRun != null && thread.contextClearedAfterRunOrdinal === undefined;
}

export interface CanClearThreadContextInput {
  readonly isServerThread: boolean;
  readonly canOperate: boolean;
  readonly supportsImmediateClear?: boolean | undefined;
  readonly isIdle: boolean;
  readonly thread: ClearContextThread | null | undefined;
  readonly hasEligibleLocalRuns: boolean;
  readonly contextTransfers?: ReadonlyArray<
    Pick<OrchestrationV2ContextTransfer, "type" | "targetThreadId" | "status">
  >;
  readonly threadId?: OrchestrationV2AppThread["id"];
  readonly hasPendingForkContext?: boolean;
}

/** Shared eligibility check for clearing context across local runs and uncleared inherited forks. */
export function canClearThreadContext(input: CanClearThreadContextInput): boolean {
  if (
    !input.isServerThread ||
    !input.canOperate ||
    input.supportsImmediateClear === false ||
    !input.isIdle ||
    !input.thread ||
    input.thread.deletedAt != null
  ) {
    return false;
  }
  return (
    input.hasEligibleLocalRuns ||
    hasUnclearedInheritedContext(input.thread, {
      ...(input.contextTransfers === undefined ? {} : { contextTransfers: input.contextTransfers }),
      ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
      ...(input.hasPendingForkContext === undefined
        ? {}
        : { hasPendingForkContext: input.hasPendingForkContext }),
    })
  );
}

/** Runs inside the current context boundary that can participate in context exclusion and reply chains. */
export function isContextEligibleRun(
  run: Pick<OrchestrationV2Run, "ordinal" | "status">,
  boundary: number,
): boolean {
  return run.ordinal >= boundary && run.status !== "rolled_back" && run.status !== "queued";
}

/** Eligible runs currently included in model context (not excluded). */
export function isActiveContextRun(
  run: Pick<OrchestrationV2Run, "ordinal" | "status" | "excludedFromContext">,
  boundary: number,
): boolean {
  return isContextEligibleRun(run, boundary) && !run.excludedFromContext;
}

/** Rows of runs from the latest context boundary on; all rows when nothing was cleared. */
export function turnItemsSinceContextBoundary<
  TItem extends ContextBoundaryTurnItem & { readonly runId: OrchestrationV2Run["id"] | null },
>(projection: {
  readonly runs: ReadonlyArray<
    ContextBoundaryRun & Pick<OrchestrationV2Run, "excludedFromContext">
  >;
  readonly turnItems: ReadonlyArray<TItem>;
  readonly thread?: Pick<
    OrchestrationV2ThreadProjection["thread"],
    "contextClearedAfterRunOrdinal"
  >;
}): { readonly boundary: number; readonly turnItems: ReadonlyArray<TItem> } {
  const boundary = contextBoundaryOrdinal(projection);
  if (boundary === 0 && !projection.runs.some((run) => run.excludedFromContext)) {
    return { boundary, turnItems: projection.turnItems };
  }
  const kept = new Set(
    projection.runs
      .filter((run) => run.ordinal >= boundary && !run.excludedFromContext)
      .map((run) => run.id),
  );
  return {
    boundary,
    turnItems: projection.turnItems.filter((item) =>
      item.runId === null ? boundary === 0 : kept.has(item.runId),
    ),
  };
}
