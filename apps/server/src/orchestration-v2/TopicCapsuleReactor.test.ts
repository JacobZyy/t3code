import { it } from "@effect/vitest";
import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TopicId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TopicCapsule,
} from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import type { AssistantTopicInput } from "@t3tools/provider-core/server/textGeneration";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";
import { createAttachmentId } from "../attachmentStore.ts";
import { routeAssistantTopic, recalledTopic } from "./assistantTopicRouting.ts";
import type { DispatchCommand } from "./Orchestrator.ts";
import { readReplyTopics } from "./restartSteerPrompt.ts";
import { topicTitlePrompt } from "./topicCapsules.ts";

const threadId = ThreadId.make("thread:assistant:routing");
const topic: OrchestrationV2TopicCapsule = {
  id: TopicId.make("topic:one"),
  threadId,
  status: "deferred",
  title: "Inventory report",
  summary: "Check inventory",
  latestRunOrdinal: 1,
  updatedAtMs: 0,
  childThreadIds: [ThreadId.make("child")],
  workItemIds: ["work"],
  bugIds: [],
  anchorItemIds: [],
};
const excluded = { ...topic, id: TopicId.make("topic:excluded"), status: "excluded" as const };
const messageId = MessageId.make("current");
const projection = {
  thread: { id: threadId, projectId: ProjectId.make("project") },
  runs: [
    {
      id: RunId.make("previous"),
      ordinal: 1,
      threadId,
      status: "completed",
      topicId: topic.id,
      completedAt: DateTime.makeUnsafe(-42000),
    },
    {
      id: RunId.make("current"),
      ordinal: 3,
      threadId,
      status: "starting",
      userMessageId: messageId,
    },
  ],
  turnItems: [
    {
      id: TurnItemId.make("answer"),
      type: "assistant_message",
      runId: RunId.make("previous"),
      text: "Stocks at https://host/?token=hidden",
    },
  ],
  messages: [
    {
      id: messageId,
      createdBy: "user",
      text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
      attachments: [
        {
          type: "image",
          id: createAttachmentId(threadId),
          name: "stock.png",
          mimeType: "image/png",
          sizeBytes: 4,
        },
      ],
      context: {
        version: 1,
        records: [
          {
            version: 1,
            kind: "topic",
            topicId: TopicId.make("topic:missing"),
            contextId: "ref",
            label: 'token="mock-value" [link](https://host/?%74oken=hidden%20value)',
          },
        ],
        questionReply: {
          requestId: "q",
          items: [{ question: "Check stock?", answer: 'Yes auth="mock-value"' }],
        },
      },
    },
  ],
} as unknown as OrchestrationV2ThreadProjection;
const run = projection.runs[1]!;
const message = projection.messages[0]!;

it.effect(
  "routes images and confirmation facts, bypasses silent wakes and commits a fallback after timeout",
  () =>
    Effect.gen(function* () {
      const calls: AssistantTopicInput[] = [];
      const commands: DispatchCommand[] = [];
      const route = (silent = false, text = message.text) =>
        routeAssistantTopic(
          projection.thread,
          silent ? { ...run, topicRouting: "silent" } : run,
          { ...message, text },
          "/tmp",
          {
            getTurnItem: () => Effect.succeed(null),
            listThreadTopics: () => Effect.succeed([topic, excluded]),
            getThreadRecords: (_, _fields, filter) =>
              Effect.succeed({
                ...projection,
                runs: [
                  projection.runs[0]!,
                  {
                    ...projection.runs[0]!,
                    ordinal: 2,
                    id: RunId.make("excluded"),
                    excludedFromContext: true,
                    status: "interrupted" as const,
                  },
                  run,
                ],
                turnItems: filter?.turnItemRunIds?.includes(RunId.make("previous"))
                  ? projection.turnItems
                  : [],
              }),
            dispatch: (command) =>
              Effect.sync(() => {
                commands.push(command);
                return { sequence: 1, storedEvents: [] };
              }),
          },
          (input) => {
            calls.push(input);
            return calls.length === 2
              ? Effect.never
              : Effect.succeed({ decision: "existing", topicId: topic.id });
          },
        );
      yield* route(true);
      expect(calls).toHaveLength(0);
      yield* route();
      expect(calls[0]?.message).toBe("");
      expect(calls[0]?.attachments).toEqual(message.attachments);
      expect(JSON.parse(calls[0]!.references!)).toMatchObject({
        questionReply: { items: [{ question: "Check stock?", answer: "Yes auth=[withheld]" }] },
        records: [{ label: "token=[withheld] [link](https://host/?token=[withheld])" }],
      });
      expect(calls[0]?.lastVisibleTurn?.assistantReply).toContain("Stocks");
      expect(calls[0]?.lastVisibleTurn?.assistantReply).not.toContain("hidden");
      expect(calls[0]?.candidates.map((t) => t.id)).toEqual([topic.id]);
      expect(commands[0]).toMatchObject({ topic: { id: topic.id, status: "active" } });
      const fiber = yield* route().pipe(Effect.forkChild);
      yield* TestClock.adjust("25 seconds");
      yield* Fiber.join(fiber);
      expect(commands[1]).toMatchObject({ topic: { title: "Topic", titleLocked: false } });
      for (const text of ["https://x?token=mock-value", "https://x?a=1&token=secret"]) {
        const citation = serializeAssistantCitation({
          version: 1,
          environmentId: EnvironmentId.make("local"),
          threadId,
          messageId,
          text,
          start: 0,
          end: text.length,
          prefix: "",
          suffix: "",
        });
        yield* route(false, citation);
        expect(calls.at(-1)?.message).toBe(citation.replace(/mock-value|secret/u, "[withheld]"));
      }
      expect(recalledTopic(excluded)).toBe("");
      expect(recalledTopic({ ...topic, status: "active" })).toContain("Check inventory");
    }),
);

it.effect(
  "routes a text follow-up with the silent summary above it and the separate active topic",
  () =>
    Effect.gen(function* () {
      const active = { ...topic, id: TopicId.make("topic:other"), status: "active" as const };
      const previous = { ...projection.runs[0]!, topicRouting: "silent" as const };
      const calls: AssistantTopicInput[] = [];
      yield* routeAssistantTopic(
        { ...projection.thread, activeTopicId: active.id },
        { ...run, ordinal: 7 },
        { ...message, text: "Release both projects", attachments: [] },
        "/tmp",
        {
          getTurnItem: () => Effect.succeed(null),
          listThreadTopics: () => Effect.succeed([active, topic]),
          getThreadRecords: (_, _fields, filter) =>
            Effect.succeed({
              ...projection,
              runs: [
                previous,
                ...(["cancelled", "failed", "interrupted", "completed"] as const).map(
                  (status, i) => ({
                    ...previous,
                    id: RunId.make(status),
                    ordinal: i + 2,
                    status,
                  }),
                ),
              ],
              turnItems: filter?.turnItemRunIds?.includes(previous.id)
                ? (
                    [
                      ...["cancelled", "failed", "interrupted"].map((status) => ({
                        ...projection.turnItems[0]!,
                        runId: RunId.make(status),
                        type: "assistant_message",
                        text: "partial",
                      })),
                      {
                        ...projection.turnItems[0]!,
                        type: "user_message",
                        text: "Migrate token=hidden " + "x".repeat(220),
                      },
                      {
                        ...projection.turnItems[0]!,
                        type: "assistant_message",
                        text: "Both migrated password=hidden " + "y".repeat(510),
                      },
                    ] as OrchestrationV2ThreadProjection["turnItems"]
                  ).filter((i) => filter.turnItemRunIds?.includes(i.runId))
                : [],
            }),
          dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
        },
        (input) => {
          calls.push(input);
          return Effect.succeed({ decision: "existing", topicId: topic.id });
        },
      );
      expect(calls[0]).toMatchObject({
        message: "Release both projects",
        activeTopicId: active.id,
        lastVisibleTurn: { topicId: topic.id, ageSeconds: 42 },
      });
      const last = calls[0]!.lastVisibleTurn!;
      expect(last.userText).toContain("Migrate token=[withheld]");
      expect(last.userText!.length).toBeLessThanOrEqual(200);
      expect(last.assistantReply).toContain("Both migrated password=[withheld]");
      expect(last.assistantReply!.length).toBeLessThanOrEqual(500);
    }),
);

it.effect("keeps cleared turns and stale topic references out of routing", () =>
  Effect.gen(function* () {
    const stale = { ...topic, status: "active" as const };
    const current = { ...topic, id: TopicId.make("topic:current"), latestRunOrdinal: 2 };
    const previous = projection.runs[0]!;
    const next = { ...previous, id: RunId.make("next"), ordinal: 2, topicId: current.id };
    const question = {
      ...projection.turnItems[0]!,
      runId: next.id,
      type: "user_message",
      text: "Next steps",
    } as OrchestrationV2ThreadProjection["turnItems"][number];
    const calls: AssistantTopicInput[] = [];
    for (const freshContext of [true, false]) {
      yield* routeAssistantTopic(
        {
          ...projection.thread,
          activeTopicId: stale.id,
          contextClearedAfterRunOrdinal: freshContext ? 0 : 1,
        },
        run,
        {
          ...message,
          context: {
            version: 1,
            records: [
              {
                version: 1,
                kind: "topic",
                contextId: ComposerContextId.make("old"),
                topicId: stale.id,
                label: "cleared",
              },
            ],
          },
        },
        "/tmp",
        {
          getTurnItem: () => Effect.succeed(null),
          listThreadTopics: () => Effect.succeed([stale, current]),
          getThreadRecords: (_, _fields, filter) =>
            Effect.succeed({
              ...projection,
              runs: [previous, { ...next, freshContext }, run],
              turnItems: [...projection.turnItems, ...(freshContext ? [question] : [])].filter(
                (i) => filter?.turnItemRunIds?.includes(i.runId),
              ),
            }),
          dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
        },
        (input) => {
          calls.push(input);
          return Effect.succeed({ decision: "existing", topicId: current.id });
        },
      );
    }
    for (const input of calls) {
      expect(input.candidates.map((t) => t.id)).toEqual([current.id]);
      expect(input.activeTopicId).toBeUndefined();
      expect(input.references).not.toContain("cleared");
    }
    expect(calls[0]!.lastVisibleTurn).toMatchObject({
      topicId: current.id,
      userText: "Next steps",
    });
    expect(calls[1]!.lastVisibleTurn).toBeUndefined();
  }),
);

it.effect(
  "redacts reply-chain previews before restart and skips title generation for locked topics",
  () =>
    Effect.gen(function* () {
      const replies = yield* readReplyTopics(
        {
          getThreadRecords: () => Effect.succeed(projection),
          getTopicById: () => Effect.succeed(topic),
          getTurnItem: () => Effect.succeed(null),
        },
        threadId,
        [
          {
            version: 1,
            kind: "topic",
            contextId: ComposerContextId.make("ref"),
            label: "stock",
            topicId: topic.id,
          },
        ],
        [],
      );
      const preview = replies.get("topic:" + topic.id)?.chainItems[0]?.preview;
      expect(preview).toContain("[withheld]");
      expect(preview).not.toContain("hidden");
      const first = projection.runs[0]!;
      expect(
        topicTitlePrompt(
          { ...topic, titleLocked: true },
          first,
          [first],
          [
            {
              ...projection.turnItems[0]!,
              type: "user_message",
              text: "Change this entire subject",
            } as (typeof projection.turnItems)[number],
            ...projection.turnItems,
          ],
        ),
      ).toBeUndefined();
    }),
);
