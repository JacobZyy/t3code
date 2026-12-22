import { RunId, TopicId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  associationSearch,
  chainSearch,
  indexTopicRuns,
  runTarget,
  topicContext,
  topicContextChange,
} from "./relatedConversation";
import { parseAssistantRouteSearch } from "./routeState";

it("opens the capsule from either direct run and scopes status changes to that topic", () => {
  const topicId = TopicId.make("topic:one");
  const topic = topicContext(topicId, "First");
  const first = { id: RunId.make("first"), ordinal: 1, status: "completed" as const, topicId };
  const last = RunId.make("last");
  const legacy = RunId.make("legacy");
  const index = indexTopicRuns([
    first,
    { ...first, ordinal: 2, id: RunId.make("other"), topicId: TopicId.make("topic:two") },
    { ...first, ordinal: 3, id: last },
    { ...first, ordinal: 4, id: RunId.make("removed"), status: "rolled_back" },
    { id: legacy, ordinal: 5, status: "completed" },
  ]);
  for (const id of [first.id, last]) {
    expect(index.get(id)?.count).toBe(2);
    expect(parseAssistantRouteSearch(chainSearch(id, index.get(id)?.id, "answer"))).toEqual({
      ...associationSearch(topic, false),
      topicRun: id,
      topicMessage: "answer",
    });
  }
  expect(topicContextChange(topic, true)).toEqual({ topicId, status: "excluded" });
  expect(topicContextChange(topic, false, "deferred")).toEqual({ topicId, status: "deferred" });
  expect(chainSearch(legacy, index.get(legacy)?.id)).toEqual({ run: legacy });
  expect(topicContextChange(runTarget(legacy, "Chain"), true)).toBeUndefined();
});
