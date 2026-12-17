import {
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
  associationSearch,
  bugContext,
  createRelatedConversationLoader,
  relatedReplyContext,
  workItemContext,
} from "./relatedConversation";

const validContext = Schema.is(OrchestrationMessageContext);

it("links a bug reply to the last assistant item even when newer non-response events follow", () => {
  const { threadId, visibleTurnItems } = makeStreamingTimelineFixture("Latest answer");
  const ref = { threadId, environmentId: EnvironmentId.make("local") };
  const bug = bugContext("bug-17");
  const items = visibleTurnItems.map((row) => row.item);
  const other = items.filter((item) => item.type !== "assistant_message");
  const context = relatedReplyContext(ref, bug, { turnItems: [...items, ...other] });
  expect(validContext(context)).toBe(true);
  expect(context.records).toEqual([
    bug,
    expect.objectContaining({
      kind: "response",
      itemId: "live-assistant-item",
      citation: expect.objectContaining({ ...ref, messageId: "live-assistant" }),
    }),
  ]);
  expect(relatedReplyContext(ref, bug, { turnItems: other }).records).toEqual([bug]);
});

it("targets the omitted newest answer with or without an older retained answer", () => {
  const { threadId, visibleTurnItems } = makeStreamingTimelineFixture("Older answer");
  const ref = { threadId, environmentId: EnvironmentId.make("local") };
  const latestResponse = {
    id: TurnItemId.make("large"),
    messageId: MessageId.make("answer"),
    text: "界".repeat(512),
  };
  for (const turnItems of [[], visibleTurnItems.map((row) => row.item)]) {
    const context = relatedReplyContext(ref, workItemContext("w"), { turnItems, latestResponse });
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
  expect(store.getComposerDraft(ref)?.associations ?? []).toEqual([]);
});
