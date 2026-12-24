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
import type { AssistantTopicDecision } from "@t3tools/provider-core/server/textGeneration";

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
export function topicText(text: string) {
  return text
    .replace(/(?:Ultrathink:\s*)?\[User attached one or more files[^\]]*(?:\]|$)/giu, "")
    .trim();
}

export function automaticTitle(text: string) {
  return contextPreview(topicText(text), 120) || "Topic";
}

export function topicCandidates(
  topics: readonly Topic[],
  activeId: TopicId | undefined,
  now: number,
  referenced?: ReadonlySet<string>,
) {
  return topics
    .filter(
      (t) =>
        t.status !== "excluded" &&
        t.pendingStatus?.status !== "excluded" &&
        (t.status !== "completed" || now - t.updatedAtMs <= 600_000),
    )
    .sort(
      (a, b) =>
        Number(referenced?.has(b.id) ?? false) - Number(referenced?.has(a.id) ?? false) ||
        Number(b.id === activeId) - Number(a.id === activeId) ||
        b.updatedAtMs - a.updatedAtMs,
    )
    .slice(0, 8);
}

export function isMachineMessage(command: Partial<Message>) {
  return !!(
    command.notification ||
    command.delegatedCompletion ||
    command.restartContinuationOfRunId ||
    command.manualContinuationOfRunId ||
    command.usageLimitContinuationOfRunId ||
    command.steerFollowUpOfRunId ||
    command.scheduledTaskId !== undefined
  );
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
  decision?: AssistantTopicDecision,
) {
  const silent = isMachineMessage(command);
  if (!silent) topics = topicCandidates(topics, activeId, now);
  if (decision?.decision === "existing" && !topics.some((t) => t.id === decision?.topicId))
    decision = undefined;
  const records = silent || decision ? [] : (command.context?.records ?? []);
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
  const explicit =
    !silent &&
    (!!target ||
      (decision?.decision === "existing" &&
        command.context?.records.some((r) =>
          ["response", "topic", "work-item", "bug", "thread"].includes(r.kind),
        ) === true));
  const active = byId(activeId);
  const sourcelessWake =
    source?.kind === "background_task" && !source.originTopicId && !source.workItemId;
  if (silent && !target && (continuation || sourcelessWake)) {
    if (active?.status !== "active") return { topic: undefined, silent, explicit };
    target = active;
  }
  if (!silent && !command.freshContext && decision?.decision !== "new") {
    target ??= topics.find((t) => t.id === decision?.topicId);
    if (!target && !decision && active?.status === "active" && now - active.updatedAtMs <= 4 * hour)
      target = active;
  }
  const title =
    decision?.decision === "new" ? contextPreview(topicText(decision.title ?? ""), 120) : "";
  const clean =
    Array.from(title).length >= 6 && Array.from(title).length <= 24 && !placeholder.test(title);
  if (silent && (target?.status === "excluded" || target?.pendingStatus?.status === "excluded"))
    return { topic: undefined, silent, explicit };
  const topic: Topic = {
    ...(target ?? {
      id: newTopicId(run),
      threadId: run.threadId,
      title: clean ? title : automaticTitle(command.text),
      titleLocked: clean,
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
    action: !target
      ? ("new" as const)
      : target.id === activeId
        ? ("continue" as const)
        : ("match" as const),
    topic: target?.summary
      ? { ...enriched, summary: contextPreview(topicText(target.summary), 320) }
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
    title: topicText(topic.title) || "Topic",
    summary: topicSummary(topic, items),
    workItemIds: [...work],
    bugIds: [...bugs],
    childThreadIds: [...children],
    anchorItemIds: [...anchors].slice(-64),
  };
}

function topicSummary(topic: Topic, items: readonly Item[]) {
  const goal = items.find((i) => i.type === "user_message" && topicText(i.text));
  const answer = items.findLast((i) => i.type === "assistant_message" && i.text.trim());
  const takeaway =
    answer?.type === "assistant_message" ? contextPreview(topicText(answer.text), 240) : "";
  const goalLimit = Math.min(120, 320 - takeaway.length - 2);
  return [
    contextPreview(goal?.type === "user_message" ? topicText(goal.text) : "", goalLimit) ||
      contextPreview(topicText(topic.title), goalLimit),
    takeaway,
  ]
    .filter(Boolean)
    .join(": ");
}

const placeholder =
  /^(?:Topic|Background task\b.*|【跨项目上下文交接.*|continue(?: where you left off)?|go ahead|继续|好|ok|yes)[。.!！…\s]*$/iu;

export function hasEstablishedTitle(topic: Topic) {
  return !!topicText(topic.title) && !placeholder.test(topic.title);
}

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
    (hasEstablishedTitle(topic) &&
      runs.some((r) => r.topicId === topic.id && r.id !== run.id && r.status !== "rolled_back")) ||
    !canRefineTitle(topic, items)
  )
    return;
  const user = items.find((i) => i.type === "user_message" && i.runId === run.id);
  const answer = items.findLast((i) => i.type === "assistant_message" && i.runId === run.id);
  if (user?.type !== "user_message" || answer?.type !== "assistant_message") return;
  const question = contextPreview(topicText(user.text), 800);
  const reply = contextPreview(topicText(answer.text), 800);
  if (!question || !reply || placeholder.test(question) || question.length < 4) return;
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
  const first = retained.find((i) => i.type === "user_message" && topicText(i.text));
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
