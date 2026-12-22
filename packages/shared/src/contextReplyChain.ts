import type {
  RelatedContextQuery,
  OrchestrationV2ThreadProjection,
  RunId,
} from "@t3tools/contracts";

import { isContextEligibleRun } from "./contextBoundary.ts";

export type ContextReplyChainProjection = Pick<OrchestrationV2ThreadProjection, "runs"> &
  Partial<Pick<OrchestrationV2ThreadProjection, "messages">> & {
    readonly thread?: Pick<
      OrchestrationV2ThreadProjection["thread"],
      "contextClearedAfterRunOrdinal"
    >;
    readonly turnItems: readonly (
      | Exclude<
          OrchestrationV2ThreadProjection["turnItems"][number],
          { type: "assistant_message" | "reasoning" }
        >
      | Pick<
          Extract<
            OrchestrationV2ThreadProjection["turnItems"][number],
            { type: "assistant_message" | "reasoning" }
          >,
          "type" | "id" | "runId"
        >
    )[];
  };

export interface ContextReplyChainIndex {
  readonly missingRunIds: ReadonlySet<RunId>;
  readonly runsByGroup: ReadonlyMap<string, ReadonlySet<RunId>>;
  readonly componentIdByRunId: ReadonlyMap<RunId, string>;
  readonly membersByComponentId: ReadonlyMap<string, readonly RunId[]>;
  readonly sizeByRunId: ReadonlyMap<RunId, number>;
  readonly activeCountByRunId: ReadonlyMap<RunId, number>;
  readonly excludedCountByRunId: ReadonlyMap<RunId, number>;
  readonly membersOf: (runId: RunId) => readonly RunId[];
  readonly expand: (seeds: readonly RunId[]) => RunId[];
}

const EMPTY_RUN_IDS: readonly RunId[] = [];

export function contextReplyChainRunIds(
  projection: ContextReplyChainProjection,
  seeds: readonly RunId[],
  boundary = (projection.thread?.contextClearedAfterRunOrdinal ?? -1) + 1,
): RunId[] {
  return buildContextReplyChainIndex(projection, boundary).expand(seeds);
}

// Older MCP results can be a JSON string or a text content block.
function toolWorkItemId(value: unknown, generic = false, depth = 0): string | undefined {
  // MCP result.content[].text can itself encode a JSON data.workItem envelope.
  if (depth > 8) return;
  if (typeof value === "string" && /^\s*(?:\[|\{)/.test(value)) {
    try {
      return toolWorkItemId(JSON.parse(value), generic, depth + 1);
    } catch {
      return;
    }
  }
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const block of value) {
      const id = toolWorkItemId(block, generic, depth + 1);
      if (id) return id;
    }
    return;
  }
  const data = value as Record<string, unknown>;
  for (const key of generic ? ["id"] : ["work_item_id", "workItemId"]) {
    const id = data[key];
    if (typeof id === "string" && id.trim()) return id.trim();
  }
  for (const key of [
    "structuredContent",
    "result",
    "data",
    "work_item",
    "workItem",
    "content",
    "text",
  ]) {
    const id = toolWorkItemId(data[key], generic, depth + 1);
    if (id) return id;
  }
  return undefined;
}

export function dynamicWorkItemId(
  item: Extract<OrchestrationV2ThreadProjection["turnItems"][number], { type: "dynamic_tool" }>,
) {
  if (!/(?:^|__|[./:])(?:scheduler|workflow)_/.test(item.toolName ?? "")) return;
  return (
    toolWorkItemId(item.input) ??
    toolWorkItemId(item.output) ??
    (/(?:^|__|[./:])workflow_work_create$/.test(item.toolName ?? "")
      ? toolWorkItemId(item.output, true)
      : undefined)
  );
}
export function collectRelatedContextRuns(
  projection: ContextReplyChainProjection,
  query: RelatedContextQuery,
  boundary = 0,
) {
  return relatedContextSelection(projection, query, boundary).ids;
}
export function relatedContextSelection(
  projection: ContextReplyChainProjection,
  query: RelatedContextQuery,
  boundary = 0,
) {
  const seed = query.runId ? projection.runs.find((r) => r.id === query.runId) : undefined;
  const topicId = query.topicId ?? seed?.topicId;
  if (topicId) {
    const ids = projection.runs
      .filter((r) => r.topicId === topicId && isContextEligibleRun(r, boundary))
      .map((r) => r.id);
    return { ids, hasMissingReferences: ids.length === 0 };
  }
  const index = buildContextReplyChainIndex(projection, boundary);
  let missing = false;
  const direct = new Set<RunId>();
  const add = (key: string) => {
    const members = index.runsByGroup.get(key);
    if (!members) missing = true;
    else for (const id of members) direct.add(id);
  };
  if (query.runId) {
    if (!index.componentIdByRunId.has(query.runId)) missing = true;
    for (const id of index.membersOf(query.runId)) direct.add(id);
  }
  if (query.workItemId) add("work:" + query.workItemId);
  for (const id of query.workItemIds ?? []) add("work:" + id);
  if (query.bugId) add("bug:" + query.bugId);
  for (const id of query.childThreadIds ?? []) add("child:" + id);
  const ids = projection.runs.filter((r) => direct.has(r.id)).map((r) => r.id);
  return { ids, hasMissingReferences: missing || ids.some((id) => index.missingRunIds.has(id)) };
}

export function buildContextReplyChainIndex(
  projection: ContextReplyChainProjection,
  boundary: number,
): ContextReplyChainIndex {
  const missingRunIds = new Set<RunId>();
  const edges = new Map<RunId, RunId[]>();
  const orderByRunId = new Map<RunId, number>();
  const excludedByRunId = new Set<RunId>();
  let order = 0;
  for (const run of projection.runs) {
    if (!isContextEligibleRun(run, boundary)) continue;
    edges.set(run.id, []);
    orderByRunId.set(run.id, order++);
    if (run.excludedFromContext) excludedByRunId.add(run.id);
  }
  const owners = new Map(projection.runs.map((r) => [r.id, r.topicId]));
  const link = (a: RunId, b: RunId | null | undefined) => {
    if (b && edges.has(a) && !edges.has(b)) missingRunIds.add(a);
    if (!b || a === b || !edges.has(a) || !edges.has(b)) return;
    if (owners.get(a) !== owners.get(b)) return;
    edges.get(a)?.push(b);
    edges.get(b)?.push(a);
  };
  const byItem = new Map(projection.turnItems.map((item) => [item.id, item.runId]));
  const byMessage = new Map(projection.runs.map((run) => [run.userMessageId, run.id]));
  for (const run of projection.runs) {
    if (!edges.has(run.id)) continue;
    link(run.id, run.restartContinuationOfRunId);
    link(run.id, run.manualContinuationOfRunId);
    link(run.id, run.usageLimitContinuationOfRunId);
    link(run.id, run.steerWhenReadyRunId);
    const delivery = run.delegatedCompletion?.delivery;
    if (delivery) {
      const target = byMessage.get(delivery.messageId);
      if (!target) missingRunIds.add(run.id);
      link(run.id, target);
    }
  }
  const groups = new Map<string, Set<RunId>>();
  const legacy = new Map<string, RunId>();
  const group = (key: string, id: RunId) => {
    const members = groups.get(key) ?? new Set<RunId>();
    if (!owners.get(id)) {
      link(id, legacy.get(key));
      legacy.set(key, id);
    }
    members.add(id);
    groups.set(key, members);
  };
  const linkCitations = (
    id: RunId,
    context: OrchestrationV2ThreadProjection["messages"][number]["context"],
  ) => {
    for (const record of context?.records ?? []) {
      if (record.kind === "thread" && "threadId" in record) group("child:" + record.threadId, id);
      if (record.kind === "work-item" && "workItemId" in record)
        group("work:" + record.workItemId, id);
      if (record.kind === "bug" && "bugId" in record) group("bug:" + record.bugId, id);
      if (record.kind === "response" && "itemId" in record) {
        const target = byItem.get(record.itemId) ?? record.targetRunId;
        if (!byItem.has(record.itemId)) missingRunIds.add(id);
        link(id, target);
      }
    }
  };
  for (const message of projection.messages ?? []) {
    if (!message.runId || !edges.has(message.runId)) continue;
    if (message.role === "user") linkCitations(message.runId, message.context);
    link(message.runId, message.delegatedCompletion?.parentRunId);
  }
  for (const item of projection.turnItems) {
    const id = item.runId;
    if (!id || !edges.has(id)) continue;
    if (item.type === "user_message") {
      link(id, byMessage.get(item.messageId));
      linkCitations(id, item.context);
    }
    if (item.type === "dynamic_tool") {
      const workItemId = dynamicWorkItemId(item);
      if (workItemId) group("work:" + workItemId, id);
    }
    if (item.type === "subagent" && item.childThreadId) group("child:" + item.childThreadId, id);
    if (item.type === "notification") {
      link(id, item.sourceRunId);
      const source = item.source;
      const key =
        source.kind === "background_task" && source.workItemId
          ? "work:" + source.workItemId
          : source.kind === "subagent" && source.childThreadId
            ? "child:" + source.childThreadId
            : null;
      if (key) group(key, id);
    }
  }

  const componentIdByRunId = new Map<RunId, string>();
  const mutableMembersByComponentId = new Map<string, RunId[]>();
  const activeCountByComponentId = new Map<string, number>();
  const excludedCountByComponentId = new Map<string, number>();

  for (const root of edges.keys()) {
    if (componentIdByRunId.has(root)) continue;
    const componentId = root;
    const queue: RunId[] = [root];
    componentIdByRunId.set(root, componentId);
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const current = queue[cursor]!;
      for (const next of edges.get(current) ?? EMPTY_RUN_IDS) {
        if (!componentIdByRunId.has(next)) {
          componentIdByRunId.set(next, componentId);
          queue.push(next);
        }
      }
    }
    mutableMembersByComponentId.set(componentId, []);
    activeCountByComponentId.set(componentId, 0);
    excludedCountByComponentId.set(componentId, 0);
  }

  // Bucket in projection order once so every component preserves run order in O(V).
  for (const runId of edges.keys()) {
    const componentId = componentIdByRunId.get(runId)!;
    mutableMembersByComponentId.get(componentId)!.push(runId);
    if (excludedByRunId.has(runId)) {
      excludedCountByComponentId.set(componentId, excludedCountByComponentId.get(componentId)! + 1);
    } else {
      activeCountByComponentId.set(componentId, activeCountByComponentId.get(componentId)! + 1);
    }
  }

  const membersByComponentId: ReadonlyMap<string, readonly RunId[]> = mutableMembersByComponentId;
  const sizeByRunId = new Map<RunId, number>();
  const activeCountByRunId = new Map<RunId, number>();
  const excludedCountByRunId = new Map<RunId, number>();
  for (const [componentId, members] of membersByComponentId) {
    const size = members.length;
    const activeCount = activeCountByComponentId.get(componentId)!;
    const excludedCount = excludedCountByComponentId.get(componentId)!;
    for (const runId of members) {
      sizeByRunId.set(runId, size);
      activeCountByRunId.set(runId, activeCount);
      excludedCountByRunId.set(runId, excludedCount);
    }
  }

  const membersOf = (runId: RunId): readonly RunId[] => {
    const componentId = componentIdByRunId.get(runId);
    return componentId === undefined
      ? EMPTY_RUN_IDS
      : (membersByComponentId.get(componentId) ?? EMPTY_RUN_IDS);
  };

  const expand = (seeds: readonly RunId[]): RunId[] => {
    if (seeds.length === 0) return [];
    if (seeds.length === 1) {
      const members = membersOf(seeds[0]!);
      return members.length === 0 ? [] : [...members];
    }
    const componentIds = new Set<string>();
    for (const seed of seeds) {
      const componentId = componentIdByRunId.get(seed);
      if (componentId !== undefined) componentIds.add(componentId);
    }
    if (componentIds.size === 0) return [];
    if (componentIds.size === 1) {
      const [only] = componentIds;
      return [...(membersByComponentId.get(only!) ?? EMPTY_RUN_IDS)];
    }
    const result: RunId[] = [];
    for (const componentId of componentIds) {
      for (const member of membersByComponentId.get(componentId) ?? EMPTY_RUN_IDS) {
        result.push(member);
      }
    }
    result.sort((a, b) => (orderByRunId.get(a) ?? 0) - (orderByRunId.get(b) ?? 0));
    return result;
  };

  return {
    missingRunIds,
    runsByGroup: groups,
    componentIdByRunId,
    membersByComponentId,
    sizeByRunId,
    activeCountByRunId,
    excludedCountByRunId,
    membersOf,
    expand,
  };
}
