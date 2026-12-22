import { describe, expect, it } from "vite-plus/test";
import { TopicId, RunId, ThreadId, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import {
  canClearThreadContext,
  contextBoundaryOrdinal,
  hasEligibleShellContextRuns,
  hasUnclearedInheritedContext,
  isContextClearTurnItem,
  maxOptionalInt,
  preserveThreadContextFields,
} from "./contextBoundary.ts";
import {
  collectRelatedContextRuns,
  buildContextReplyChainIndex,
  contextReplyChainRunIds,
} from "./contextReplyChain.ts";
import { parseForgetComposerCommand } from "./composerTrigger.ts";

it("isolates topics across quotes, steers and shared work and flags rolled-back replies", () => {
  const topicId = TopicId.make("topic:test");
  const runs = ["a", "b", "c", "d"].map((id, i) => ({
    id: RunId.make(id),
    ordinal: i + 1,
    status: i === 3 ? "rolled_back" : "completed",
    topicId: i < 2 ? topicId : TopicId.make("topic:other"),
    steerWhenReadyRunId: i === 2 ? "a" : undefined,
  }));
  const projection = {
    runs,
    turnItems: [
      ...["b", "c"].map((runId) => ({
        runId,
        type: "dynamic_tool",
        toolName: "workflow_status",
        input: { work_item_id: "w" },
      })),
      {
        type: "user_message",
        runId: "c",
        context: {
          records: [
            { kind: "response", itemId: "quote", targetRunId: "b" },
            { kind: "response", itemId: "old", targetRunId: "d" },
          ],
        },
      },
    ],
  } as unknown as OrchestrationV2ThreadProjection;
  const index = buildContextReplyChainIndex(projection, 0);
  const preview = collectRelatedContextRuns(projection, { topicId });
  expect(preview).toEqual(["a", "b"]);
  expect(collectRelatedContextRuns(projection, { runId: RunId.make("b") })).toEqual(preview);
  expect(index.expand([RunId.make("c")])).toEqual(["c"]);
  expect(collectRelatedContextRuns(projection, { workItemId: "w" })).toEqual(["b", "c"]);
  expect(index.missingRunIds.has(RunId.make("c"))).toBe(true);
});

it("prefers explicit work IDs across envelopes and ignores unrelated IDs", () => {
  const tools = [
    { toolName: "workflow_work_create", output: { id: "rpc", result: { work_item_id: "w" } } },
    {
      toolName: "workflow_work_create",
      output: { structuredContent: { id: "rpc" }, data: { workItem: { workItemId: "w" } } },
    },
    {
      toolName: "workflow_work_create",
      output: { id: "rpc", result: { content: [{ text: '{"data":{"work_item_id":"w"}}' }] } },
    },
    { toolName: "workflow_status", input: { id: "w" }, output: { id: "w" } },
    { toolName: "scheduler_solo_start", output: { result: { id: "w" } } },
  ];
  const runs = tools.map((_, i) => ({ id: "r" + i, ordinal: i + 1, userMessageId: "m" + i }));
  const projection = {
    runs,
    turnItems: tools.map((tool, i) => ({ type: "dynamic_tool", runId: runs[i]!.id, ...tool })),
  } as unknown as OrchestrationV2ThreadProjection;
  expect(collectRelatedContextRuns(projection, { workItemId: "w" })).toEqual(["r0", "r1", "r2"]);
  expect(collectRelatedContextRuns(projection, { workItemId: "rpc" })).toEqual([]);
});

it("finds cleared creation results, structured references, replies and milestones in projection order", () => {
  const ids = Array.from({ length: 8 }, (_, i) => RunId.make("r" + i));
  const projection = {
    thread: { contextClearedAfterRunOrdinal: 3 },
    runs: ids.map((id, i) => ({ id, ordinal: i + 1, userMessageId: "m" + i })),
    messages: [
      {
        role: "user",
        runId: ids[2],
        context: {
          records: [
            { kind: "work-item", workItemId: "w" },
            { kind: "bug", bugId: "b" },
          ],
        },
      },
    ],
    turnItems: [
      {
        type: "dynamic_tool",
        runId: ids[0],
        toolName: "mcp__jtao__workflow_work_create",
        output: { content: [{ type: "text", text: '{"id":"w"}' }] },
      },
      {
        type: "dynamic_tool",
        runId: ids[1],
        toolName: "scheduler_solo_start",
        input: { work_item_id: "w" },
      },
      { type: "user_message", runId: ids[3], context: { records: [{ kind: "bug", bugId: "b" }] } },
      { type: "assistant_message", runId: ids[3], id: "answer" },
      {
        type: "user_message",
        runId: ids[4],
        context: { records: [{ kind: "response", itemId: "unindexed-plan", targetRunId: ids[3] }] },
      },
      {
        type: "notification",
        runId: ids[5],
        sourceRunId: ids[4],
        source: { kind: "background_task", workItemId: "other" },
      },
      { type: "subagent", runId: ids[6], childThreadId: "child" },
      { type: "dynamic_tool", runId: ids[7], toolName: "unrelated", output: { id: "w" } },
    ],
  } as unknown as OrchestrationV2ThreadProjection;
  expect(collectRelatedContextRuns(projection, { workItemId: "w" })).toEqual(ids.slice(0, 3));
  expect(collectRelatedContextRuns(projection, { bugId: "b" })).toEqual(ids.slice(2, 4));
  expect(
    collectRelatedContextRuns(projection, {
      workItemIds: ["other", "w"],
      childThreadIds: ["child"],
    }),
  ).toEqual([...ids.slice(0, 3), ...ids.slice(5, 7)]);
  expect(collectRelatedContextRuns(projection, { workItemId: "w" }, 4)).toEqual([]);
});

it("walks citations, continuations and notifications in both directions without crossing a clear", () => {
  const ids = Array.from({ length: 8 }, (_, i) => RunId.make("run-" + i));
  const projection = {
    runs: ids.map((id, i) => ({
      id,
      ordinal: i + 1,
      userMessageId: "message-" + i,
      ...(i === 3 ? { manualContinuationOfRunId: ids[2] } : {}),
    })),
    turnItems: [
      { type: "assistant_message", runId: ids[1], id: "answer" },
      {
        type: "user_message",
        runId: ids[2],
        context: { records: [{ kind: "response", itemId: "answer" }] },
      },
      ...[0, 3, 4].map((i) => ({
        type: "notification",
        runId: ids[i],
        source: { kind: "background_task", workItemId: "job" },
      })),
      ...[4, 5].map((i) => ({
        type: "notification",
        runId: ids[i],
        source: { kind: "subagent", childThreadId: "child" },
      })),
    ],
    messages: [{ runId: ids[6], delegatedCompletion: { parentRunId: ids[5] } }],
  } as unknown as OrchestrationV2ThreadProjection;
  for (const seed of [ids[1]!, ids[6]!])
    expect(contextReplyChainRunIds(projection, [seed], 2)).toEqual(ids.slice(1, 7));
  expect(contextReplyChainRunIds(projection, [ids[0]!], 2)).toEqual([]);
});

it("indexes isolated turns, partial exclusions, and large reply chains in one pass", () => {
  const chainLength = 500;
  const isolatedCount = 200;
  const chainIds = Array.from({ length: chainLength }, (_, i) => RunId.make(`chain-${i}`));
  const isolatedIds = Array.from({ length: isolatedCount }, (_, i) => RunId.make(`solo-${i}`));
  const runs = [
    ...chainIds.map((id, i) => ({
      id,
      ordinal: i + 1,
      status: "completed" as const,
      userMessageId: `msg-chain-${i}`,
      excludedFromContext: i % 2 === 0,
      ...(i > 0 ? { manualContinuationOfRunId: chainIds[i - 1] } : {}),
    })),
    ...isolatedIds.map((id, i) => ({
      id,
      ordinal: chainLength + i + 1,
      status: "completed" as const,
      userMessageId: `msg-solo-${i}`,
      excludedFromContext: i === 0,
    })),
  ];
  const index = buildContextReplyChainIndex(
    { runs, turnItems: [], messages: [] } as unknown as OrchestrationV2ThreadProjection,
    1,
  );

  // Every run in the 500-run chain shares one cached component and exact active/excluded counts.
  const chainComponentId = index.componentIdByRunId.get(chainIds[0]!);
  expect(chainComponentId).toBeDefined();
  expect(index.membersByComponentId.get(chainComponentId!)).toEqual(chainIds);
  expect(index.membersOf(chainIds[0]!)).toBe(index.membersOf(chainIds[chainLength - 1]!));
  expect(index.sizeByRunId.get(chainIds[250]!)).toBe(chainLength);
  expect(index.excludedCountByRunId.get(chainIds[250]!)).toBe(250);
  expect(index.activeCountByRunId.get(chainIds[250]!)).toBe(250);

  // Isolated turns have singleton components with accurate counts.
  expect(index.sizeByRunId.get(isolatedIds[0]!)).toBe(1);
  expect(index.excludedCountByRunId.get(isolatedIds[0]!)).toBe(1);
  expect(index.activeCountByRunId.get(isolatedIds[0]!)).toBe(0);
  expect(index.sizeByRunId.get(isolatedIds[1]!)).toBe(1);
  expect(index.excludedCountByRunId.get(isolatedIds[1]!)).toBe(0);
  expect(index.activeCountByRunId.get(isolatedIds[1]!)).toBe(1);

  // Expanding multiple seeds preserves projection order without duplicating members.
  expect(index.expand([isolatedIds[1]!, chainIds[400]!, chainIds[5]!])).toEqual([
    ...chainIds,
    isolatedIds[1]!,
  ]);
});

it("computes context boundary ignoring scheduled fresh runs and unstarted cancellations", () => {
  const projection = {
    thread: { contextClearedAfterRunOrdinal: 1 },
    runs: [
      {
        id: RunId.make("r1"),
        ordinal: 1,
        status: "completed",
        userMessageId: "m1",
        startedAt: "2026-01-01",
      },
      {
        id: RunId.make("r2"),
        ordinal: 2,
        status: "completed",
        freshContext: true,
        userMessageId: "m2",
        startedAt: "2026-01-01",
      },
      {
        id: RunId.make("r3"),
        ordinal: 3,
        status: "completed",
        freshContext: true,
        userMessageId: "m3",
        startedAt: "2026-01-01",
      },
      {
        id: RunId.make("r4"),
        ordinal: 4,
        status: "cancelled",
        freshContext: true,
        userMessageId: "m4",
        startedAt: null,
      },
    ],
    turnItems: [
      {
        type: "user_message",
        runId: RunId.make("r3"),
        ordinal: 1,
        messageId: "m3",
        scheduledTaskId: "sched-1",
      },
    ],
  } as unknown as OrchestrationV2ThreadProjection;
  expect(contextBoundaryOrdinal(projection)).toBe(2);
  expect(isContextClearTurnItem({ type: "context_cleared" })).toBe(true);
  expect(isContextClearTurnItem({ type: "user_message", freshContext: true })).toBe(true);
  expect(
    isContextClearTurnItem({
      type: "user_message",
      freshContext: true,
      scheduledTaskId: "sched-1" as never,
    }),
  ).toBe(false);
});

it("parses only a standalone forget command", () => {
  expect(parseForgetComposerCommand(" /forget a topic ")).toEqual({ topic: "a topic" });
  expect(parseForgetComposerCommand("/forgetful")).toBeNull();
});

it("computes contextBoundaryOrdinal accurately in linear time over large scheduled-run history", () => {
  const totalRuns = 2_000;
  const userFreshOrdinal = 1_234;
  const runs = Array.from({ length: totalRuns }, (_, i) => {
    const ordinal = i + 1;
    const isSteeredScheduled = ordinal === 1_500;
    const isMessageFallbackScheduled = ordinal === 1_800;
    return {
      id: RunId.make(`run-${ordinal}`),
      ordinal,
      status: "completed" as const,
      freshContext: true,
      // Steered run replaced userMessageId; origin lives on the lowest-ordinal user_message for runId.
      userMessageId: isSteeredScheduled ? `steered-${ordinal}` : `msg-${ordinal}`,
      startedAt: "2026-01-01T00:00:00.000Z",
      ...(isMessageFallbackScheduled ? {} : {}),
    };
  });
  const turnItems: Array<Record<string, unknown>> = [];
  for (let ordinal = 1; ordinal <= totalRuns; ordinal++) {
    const runId = RunId.make(`run-${ordinal}`);
    if (ordinal === userFreshOrdinal) {
      turnItems.push({
        type: "user_message",
        runId,
        ordinal: ordinal * 2,
        messageId: `msg-${ordinal}`,
      });
    } else if (ordinal === 1_500) {
      // Later steering prompt lacks scheduledTaskId, earlier prompt has it and must win by ordinal.
      turnItems.push(
        {
          type: "user_message",
          runId,
          ordinal: ordinal * 2 + 1,
          messageId: `steered-${ordinal}`,
        },
        {
          type: "user_message",
          runId,
          ordinal: ordinal * 2,
          messageId: `origin-${ordinal}`,
          scheduledTaskId: "sched-steered",
        },
      );
    } else if (ordinal === 1_800) {
      // No runId match; falls back to first messageId match.
      turnItems.push({
        type: "user_message",
        runId: null,
        ordinal: ordinal * 2,
        messageId: `msg-${ordinal}`,
        scheduledTaskId: "sched-fallback",
      });
    } else {
      turnItems.push({
        type: "user_message",
        runId,
        ordinal: ordinal * 2,
        messageId: `msg-${ordinal}`,
        scheduledTaskId: `sched-${ordinal}`,
      });
    }
    turnItems.push({ type: "assistant_message", runId });
  }

  let turnItemReads = 0;
  const countedTurnItems = new Proxy(turnItems, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) turnItemReads++;
      return Reflect.get(target, prop, receiver);
    },
  });

  const boundary = contextBoundaryOrdinal({
    runs,
    turnItems: countedTurnItems,
  } as unknown as OrchestrationV2ThreadProjection);

  expect(boundary).toBe(userFreshOrdinal);
  // Single pass over turnItems instead of O(runs * turnItems).
  expect(turnItemReads).toBe(turnItems.length);
});

describe("canClearThreadContext", () => {
  const baseThread = {
    contextClearedAfterRunOrdinal: undefined as number | undefined,
    forkedFrom: null,
    lineage: { parentThreadId: null, relationshipToParent: null },
    historyOrigin: "native" as const,
    deletedAt: null,
  };

  it("allows idle server threads with eligible local runs and operate permission", () => {
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        supportsImmediateClear: true,
        isIdle: true,
        thread: baseThread,
        hasEligibleLocalRuns: true,
      }),
    ).toBe(true);
  });

  it("rejects empty non-forked threads, busy threads, drafts, missing permissions, and deleted threads", () => {
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        isIdle: true,
        thread: baseThread,
        hasEligibleLocalRuns: false,
      }),
    ).toBe(false);
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        isIdle: false,
        thread: baseThread,
        hasEligibleLocalRuns: true,
      }),
    ).toBe(false);
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: false,
        isIdle: true,
        thread: baseThread,
        hasEligibleLocalRuns: true,
      }),
    ).toBe(false);
    expect(
      canClearThreadContext({
        isServerThread: false,
        canOperate: true,
        isIdle: true,
        thread: baseThread,
        hasEligibleLocalRuns: true,
      }),
    ).toBe(false);
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        supportsImmediateClear: false,
        isIdle: true,
        thread: baseThread,
        hasEligibleLocalRuns: true,
      }),
    ).toBe(false);
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        isIdle: true,
        thread: { ...baseThread, deletedAt: "2026-01-01T00:00:00.000Z" },
        hasEligibleLocalRuns: true,
      }),
    ).toBe(false);
  });

  it("allows newly forked or imported threads with 0 local runs until cleared at ordinal 0", () => {
    const parentThreadId = ThreadId.make("parent-thread");
    const forkThreadId = ThreadId.make("fork-thread");
    const forkedThread = {
      ...baseThread,
      forkedFrom: { type: "run" as const, threadId: parentThreadId, runId: RunId.make("run-1") },
      lineage: { parentThreadId, relationshipToParent: "fork" as const },
    };

    expect(hasUnclearedInheritedContext(forkedThread)).toBe(true);
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        isIdle: true,
        thread: forkedThread,
        hasEligibleLocalRuns: false,
      }),
    ).toBe(true);

    // Side chat opened before parent completed first turn (forkedFrom: null, relationshipToParent: "fork").
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        isIdle: true,
        thread: {
          ...baseThread,
          lineage: { parentThreadId, relationshipToParent: "fork" },
        },
        hasEligibleLocalRuns: false,
      }),
    ).toBe(true);

    // Pending fork context transfer also enables clearing.
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        isIdle: true,
        thread: baseThread,
        hasEligibleLocalRuns: false,
        threadId: forkThreadId,
        contextTransfers: [{ type: "fork", targetThreadId: forkThreadId, status: "pending" }],
      }),
    ).toBe(true);

    // Imported v1 thread with 0 local runs can be cleared before first turn.
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        isIdle: true,
        thread: { ...baseThread, historyOrigin: "v1_import" },
        hasEligibleLocalRuns: false,
      }),
    ).toBe(true);

    // Once cleared at ordinal 0 (still 0 local runs), inherited context is no longer clearable.
    const clearedFork = { ...forkedThread, contextClearedAfterRunOrdinal: 0 };
    expect(hasUnclearedInheritedContext(clearedFork)).toBe(false);
    expect(
      canClearThreadContext({
        isServerThread: true,
        canOperate: true,
        isIdle: true,
        thread: clearedFork,
        hasEligibleLocalRuns: false,
      }),
    ).toBe(false);
  });

  it("prevents redundant double-clear via hasEligibleShellContextRuns once cleared at latestRunOrdinal", () => {
    expect(hasEligibleShellContextRuns(null)).toBe(false);
    expect(
      hasEligibleShellContextRuns({
        ...baseThread,
        latestRun: { ordinal: 2 },
      }),
    ).toBe(true);
    expect(
      hasEligibleShellContextRuns({
        ...baseThread,
        latestRun: { ordinal: 2 },
        contextClearedAfterRunOrdinal: 2,
      }),
    ).toBe(false);
    expect(
      hasEligibleShellContextRuns({
        ...baseThread,
        latestRun: { ordinal: 3 },
        contextClearedAfterRunOrdinal: 2,
      }),
    ).toBe(true);
    expect(
      hasEligibleShellContextRuns({
        ...baseThread,
        latestRunOrdinal: 2,
        contextClearedAfterRunOrdinal: 2,
      }),
    ).toBe(false);
    expect(
      hasEligibleShellContextRuns({
        ...baseThread,
        latestRun: {},
        contextClearedAfterRunOrdinal: 1,
      }),
    ).toBe(false);
  });
});

it("keeps thread context watermarks monotonic in preserveThreadContextFields", () => {
  expect(maxOptionalInt(undefined, undefined)).toBeUndefined();
  expect(maxOptionalInt(undefined, 2)).toBe(2);
  expect(maxOptionalInt(3, undefined)).toBe(3);
  expect(maxOptionalInt(3, 1)).toBe(3);

  type WatermarkedThread = {
    readonly contextClearedAfterRunOrdinal?: number;
    readonly contextRevision?: number;
    readonly title: string;
  };
  const current: WatermarkedThread = {
    contextClearedAfterRunOrdinal: 4,
    contextRevision: 5,
    title: "Old",
  };
  const stale: WatermarkedThread = { contextClearedAfterRunOrdinal: 1, title: "New" };
  expect(preserveThreadContextFields(current, stale)).toEqual({
    contextClearedAfterRunOrdinal: 4,
    contextRevision: 5,
    title: "New",
  });
  const newer: WatermarkedThread = {
    contextClearedAfterRunOrdinal: 5,
    contextRevision: 6,
    title: "Newer",
  };
  expect(preserveThreadContextFields(current, newer)).toBe(newer);
});
