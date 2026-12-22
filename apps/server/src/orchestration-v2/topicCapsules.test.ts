import { expect, it } from "vite-plus/test";
import {
  CommandId,
  ComposerContextId,
  TopicId,
  ThreadId,
  RunId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { assignTopic, topicRetirements, governTopic, topicTitlePrompt } from "./topicCapsules.ts";

const topic = {
  id: TopicId.make("topic:a"),
  threadId: ThreadId.make("thread:assistant:a"),
  title: "raw",
  status: "active" as const,
  latestRunOrdinal: 1,
  updatedAtMs: 0,
  workItemIds: ["work"],
  bugIds: [],
  childThreadIds: [],
  anchorItemIds: [],
  evidenceRefs: [],
};
it("routes explicit topics before indirect associations and skips excluded wake targets", () => {
  const other = { ...topic, id: TopicId.make("topic:b"), workItemIds: [] };
  const run = {
    id: RunId.make("next"),
    threadId: topic.threadId,
    ordinal: 2,
  } as OrchestrationV2Run;
  const result = assignTopic(
    {
      text: "Continue",
      context: {
        version: 1,
        records: [
          {
            version: 1,
            kind: "work-item",
            workItemId: "work",
            label: "Work",
            contextId: ComposerContextId.make("w"),
          },
          {
            version: 1,
            kind: "topic",
            topicId: other.id,
            label: "Tests",
            title: "Tests",
            contextId: ComposerContextId.make("t"),
          },
        ],
      },
    },
    run,
    [topic, other],
    topic.id,
    [],
    [],
    1,
  );
  expect(result.topic?.id).toBe(other.id);
  for (const owner of [
    { ...topic, status: "excluded" as const },
    {
      ...topic,
      pendingStatus: { status: "excluded" as const, commandId: CommandId.make("exclude") },
    },
  ]) {
    const wake = assignTopic(
      {
        text: "Done",
        notification: {
          source: { kind: "background_task", originTopicId: topic.id, workItemId: "work" },
          outcome: "completed",
          summary: "Done",
        },
      },
      run,
      [owner],
      topic.id,
      [],
      [],
      1,
    );
    expect(wake.topic).toBeUndefined();
  }
});

it("retires only idle non-current strands with no live work", () => {
  const hour = 3600000;
  const done = {
    generatedAt: "now",
    items: [{ id: "work", state: "done", workspacePath: "/", title: "work" }],
  };
  expect(topicRetirements([topic], undefined, done, 2 * hour - 1)).toEqual([]);
  expect(topicRetirements([topic], undefined, done, 2 * hour)).toMatchObject([
    { status: "completed" },
  ]);
  expect(topicRetirements([topic], topic.id, done, 80 * hour)).toEqual([]);
  expect(topicRetirements([topic], undefined, null, 24 * hour - 1)).toEqual([]);
  expect(topicRetirements([topic], undefined, null, 24 * hour)).toMatchObject([
    { status: "deferred" },
  ]);
  const child = ThreadId.make("child");
  expect(
    topicRetirements(
      [{ ...topic, childThreadIds: [child] }],
      undefined,
      {
        ...done,
        items: [{ ...done.items[0]!, id: "other", originSessionId: child, state: "running" }],
      },
      80 * hour,
    ),
  ).toEqual([]);
});
it("summarizes only retained messages within the preview budget", () => {
  const runId = RunId.make("a");
  const runs = [
    { id: runId, ordinal: 1, topicId: topic.id, status: "completed" },
  ] as OrchestrationV2Run[];
  const items = [
    { runId, type: "user_message", text: "Fix API" },
    { runId, type: "assistant_message", text: "Shipped " + "x".repeat(400) },
  ] as OrchestrationV2TurnItem[];
  const result = governTopic({ ...topic, title: "Topic" }, runs, items, 0);
  const excluded = governTopic(topic, [{ ...runs[0]!, excludedFromContext: true }], items, 0);
  expect(excluded.title).toBe("raw");
  expect(governTopic(excluded, runs, items, 0).title).toBe("raw");
  expect(topicTitlePrompt(result, runs[0]!, runs, items)).toContain("Fix API\nShipped");
  expect(topicTitlePrompt({ ...result, title: "Renamed" }, runs[0]!, runs, items)).toBeUndefined();
  expect(topicTitlePrompt(result, { ...runs[0]!, ordinal: 2 }, runs, items)).toBeUndefined();
  expect(result.summary).toContain("Fix API: Shipped");
  expect(result.summary!.length).toBeLessThanOrEqual(320);
  expect(governTopic(result, runs, items, 2).summary).not.toContain("Shipped");
});

it("replaces only titles derived exclusively from excluded messages", () => {
  const a = RunId.make("a");
  const b = RunId.make("b");
  const runs = [
    { id: a, ordinal: 1, topicId: topic.id, status: "completed" },
    { id: b, ordinal: 2, topicId: topic.id, status: "completed" },
  ] as OrchestrationV2Run[];
  const title = "New topic EXCLUDED_ONLY_5721";
  const items = [
    { runId: a, type: "user_message", text: title },
    { runId: b, type: "user_message", text: "Continue" },
  ] as OrchestrationV2TurnItem[];
  const partial = [{ ...runs[0]!, excludedFromContext: true }, runs[1]!];
  const full = runs.map((run) => ({ ...run, excludedFromContext: true }));
  const automatic = { ...topic, title };
  expect(governTopic(automatic, partial, items, 0).title).toBe("Continue");
  expect(governTopic(automatic, full, items, 0).title).toBe("Topic");
  const repeated = [
    ...items,
    { runId: b, type: "user_message", text: title },
  ] as OrchestrationV2TurnItem[];
  expect(governTopic(automatic, partial, repeated, 0).title).toBe(title);

  for (const custom of ["Manually renamed", "Refined by model"]) {
    const kept = governTopic({ ...topic, title: custom }, partial, items, 0);
    expect(kept.title).toBe(custom);
    const excluded = governTopic(kept, full, items, 0);
    expect(excluded.title).toBe(custom);
    expect(governTopic(excluded, runs, items, 0).title).toBe(custom);
  }
});
