import type {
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

export type Association = WorkItemContextRecord | BugContextRecord;

export type RelatedConversationTarget =
  | Association
  | TopicContextRecord
  | { kind: "run"; runId: RunId; label: string; contextId: string };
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
export function relatedReplyContext(
  ref: ScopedThreadRef,
  association: RelatedConversationTarget,
  slice: Pick<RelatedContextSlice, "turnItems" | "latestResponse" | "latestReplyTarget">,
) {
  const latest =
    slice.latestReplyTarget ??
    slice.latestResponse ??
    slice.turnItems.findLast((item) => item.type === "assistant_message");
  const opening =
    latest && captureAssistantMessageOpening(null, latest.text.trim() || latest.messageId);
  const replyTo =
    latest &&
    opening &&
    responseContextRecord({
      itemId: latest.id,
      ...(slice.latestReplyTarget && {
        targetRunId: slice.latestReplyTarget.runId,
        authorRole:
          slice.latestReplyTarget.type === "user_message"
            ? ("user" as const)
            : ("assistant" as const),
      }),
      citation: { version: 1, ...ref, messageId: latest.messageId, ...opening },
      subagents: [],
    });
  const records = association.kind === "run" ? [] : [association];
  return { version: 1 as const, records: replyTo ? [...records, replyTo] : records };
}

export function createRelatedConversationLoader(load: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let pending = false;
  let lastKey: string | undefined;

  async function read() {
    active = true;
    pending = false;
    try {
      await load(controller.signal);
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
    bodyTruncated: pages.some((p) => p.bodyTruncated),
    hasMoreEarlier: oldest.hasMoreEarlier,
    ...(oldest.nextBeforeRunOrdinal !== undefined && {
      nextBeforeRunOrdinal: oldest.nextBeforeRunOrdinal,
    }),
  };
}
