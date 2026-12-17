import type {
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
  association: Association,
  slice: Pick<RelatedContextSlice, "turnItems" | "latestResponse">,
) {
  const latest =
    slice.latestResponse ?? slice.turnItems.findLast((item) => item.type === "assistant_message");
  const opening =
    latest && captureAssistantMessageOpening(null, latest.text.trim() || latest.messageId);
  const replyTo =
    latest &&
    opening &&
    responseContextRecord({
      itemId: latest.id,
      citation: { version: 1, ...ref, messageId: latest.messageId, ...opening },
      subagents: [],
    });
  return { version: 1 as const, records: replyTo ? [association, replyTo] : [association] };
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

export function associationSearch(association: Association | null, narrow: boolean) {
  if (!association || narrow) return {};
  return association.kind === "bug"
    ? { bug: association.bugId }
    : {
        workItem: association.workItemId,
        ...(association.workspacePath && { workspace: association.workspacePath }),
      };
}
