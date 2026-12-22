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
import * as DateTime from "effect/DateTime";
import { contextPreview } from "./contextPreview.ts";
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
const hour = 3600_000;

export function topicRetirementId(topic: Topic, status: "completed" | "deferred") {
  return CommandId.make(
    "topic-retire:" +
      canonicalJsonDigest([
        status,
        topic.status,
        topic.childThreadIds,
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
      if (item.originSessionId) pending.add(item.originSessionId);
    } else if ((state === "pushed" || state === "done") && !statuses.includes("failed")) {
      finished.add(item.id);
    }
  }
  return topics.flatMap((topic) => {
    if (
      topic.id === activeId ||
      topic.pendingStatus ||
      (topic.status !== "active" && topic.status !== "deferred")
    )
      return [];
    const ids = topic.workItemIds;
    if (ids.some((id) => pending.has(id)) || topic.childThreadIds.some((id) => pending.has(id)))
      return [];
    const done = ids.length > 0 && ids.every((id) => finished.has(id));
    const idle = now - topic.updatedAtMs;
    let status: "completed" | "deferred";
    if (topic.status === "deferred") {
      if (!done && idle < 72 * hour) return [];
      status = "completed";
    } else if (done && idle >= 2 * hour) status = "completed";
    else if (idle >= 24 * hour) status = "deferred";
    else return [];
    return [
      {
        type: "thread.topic.set-status",
        threadId: topic.threadId,
        topicId: topic.id,
        status,
        commandId: topicRetirementId(topic, status),
        autoRetire: true,
      } as const,
    ];
  });
}

type Message = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;
export function automaticTitle(text: string) {
  return contextPreview(text, 120) || "Topic";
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
    /^(?:好|继续|确认|方案\s*\d+|ok|yes|continue|go ahead)[。.!！\s]*$/i.test(prompt)
  )
    return false;
  const previous = extractKeywords(active.title + " " + (active.summary ?? ""));
  const keywords = extractKeywords(prompt);
  const hits = Array.from(keywords).filter((token) => previous.has(token)).length;
  return hits < 2 && !(hits === 1 && keywords.size === 1);
}

const newTopicId = (run: Run) =>
  TopicId.make(
    "topic:" +
      NodeCrypto.createHash("sha256")
        .update(JSON.stringify([run.id, run.userMessageId]))
        .digest("base64url"),
  );

export function workOwners(runs: readonly Run[], items: readonly Item[]) {
  const owners = new Map<string, TopicId>();
  const topics = new Map(
    runs.filter((r) => r.status !== "rolled_back").map((r) => [r.id, r.topicId]),
  );
  for (const item of items) {
    if (
      item.type !== "dynamic_tool" ||
      !item.runId ||
      !/(?:^|__|[./:])workflow_work_create$/.test(item.toolName ?? "")
    )
      continue;
    const topic = topics.get(item.runId);
    const id = dynamicWorkItemId(item);
    if (topic && id && !owners.has(id)) owners.set(id, topic);
  }
  return owners;
}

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
  const owners = workOwners(runs, items);
  let target: Topic | undefined;
  for (const record of records) {
    if (record.kind === "response" && "itemId" in record) {
      target = byRun(items.find((i) => i.id === record.itemId)?.runId ?? record.targetRunId);
      if (target) break;
    }
  }
  if (!target) {
    for (const record of records) {
      if (record.kind === "topic" && "topicId" in record) target = byId(record.topicId);
      if (target) break;
    }
  }
  if (!target)
    for (const record of records) {
      if (record.kind === "work-item" && "workItemId" in record)
        target =
          byId(owners.get(record.workItemId)) ??
          topics.find((t) => t.workItemIds.includes(record.workItemId));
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
        byId(source.workItemId ? owners.get(source.workItemId) : undefined) ??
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
  if (silent && (target?.status === "excluded" || target?.pendingStatus?.status === "excluded"))
    return { topic: undefined, silent, explicit };
  const topic: Topic = {
    ...(target ?? {
      id: newTopicId(run),
      threadId: run.threadId,
      title: automaticTitle(command.text),
      titleLocked: false,
      anchorItemIds: [],
      workItemIds: [],
      childThreadIds: [],
      bugIds: [],
    }),
    status: silent ? (target?.status ?? "deferred") : "active",
    ...(!silent && { statusBeforeExclude: undefined }),
    latestRunOrdinal: Math.max(target?.latestRunOrdinal ?? 0, run.ordinal),
    updatedAtMs: now,
  };
  const enriched = collectTopicEvidence(
    topic,
    items.filter((i) => i.runId === run.id),
    owners,
  );
  return {
    topic: target?.summary
      ? { ...enriched, summary: contextPreview(target.summary, 320) }
      : enriched,
    silent,
    explicit,
  };
}

export function collectTopicEvidence(
  topic: Topic,
  items: readonly Item[],
  owners: ReadonlyMap<string, TopicId>,
): Topic {
  const owned = (id: string) => !owners.has(id) || owners.get(id) === topic.id;
  const work = new Set(topic.workItemIds.filter(owned)),
    bugs = new Set(topic.bugIds),
    children = new Set(topic.childThreadIds),
    anchors = new Set(topic.anchorItemIds);
  for (const item of items) {
    if (item.type === "assistant_message" || item.type === "user_message") anchors.add(item.id);
    if (item.type === "dynamic_tool") {
      const id = dynamicWorkItemId(item);
      if (id && owned(id)) work.add(id);
    }
    if (item.type === "subagent" && item.childThreadId) children.add(item.childThreadId);
    if (item.type === "notification") {
      if (
        item.source.kind === "background_task" &&
        item.source.workItemId &&
        owned(item.source.workItemId)
      )
        work.add(item.source.workItemId);
      if ("childThreadId" in item.source && item.source.childThreadId)
        children.add(item.source.childThreadId);
    }
    if (item.type === "user_message")
      for (const record of item.context?.records ?? []) {
        if (record.kind === "work-item" && "workItemId" in record && owned(record.workItemId))
          work.add(record.workItemId);
        if (record.kind === "bug" && "bugId" in record) bugs.add(record.bugId);
        if (record.kind === "thread" && "threadId" in record) children.add(record.threadId);
      }
  }
  return {
    ...topic,
    summary: topicSummary(topic, items, [...work, ...bugs, ...children]),
    workItemIds: [...work],
    bugIds: [...bugs],
    childThreadIds: [...children],
    anchorItemIds: [...anchors].slice(-64),
  };
}

function topicSummary(topic: Topic, items: readonly Item[], links: string[]) {
  const goal = items.find((i) => i.type === "user_message" && i.text.trim());
  const answer = items.findLast((i) => i.type === "assistant_message" && i.text.trim());
  const takeaway = answer?.type === "assistant_message" ? contextPreview(answer.text, 165) : "";
  return [
    contextPreview(goal?.type === "user_message" ? goal.text : "", 120) ||
      contextPreview(topic.title, 120),
    takeaway || contextPreview(links.slice(-3).join(", "), 165),
  ]
    .filter(Boolean)
    .join(": ");
}

const placeholder =
  /^(?:Topic|Background task\b.*|【跨项目上下文交接.*|continue(?: where you left off)?|go ahead|继续|好|ok|yes)[。.!！…\s]*$/iu;

export function canRefineTitle(topic: Topic, items: readonly Item[]) {
  if (topic.pendingStatus || topic.titleLocked) return false;
  if (topic.titleLocked === false || placeholder.test(topic.title)) return true;
  return items.some(
    (item) =>
      item.type === "user_message" &&
      (automaticTitle(item.text) === topic.title || item.text.trim().slice(0, 120) === topic.title),
  );
}

export function topicTitlePrompt(
  topic: Topic,
  run: Run,
  runs: readonly Run[],
  items: readonly Item[],
) {
  if (
    run.status !== "completed" ||
    run.excludedFromContext ||
    !runs.some((r) => r.id === run.id && r.ordinal === run.ordinal && r.topicId === topic.id) ||
    !canRefineTitle(topic, items)
  )
    return;
  const user = items.find((i) => i.type === "user_message" && i.runId === run.id);
  const answer = items.findLast((i) => i.type === "assistant_message" && i.runId === run.id);
  if (user?.type !== "user_message" || answer?.type !== "assistant_message") return;
  const question = contextPreview(user.text, 800);
  const reply = contextPreview(answer.text, 800);
  if (
    !question ||
    !reply ||
    placeholder.test(question) ||
    (question.length < 16 && extractKeywords(question).size < 2)
  )
    return;
  return question + "\n" + reply;
}

export function governTopic(
  topic: Topic,
  runs: readonly Run[],
  items: readonly Item[],
  boundary: number,
) {
  const members = runs.filter((r) => r.topicId === topic.id && isContextEligibleRun(r, boundary));
  const included = new Set(members.filter((r) => !r.excludedFromContext).map((r) => r.id));
  const excluded = new Set(members.filter((r) => r.excludedFromContext).map((r) => r.id));
  let latest: Run | undefined;
  for (const member of members)
    if (!member.excludedFromContext && (!latest || member.ordinal > latest.ordinal))
      latest = member;
  const timestamp = latest?.completedAt ?? latest?.startedAt ?? latest?.requestedAt;
  const retained = items.filter((i) => i.runId && included.has(i.runId));
  const matchesTitle = (item: Item) =>
    item.type === "user_message" && automaticTitle(item.text) === topic.title;
  const excludedOnly =
    excluded.size > 0 &&
    items.some((item) => item.runId && excluded.has(item.runId) && matchesTitle(item)) &&
    !retained.some(matchesTitle);
  const first = retained.find((i) => i.type === "user_message" && i.text.trim());
  const status =
    topic.status === "excluded" ? (topic.statusBeforeExclude ?? "active") : topic.status;
  return collectTopicEvidence(
    {
      ...topic,
      latestRunOrdinal: latest?.ordinal ?? 0,
      updatedAtMs: timestamp ? DateTime.toEpochMillis(timestamp) : 0,
      title:
        topic.titleLocked ||
        (members.length > 0 &&
          topic.title.trim() &&
          topic.title.trim() !== "Topic" &&
          !excludedOnly)
          ? topic.title
          : first?.type === "user_message"
            ? automaticTitle(first.text)
            : "Topic",
      status: included.size ? status : "excluded",
      statusBeforeExclude: included.size ? undefined : status,
      pendingStatus: undefined,
      summary: undefined,
      anchorItemIds: [],
      workItemIds: [],
      childThreadIds: [],
      bugIds: [],
    },
    retained,
    workOwners(runs, items),
  );
}
