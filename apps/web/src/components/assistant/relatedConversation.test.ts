import { EnvironmentId, OrchestrationMessageContext } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { it, expect } from "vite-plus/test";
import { makeStreamingTimelineFixture } from "~/test-fixtures";
import { useComposerDraftStore } from "~/composerDraftStore";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  associationSearch,
  bugContext,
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
