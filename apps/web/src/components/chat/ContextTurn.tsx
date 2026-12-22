import type { RunId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Link2Icon, MessageSquareOffIcon, MessageSquarePlusIcon } from "lucide-react";
import { use } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowActivityCtx, TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

export function useContextTurn(row: Extract<TimelineRow, { kind: "message" | "assistant-meta" }>) {
  const gt = useGT();
  const {
    historyOnlyRunIds,
    onViewReplyChain,
    excludedRunIds,
    onSetRunsExcluded,
    replyChainIndex,
  } = use(TimelineRowCtx);
  const id = row.projectedItem?.item.runId ?? row.message.runId;
  const excluded = id ? (excludedRunIds?.has(id) ?? false) : false;
  const inCurrentContext = id ? (replyChainIndex?.sizeByRunId.has(id) ?? false) : false;
  const actions =
    id && historyOnlyRunIds?.has(id) ? (
      <Badge size="sm" variant="secondary">{gt`History only`}</Badge>
    ) : id &&
      (excluded ||
        ((onSetRunsExcluded || onViewReplyChain) && inCurrentContext) ||
        (onViewReplyChain && replyChainIndex?.topicByRun?.has(id))) ? (
      <ContextTurnActions
        messageId={row.message.id}
        id={id}
        excluded={excluded}
        inCurrentContext={inCurrentContext}
      />
    ) : null;
  return { excluded, actions };
}

function ContextTurnActions({
  id,
  messageId,
  excluded,
  inCurrentContext,
}: {
  messageId: string;
  id: RunId;
  excluded: boolean;
  inCurrentContext: boolean;
}) {
  const { onViewReplyChain, onSetRunsExcluded, replyChainIndex, hasOlderHistory } =
    use(TimelineRowCtx);
  const { isWorking } = use(TimelineRowActivityCtx);
  const gt = useGT();
  const topic = replyChainIndex?.topicByRun?.get(id);
  const count = topic?.count ?? replyChainIndex?.sizeByRunId.get(id) ?? 0;
  const showChainAction = !!topic || (inCurrentContext && (hasOlderHistory || count > 1));
  const singleLabel = excluded ? gt`Restore to context` : gt`Exclude from context`;
  const chainLabel = hasOlderHistory && !topic ? gt`View chain` : gt`View chain (${{ count }})`;
  const SingleIcon = excluded ? MessageSquarePlusIcon : MessageSquareOffIcon;
  return (
    <div className="flex max-w-full flex-wrap items-center gap-0.5 border-s border-border ps-1">
      {excluded && (
        <span className={onSetRunsExcluded ? "@max-[26rem]:sr-only" : undefined}>
          <Badge size="sm" variant="secondary">{gt`Excluded from context`}</Badge>
        </span>
      )}
      {onSetRunsExcluded && (inCurrentContext || excluded) && (
        <SharedTooltipTrigger
          label={singleLabel}
          render={
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={isWorking}
              aria-label={singleLabel}
              onClick={() => !isWorking && onSetRunsExcluded([id], !excluded)}
            />
          }
        >
          <SingleIcon className="size-3" />
        </SharedTooltipTrigger>
      )}
      {onViewReplyChain && showChainAction && (
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={() => (topic ? onViewReplyChain(id, messageId) : onViewReplyChain(id))}
        >
          <Link2Icon className="size-3" />
          {chainLabel}
        </Button>
      )}
    </div>
  );
}
