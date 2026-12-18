import type { RunId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Link2Icon, Link2OffIcon, MessageSquareOffIcon, MessageSquarePlusIcon } from "lucide-react";
import { use } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowActivityCtx, TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

export function useContextTurn(row: Extract<TimelineRow, { kind: "message" | "assistant-meta" }>) {
  const { excludedRunIds, onSetRunsExcluded, replyChainIndex } = use(TimelineRowCtx);
  const id = row.projectedItem?.item.runId ?? row.message.runId;
  const excluded = id ? (excludedRunIds?.has(id) ?? false) : false;
  const inCurrentContext = id ? (replyChainIndex?.sizeByRunId.has(id) ?? false) : false;
  const actions =
    id && (excluded || (onSetRunsExcluded && inCurrentContext)) ? (
      <ContextTurnActions id={id} excluded={excluded} inCurrentContext={inCurrentContext} />
    ) : null;
  return { excluded, actions };
}

function ContextTurnActions({
  id,
  excluded,
  inCurrentContext,
}: {
  id: RunId;
  excluded: boolean;
  inCurrentContext: boolean;
}) {
  const { onSetRunsExcluded, replyChainIndex, hasOlderHistory } = use(TimelineRowCtx);
  const { isWorking } = use(TimelineRowActivityCtx);
  const gt = useGT();
  const localChainActionCount =
    (excluded ? replyChainIndex?.excludedCountByRunId : replyChainIndex?.activeCountByRunId)?.get(
      id,
    ) ?? 0;
  const showChainAction =
    inCurrentContext && (hasOlderHistory === true || localChainActionCount > 1);
  const singleLabel = excluded ? gt`Restore to context` : gt`Exclude from context`;
  const chainLabel =
    hasOlderHistory === true
      ? excluded
        ? gt`Restore reply chain`
        : gt`Exclude reply chain`
      : excluded
        ? gt`Restore reply chain (${localChainActionCount})`
        : gt`Exclude reply chain (${localChainActionCount})`;
  const SingleIcon = excluded ? MessageSquarePlusIcon : MessageSquareOffIcon;
  const ChainIcon = excluded ? Link2Icon : Link2OffIcon;
  return (
    <div className="flex max-w-full flex-wrap items-center gap-0.5 border-s border-border ps-1">
      {excluded && (
        <span className={onSetRunsExcluded ? "@max-[26rem]:sr-only" : undefined}>
          <Badge size="sm" variant="secondary">{gt`Excluded from context`}</Badge>
        </span>
      )}
      {onSetRunsExcluded && (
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
      {onSetRunsExcluded && showChainAction && (
        <SharedTooltipTrigger
          label={chainLabel}
          render={
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={isWorking}
              aria-label={chainLabel}
              onClick={() =>
                !isWorking && onSetRunsExcluded([id], !excluded, { expandReplyChain: true })
              }
            />
          }
        >
          <ChainIcon className="size-3" />
        </SharedTooltipTrigger>
      )}
    </div>
  );
}
