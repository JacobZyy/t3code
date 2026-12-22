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

const newTopicId = (run: Run) =>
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
  if (!target) {
    for (const record of records) {
      if (record.kind === "topic" && "topicId" in record) target = byId(record.topicId);
      if (target) break;
    }
  }
  if (!target)
    for (const record of records) {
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
  if (silent && (target?.status === "excluded" || target?.pendingStatus?.status === "excluded"))
    return { topic: undefined, silent, explicit };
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
  return {
    topic:
      target?.summary && !target.summaryDirty ? { ...enriched, summary: target.summary } : enriched,
    silent,
    explicit,
  };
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
    summary: topicSummary(topic, items, [...work, ...bugs, ...children]),
    summaryDirty: false,
    workItemIds: [...work],
    bugIds: [...bugs],
    childThreadIds: [...children],
    anchorItemIds: [...anchors].slice(-64),
    evidenceRefs: [...refs].slice(-64),
  };
}

function topicSummary(topic: Topic, items: readonly Item[], links: string[]) {
  const goal = items.find((i) => i.type === "user_message" && i.text.trim());
  const answer = items.findLast((i) => i.type === "assistant_message" && i.text.trim());
  const compact = (text: string, n: number) =>
    replaceComposerContextReferences(text, () => "")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, n)
      .replace(/[\uD800-\uDBFF]$/u, "");
  const takeaway = answer?.type === "assistant_message" ? compact(answer.text, 165) : "";
  return [
    compact(goal?.type === "user_message" ? goal.text : "", 120) || compact(topic.title, 120),
    takeaway || compact(links.slice(-3).join(", "), 165),
  ]
    .filter(Boolean)
    .join(": ");
}

export function topicTitlePrompt(
  topic: Topic,
  run: Run,
  runs: readonly Run[],
  items: readonly Item[],
) {
  if (topic.pendingStatus || runs.some((r) => r.topicId === topic.id && r.ordinal < run.ordinal))
    return;
  const user = items.find((i) => i.type === "user_message" && i.runId === run.id);
  if (user?.type !== "user_message" || topic.title !== automaticTitle(user.text)) return;
  const answer = items.findLast((i) => i.type === "assistant_message" && i.runId === run.id);
  return [
    user.text.slice(0, 800),
    answer?.type === "assistant_message" ? answer.text.slice(0, 800) : "",
  ]
    .join("\n")
    .trim();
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
      title:
        members.length > 0 && topic.title.trim() && topic.title.trim() !== "Topic" && !excludedOnly
          ? topic.title
          : first?.type === "user_message"
            ? automaticTitle(first.text)
            : "Topic",
      status: included.size ? status : "excluded",
      statusBeforeExclude: included.size ? undefined : status,
      pendingStatus: undefined,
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
