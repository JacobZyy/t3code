import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  isAssistantCoordinatorThreadId,
  type RelatedContextSlice,
  type RunId,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { newMessageId } from "~/lib/utils";
import { formatInlineContextReference } from "~/lib/composerContextReferences";
import { responseContextReference } from "~/lib/composerContextRecords";
import { useHiddenThreadKeys } from "~/state/entities";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadShells, threadEnvironment, useEnvironmentThread } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { ReadOnlyThreadTimeline } from "../chat/ReadOnlyThreadTimeline";
import { useBugOverview } from "../jtao/bugStore";
import { Button } from "../ui/button";
import { resolveAssistantCoordinatorThread } from "./assistantSidebarModel";
import {
  associationSearch,
  type Association,
  createRelatedConversationLoader,
  relatedReplyContext,
} from "./relatedConversation";

function isNarrowAssistant() {
  const width =
    document.querySelector('[data-slot="sidebar-inset"]')?.clientWidth || window.innerWidth;
  return width < 46 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

type Locate = (id: string, runId?: RunId) => void;
export function RelatedConversationPanel({
  project,
  association,
  onLocate,
}: {
  project: ScopedProjectRef | null;
  association: Association;
  onLocate?: Locate;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const shell = useAtomValue(
    environmentThreadShells.threadShellsForProjectRefsAtom(project ? [project] : []),
    resolveAssistantCoordinatorThread,
  );
  const ref = shell && scopeThreadRef(shell.environmentId, shell.id);
  const hidden = useHiddenThreadKeys();
  if (!project || !ref || hidden.has(threadKey(ref)))
    return (
      <p className="m-auto p-4 text-sm text-muted-foreground">{gt`No related conversation yet`}</p>
    );
  const open: Locate = (focus, focusRun) =>
    void navigate({
      to: "/assistant",
      search: {
        project: scopedProjectKey(project),
        ...associationSearch(association, isNarrowAssistant()),
        focus,
        ...(focusRun && { focusRun }),
      },
    });
  return (
    <Conversation
      key={threadKey(ref) + association.contextId}
      threadRef={ref}
      association={association}
      locate={onLocate ?? open}
      split={!!onLocate}
    />
  );
}

function Conversation({
  threadRef,
  association,
  locate,
  split,
}: {
  threadRef: ScopedThreadRef;
  association: Association;
  locate: Locate;
  split: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const detail = useEnvironmentThread(environmentId, threadId);
  const projection = Option.getOrNull(detail.data);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const fetchSlice = useAtomCommand(orchestrationEnvironment.relatedContextSlice, {
    reportFailure: false,
  });
  const start = useOrchestrationCommand(threadEnvironment.startTurn);
  const [slice, setSlice] = useState<RelatedContextSlice>();
  const [failed, setFailed] = useState(false);
  const [refresh, reload] = useState(0);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const { snapshot } = useBugOverview(association.kind === "bug");
  const card =
    association.kind === "bug"
      ? snapshot?.cards.find((c) => c.id === association.bugId)
      : undefined;
  const canSend = canOperate && !card?.assistOnly;
  const query =
    association.kind === "work-item"
      ? { workItemId: association.workItemId }
      : {
          bugId: association.bugId,
          workItemIds: (card?.linkedWorkItems ?? []).map((link) => link.workItemId).slice(0, 128),
          childThreadIds: (card?.linkedThreads ?? [])
            .filter(
              (link) =>
                link.environmentId === environmentId &&
                !isAssistantCoordinatorThreadId(link.threadId),
            )
            .map((link) => link.threadId)
            .slice(0, 128),
        };
  const requestKey = JSON.stringify([query, detail.sequence, refresh]);
  const load = useStableCallback(async (signal: AbortSignal) => {
    const result = await fetchSlice({ environmentId, input: { threadId, ...query } }, { signal });
    if (signal.aborted) return;
    setFailed(result._tag === "Failure");
    if (result._tag === "Success") setSlice(result.value);
  });
  const loader = useRef<ReturnType<typeof createRelatedConversationLoader> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The keyed conversation owns the lifetime of its HTTP reads.
  useEffect(() => {
    const current = createRelatedConversationLoader(load);
    loader.current = current;
    return () => current.dispose();
  }, [load]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh history on coordinator updates without interrupting an active read.
  useEffect(() => {
    loader.current?.refresh(requestKey);
  }, [requestKey]);
  const anchor = slice?.anchors.at(-1);
  async function send() {
    if (!projection || !slice || !canSend || sending || !text.trim()) return;
    setSending(true);
    const context = relatedReplyContext(threadRef, association, slice);
    const reply = context.records.find((record) => record.kind === "response");
    const { modelSelection, runtimeMode, interactionMode } = projection.thread;
    const result = await start({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: reply
            ? formatInlineContextReference(responseContextReference(reply)) + " " + text.trim()
            : text.trim(),
          attachments: [],
          context,
        },
        modelSelection,
        runtimeMode,
        interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    setSending(false);
    setSendFailed(result._tag === "Failure");
    if (result._tag === "Success") {
      setText("");
      reload((n) => n + 1);
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {anchor && (
        <div className="flex justify-end border-b p-2">
          <Button size="xs" variant="outline" onClick={() => locate(anchor.entryId, anchor.runId)}>
            {split ? gt`Locate in main chat` : gt`Open in Assistant split view`}
          </Button>
        </div>
      )}
      {slice?.truncated && (
        <p className="px-3 py-2 text-xs text-muted-foreground">{gt`Showing part of the related conversation`}</p>
      )}
      {failed || Option.isSome(detail.error) ? (
        <div role="alert" className="m-auto p-3 text-sm">
          {gt`Could not load the conversation`}{" "}
          <Button
            size="xs"
            variant="outline"
            onClick={() => reload((n) => n + 1)}
          >{gt`Retry`}</Button>
        </div>
      ) : !slice || !projection ? (
        <p role="status" className="m-auto text-sm">{gt`Loading the thread…`}</p>
      ) : !slice.turnItems.length ? (
        <p className="m-auto text-sm text-muted-foreground">{gt`No related conversation yet`}</p>
      ) : (
        <ReadOnlyThreadTimeline
          threadKey={"related-" + association.contextId}
          projection={{
            ...projection,
            ...slice,
            runtimeRequests: [],
            visibleTurnItems: slice.turnItems.map((item, position) => ({
              item,
              position,
              sourceThreadId: item.threadId,
              sourceItemId: item.id,
              visibility: "local",
            })),
          }}
          historyControls={undefined}
          attachmentUrls={() => new Map()}
          onImageExpand={() => {}}
          onFileOpen={() => {}}
          renderHtmlRender={() => null}
          onLocateEntry={locate}
        >
          {() => null}
        </ReadOnlyThreadTimeline>
      )}
      {sendFailed && (
        <p
          role="alert"
          className="text-sm text-destructive-foreground"
        >{gt`Could not send reply`}</p>
      )}
      {canSend && slice && projection && (
        <form
          className="flex items-end gap-2 border-t p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <textarea
            rows={2}
            className="min-w-0 flex-1 resize-none rounded-md border bg-background p-2 text-sm"
            aria-label={gt`Reply in main chat`}
            placeholder={gt`Reply in main chat`}
            disabled={sending}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={sending || !text.trim()}>{gt`Send`}</Button>
        </form>
      )}
    </div>
  );
}
