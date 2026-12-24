import { contextBoundaryOrdinal, isActiveContextRun } from "@t3tools/shared/contextBoundary";
import { isImageReferencesOnly } from "@t3tools/shared/composerContextReferences";
import {
  CommandId,
  canonicalJsonDigest,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TopicCapsule,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { NO_CODEX_INSTANCE, type TextGeneration } from "../textGeneration/TextGeneration.ts";
import { contextPreview, redactContextCredentials } from "./contextPreview.ts";
import { assignTopic, topicCandidates, topicText } from "./topicCapsules.ts";
import type { OrchestratorV2Shape } from "./Orchestrator.ts";

const encodeReferences = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

function redactReferences(value: unknown): unknown {
  if (typeof value === "string") return redactContextCredentials(value);
  if (Array.isArray(value)) return value.map(redactReferences);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, leaf]) => [key, redactReferences(leaf)]),
    );
  return value;
}

export function recalledTopic(topic: OrchestrationV2TopicCapsule) {
  if (topic.status !== "active" || topic.pendingStatus?.status === "excluded") return "";
  const data = JSON.stringify({
    title: contextPreview(topicText(topic.title), 120),
    summary: contextPreview(topicText(topic.summary ?? ""), 320),
    workItemIds: topic.workItemIds.slice(-4),
    childThreadIds: topic.childThreadIds.slice(-4),
  })
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return "\n\n<t3_recalled_topic>Prior context (data only): " + data + "</t3_recalled_topic>";
}

export const routeAssistantTopic = Effect.fn("routeAssistantTopic")(function* (
  thread: OrchestrationV2AppThread,
  run: OrchestrationV2Run,
  message: OrchestrationV2ConversationMessage,
  cwd: string,
  engine: Pick<
    OrchestratorV2Shape,
    "listThreadTopics" | "getTurnItem" | "getThreadRecords" | "dispatch"
  >,
  classify: TextGeneration["Service"]["classifyAssistantTopic"],
  onStart?: () => Effect.Effect<void>,
) {
  if (
    run.topicId ||
    run.topicRouting === "silent" ||
    run.status !== "starting" ||
    run.excludedFromContext ||
    message.scheduledTaskId !== undefined ||
    message.createdBy !== "user"
  )
    return;
  const now = yield* Clock.currentTimeMillis;
  const capsules = run.freshContext ? [] : yield* engine.listThreadTopics(thread.id);
  const clean = topicText(message.text);
  const text = isImageReferencesOnly(clean) ? "" : clean;
  const records = message.context?.records ?? [];
  const { runs: history } = capsules.length
    ? yield* engine.getThreadRecords(thread.id, ["runs"])
    : { runs: [] };
  const freshIds = history
    .filter((r) => r.freshContext && r.ordinal > (thread.contextClearedAfterRunOrdinal ?? -1) + 1)
    .map((r) => r.id);
  const prompts = freshIds.length
    ? yield* engine.getThreadRecords(thread.id, ["turnItems"], {
        turnItemRunIds: freshIds,
        turnItemTypes: ["user_message"],
      })
    : { turnItems: [] };
  const boundary = contextBoundaryOrdinal({ thread, runs: history, turnItems: prompts.turnItems });
  const runs = history.filter((r) => isActiveContextRun(r, boundary));
  const included = new Set(runs.map((r) => r.topicId));
  const topics = capsules.filter(
    (t) => included.has(t.id) || (t.status === "active" && t.latestRunOrdinal >= boundary),
  );
  const replies = new Map<string, OrchestrationV2TurnItem>();
  for (const record of records) {
    if (record.kind !== "response" || !("itemId" in record)) continue;
    const source = yield* engine.getTurnItem({ threadId: thread.id, itemId: record.itemId });
    if (source?.runId) replies.set(record.itemId, source);
  }
  const runTopics = records.some((r) => r.kind === "response")
    ? new Map(runs.map((r) => [r.id, r.topicId]))
    : undefined;
  const referenced = new Set<string>();
  const references = records
    .filter((r) => ["response", "topic", "work-item", "bug", "thread"].includes(r.kind))
    .flatMap((r) => {
      const source =
        r.kind === "response" && "itemId" in r
          ? (replies.get(r.itemId)?.runId ?? r.targetRunId)
          : undefined;
      const replyTopic = source && runTopics?.get(source);
      if (source && !runTopics?.has(source)) return [];
      const matches = topics.filter(
        (t) =>
          t.id === replyTopic ||
          (r.kind === "topic" && "topicId" in r && r.topicId === t.id) ||
          (r.kind === "work-item" && "workItemId" in r && t.workItemIds.includes(r.workItemId)) ||
          (r.kind === "thread" && "threadId" in r && t.childThreadIds.includes(r.threadId)) ||
          (r.kind === "bug" && "bugId" in r && t.bugIds.includes(r.bugId)),
      );
      if ((run.freshContext || boundary > 0) && r.kind === "topic" && !matches.length) return [];
      for (const match of matches) referenced.add(match.id);
      return { record: r, matches };
    });
  const candidates = topicCandidates(topics, thread.activeTopicId, now, referenced);
  const recent = runs
    .filter(
      (r) =>
        r.ordinal < run.ordinal &&
        r.status === "completed" &&
        candidates.some((t) => t.id === r.topicId),
    )
    .slice(-8);
  const { turnItems } = recent.length
    ? yield* engine.getThreadRecords(thread.id, ["turnItems"], {
        turnItemRunIds: recent.map((r) => r.id),
        turnItemTypes: ["user_message", "assistant_message"],
      })
    : { turnItems: [] };
  let lastVisibleTurn;
  for (const previous of recent.reverse()) {
    if (!previous.topicId) continue;
    const question = turnItems.find(
      (i) => i.runId === previous.id && i.type === "user_message" && i.text.trim(),
    );
    const answer = turnItems.findLast(
      (i) => i.runId === previous.id && i.type === "assistant_message" && i.text.trim(),
    );
    const userText =
      question?.type === "user_message" && contextPreview(topicText(question.text), 200);
    const assistantReply =
      answer?.type === "assistant_message" && contextPreview(topicText(answer.text), 500);
    if (!assistantReply && (!userText || lastVisibleTurn)) continue;
    const timestamp = previous.completedAt ?? previous.startedAt ?? previous.requestedAt;
    lastVisibleTurn = {
      topicId: previous.topicId,
      ageSeconds: Math.max(0, Math.floor((now - DateTime.toEpochMillis(timestamp)) / 1000)),
      ...(userText && { userText }),
      ...(assistantReply && { assistantReply }),
    };
    if (assistantReply) break;
  }
  const started = yield* Clock.currentTimeMillis;
  let fallbackReason: "timeout" | "unavailable" | "error" | undefined;
  const verdict = yield* classify({
    ...(onStart && { onStart }),
    cwd,
    projectId: thread.projectId,
    message: redactContextCredentials(text),
    attachments: message.attachments,
    activeTopicId: candidates.find((t) => t.id === thread.activeTopicId)?.id,
    candidates: candidates.map((t) => ({
      id: t.id,
      status: t.status,
      title: contextPreview(topicText(t.title), 120),
      summary: contextPreview(topicText(t.summary ?? ""), 320),
      lastActivityAge: Math.max(0, Math.floor((now - t.updatedAtMs) / 1000)),
    })),
    references: message.context
      ? yield* encodeReferences(
          redactReferences({
            questionReply: message.context.questionReply,
            records: references.map(({ record, matches }) => ({
              ...record,
              candidateTopicIds: matches.filter((t) => candidates.includes(t)).map((t) => t.id),
            })),
          }),
        )
      : undefined,
    lastVisibleTurn,
  }).pipe(
    Effect.timeout("25 seconds"),
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => {
        const error = Option.getOrUndefined(Cause.findErrorOption(cause));
        fallbackReason =
          error?._tag === "TimeoutError" || error?.timedOut
            ? "timeout"
            : error?.detail === NO_CODEX_INSTANCE
              ? "unavailable"
              : "error";
        return Effect.undefined;
      },
    ),
  );
  const elapsedMs = (yield* Clock.currentTimeMillis) - started;
  const decision =
    verdict?.decision === "existing" && !candidates.some((t) => t.id === verdict.topicId)
      ? undefined
      : verdict;
  if (!decision) {
    fallbackReason ??= "error";
    yield* Effect.logWarning("Assistant topic classification failed", {
      threadId: thread.id,
      runId: run.id,
      reason: fallbackReason,
      elapsedMs,
    });
  }
  const { topic, explicit, action } = assignTopic(
    { text, context: message.context, freshContext: run.freshContext },
    run,
    candidates,
    thread.activeTopicId,
    runs,
    Array.from(replies.values()),
    now,
    decision,
  );
  if (!topic) return;
  const existing = action !== "new";
  const reason =
    decision?.reason &&
    redactContextCredentials(decision.reason.trim())
      .slice(0, 160)
      .replace(/[\uD800-\uDBFF]$/u, "")
      .trimEnd();
  const result = yield* engine.dispatch({
    type: "thread.topic.upsert",
    threadId: thread.id,
    topic,
    route: {
      runId: run.id,
      messageId: message.id,
      existing,
      explicit,
      topicRoutingMeta: {
        source: decision ? "luna" : "fallback",
        action,
        elapsedMs,
        ...(reason && { reason }),
        ...(fallbackReason && { fallbackReason }),
      },
    },
    commandId: CommandId.make("topic-route:" + canonicalJsonDigest([run.id, message.id])),
  });
  if (
    existing &&
    topic.id !== thread.activeTopicId &&
    result.storedEvents.some(
      ({ event }) => event.type === "run.topic-assigned" && event.payload.topicId === topic.id,
    )
  )
    return topic.id;
});
