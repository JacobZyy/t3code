import { parseAssistantRouteSearch } from "./routeState";
import {
  TopicId,
  EnvironmentId,
  MessageId,
  OrchestrationMessageContext,
  TurnItemId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { it, expect, vi } from "vite-plus/test";
import { makeStreamingTimelineFixture } from "~/test-fixtures";
import { useComposerDraftStore } from "~/composerDraftStore";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  mergeConversationPages,
  runTarget,
  topicContext,
  associationSearch,
  bugContext,
  createRelatedConversationLoader,
  relatedReplyContext,
  workItemContext,
} from "./relatedConversation";

const validContext = Schema.is(OrchestrationMessageContext);

it("links a bug reply to the last assistant item even when newer non-response events follow", () => {
  const { threadId, visibleTurnItems, runId } = makeStreamingTimelineFixture("Latest answer");
  const current = {
    runs: [{ id: runId, status: "completed" as const, ordinal: 1 }],
    contextBoundaryOrdinal: 0,
    currentContextActiveCount: 1,
    eligibleRunIds: [runId],
  };
  const ref = { threadId, environmentId: EnvironmentId.make("local") };
  const bug = bugContext("bug-17");
  const items = visibleTurnItems.map((row) => row.item);
  const other = items.filter((item) => item.type !== "assistant_message");
  const context = relatedReplyContext(ref, bug, { ...current, turnItems: [...items, ...other] });
  expect(validContext(context)).toBe(true);
  expect(context.records).toEqual([
    bug,
    expect.objectContaining({
      kind: "response",
      itemId: "live-assistant-item",
      citation: expect.objectContaining({ ...ref, messageId: "live-assistant" }),
    }),
  ]);
  expect(relatedReplyContext(ref, bug, { ...current, turnItems: other }).records).toEqual([bug]);
});

it("targets the omitted newest answer with or without an older retained answer", () => {
  const { threadId, visibleTurnItems, runId } = makeStreamingTimelineFixture("Older answer");
  const ref = { threadId, environmentId: EnvironmentId.make("local") };
  const latestResponse = {
    id: TurnItemId.make("large"),
    messageId: MessageId.make("answer"),
    text: "界".repeat(512),
  };
  for (const turnItems of [[], visibleTurnItems.map((row) => row.item)]) {
    const context = relatedReplyContext(ref, workItemContext("w"), {
      turnItems,
      latestReplyTarget: { ...latestResponse, runId, type: "assistant_message" },
      runs: [],
      contextBoundaryOrdinal: 0,
      eligibleRunIds: [runId],
      currentContextActiveCount: 1,
    });
    expect(validContext(context)).toBe(true);
    expect(context.records[1]).toMatchObject({
      kind: "response",
      itemId: "large",
      citation: { ...ref, messageId: "answer", text: "界".repeat(300) },
    });
  }
});

it("loads immediately and coalesces fast updates without cancelling the active read", async () => {
  vi.useFakeTimers();
  const first = Promise.withResolvers<void>();
  const load = vi.fn((_signal: AbortSignal) => first.promise);
  const loader = createRelatedConversationLoader(load);
  try {
    loader.refresh("initial");
    expect(load).toHaveBeenCalledTimes(1);
    const signal = load.mock.calls[0]![0];
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(50);
      loader.refresh(`active-${i}`);
    }
    expect(signal.aborted).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);
    first.resolve();
    await first.promise;
    for (let i = 0; i < 4; i++) {
      loader.refresh(`queued-${i}`);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(load).toHaveBeenCalledTimes(2);
    loader.refresh("queued-3");
    await vi.advanceTimersByTimeAsync(200);
    expect(load).toHaveBeenCalledTimes(2);
    expect(signal.aborted).toBe(false);
    loader.dispose();
    expect(signal.aborted).toBe(true);
  } finally {
    loader.dispose();
    vi.useRealTimers();
  }
});

it("omits both drawer routes on narrow screens and keeps workspace on wide screens", () => {
  const work = workItemContext("w", "/repo");
  expect(associationSearch(work, true)).toEqual({});
  expect(associationSearch(bugContext("b"), true)).toEqual({});
  expect(associationSearch(work, false)).toEqual({ workItem: "w", workspace: "/repo" });
  expect(associationSearch(bugContext("b"), false)).toEqual({ bug: "b" });
});

it("sends each distinct association once when prompts share a draft", () => {
  const { threadId } = makeStreamingTimelineFixture("answer");
  const ref = { threadId, environmentId: EnvironmentId.make("local") };
  const store = useComposerDraftStore.getState();
  const work = workItemContext("w", "/repo");
  const bug = bugContext("b");
  store.setPrompt(ref, "work", [work]);
  store.setPrompt(ref, "work and bug", [bug]);
  store.setPrompt(ref, "work and bug", [work]);
  const context = buildMessageContext({
    terminalContexts: [],
    reviewComments: [],
    previewAnnotations: [],
    associations: store.getComposerDraft(ref)?.associations,
  });
  expect(context?.records).toEqual([work, bug]);
  store.setPrompt(ref, "");
  const topic = topicContext(TopicId.make("topic:test"), "Next");
  store.addAssociation(ref, topic);
  store.addAssociation(ref, topic);
  expect(store.getComposerDraft(ref)?.associations).toEqual([work, bug, topic]);
  for (const record of [work, bug, topic]) store.removeAssociation(ref, record.contextId);
  expect(store.getComposerDraft(ref)?.associations ?? []).toEqual([]);
});

it("keeps the most specific drawer and cites a user-only chain even when bodies are omitted", () => {
  const { threadId, runId } = makeStreamingTimelineFixture();
  const ref = { threadId, environmentId: EnvironmentId.make("local") };
  const topicId = TopicId.make("topic:one");
  const search = { run: runId, workItem: "w", bug: "b" };
  expect(parseAssistantRouteSearch({ ...search, topic: topicId })).toEqual({ topic: topicId });
  expect(parseAssistantRouteSearch(search)).toEqual({ run: runId });
  const slice = {
    runs: [],
    contextBoundaryOrdinal: 0,
    eligibleRunIds: [runId],
    currentContextActiveCount: 1,
    turnItems: [],
    latestReplyTarget: {
      type: "user_message" as const,
      runId,
      id: TurnItemId.make("entry"),
      messageId: MessageId.make("msg"),
      text: "question",
    },
  };
  const topic = topicContext(topicId, "Test");
  const context = relatedReplyContext(ref, topic, slice);
  expect(validContext(context)).toBe(true);
  expect(context.records).toEqual([topic]);
  const legacy = relatedReplyContext(ref, runTarget(runId, "Chain"), slice);
  expect(legacy.records).toEqual([
    expect.objectContaining({ kind: "response", authorRole: "user", targetRunId: runId }),
  ]);
  const response = legacy.records.find((r) => r.kind === "response")!;
  const store = useComposerDraftStore.getState();
  store.setReplyTo(ref, response);
  store.addAssociation(ref, topicContext(TopicId.make("topic:other"), "Other"));
  store.addAssociation(ref, topic);
  const draft = store.getComposerDraft(ref)!;
  expect(
    buildMessageContext({
      terminalContexts: [],
      reviewComments: [],
      previewAnnotations: [],
      associations: draft.associations,
      replyTo: draft.replyTo,
    })?.records,
  ).toEqual([topic]);
  store.setReplyTo(ref, response);
  expect(store.getComposerDraft(ref)?.associations).toEqual([]);
  store.setReplyTo(ref, null);
});

it("prepends older anchors without losing current context counts or the newest reply target", () => {
  const { runId, historyRunId } = makeStreamingTimelineFixture();
  const latest = {
    runs: [],
    turnItems: [],
    anchors: [{ entryId: "latest", runId }],
    contextBoundaryOrdinal: 2,
    eligibleRunIds: [runId],
    currentContextActiveCount: 1,
    currentContextExcludedCount: 0,
    clearedHistoryRunCount: 1,
    totalRunCount: 2,
    truncated: true,
    hasMoreEarlier: true,
    bodyTruncated: false,
    hasMissingReferences: false,
    latestReplyTarget: {
      type: "user_message" as const,
      runId,
      id: TurnItemId.make("entry"),
      messageId: MessageId.make("msg"),
      text: "question",
    },
  };
  const combined = mergeConversationPages([
    { ...latest, nextBeforeRunOrdinal: 2 },
    {
      ...latest,
      anchors: [{ entryId: "old", runId: historyRunId }],
      hasMoreEarlier: false,
      bodyTruncated: true,
    },
  ]);
  expect(combined.anchors.map((a) => a.runId)).toEqual([historyRunId, runId]);
  expect(combined.nextBeforeRunOrdinal).toBeUndefined();
  expect(combined).toMatchObject({
    bodyTruncated: true,
    hasMoreEarlier: false,
    eligibleRunIds: [runId],
    latestReplyTarget: latest.latestReplyTarget,
  });
});

it("retries a transient topic failure without another event and cancels retries on disposal", async () => {
  vi.useFakeTimers();
  const load = vi
    .fn<() => Promise<false | void>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValue(false);
  const loader = createRelatedConversationLoader(load);
  try {
    loader.refresh("1");
    await vi.advanceTimersByTimeAsync(500);
    expect(load).toHaveBeenCalledTimes(2);
    loader.refresh("2");
    await vi.advanceTimersByTimeAsync(200);
    loader.dispose();
    await vi.advanceTimersByTimeAsync(30000);
    expect(load).toHaveBeenCalledTimes(3);
  } finally {
    loader.dispose();
    vi.useRealTimers();
  }
});

it("does not fall back to a historical answer when no current reply is available", () => {
  const { threadId, visibleTurnItems, runId } = makeStreamingTimelineFixture("Excluded");
  const bug = bugContext("b");
  expect(
    relatedReplyContext({ threadId, environmentId: EnvironmentId.make("local") }, bug, {
      turnItems: visibleTurnItems.map((row) => row.item),
      eligibleRunIds: [runId],
      currentContextActiveCount: 0,
      runs: [{ id: runId, ordinal: 1, status: "completed", excludedFromContext: true }],
      contextBoundaryOrdinal: 0,
      latestResponse: {
        id: TurnItemId.make("a"),
        messageId: MessageId.make("m"),
        text: "Excluded",
      },
    }).records,
  ).toEqual([bug]);
});
