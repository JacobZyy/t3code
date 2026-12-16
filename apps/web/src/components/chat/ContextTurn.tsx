import { use, type ReactNode } from "react";
import type { RunId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { TimelineRowActivityCtx, TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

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
  const canMutate = !isWorking && onSetRunsExcluded !== undefined && (excluded || inCurrentContext);
  const localChainActionCount =
    onSetRunsExcluded && inCurrentContext
      ? excluded
        ? (replyChainIndex?.excludedCountByRunId.get(id) ?? 0)
        : (replyChainIndex?.activeCountByRunId.get(id) ?? 0)
      : 0;
  const showChainAction =
    Boolean(onSetRunsExcluded && inCurrentContext) &&
    (hasOlderHistory === true || localChainActionCount > 1);
  const handleChainAction = () => {
    if (!canMutate || !showChainAction) return;
    onSetRunsExcluded([id], !excluded, { expandReplyChain: true });
  };
  const hideWhileWorking = !excluded && isWorking;
  return (
    <div
      className={
        excluded
          ? "flex items-center justify-center gap-2"
          : hideWhileWorking
            ? "pointer-events-none flex justify-center gap-1 opacity-0"
            : "flex justify-center gap-1 pointer-fine:opacity-0 group-hover/context:opacity-100 focus-within:opacity-100"
      }
      aria-hidden={hideWhileWorking ? true : undefined}
    >
      {excluded && <Badge>{gt`Excluded from context`}</Badge>}
      {onSetRunsExcluded && (excluded || inCurrentContext) && (
        <Button
          size="compact"
          variant="ghost"
          disabled={!canMutate}
          tabIndex={hideWhileWorking ? -1 : undefined}
          onClick={() => canMutate && onSetRunsExcluded([id], !excluded)}
        >
          {excluded ? gt`Restore to context` : gt`Exclude from context`}
        </Button>
      )}
      {showChainAction && (
        <Button
          size="compact"
          variant="ghost"
          disabled={!canMutate}
          tabIndex={hideWhileWorking ? -1 : undefined}
          onClick={handleChainAction}
        >
          {hasOlderHistory === true
            ? excluded
              ? gt`Restore reply chain`
              : gt`Exclude reply chain`
            : excluded
              ? gt`Restore reply chain (${localChainActionCount})`
              : gt`Exclude reply chain (${localChainActionCount})`}
        </Button>
      )}
    </div>
  );
}

export function ContextTurn({
  row,
  children,
}: {
  row: Extract<TimelineRow, { kind: "message" }>;
  children: ReactNode;
}) {
  const { excludedRunIds, onSetRunsExcluded, replyChainIndex } = use(TimelineRowCtx);
  const id = row.projectedItem?.item.runId ?? row.message.runId;
  const excluded = id ? (excludedRunIds?.has(id) ?? false) : false;
  const inCurrentContext = id ? (replyChainIndex?.sizeByRunId.has(id) ?? false) : false;
  const showActions = Boolean(id && (excluded || (onSetRunsExcluded && inCurrentContext)));
  return (
    <div className="group/context relative">
      <div className={excluded ? "opacity-50" : undefined}>{children}</div>
      {showActions && id ? (
        <ContextTurnActions id={id} excluded={excluded} inCurrentContext={inCurrentContext} />
      ) : null}
    </div>
  );
}
