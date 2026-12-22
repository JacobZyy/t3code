import { expect, it } from "vite-plus/test";
import {
  TopicId,
  ThreadId,
  RunId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { topicRetirements, governTopic, topicTitlePrompt } from "./topicCapsules.ts";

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
  const result = governTopic(topic, runs, items, 0);
  expect(topicTitlePrompt(result, runs[0]!, runs, items)).toContain("Fix API\nShipped");
  expect(topicTitlePrompt({ ...result, title: "Renamed" }, runs[0]!, runs, items)).toBeUndefined();
  expect(topicTitlePrompt(result, { ...runs[0]!, ordinal: 2 }, runs, items)).toBeUndefined();
  expect(result.summary).toContain("Fix API: Shipped");
  expect(result.summary!.length).toBeLessThanOrEqual(320);
  expect(governTopic(result, runs, items, 2).summary).not.toContain("Shipped");
});
