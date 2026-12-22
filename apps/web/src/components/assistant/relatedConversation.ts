import { isActiveContextRun, isContextEligibleRun } from "@t3tools/shared/contextBoundary";
import type {
  OrchestrationV2Run,
  OrchestrationV2TopicCapsule,
  RunId,
  TopicContextRecord,
  TopicId,
  BugContextRecord,
  WorkItemContextRecord,
  RelatedContextSlice,
  ScopedThreadRef,
} from "@t3tools/contracts";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";

export type Association = WorkItemContextRecord | BugContextRecord | TopicContextRecord;

export type RelatedConversationTarget =
  | Association
  | { kind: "run"; runId: RunId; label: string; contextId: string };
export function indexTopicRuns(
  runs: readonly Pick<OrchestrationV2Run, "id" | "topicId" | "ordinal" | "status">[],
) {
  const topics = new Map<TopicId, { id: TopicId; count: number }>();
  const byRun = new Map<RunId, { id: TopicId; count: number }>();
  for (const run of runs) {
    if (!run.topicId || !isContextEligibleRun(run, 0)) continue;
    const topic = topics.get(run.topicId) ?? { id: run.topicId, count: 0 };
    topic.count++;
    topics.set(run.topicId, topic);
    byRun.set(run.id, topic);
  }
  return byRun;
}

export function topicContextChange(
  association: RelatedConversationTarget,
  excluded: boolean,
  previous?: OrchestrationV2TopicCapsule["statusBeforeExclude"],
) {
  if (association.kind !== "topic") return;
  return {
    topicId: association.topicId,
    status: excluded ? ("excluded" as const) : (previous ?? ("active" as const)),
  };
}

export function chainSearch(run: RunId, topic?: TopicId, messageId?: string) {
  return topic ? { topic, topicRun: run, ...(messageId && { topicMessage: messageId }) } : { run };
}

export function runTarget(runId: RunId, label: string): RelatedConversationTarget {
  return { kind: "run", runId, label, contextId: "run-" + runId };
}
export function topicContext(topicId: TopicId, title: string): TopicContextRecord {
  const label = sanitizeComposerContextLabel(title, "topic");
  return {
    kind: "topic",
    version: 1,
    contextId: toKindScopedComposerContextId("topic", topicId),
    label,
    topicId,
    title: label,
  };
}
export function workItemContext(
  id: string,
  workspacePath?: string,
  title = id,
): WorkItemContextRecord {
  return {
    version: 1,
    kind: "work-item",
    workItemId: id,
    contextId: toKindScopedComposerContextId("work-item", id),
    label: sanitizeComposerContextLabel(title, "work-item"),
    ...(workspacePath && { workspacePath }),
  };
}
export function bugContext(id: string, title = id): BugContextRecord {
  return {
    version: 1,
    kind: "bug",
    bugId: id,
    contextId: toKindScopedComposerContextId("bug", id),
    label: sanitizeComposerContextLabel(title, "bug"),
  };
}
type ReplySlice = Pick<
  RelatedContextSlice,
  | "turnItems"
  | "latestReplyTarget"
  | "eligibleRunIds"
  | "currentContextActiveCount"
  | "latestResponse"
  | "contextBoundaryOrdinal"
> & {
  runs: readonly Pick<
    RelatedContextSlice["runs"][number],
    "id" | "ordinal" | "status" | "excludedFromContext"
  >[];
};

export function activeReplyTarget(slice: ReplySlice) {
  if (!slice.currentContextActiveCount) return;
  const eligible = new Set(slice.eligibleRunIds);
  for (const run of slice.runs) {
    if (!isActiveContextRun(run, slice.contextBoundaryOrdinal)) eligible.delete(run.id);
  }
  const target = slice.latestReplyTarget;
  if (target && eligible.has(target.runId)) return target;
  const visible = new Set(slice.runs.map((run) => run.id));
  const answer = slice.turnItems.findLast(
    (item) =>
      item.type === "assistant_message" &&
      item.runId &&
      eligible.has(item.runId) &&
      visible.has(item.runId),
  );
  return answer?.type === "assistant_message" ? answer : undefined;
}

export function relatedReplyContext(
  ref: ScopedThreadRef,
  association: RelatedConversationTarget,
  slice: ReplySlice,
) {
  const latest = association.kind === "topic" ? undefined : activeReplyTarget(slice);
  const opening =
    latest && captureAssistantMessageOpening(null, latest.text.trim() || latest.messageId);
  const replyTo =
    latest &&
    opening &&
    responseContextRecord({
      itemId: latest.id,
      ...(latest.runId && {
        targetRunId: latest.runId,
        authorRole: latest.type === "user_message" ? ("user" as const) : ("assistant" as const),
      }),
      citation: { version: 1, ...ref, messageId: latest.messageId, ...opening },
      subagents: [],
    });
  const records = association.kind === "run" ? [] : [association];
  return { version: 1 as const, records: replyTo ? [...records, replyTo] : records };
}

export function createRelatedConversationLoader(
  load: (signal: AbortSignal) => Promise<void | false>,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 500;
  let active = false;
  let pending = false;
  let lastKey: string | undefined;

  async function read() {
    timer = undefined;
    active = true;
    pending = false;
    try {
      const result = await load(controller.signal);
      if (result === false && !controller.signal.aborted && !pending) {
        timer = setTimeout(() => void read(), retryDelay);
        retryDelay = Math.min(30000, retryDelay * 2);
      } else retryDelay = 500;
    } finally {
      active = false;
      if (pending && !controller.signal.aborted) schedule();
    }
  }

  function schedule() {
    if (active) {
      pending = true;
    } else if (timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined;
        void read();
      }, 200);
    }
  }

  return {
    refresh(key: string) {
      if (key === lastKey) return;
      const initial = lastKey === undefined;
      if (retryDelay > 500) {
        clearTimeout(timer);
        timer = undefined;
        retryDelay = 500;
      }
      lastKey = key;
      if (initial) void read();
      else schedule();
    },
    dispose() {
      clearTimeout(timer);
      controller.abort();
    },
  };
}

export function associationSearch(association: RelatedConversationTarget | null, narrow: boolean) {
  if (!association || narrow) return {};
  if (association.kind === "run") return { run: association.runId };
  if (association.kind === "topic") return { topic: association.topicId };
  return association.kind === "bug"
    ? { bug: association.bugId }
    : {
        workItem: association.workItemId,
        ...(association.workspacePath && { workspace: association.workspacePath }),
      };
}

export function mergeConversationPages(pages: readonly RelatedContextSlice[]): RelatedContextSlice {
  const latest = pages[0]!;
  const oldest = pages.at(-1)!;
  const { nextBeforeRunOrdinal: _, ...base } = latest;
  const chronological = pages.toReversed();
  return {
    ...base,
    runs: chronological.flatMap((p) => p.runs),
    turnItems: chronological.flatMap((p) => p.turnItems),
    anchors: chronological.flatMap((p) => p.anchors),
    hasMissingReferences: pages.some((p) => p.hasMissingReferences),
    bodyTruncated: pages.some((p) => p.bodyTruncated),
    hasMoreEarlier: oldest.hasMoreEarlier,
    ...(oldest.nextBeforeRunOrdinal !== undefined && {
      nextBeforeRunOrdinal: oldest.nextBeforeRunOrdinal,
    }),
  };
}
