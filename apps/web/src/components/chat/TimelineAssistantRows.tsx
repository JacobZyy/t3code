import { useContextTurn } from "./ContextTurn";
import { ReadAloudButton, toastReadAloudError } from "./ReadAloudButton";
import {
  clearReadAloudHover,
  hoverReadAloudWord,
  jumpReadAloudOnClick,
  readAloudHighlightRoot,
} from "../../speech/readAloudHighlight";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { MessageId, TurnItemId } from "@t3tools/contracts";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import { agentWorkingDirectories } from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, use, useState } from "react";
import { type ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { GitForkIcon } from "lucide-react";
import { MessageReplyButton, MessageLocateButton } from "./MessageReplyButton";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { useAssistantMessageText } from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantChatAvatar, ChatMessageAvatarRow } from "./ChatAvatar";
import { ChatBubbleSkinFrame } from "./ChatBubbleSkinFrame";
import { AssistantBubbleHeader } from "./AssistantBubbleHeader";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function renderAssistantContent(
  bubbleMode: boolean,
  row: Extract<TimelineRow, { kind: "message" | "sent-message" }>,
  content: ReactNode,
) {
  const { replyReference } = row;
  if (!bubbleMode) return content;
  return (
    <ChatBubbleSkinFrame
      speaker="assistant"
      data-assistant-message-bubble=""
      grouped={Boolean(row.groupedWithPrevious || row.groupedWithNext)}
      className={cn(
        "mr-auto w-fit max-w-[88%] rounded-2xl rounded-tl-md border border-border/85 bg-muted/55 dark:bg-card/90 px-3.5 py-2.5 shadow-xs text-card-foreground",
        row.groupedWithNext && "rounded-bl-md",
      )}
    >
      {replyReference ? <AssistantBubbleHeader reference={replyReference} /> : null}
      {content}
    </ChatBubbleSkinFrame>
  );
}

function AssistantAvatarRow({
  row,
  children,
}: {
  row: Extract<TimelineRow, { kind: "message" | "sent-message" }>;
  children: ReactNode;
}) {
  const ctx = use(TimelineRowCtx);
  const runId = row.kind === "message" ? row.message.runId : row.runId;
  const run = runId ? ctx.runMetaByRun.get(runId) : undefined;
  return (
    <ChatMessageAvatarRow
      speaker="assistant"
      placement={ctx.avatarPlacement}
      avatar={
        ctx.showAssistantAvatar ? (
          <AssistantChatAvatar
            environmentId={ctx.activeThreadEnvironmentId}
            providerInstanceId={run?.providerInstanceId}
            model={run?.model}
          />
        ) : null
      }
      groupedWithPrevious={
        row.groupedWithPrevious || (ctx.assistantBubbleMode && row.followsAssistantActivity)
      }
      startsWithBubble={ctx.assistantBubbleMode}
    >
      {children}
    </ChatMessageAvatarRow>
  );
}

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const { excluded, actions } = useContextTurn(row);
  const text = liveText ?? row.message.text;
  const inlineReply =
    !row.showAssistantMeta &&
    !row.assistantMetaBelow &&
    !row.message.streaming &&
    row.projectedItem?.item.status === "completed"
      ? row.projectedItem.sourceItemId
      : undefined;
  const inlineActions = row.contextActionsOnly && actions;
  const readAloudId = `${ctx.routeThreadKey}:${row.message.id}`;
  const messageText =
    !row.message.streaming && !row.suppressEmptyResponse && text.trim().length === 0
      ? gt`(empty response)`
      : text;

  return (
    <div className="relative min-w-0 px-1 py-0.5">
      <AssistantAvatarRow row={row}>
        <MessageAuthorHeading>T3 Code</MessageAuthorHeading>
        <div className={excluded ? "opacity-50" : undefined}>
          {renderAssistantContent(
            ctx.assistantBubbleMode,
            row,
            <div
              data-thread-find-text="true"
              ref={readAloudHighlightRoot(readAloudId)}
              onMouseMove={(event) => hoverReadAloudWord(readAloudId, event.nativeEvent)}
              onMouseLeave={() => clearReadAloudHover(readAloudId)}
              onClick={(event) => {
                const reading = jumpReadAloudOnClick(readAloudId, text, event.nativeEvent);
                if (reading)
                  void reading.then(() =>
                    toastReadAloudError(readAloudId, gt`Could not read aloud`),
                  );
              }}
            >
              <AssistantCitationSource
                messageId={row.message.id}
                {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
                itemKey={row.id}
                request={ctx.citationRequest}
                listRef={ctx.listRef}
              >
                <ChatMarkdown
                  text={messageText}
                  renderInsights
                  previewMarkdownFences
                  cwd={ctx.markdownCwd}
                  agentDirectories={() =>
                    ctx.threadRef && row.projectedItem
                      ? agentWorkingDirectories(
                          readThreadTurnItems(ctx.threadRef),
                          row.projectedItem,
                        )
                      : []
                  }
                  threadRef={ctx.threadRef ?? undefined}
                  isStreaming={Boolean(row.message.streaming)}
                  streamingId={row.message.id}
                  lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
                  skills={ctx.skills}
                  headingLevelOffset={MESSAGE_HEADING_LEVEL}
                  onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                  onRunShellCommand={ctx.onRunShellCommand}
                  onImageExpand={ctx.onImageExpand}
                />
              </AssistantCitationSource>
            </div>,
          )}
        </div>
        {!row.showAssistantMeta &&
        !row.assistantMetaBelow &&
        row.projectedItem?.item.status === "interrupted" ? (
          <div className="mt-1.5 flex">
            <AssistantStatusBadge status="interrupted" />
          </div>
        ) : null}
        {inlineReply || inlineActions ? (
          <div className={cn("flex items-center", !excluded && ASSISTANT_ACTIONS_REVEAL)}>
            {inlineReply ? (
              <>
                <MessageLocateButton id={row.message.id} runId={row.message.runId} />
                <MessageReplyButton
                  authorRole="assistant"
                  itemId={inlineReply}
                  messageId={row.message.id}
                  text={text}
                  runId={row.message.runId}
                />
              </>
            ) : null}
            {inlineActions}
          </div>
        ) : null}
        {row.showAssistantMeta ? (
          <AssistantMessageMeta
            className="mt-1.5"
            contextActions={actions}
            alwaysVisible={excluded}
            projectedItem={row.projectedItem}
            message={row.message}
            showCopyButton={row.showAssistantCopyButton}
            copyStreaming={row.assistantCopyStreaming}
          />
        ) : null}
      </AssistantAvatarRow>
    </div>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <AssistantAvatarRow row={row}>
        <MessageAuthorHeading>T3 Code</MessageAuthorHeading>
        {renderAssistantContent(
          ctx.assistantBubbleMode,
          row,
          // Sent messages have no message id; citations name their turn item instead.
          <AssistantCitationSource
            messageId={MessageId.make(row.id)}
            {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
            itemKey={row.id}
            request={ctx.citationRequest}
            listRef={ctx.listRef}
          >
            <ChatMarkdown
              text={row.text}
              previewMarkdownFences
              cwd={ctx.markdownCwd}
              threadRef={ctx.threadRef ?? undefined}
              lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
              skills={ctx.skills}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              onUseArtifactTemplate={ctx.onUseArtifactTemplate}
              onRunShellCommand={ctx.onRunShellCommand}
              onImageExpand={ctx.onImageExpand}
            />
          </AssistantCitationSource>,
        )}
        <div className={cn("flex", ASSISTANT_ACTIONS_REVEAL)}>
          <>
            <MessageLocateButton id={MessageId.make(row.id)} runId={row.runId} />
            <MessageReplyButton
              authorRole="assistant"
              messageId={MessageId.make(row.id)}
              itemId={TurnItemId.make(row.id)}
              text={row.text}
              runId={row.runId}
            />
          </>
        </div>
      </AssistantAvatarRow>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
              () => setBusy(false),
            );
          }}
          aria-label={gt`Fork from this response`}
        />
      }
      label={
        <>
          <T>Fork from this response</T>
        </>
      }
    >
      <GitForkIcon className={cn("size-3", busy && "motion-safe:animate-pulse")} />
    </SharedTooltipTrigger>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { actions } = useContextTurn(row);
  return (
    <div className="px-1">
      <AssistantMessageMeta
        contextActions={actions}
        className={cn(
          "mt-0.5",
          ctx.showAssistantAvatar && ctx.avatarPlacement === "inline" && "ps-10",
        )}
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

const ASSISTANT_ACTIONS_REVEAL =
  "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100";

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  contextActions,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  contextActions: ReactNode;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();

  return (
    <div
      className={cn(
        "@container flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums transition-opacity duration-200",
        !alwaysVisible && ASSISTANT_ACTIONS_REVEAL,
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {projectedItem?.item.type === "assistant_message" ? (
        <AssistantForkButton projectedItem={projectedItem} />
      ) : null}
      {!message.streaming && projectedItem ? (
        <>
          <MessageLocateButton id={message.id} runId={message.runId} />
          <MessageReplyButton
            authorRole="assistant"
            messageId={message.id}
            itemId={projectedItem.sourceItemId}
            runId={message.runId}
            text={message.text}
          />
        </>
      ) : null}
      {!copyStreaming && message.text?.trim() && (
        <ReadAloudButton id={`${ctx.routeThreadKey}:${message.id}`} text={message.text} />
      )}
      {contextActions}
      {!message.streaming && (
        <SharedTooltipTrigger
          render={<p className="text-muted-foreground text-xs tabular-nums" />}
          label={formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
        >
          {formatDayAwareTimestamp(message.updatedAt, ctx.timestampFormat, undefined, undefined, m)}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        citationSource={{
          messageId: MessageId.make(row.id),
          ...(ctx.threadRef ? { threadRef: ctx.threadRef } : {}),
          itemKey: row.id,
          request: ctx.citationRequest,
          listRef: ctx.listRef,
        }}
      />
      <div className={cn("flex", ASSISTANT_ACTIONS_REVEAL)}>
        <>
          <MessageLocateButton id={MessageId.make(row.id)} runId={row.proposedPlan.runId} />
          <MessageReplyButton
            authorRole="assistant"
            messageId={MessageId.make(row.id)}
            itemId={TurnItemId.make(row.id)}
            text={row.proposedPlan.planMarkdown}
            runId={row.proposedPlan.runId}
          />
        </>
      </div>
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="html-preview-lane min-w-0 px-1">
      <HtmlRenderFrame
        key={row.htmlRender.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        htmlRender={row.htmlRender}
        threadRef={ctx.threadRef ?? undefined}
        onFullscreenChange={onFullscreenChange}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}
