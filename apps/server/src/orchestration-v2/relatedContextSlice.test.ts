import { TopicId, RunId, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { buildRelatedContextSlice } from "./relatedContextSlice.ts";

it("keeps excluded and cleared replies browsable without making them reply targets", () => {
  const runId = RunId.make("active");
  const runs = [
    { id: runId, ordinal: 1, status: "completed" },
    {
      id: RunId.make("excluded"),
      ordinal: 2,
      status: "completed",
      excludedFromContext: true,
      manualContinuationOfRunId: runId,
    },
  ];
  const projection = (boundary: number) =>
    ({
      thread: { contextClearedAfterRunOrdinal: boundary },
      runs,
      messages: [],
      turnItems: runs.map(({ id }) => ({
        id,
        runId: id,
        messageId: id,
        type: "assistant_message",
        text: id,
      })),
    }) as unknown as OrchestrationV2ThreadProjection;
  expect(buildRelatedContextSlice(projection(0), { runId }).latestReplyTarget?.runId).toBe(runId);
  const topicId = TopicId.make("topic:one");
  const owned = {
    ...projection(0),
    runs: projection(0).runs.map((r, i) => ({
      ...r,
      excludedFromContext: false,
      topicId: i ? TopicId.make("topic:two") : topicId,
    })),
  };
  const slice = buildRelatedContextSlice(owned, { topicId });
  expect(buildRelatedContextSlice(owned, { runId })).toEqual(slice);
  expect(slice.eligibleRunIds).toEqual([runId]);
  expect(slice.latestReplyTarget?.runId).toBe(runId);
  expect(slice.latestReplyTarget?.text).toBe(runId);
  const history = buildRelatedContextSlice(projection(1), { runId });
  expect(history.turnItems).toHaveLength(2);
  expect(history.latestReplyTarget).toBeUndefined();
  expect(
    buildRelatedContextSlice(projection(0), { runId: runs[1]!.id }).latestReplyTarget?.runId,
  ).toBe(runId);
});
