// oxlint-disable-next-line effecttsgo/node-builtin-import -- Topic routing derives stable IDs synchronously during event replay.
import * as NodeCrypto from "node:crypto";
import {
  TopicId,
  CommandId,
  canonicalJsonDigest,
  type OrchestrationV2TopicCapsule as Topic,
  type OrchestrationV2Command,
  type OrchestrationV2Run as Run,
  type OrchestrationV2TurnItem as Item,
  type RunId,
} from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { dynamicWorkItemId } from "@t3tools/shared/contextReplyChain";
import { isContextEligibleRun } from "@t3tools/shared/contextBoundary";
import type { OverviewSnapshot } from "../jtao/JtaoOverviewService.ts";
import { jtaoState } from "./assistantCoordinator.ts";
import { extractKeywords } from "./ContextTopicMatcher.ts";

const liveStates = new Set<unknown>([
  "active",
  "running",
  "queued",
  "blocked",
  "waiting",
  "pending",
  "paused",
]);
const idleMs = 72 * 3600_000;

export function topicRetirementId(topic: Topic) {
  return CommandId.make(
    "topic-retire:" +
      canonicalJsonDigest([
        topic.threadId,
        topic.id,
        topic.updatedAtMs,
        topic.latestRunOrdinal,
        topic.workItemIds,
      ]),
  );
}

export function topicRetirements(
  topics: readonly Topic[],
  activeId: TopicId | undefined,
  snapshot: OverviewSnapshot | null,
  now: number,
) {
  const pending = new Set<string>();
  const finished = new Set<string>();
  for (const item of snapshot?.items ?? []) {
    const state = jtaoState(item);
    const statuses = [state, item.runStatus, item.workItemStatus];
    if (statuses.some((s) => liveStates.has(s))) {
      pending.add(item.id);
    } else if ((state === "pushed" || state === "done") && !statuses.includes("failed")) {
      finished.add(item.id);
    }
  }
  return topics
    .filter((topic) => {
      if (topic.status !== "deferred" || topic.id === activeId) return false;
      const ids = topic.workItemIds;
      if (ids.some((id) => pending.has(id))) return false;
      return (
        now - topic.updatedAtMs >= idleMs || (ids.length > 0 && ids.every((id) => finished.has(id)))
      );
    })
    .map((topic) => ({
      type: "thread.topic.set-status" as const,
      threadId: topic.threadId,
      topicId: topic.id,
      status: "completed" as const,
      commandId: topicRetirementId(topic),
      autoRetire: true as const,
    }));
}

type Message = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;
function automaticTitle(text: string) {
  return (
    replaceComposerContextReferences(text, () => "")
      .trim()
      .slice(0, 120) || "Topic"
  );
}

function switchesTopic(text: string, active: Topic, now: number) {
  const prompt = text.trim();
  if (
    /^(?:换个?话题|切换话题|另一个问题|新话题|说点别的|new topic\b|switch topics?\b|unrelated question\b)/i.test(
      prompt,
    )
  )
    return true;
  if (
    now - active.updatedAtMs <= 4 * 3600000 ||
    prompt.length <= 4 ||
    /^(?:好|继续|确认|方案\s*\d+|ok|yes|continue|go ahead)[。.!！\s]*$/i.test(prompt)
  )
    return false;
  const previous = extractKeywords(
    active.title + " " + (active.summaryDirty ? "" : (active.summary ?? "")),
  );
  return !Array.from(extractKeywords(prompt)).some((token) => previous.has(token));
}

export const newTopicId = (run: Run) =>
  TopicId.make(
    "topic:" +
      NodeCrypto.createHash("sha256")
        .update(JSON.stringify([run.id, run.userMessageId]))
        .digest("base64url"),
  );

export function assignTopic(
  command: Pick<
    Message,
    | "text"
    | "freshContext"
    | "context"
    | "notification"
    | "delegatedCompletion"
    | "restartContinuationOfRunId"
    | "manualContinuationOfRunId"
    | "usageLimitContinuationOfRunId"
    | "steerFollowUpOfRunId"
    | "scheduledTaskId"
  >,
  run: Run,
  topics: readonly Topic[],
  activeId: TopicId | undefined,
  runs: readonly Run[],
  items: readonly Item[],
  now: number,
) {
  const records = command.context?.records ?? [];
  const byId = (id: TopicId | undefined) => topics.find((t) => t.id === id);
  const byRun = (id: RunId | undefined | null) =>
    byId(runs.find((r) => r.id === id && r.status !== "rolled_back")?.topicId);
  let target: Topic | undefined;
  for (const record of records) {
    if (record.kind === "response" && "itemId" in record) {
      target =
        byRun(items.find((i) => i.id === record.itemId)?.runId ?? record.targetRunId) ??
        topics.find((t) => t.anchorItemIds.includes(record.itemId));
      if (target) break;
    }
  }
  if (!target)
    for (const record of records) {
      if (record.kind === "topic" && "topicId" in record) target = byId(record.topicId);
      if (record.kind === "work-item" && "workItemId" in record)
        target = topics.find((t) => t.workItemIds.includes(record.workItemId));
      if (record.kind === "bug" && "bugId" in record)
        target = topics.find((t) => t.bugIds.includes(record.bugId));
      if (record.kind === "thread" && "threadId" in record)
        target = topics.find((t) => t.childThreadIds.includes(record.threadId));
      if (target) break;
    }
  const source = command.notification?.source;
  const continuation =
    command.restartContinuationOfRunId ??
    command.manualContinuationOfRunId ??
    command.usageLimitContinuationOfRunId ??
    command.steerFollowUpOfRunId;
  const origin =
    command.delegatedCompletion?.parentRunId ?? command.notification?.sourceRunId ?? continuation;
  const silent =
    (command.freshContext && command.scheduledTaskId !== undefined) ||
    (!target && !!(source || origin));
  if (silent) {
    if (source?.kind === "background_task")
      target =
        byId(source.originTopicId) ??
        topics.find((t) => source.workItemId && t.workItemIds.includes(source.workItemId));
    if (source && "childThreadId" in source)
      target = topics.find(
        (t) => source.childThreadId && t.childThreadIds.includes(source.childThreadId),
      );
    target ??= byRun(origin);
  }
  const explicit = !!target && !silent;
  const active = byId(activeId);
  const sourcelessWake =
    source?.kind === "background_task" && !source.originTopicId && !source.workItemId;
  if (silent && !target && (continuation || sourcelessWake)) {
    if (active?.status !== "active") return { topic: undefined, silent, explicit };
    target = active;
  }
  if (
    !target &&
    !silent &&
    !command.freshContext &&
    active &&
    active.status !== "excluded" &&
    active.status !== "completed" &&
    !switchesTopic(command.text, active, now)
  )
    target = active;
  const topic: Topic = {
    ...(target ?? {
      id: newTopicId(run),
      threadId: run.threadId,
      title: automaticTitle(command.text),
      anchorItemIds: [],
      workItemIds: [],
      childThreadIds: [],
      bugIds: [],
      evidenceRefs: [],
    }),
    status: silent ? (target?.status ?? "deferred") : "active",
    ...(!silent && { statusBeforeExclude: undefined }),
    latestRunOrdinal: Math.max(target?.latestRunOrdinal ?? 0, run.ordinal),
    updatedAtMs: now,
  };
  const enriched = collectTopicEvidence(
    topic,
    items.filter((i) => i.runId === run.id),
  );
  return { topic: enriched, silent, explicit };
}

export function collectTopicEvidence(topic: Topic, items: readonly Item[]): Topic {
  const work = new Set(topic.workItemIds),
    bugs = new Set(topic.bugIds),
    children = new Set(topic.childThreadIds),
    anchors = new Set(topic.anchorItemIds),
    refs = new Set(topic.evidenceRefs);
  for (const item of items) {
    if (item.type === "assistant_message" || item.type === "user_message") anchors.add(item.id);
    if (item.type === "dynamic_tool") {
      const id = dynamicWorkItemId(item);
      if (id) work.add(id);
      refs.add("item:" + item.id);
    }
    if (item.type === "subagent" && item.childThreadId) children.add(item.childThreadId);
    if (item.type === "notification") {
      if (item.source.kind === "background_task" && item.source.workItemId)
        work.add(item.source.workItemId);
      if ("childThreadId" in item.source && item.source.childThreadId)
        children.add(item.source.childThreadId);
    }
    if (item.type === "user_message")
      for (const record of item.context?.records ?? []) {
        if (record.kind === "work-item" && "workItemId" in record) work.add(record.workItemId);
        if (record.kind === "bug" && "bugId" in record) bugs.add(record.bugId);
        if (record.kind === "thread" && "threadId" in record) children.add(record.threadId);
      }
  }
  return {
    ...topic,
    workItemIds: [...work],
    bugIds: [...bugs],
    childThreadIds: [...children],
    anchorItemIds: [...anchors].slice(-64),
    evidenceRefs: [...refs].slice(-64),
  };
}

export function governTopic(
  topic: Topic,
  runs: readonly Run[],
  items: readonly Item[],
  boundary: number,
) {
  const members = runs.filter((r) => r.topicId === topic.id && isContextEligibleRun(r, boundary));
  const included = new Set(members.filter((r) => !r.excludedFromContext).map((r) => r.id));
  const retained = items.filter((i) => i.runId && included.has(i.runId));
  const first = retained.find((i) => i.type === "user_message" && i.text.trim());
  const status =
    topic.status === "excluded" ? (topic.statusBeforeExclude ?? "active") : topic.status;
  return collectTopicEvidence(
    {
      ...topic,
      title: first?.type === "user_message" ? automaticTitle(first.text) : "Topic",
      status: included.size ? status : "excluded",
      statusBeforeExclude: included.size ? undefined : status,
      summaryDirty: true,
      summary: undefined,
      decisions: undefined,
      anchorItemIds: [],
      evidenceRefs: [],
      workItemIds: [],
      childThreadIds: [],
      bugIds: [],
    },
    retained,
  );
}
