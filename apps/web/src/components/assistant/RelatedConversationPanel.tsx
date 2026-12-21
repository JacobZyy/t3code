import { Textarea } from "../ui/textarea";
import {
  deriveThreadStructureRuntime,
  deriveRunlessWorkStartedAt,
} from "@t3tools/client-runtime/state/thread-execution";
import { derivePhase } from "~/session-logic";
import { useForgetTopic } from "../chat/ForgetTopicConfirmBanner";
import { TopicCapsuleHeader } from "./ActiveTopicStrip";
import { useRelatedLoader } from "./useRelatedLoader";
import type { OrchestrationV2TopicCapsule } from "@t3tools/contracts";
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
import { useGT, plural, part } from "gt-react";
import { useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { newMessageId } from "~/lib/utils";
import { formatInlineContextReference } from "~/lib/composerContextReferences";
import { responseContextReference } from "~/lib/composerContextRecords";
import { useServerConfigs, useHiddenThreadKeys } from "~/state/entities";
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
  activeReplyTarget,
  associationSearch,
  type RelatedConversationTarget,
  mergeConversationPages,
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
  association: RelatedConversationTarget;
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

export function Conversation({
  topic,
  onLink,
  threadRef,
  association,
  locate,
  split,
}: {
  threadRef: ScopedThreadRef;
  association: RelatedConversationTarget;
  topic?: OrchestrationV2TopicCapsule | undefined;
  onLink?: (link: { thread: string } | { workItem: string }) => void;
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
  const [sendFailed, setSendFailed] = useState(false);
  const { snapshot } = useBugOverview(association.kind === "bug");
  const card =
    association.kind === "bug"
      ? snapshot?.cards.find((c) => c.id === association.bugId)
      : undefined;
  const canSend = canOperate && !card?.assistOnly;
  const canGovern =
    useServerConfigs().get(environmentId)?.environment.capabilities.topicCapsules === true &&
    canSend;
  const query =
    association.kind === "run"
      ? { runId: association.runId }
      : association.kind === "topic"
        ? { topicId: association.topicId }
        : association.kind === "work-item"
          ? { workItemId: association.workItemId }
          : {
              bugId: association.bugId,
              workItemIds: (card?.linkedWorkItems ?? [])
                .map((link) => link.workItemId)
                .slice(0, 128),
              childThreadIds: (card?.linkedThreads ?? [])
                .filter(
                  (link) =>
                    link.environmentId === environmentId &&
                    !isAssistantCoordinatorThreadId(link.threadId),
                )
                .map((link) => link.threadId)
                .slice(0, 128),
            };
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const cached = useRef<{ key: string; pages: RelatedContextSlice[] }>({ key: "", pages: [] });
  const revision = JSON.stringify([
    query,
    detail.topicVersion,
    projection?.thread.contextRevision,
    projection?.thread.contextClearedAfterRunOrdinal,
    refresh,
  ]);
  const requestKey = JSON.stringify([
    revision,
    projection?.runs.map((r) => [r.id, r.status]),
    pages,
  ]);
  const load = useStableCallback(async (signal: AbortSignal) => {
    setLoading(true);
    const results: RelatedContextSlice[] = [];
    const previous = cached.current.key === revision ? cached.current.pages : [];
    for (let i = 0; i < pages; i++) {
      const beforeRunOrdinal = results.at(-1)?.nextBeforeRunOrdinal;
      if (i > 0 && beforeRunOrdinal === undefined) break;
      const retained = previous[i];
      if (
        i > 0 &&
        retained &&
        previous[i - 1]?.nextBeforeRunOrdinal === beforeRunOrdinal &&
        previous[0]?.contextBoundaryOrdinal === results[0]?.contextBoundaryOrdinal &&
        previous[0]?.currentContextExcludedCount === results[0]?.currentContextExcludedCount
      ) {
        results.push(retained);
        continue;
      }
      const result = await fetchSlice(
        {
          environmentId,
          input: {
            threadId,
            ...query,
            ...(beforeRunOrdinal !== undefined && { beforeRunOrdinal }),
          },
        },
        { signal },
      );
      if (signal.aborted) return;
      if (result._tag === "Failure") {
        setFailed(true);
        setLoading(false);
        return;
      }
      results.push(result.value);
    }
    cached.current = { key: revision, pages: results };
    setSlice(mergeConversationPages(results));
    setFailed(false);
    setLoading(false);
  });
  useRelatedLoader(association.contextId, requestKey, load);
  const anchor =
    (association.kind === "run" && slice?.anchors.find((a) => a.runId === association.runId)) ||
    slice?.anchors.at(-1);
  const review = useForgetTopic(threadRef, threadKey(threadRef));
  const statusCommand = useOrchestrationCommand(threadEnvironment.setThreadTopicStatus);
  const [saving, setSaving] = useState(false);
  const busy =
    saving ||
    failed ||
    !projection ||
    derivePhase(deriveThreadStructureRuntime(projection)) === "running" ||
    deriveRunlessWorkStartedAt(projection) !== null;
  const restore = !!slice?.currentContextExcludedCount && !slice.currentContextActiveCount;
  async function save(action: () => Promise<{ readonly _tag: string }>) {
    if (!canGovern || busy) return;
    setSaving(true);
    const result = await action().finally(() => setSaving(false));
    if (result._tag === "Success") {
      setLoading(true);
      reload((n) => n + 1);
    }
  }
  const change = (runIds: readonly RunId[], excluded: boolean, expandReplyChain = false) =>
    save(() => review.setExcluded(runIds, excluded, { expandReplyChain }));
  const loadEarlier = () => {
    if (!loading && slice?.hasMoreEarlier) setPages((n) => n + 1);
  };
  async function startReply(text: string) {
    if (!projection || !slice) return false;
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
            ? formatInlineContextReference(responseContextReference(reply)) + " " + text
            : text,
          attachments: [],
          context,
        },
        modelSelection,
        runtimeMode,
        interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    setSendFailed(result._tag === "Failure");
    if (result._tag === "Success") {
      reload((n) => n + 1);
    }
    return result._tag === "Success";
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {topic && onLink && (
        <TopicCapsuleHeader
          topic={topic}
          onLink={onLink}
          busy={busy || !slice}
          onChange={
            canGovern && slice
              ? (status) => {
                  void save(() =>
                    statusCommand({
                      environmentId,
                      input: { threadId, topicId: topic.id, status },
                    }),
                  );
                }
              : undefined
          }
        />
      )}
      {slice && (
        <ConversationToolbar
          slice={slice}
          anchor={anchor}
          split={split}
          locate={locate}
          busy={busy}
          change={canGovern ? change : undefined}
          loading={loading}
          loadEarlier={loadEarlier}
        />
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
          historyControls={{
            hasMoreHistory: slice.hasMoreEarlier,
            loading,
            error: null,
            onLoadEarlier: loadEarlier,
          }}
          contextBoundaryOrdinal={slice.contextBoundaryOrdinal}
          excludedRunIds={
            new Set(
              slice.runs
                .filter((r) => r.excludedFromContext && r.ordinal >= slice.contextBoundaryOrdinal)
                .map((r) => r.id),
            )
          }
          contextBusy={busy}
          onSetRunsExcluded={canGovern ? (ids, excluded) => void change(ids, excluded) : undefined}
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
      {restore && canGovern && (
        <p className="px-3 text-xs text-muted-foreground">{gt`This chain is excluded. Select a message in the main chat to quote it.`}</p>
      )}
      <ReplyComposer
        association={association}
        slice={slice}
        canSend={canSend && !!projection}
        failed={failed}
        saving={saving}
        loading={loading}
        onSend={startReply}
      />
    </div>
  );
}

export function ReplyComposer({
  association,
  slice,
  canSend,
  failed,
  saving,
  loading,
  onSend,
}: {
  association: RelatedConversationTarget;
  slice: RelatedContextSlice | undefined;
  canSend: boolean;
  failed: boolean;
  saving: boolean;
  loading: boolean;
  onSend: (text: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  if (!slice || failed || !canSend || (association.kind === "run" && !activeReplyTarget(slice))) {
    return null;
  }
  const ready = !saving && !loading && !sending && Boolean(text.trim());
  async function send() {
    if (!ready) return;
    setSending(true);
    const sent = await onSend(text.trim());
    setSending(false);
    if (sent) setText("");
  }
  return (
    <form
      className="flex items-end gap-2 border-t p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Textarea
        rows={2}
        size="sm"
        aria-label={gt`Reply in main chat`}
        placeholder={gt`Reply in main chat`}
        disabled={sending}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <Button type="submit" size="sm" disabled={!ready}>{gt`Send`}</Button>
    </form>
  );
}

export function ConversationToolbar({
  slice,
  anchor,
  split,
  locate,
  busy,
  change,
  loading,
  loadEarlier,
}: {
  slice: RelatedContextSlice;
  anchor: RelatedContextSlice["anchors"][number] | undefined;
  split: boolean;
  locate: Locate;
  busy: boolean;
  change: ((ids: readonly RunId[], excluded: boolean, expand: boolean) => void) | undefined;
  loading: boolean;
  loadEarlier: () => void;
}) {
  const gt = useGT();
  const restore = !!slice.currentContextExcludedCount && !slice.currentContextActiveCount;
  const count = slice.totalRunCount;
  const changeCount = restore ? slice.currentContextExcludedCount : slice.currentContextActiveCount;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b p-2 text-xs">
        <span>{gt`${plural({ count }, { one: part`${{ count }} turn`, other: part`${{ count }} turns` })}`}</span>
        {change && (
          <span>{gt`In context: ${{ active: slice.currentContextActiveCount }} · Excluded: ${{ excluded: slice.currentContextExcludedCount }} · Cleared: ${{ cleared: slice.clearedHistoryRunCount }}`}</span>
        )}
        {anchor && (
          <Button size="xs" variant="outline" onClick={() => locate(anchor.entryId, anchor.runId)}>
            {split ? gt`Locate in main chat` : gt`Open in Assistant split view`}
          </Button>
        )}
        {change && !!changeCount && (
          <Button
            disabled={busy}
            size="xs"
            variant="outline"
            onClick={() => void change(slice.eligibleRunIds, !restore, true)}
          >
            {restore
              ? gt`Restore chain (${{ count: changeCount }})`
              : gt`Exclude chain (${{ count: changeCount }})`}
          </Button>
        )}
      </div>

      {slice.bodyTruncated && (
        <p className="px-3 py-1 text-xs">{gt`Some message content was truncated.`}</p>
      )}
      {slice.hasMissingReferences && (
        <p className="px-3 py-1 text-xs">{gt`Some referenced messages are unavailable.`}</p>
      )}
      {slice.hasMoreEarlier && !slice.turnItems.length && (
        <Button disabled={loading} onClick={loadEarlier}>{gt`Load earlier messages`}</Button>
      )}
    </>
  );
}
