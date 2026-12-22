import { buildContextReplyChainIndex } from "@t3tools/shared/contextReplyChain";
import type { LegendListRef } from "@legendapp/list/react";
import {
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveThreadStructureRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { createQuestionHistoryProjector } from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { useRef, useState, type ReactNode } from "react";

import { useIncrementalTimelineEntries } from "~/hooks/useIncrementalTimelineEntries";
import { SideThreadsOpenContext } from "~/hooks/useSideThreadTrigger";
import { useTheme } from "~/hooks/useTheme";
import { deriveActiveWorkStartedAt, derivePhase } from "~/session-logic";
import type { ChatFileAttachment } from "~/types";

import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import {
  MessagesTimeline,
  type EntryFocus,
  type MessagesTimelineHistoryControls,
} from "./MessagesTimeline";
import { ScrollToEndButton } from "./TimelineOverlays";
import type { TimelineRowSharedState, TimelineRow, TurnItemSource } from "./timelineRowContext";
import { useTimelineFollow } from "./useTimelineFollow";

// The timeline needs an environment id to key its rows. No environment answers to this one, so a
// row that would ask the thread's environment for something gets nothing.
const NO_ENVIRONMENT_ID = EnvironmentId.make("guest");
const NO_TURN_DIFFS: ReadonlyArray<never> = [];
const NO_OPTIMISTIC_MESSAGES: ReadonlyArray<never> = [];
const ignore = () => {};

/** Guest and linked timelines default to read-only. Related conversations opt into native actions. */
export function ReadOnlyThreadTimeline(props: {
  readonly threadRef?: NonNullable<TimelineRowSharedState["threadRef"]>;
  readonly readOnly?: boolean;
  readonly assistantBubbleMode?: boolean;
  readonly onReplyToResponse?: TimelineRowSharedState["onReplyToResponse"];
  readonly onOpenThread?: TimelineRowSharedState["onOpenThread"];
  readonly onScrollToMessage?: TimelineRowSharedState["onScrollToMessage"];
  readonly entryFocus?: EntryFocus | undefined;
  readonly threadKey: string;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly excludedRunIds?: TimelineRowSharedState["excludedRunIds"];
  readonly onSetRunsExcluded?: TimelineRowSharedState["onSetRunsExcluded"];
  readonly contextBoundaryOrdinal?: number;
  readonly contextBusy?: boolean;
  readonly historyControls: MessagesTimelineHistoryControls | undefined;
  /** Where expanded rows read an item's detail. */
  readonly turnItemSource?: TurnItemSource;
  readonly onLocateEntry?: (id: string, runId?: import("@t3tools/contracts").RunId) => void;
  /** Preview URLs for the messages' attachments, keyed by attachment id. */
  readonly attachmentUrls: (
    items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  ) => ReadonlyMap<string, string>;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
  readonly onFileOpen: (file: ChatFileAttachment) => void;
  readonly renderHtmlRender: (row: Extract<TimelineRow, { kind: "html-render" }>) => ReactNode;
  readonly renderFooter?: (items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) => ReactNode;
  /** What stands below the timeline, where the composer would. */
  readonly children: (controls: { readonly scrollToEnd: () => void }) => ReactNode;
}) {
  const { threadKey, projection } = props;
  const listRef = useRef<LegendListRef | null>(null);
  const { resolvedTheme } = useTheme();
  // The rest is what ChatView derives from the same projection.
  const [projectQuestionHistory] = useState(() => createQuestionHistoryProjector());
  const items = projectQuestionHistory(projection);
  const entries = useIncrementalTimelineEntries(threadKey, {
    visibleTurnItems: items,
    optimisticMessages: NO_OPTIMISTIC_MESSAGES,
    attachmentUrlById: props.attachmentUrls(items),
    attempts: projection.attempts,
    nodes: projection.nodes,
    plans: projection.plans,
  });
  const activityRun = deriveThreadActivityRun(projection);
  const runtime = deriveThreadStructureRuntime(projection);
  const runlessWorkStartedAt = deriveRunlessWorkStartedAt(projection);
  const isWorking = derivePhase(runtime) === "running" || runlessWorkStartedAt !== null;
  const workStartedAt =
    deriveActiveWorkStartedAt(activityRun, runtime, null) ?? runlessWorkStartedAt;
  const runningRunId = runtime?.activeRunId ?? null;
  const follow = useTimelineFollow({
    legendListRef: listRef,
    composerTimelineInset: 0,
    routeThreadKey: threadKey,
    activeThreadKey: threadKey,
    // Not a server thread: new turns follow the end instead of anchoring near the top.
    isServerThread: false,
    serverProjection: null,
    threadStatus: "live",
    activeActivityRun: activityRun,
    activeRunningTurnId: runningRunId,
    timelineEntries: entries,
    timelineAnchorMessageId: null,
    setTimelineAnchor: ignore,
  });
  return (
    <>
      <div className="relative min-h-0 flex-1">
        <SideThreadsOpenContext value={false}>
          <MessagesTimeline
            entryFocus={props.entryFocus}
            onFocusRow={follow.scrollToMessage}
            onLocateEntry={props.onLocateEntry}
            excludedRunIds={props.excludedRunIds}
            onSetRunsExcluded={props.contextBusy ? undefined : props.onSetRunsExcluded}
            onViewReplyChain={undefined}
            replyChainIndex={
              props.onSetRunsExcluded
                ? buildContextReplyChainIndex(projection, props.contextBoundaryOrdinal ?? 0)
                : undefined
            }
            historyOnlyRunIds={
              props.contextBoundaryOrdinal === undefined
                ? undefined
                : new Set(
                    projection.runs
                      .filter((r) => r.ordinal < (props.contextBoundaryOrdinal ?? 0))
                      .map((r) => r.id),
                  )
            }
            readOnly={props.readOnly ?? true}
            threadRef={props.threadRef}
            assistantBubbleMode={props.assistantBubbleMode ?? false}
            onReplyToResponse={props.onReplyToResponse}
            onScrollToMessage={props.onScrollToMessage}
            listRef={listRef}
            timelineEntries={entries}
            isWorking={isWorking}
            activeTurnStartedAt={workStartedAt}
            latestRun={activityRun}
            runningRunId={runningRunId}
            turnDiffSummaries={NO_TURN_DIFFS}
            runs={projection.runs}
            routeThreadKey={threadKey}
            onOpenThread={props.onOpenThread ?? ignore}
            supportsConversationRollback={false}
            onRevertToTurnCount={ignore}
            isRevertingCheckpoint={false}
            onImageExpand={props.onImageExpand}
            onFileOpen={props.onFileOpen}
            onFileDownload={props.onFileOpen}
            renderHtmlRender={props.renderHtmlRender}
            turnItemSource={props.turnItemSource}
            historyControls={props.historyControls}
            activeThreadEnvironmentId={props.threadRef?.environmentId ?? NO_ENVIRONMENT_ID}
            markdownCwd={undefined}
            resolvedTheme={resolvedTheme}
            timestampFormat="locale"
            workspaceRoot={undefined}
            anchorMessageId={null}
            onAnchorReady={ignore}
            onAnchorSizeChanged={ignore}
            contentInsetEndAdjustment={0}
            emptyPlaceholderInset={0}
            liveFollowEnabled={follow.timelineLiveFollowEnabled}
            onIsAtEndChange={follow.onIsAtEndChangeStable}
            onViewportAttach={follow.attachTimelineViewport}
            onFooterGrow={follow.onTimelineFooterGrowStable}
            footer={props.renderFooter?.(items) ?? null}
          />
        </SideThreadsOpenContext>
        {follow.showScrollToBottom ? (
          <ScrollToEndButton
            summary={null}
            bottom={4}
            onScrollToEnd={() => follow.scrollToEnd(true)}
          />
        ) : null}
      </div>
      {props.children({ scrollToEnd: () => follow.scrollToEnd(true) })}
    </>
  );
}
