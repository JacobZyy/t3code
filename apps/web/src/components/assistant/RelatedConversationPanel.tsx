import {
  BotIcon,
  ChevronDownIcon,
  CrosshairIcon,
  EllipsisIcon,
  InfoIcon,
  MessagesSquareIcon,
  XIcon,
} from "lucide-react";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { useQuietThreadShell } from "~/state/entities";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useComposerHandleContext } from "~/composerHandleContext";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { isElectron } from "~/env";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuGroup, MenuGroupLabel } from "../ui/menu";
import { Collapsible, CollapsibleTrigger, CollapsiblePanel } from "../ui/collapsible";
import { useJtaoOverview } from "../jtao/jtaoStore";
import type { TimelineRowSharedState } from "../chat/timelineRowContext";
import type { Association } from "./relatedConversation";
import { ThreadId, type ResponseContextRecord } from "@t3tools/contracts";
import {
  deriveThreadStructureRuntime,
  deriveRunlessWorkStartedAt,
} from "@t3tools/client-runtime/state/thread-execution";
import { derivePhase } from "~/session-logic";
import { useForgetTopic } from "../chat/ForgetTopicConfirmBanner";
import { TopicStatus } from "./ActiveTopicStrip";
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
  topicContextChange,
} from "./relatedConversation";

function isNarrowAssistant() {
  const width =
    document.querySelector('[data-slot="sidebar-inset"]')?.clientWidth || window.innerWidth;
  return width < 46 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

type ExclusionOptions = { expandReplyChain: false; undoToast?: boolean };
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
  const composer = useComposerHandleContext();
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
      onOpenThread={(thread, env) =>
        void navigate({
          to: "/assistant",
          search: { project: scopedProjectKey(project), thread, env: env ?? ref.environmentId },
        })
      }
      onContinue={(record, response) => {
        const store = useComposerDraftStore.getState();
        if (record) store.addAssociation(ref, record);
        if (response) store.setReplyTo(ref, response);
        void navigate({ to: "/assistant", search: { project: scopedProjectKey(project) } }).then(
          () => composer?.current?.focusAfterHandoff(),
        );
        return true;
      }}
    />
  );
}

export function Conversation({
  topic,
  anchorMessageId,
  anchorRunId,
  onContinue,
  onClose,
  onOpenThread,
  onLink,
  threadRef,
  association,
  locate,
  split,
}: {
  threadRef: ScopedThreadRef;
  association: RelatedConversationTarget;
  onContinue: (
    record: Association | undefined,
    response: ResponseContextRecord | undefined,
  ) => boolean;
  onClose?: () => void;
  onOpenThread?: TimelineRowSharedState["onOpenThread"];
  anchorMessageId?: string | undefined;
  anchorRunId?: RunId | undefined;
  topic?: OrchestrationV2TopicCapsule | undefined;
  onLink?: LinkHandler;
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
  const settings = useEnvironmentSettings(environmentId);
  const [slice, setSlice] = useState<RelatedContextSlice>();
  const [failed, setFailed] = useState(false);
  const [refresh, reload] = useState(0);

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
  const selectedRun = association.kind === "run" ? association.runId : anchorRunId;
  const anchor =
    anchorRunId && anchorMessageId
      ? { entryId: anchorMessageId, runId: anchorRunId }
      : (selectedRun && slice?.anchors.find((a) => a.runId === selectedRun)) ||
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
  const change = (
    runIds: readonly RunId[],
    excluded: boolean,
    options: ExclusionOptions = { expandReplyChain: false },
  ) => save(() => review.setExcluded(runIds, excluded, options));
  const isTopic = association.kind === "topic";
  const setStatus = (target: {
    topicId: OrchestrationV2TopicCapsule["id"];
    status: OrchestrationV2TopicCapsule["status"];
  }) => void save(() => statusCommand({ environmentId, input: { threadId, ...target } }));
  const changeConversation = (
    ids: readonly RunId[],
    excluded: boolean,
    options: ExclusionOptions,
  ) => {
    const target = topicContextChange(association, excluded, topic?.statusBeforeExclude);
    if (target) setStatus(target);
    else void change(ids, excluded, options);
  };
  const loadEarlier = () => {
    if (!loading && slice?.hasMoreEarlier) setPages((n) => n + 1);
  };
  const record = association.kind === "run" ? undefined : association;
  const reply = (response: ResponseContextRecord) =>
    canSend && !failed && !saving && !loading && onContinue(isTopic ? undefined : record, response);
  const header = (
    <>
      <MessagesSquareIcon className="size-4 shrink-0 text-muted-foreground" />
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
        {topic?.title ?? association.label}
      </h2>
      <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
        {topic && (
          <TopicStatus
            topic={topic}
            busy={busy || !slice}
            onChange={canGovern ? (status) => setStatus({ topicId: topic.id, status }) : undefined}
          />
        )}
        {slice && (
          <ConversationToolbar
            slice={slice}
            anchor={anchor}
            split={split}
            locate={locate}
            busy={busy || loading}
            isTopic={isTopic}
            change={canGovern ? changeConversation : undefined}
            loading={loading}
            loadEarlier={loadEarlier}
          />
        )}
        {onClose && (
          <Button variant="ghost-muted" size="xs" aria-label={gt`Close`} onClick={onClose}>
            <XIcon />
          </Button>
        )}
      </div>
    </>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {onClose ? (
        <WorkspacePageHeader electron={isElectron} className="gap-1 border-b">
          {header}
        </WorkspacePageHeader>
      ) : (
        <div className="flex h-9 shrink-0 items-center gap-1 border-b px-3">{header}</div>
      )}
      <ConversationDetails topic={topic} threadRef={threadRef} onLink={onLink} slice={slice} />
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
          entryFocus={
            anchorMessageId && anchorRunId
              ? { id: anchorMessageId, runId: anchorRunId, key: anchorMessageId }
              : undefined
          }
          threadKey={"related-" + threadKey(threadRef) + association.contextId}
          threadRef={threadRef}
          assistantBubbleMode={
            isAssistantCoordinatorThreadId(threadId) ||
            settings.chatBubbleSkin.enableAssistantBubblesInChat
          }
          readOnly={!canSend}
          onReplyToResponse={reply}
          onScrollToMessage={(id) => locate(id)}
          onOpenThread={onOpenThread ?? ((thread) => onLink?.({ thread }))}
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
      {slice && !failed && (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">
            {restore && canGovern ? (
              isTopic ? (
                gt`This topic is excluded. Select a message in the main chat to quote it.`
              ) : (
                gt`This chain is excluded. Select a message in the main chat to quote it.`
              )
            ) : (
              <TurnCount count={slice.totalRunCount} />
            )}
          </span>
          {restore && canGovern ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || loading}
              onClick={() =>
                changeConversation(slice.eligibleRunIds, false, {
                  expandReplyChain: false,
                  undoToast: true,
                })
              }
            >
              {isTopic
                ? gt`Restore topic (${{ count: slice.currentContextExcludedCount }})`
                : gt`Restore chain (${{ count: slice.currentContextExcludedCount }})`}
            </Button>
          ) : canSend && (record || activeReplyTarget(slice)) ? (
            <Button
              size="sm"
              disabled={saving || loading || !projection}
              onClick={() =>
                onContinue(
                  record,
                  relatedReplyContext(threadRef, association, slice).records.find(
                    (r) => r.kind === "response",
                  ),
                )
              }
            >
              {split ? gt`Continue in main chat` : gt`Open in Assistant`}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
function TurnCount({ count }: { count: number }) {
  const gt = useGT();
  return (
    <span>{gt`${plural({ count }, { one: part`${{ count }} turn`, other: part`${{ count }} turns` })}`}</span>
  );
}
export function ConversationToolbar({
  isTopic = false,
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
  isTopic?: boolean;
  change:
    | ((ids: readonly RunId[], excluded: boolean, options: ExclusionOptions) => void)
    | undefined;
  loading: boolean;
  loadEarlier: () => void;
}) {
  const gt = useGT();
  const restore = !!slice.currentContextExcludedCount && !slice.currentContextActiveCount;

  const changeCount = restore ? slice.currentContextExcludedCount : slice.currentContextActiveCount;

  return (
    <>
      {anchor && (
        <Button
          size="xs"
          variant="ghost-muted"
          title={split ? gt`Locate in main chat` : gt`Open in Assistant split view`}
          aria-label={split ? gt`Locate in main chat` : gt`Open in Assistant split view`}
          onClick={() => locate(anchor.entryId, anchor.runId)}
        >
          <CrosshairIcon />
        </Button>
      )}
      {(change || (slice.hasMoreEarlier && !slice.turnItems.length)) && (
        <Menu>
          <MenuTrigger
            render={<Button size="xs" variant="ghost-muted" aria-label={gt`More actions`} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup>
            <MenuGroup>
              <MenuGroupLabel>
                <TurnCount count={slice.totalRunCount} />
                {change && (
                  <div>{gt`In context: ${{ active: slice.currentContextActiveCount }} · Excluded: ${{ excluded: slice.currentContextExcludedCount }} · Cleared: ${{ cleared: slice.clearedHistoryRunCount }}`}</div>
                )}
              </MenuGroupLabel>
              {change && !!changeCount && (
                <MenuItem
                  disabled={busy}
                  onClick={() =>
                    change(slice.eligibleRunIds, !restore, {
                      expandReplyChain: false,
                      undoToast: true,
                    })
                  }
                >
                  {isTopic
                    ? restore
                      ? gt`Restore topic (${{ count: changeCount }})`
                      : gt`Exclude topic (${{ count: changeCount }})`
                    : restore
                      ? gt`Restore chain (${{ count: changeCount }})`
                      : gt`Exclude chain (${{ count: changeCount }})`}
                </MenuItem>
              )}
              {slice.hasMoreEarlier && !slice.turnItems.length && (
                <MenuItem
                  disabled={loading}
                  onClick={loadEarlier}
                >{gt`Load earlier messages`}</MenuItem>
              )}
            </MenuGroup>
          </MenuPopup>
        </Menu>
      )}
    </>
  );
}
type LinkHandler = (link: { thread: string } | { workItem: string } | { bug: string }) => void;
function ChildChip({ threadRef, onLink }: { threadRef: ScopedThreadRef; onLink: LinkHandler }) {
  const gt = useGT();
  const shell = useQuietThreadShell(threadRef);
  const title =
    shell?.title && shell.title !== threadRef.threadId
      ? formatSubagentDisplayTitle(shell.title)
      : gt`Subagent`;
  return (
    <Button
      size="xs-pill"
      variant="secondary"
      title={title}
      onClick={() => onLink({ thread: threadRef.threadId })}
    >
      <BotIcon />
      <span className="max-w-40 truncate">{title}</span>
    </Button>
  );
}
export function ConversationDetails({
  topic,
  threadRef,
  onLink,
  slice,
}: {
  topic: OrchestrationV2TopicCapsule | undefined;
  threadRef: ScopedThreadRef;
  onLink: LinkHandler | undefined;
  slice: RelatedContextSlice | undefined;
}) {
  const gt = useGT();
  const work = useJtaoOverview({ eager: false }).snapshot;
  const bugs = useBugOverview(!!topic?.bugIds.length).snapshot;
  const conclusions =
    !topic || topic.summaryDirty
      ? []
      : [
          ...new Set(
            [...(topic.summary?.split("\n") ?? []), ...(topic.decisions ?? [])].filter(
              (line) => line.trim() && line.trim() !== topic.title.trim(),
            ),
          ),
        ];
  const links =
    topic &&
    onLink &&
    (topic.childThreadIds.length || topic.workItemIds.length || topic.bugIds.length);
  if (!links && !conclusions.length && !slice?.bodyTruncated && !slice?.hasMissingReferences)
    return null;
  return (
    <Collapsible defaultOpen>
      <div className="max-h-[30dvh] overflow-auto border-b border-border/60 bg-muted/30 px-3 py-1 text-xs text-muted-foreground">
        <CollapsibleTrigger render={<Button variant="ghost-muted" size="xs" />}>
          <InfoIcon />
          {gt`Details`}
          <ChevronDownIcon />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          {conclusions.length > 0 && (
            <>
              <h3>{gt`Confirmed conclusions`}</h3>
              <ul className="list-disc ps-4 text-foreground">
                {conclusions.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
          {!!links && topic && onLink && (
            <div className="flex flex-wrap gap-1 py-1">
              {topic.childThreadIds.map((thread) => (
                <ChildChip
                  key={thread}
                  threadRef={scopeThreadRef(threadRef.environmentId, ThreadId.make(thread))}
                  onLink={onLink}
                />
              ))}
              {topic.workItemIds.map((workItem) => (
                <Button
                  key={workItem}
                  size="xs-pill"
                  variant="secondary"
                  onClick={() => onLink({ workItem })}
                >
                  <span className="max-w-40 truncate">
                    {work?.items.find((i) => i.id === workItem)?.title ?? gt`Work item`}
                  </span>
                </Button>
              ))}
              {topic.bugIds.map((bug) => (
                <Button
                  key={bug}
                  size="xs-pill"
                  variant="secondary"
                  onClick={() => onLink({ bug })}
                >
                  <span className="max-w-40 truncate">
                    {bugs?.cards.find((c) => c.id === bug)?.title ?? gt`Bug`}
                  </span>
                </Button>
              ))}
            </div>
          )}
          {slice?.bodyTruncated && <p>{gt`Some message content was truncated.`}</p>}
          {slice?.hasMissingReferences && <p>{gt`Some referenced messages are unavailable.`}</p>}
        </CollapsiblePanel>
      </div>
    </Collapsible>
  );
}
