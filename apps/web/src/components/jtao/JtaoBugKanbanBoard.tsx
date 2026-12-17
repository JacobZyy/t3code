import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  CheckCircle2Icon,
  CircleHelpIcon,
  ClipboardCheckIcon,
  CloudDownloadIcon,
  GripVerticalIcon,
  HandHelpingIcon,
  InboxIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  WrenchIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { parseTimestampDate } from "../../timestampFormat";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { dispatchBugFix, syncBugs } from "./bugApi";
import { useBugStories } from "./bugStories";
import type { BugCard, BugColumnStatus } from "./bugTypes";
import { BugConfigDrawer } from "./BugConfigDrawer";
import { BugDetailDialog, canDispatchSoloFix } from "./BugDetailDialog";
import { BugIssueLink, BugLinks } from "./BugLinks";
import { BugResolveDialog } from "./BugResolveDialog";
import { parseJtaoRouteSearch } from "./routeState";
import { refreshBugBoard, useStartBugThread } from "./useT3JtaoBridge";

const COLUMNS = [
  { id: "triaging", label: msg("New / Triaging"), icon: InboxIcon, tone: "text-muted-foreground" },
  { id: "fixing", label: msg("Auto-fixing"), icon: WrenchIcon, tone: "text-info-foreground" },
  {
    id: "needs_human",
    label: msg("Needs my input"),
    icon: CircleHelpIcon,
    tone: "text-warning-foreground",
  },
  {
    id: "out_of_scope",
    label: msg("Outside ownership"),
    icon: ShieldAlertIcon,
    tone: "text-destructive-foreground",
  },
  {
    id: "pending_verify",
    label: msg("Awaiting my retest"),
    icon: ClipboardCheckIcon,
    tone: "text-warning-foreground",
  },
  {
    id: "resolved",
    label: msg("Resolved"),
    icon: CheckCircle2Icon,
    tone: "text-success-foreground",
  },
  { id: "assist", label: msg("Can assist"), icon: HandHelpingIcon, tone: "text-info-foreground" },
] as const;

function boardColumn(card: BugCard) {
  return card.assistOnly ? "assist" : card.columnStatus;
}

type BugDialog = { kind: "detail" | "resolve"; id: string };

function isResolvable(card: BugCard) {
  if (card.assistOnly) return false;
  return (
    card.externalSyncStatus === "sync_failed" ||
    (card.columnStatus !== "resolved" && card.externalSyncStatus !== "syncing")
  );
}

function revealLinkedBug(heading: HTMLHeadingElement | null) {
  heading?.scrollIntoView({ block: "nearest", inline: "nearest" });
  heading?.focus({ preventScroll: true });
}

function BugBoardCard({
  card,
  focused,
  canOperate,
  dispatching,
  onDispatchFix,
  onOpenDialog,
  onStartThread,
}: {
  readonly card: BugCard;
  readonly focused: boolean;
  readonly canOperate: boolean;
  readonly dispatching: boolean;
  readonly onDispatchFix: (card: BugCard) => void;
  readonly onOpenDialog: (dialog: BugDialog) => void;
  readonly onStartThread: (card: BugCard) => void;
}) {
  const gt = useGT();
  const headingId = useId();
  const retry = card.externalSyncStatus === "sync_failed";
  const canDrag = canOperate && card.columnStatus !== "resolved" && isResolvable(card);
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: card.id,
    disabled: !canDrag,
  });

  return (
    <article
      ref={setNodeRef}
      aria-labelledby={headingId}
      className={cn(
        "space-y-2 rounded-lg border border-border bg-card p-2.5 text-card-foreground",
        focused && "border-primary ring-1 ring-primary/30",
        isDragging && "opacity-40",
      )}
    >
      <div className="flex items-start justify-between gap-1">
        <h3
          id={headingId}
          className="min-w-0 pt-0.5 text-sm leading-snug wrap-anywhere [--inline-button-text-align:start] [--inline-button-white-space:normal]"
          ref={focused ? revealLinkedBug : undefined}
          tabIndex={focused ? -1 : undefined}
        >
          <InlineButton
            aria-haspopup="dialog"
            onClick={() => onOpenDialog({ kind: "detail", id: card.id })}
          >
            {card.title}
          </InlineButton>
        </h3>
        {canDrag && (
          <div className="shrink-0 touch-none">
            <Button
              ref={setActivatorNodeRef}
              variant="ghost-muted"
              size="icon-xs"
              {...attributes}
              {...listeners}
              aria-label={gt`Move bug`}
            >
              <GripVerticalIcon aria-hidden />
            </Button>
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground empty:hidden">
        <BugIssueLink card={card} />
        {card.externalSyncStatus === "syncing" && (
          <Badge variant="info">
            <T>Syncing to Feishu</T>
          </Badge>
        )}
        {retry && (
          <Badge variant="error">
            <T>Feishu sync failed</T>
          </Badge>
        )}
      </div>
      {card.assistOnly && (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {gt`Current operators`}: {card.currentOperatorNames?.join(", ") || gt`Unknown`}
        </p>
      )}
      <BugLinks card={card} canOperate={canOperate} />
      {(card.columnStatus !== "resolved" || (retry && canOperate)) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {card.columnStatus !== "resolved" && (
            <Button variant="ghost" size="xs-multiline" onClick={() => onStartThread(card)}>
              <MessageSquarePlusIcon aria-hidden />
              {card.assistOnly ? <T>Help analyze</T> : <T>Intervene in a T3 thread</T>}
            </Button>
          )}
          {canOperate && canDispatchSoloFix(card) && (
            <Button
              variant="outline"
              size="xs-multiline"
              disabled={dispatching}
              aria-busy={dispatching}
              onClick={() => onDispatchFix(card)}
            >
              {dispatching ? <Spinner aria-hidden /> : <WrenchIcon aria-hidden />}
              <T>Dispatch Solo</T>
            </Button>
          )}
          {canOperate && (
            <Button
              variant="outline"
              size="xs-multiline"
              disabled={!isResolvable(card)}
              onClick={() => onOpenDialog({ kind: "resolve", id: card.id })}
            >
              {retry ? <T>Retry Feishu sync</T> : <T>Resolve</T>}
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

function BugBoardColumn({
  column,
  cards,
  focusedBugId,
  canOperate,
  dispatchingIds,
  onDispatchFix,
  onOpenDialog,
  onStartThread,
}: {
  readonly column: (typeof COLUMNS)[number];
  readonly cards: readonly BugCard[];
  readonly focusedBugId: string | undefined;
  readonly canOperate: boolean;
  readonly dispatchingIds: ReadonlySet<string>;
  readonly onDispatchFix: (card: BugCard) => void;
  readonly onOpenDialog: (dialog: BugDialog) => void;
  readonly onStartThread: (card: BugCard) => void;
}) {
  const m = useMessages();
  const headingId = useId();
  const { setNodeRef, isOver } = useDroppable({
    id: column.id,
    disabled: column.id !== "resolved",
  });

  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      className={cn(
        "flex min-h-0 flex-col rounded-xl border border-border bg-muted/25",
        isOver && "border-primary bg-primary/5",
      )}
    >
      <div className="flex min-h-14 shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <column.icon className={cn("size-4 shrink-0", column.tone)} aria-hidden />
        <h2 id={headingId} className="min-w-0 flex-1 text-xs font-semibold wrap-anywhere">
          {m(column.label)}
        </h2>
        <Badge size="sm" variant="secondary">
          {cards.length}
        </Badge>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
        {cards.map((card) => (
          <BugBoardCard
            key={card.id}
            card={card}
            focused={focusedBugId === card.id}
            canOperate={canOperate && !card.assistOnly}
            dispatching={dispatchingIds.has(card.id)}
            onDispatchFix={onDispatchFix}
            onOpenDialog={onOpenDialog}
            onStartThread={onStartThread}
          />
        ))}
        {cards.length === 0 && (
          <p className="px-1 py-2 text-center text-xs text-muted-foreground">
            <T>No bugs</T>
          </p>
        )}
      </div>
    </section>
  );
}

export function JtaoBugKanbanBoard({
  focusedBugId,
  canOperate,
}: {
  readonly focusedBugId: string | undefined;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { snapshot, error, selected, active, mode, story } = useBugStories();
  const startBugThread = useStartBugThread(canOperate);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<BugDialog | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [dispatchingIds, setDispatchingIds] = useState<ReadonlySet<string>>(() => new Set());
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const cards = selected.cards;
  const selectedKey = selected.key;
  const persistSelection =
    mode === "bugs" &&
    snapshot !== null &&
    (active.length > 0 || Boolean(story) || Boolean(selected.project?.archived));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pin the initial board in the URL so an incoming event can't switch stories.
  useEffect(() => {
    if (!persistSelection || selectedKey === story) return;
    void navigate({
      to: "/jtao",
      replace: true,
      search: (previous) => parseJtaoRouteSearch({ ...previous, mode: "bugs", story: selectedKey }),
    });
  }, [persistSelection, selectedKey, story, navigate]);
  const { pollIntervalMinutes, nextPollAt } = snapshot?.health.meegle ?? {};
  const nextSync = nextPollAt && parseTimestampDate(nextPollAt)?.toTimeString().slice(0, 5);
  const draggedCard = cards.find((card) => card.id === draggingId);
  const selectedCard = cards.find((card) => card.id === dialog?.id);
  if (dialog && (!selectedCard || (dialog.kind === "resolve" && selectedCard.assistOnly)))
    setDialog(null);
  const sourceColumn = COLUMNS.find(
    (column) => selectedCard && column.id === boardColumn(selectedCard),
  );
  const buckets: Record<BugColumnStatus | "assist", BugCard[]> = {
    assist: [],
    triaging: [],
    fixing: [],
    needs_human: [],
    out_of_scope: [],
    pending_verify: [],
    resolved: [],
  };
  for (const card of cards) buckets[boardColumn(card)].push(card);

  async function syncBoard() {
    if (!canOperate || syncing) return;
    setSyncing(true);
    try {
      const { summary } = await syncBugs();
      await refreshBugBoard();
      const { created, updated, unchanged, errors } = summary;
      const [firstError] = errors;
      if (firstError) {
        toastManager.add({
          type: "warning",
          title: gt`Bug sync completed with errors`,
          description: firstError.error,
        });
      } else {
        toastManager.add({
          type: "success",
          title: gt`Bugs synced`,
          description: gt`Created ${{ created }} · Updated ${{ updated }} · Unchanged ${{ unchanged }}`,
        });
      }
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not sync bugs`,
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
    setSyncing(false);
  }

  async function dispatchFix(card: BugCard) {
    if (!canOperate || card.assistOnly || dispatchingIds.has(card.id)) return false;
    setDispatchingIds((current) => new Set(current).add(card.id));
    let dispatched = false;
    try {
      await dispatchBugFix({ bugId: card.id });
      await refreshBugBoard();
      toastManager.add({
        type: "success",
        title: gt`Solo fix dispatched`,
        description: card.title,
      });
      dispatched = true;
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not dispatch Solo fix`,
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
    setDispatchingIds((current) => {
      const next = new Set(current);
      next.delete(card.id);
      return next;
    });
    return dispatched;
  }

  function handleDrop({ active, over }: DragEndEvent) {
    setDraggingId(null);
    if (!canOperate || dialog || over?.id !== "resolved") return;
    const card = cards.find((candidate) => candidate.id === active.id);
    if (card && card.columnStatus !== "resolved" && isResolvable(card)) {
      setDialog({ kind: "resolve", id: card.id });
    }
  }

  return (
    <>
      <WorkspacePageHeader
        electron={isElectron}
        className="@container justify-between border-b border-border max-sm:gap-2"
      >
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-semibold">
            <span className="not-last:text-muted-foreground not-last:@max-[580px]:sr-only">
              <T>Bug board</T>
            </span>
            {snapshot && (active.length > 0 || selectedKey !== "all") && (
              <span>
                <span className="mx-2 text-muted-foreground @max-[580px]:hidden" aria-hidden>
                  /
                </span>
                {selected.name}
              </span>
            )}
          </h1>
          {selected.project?.archived && (
            <Badge variant="secondary" size="sm">{gt`Archived`}</Badge>
          )}
        </div>
        <div className="flex items-center gap-2 [-webkit-app-region:no-drag] @max-[360px]:gap-1.5">
          {pollIntervalMinutes !== undefined && (
            <span
              role="status"
              className="text-end text-xs leading-tight text-muted-foreground tabular-nums @max-[270px]:max-w-14 @max-[270px]:text-2xs"
            >
              {pollIntervalMinutes === 0
                ? gt`Auto-sync off`
                : nextSync
                  ? gt`Next sync ${{ time: nextSync }}`
                  : gt`Auto-sync on`}
            </span>
          )}
          {canOperate && (
            <Button
              variant="outline"
              size="sm"
              disabled={syncing}
              aria-busy={syncing}
              onClick={() => void syncBoard()}
            >
              {syncing ? <Spinner aria-hidden /> : <CloudDownloadIcon aria-hidden />}
              <span className="@max-[480px]:sr-only">
                <T>Sync bugs</T>
              </span>
            </Button>
          )}
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={gt`Refresh bug board`}
            onClick={() => void refreshBugBoard()}
          >
            <RefreshCwIcon aria-hidden />
          </Button>
          <BugConfigDrawer
            health={error ? undefined : snapshot?.health.lark}
            canOperate={canOperate}
            onSaved={() => void refreshBugBoard()}
          />
        </div>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 sm:p-4">
        {error && (
          <Alert variant="warning" size="compact">
            <AlertTitle>
              <T>Bug board connection interrupted</T>
            </AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {snapshot && focusedBugId && !cards.some((card) => card.id === focusedBugId) && (
          <Alert variant="warning" size="compact">
            <AlertDescription>
              <T>The linked bug could not be found.</T>
            </AlertDescription>
          </Alert>
        )}
        {snapshot ? (
          <DndContext
            sensors={sensors}
            collisionDetection={(args) =>
              args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args)
            }
            onDragStart={({ active }) => setDraggingId(String(active.id))}
            onDragCancel={() => setDraggingId(null)}
            onDragEnd={handleDrop}
          >
            <div key={selectedKey} className="min-h-0 flex-1 overflow-x-auto">
              <div className="grid h-full grid-cols-[repeat(7,minmax(20rem,1fr))] gap-2.5">
                {COLUMNS.map((column) => (
                  <BugBoardColumn
                    key={column.id}
                    column={column}
                    cards={buckets[column.id]}
                    focusedBugId={focusedBugId}
                    canOperate={canOperate}
                    dispatchingIds={dispatchingIds}
                    onDispatchFix={(card) => void dispatchFix(card)}
                    onOpenDialog={setDialog}
                    onStartThread={(card) => void startBugThread(card, snapshot.projects)}
                  />
                ))}
              </div>
            </div>
            <DragOverlay className="pointer-events-none" dropAnimation={null}>
              {draggedCard && (
                <div className="rounded-lg border border-primary bg-card p-3 text-sm font-medium wrap-anywhere shadow-lg">
                  {draggedCard.title}
                </div>
              )}
            </DragOverlay>
          </DndContext>
        ) : (
          !error && (
            <div
              className="grid flex-1 place-items-center"
              role="status"
              aria-label={gt`Loading bug board`}
            >
              <Spinner />
            </div>
          )
        )}
        {dialog?.kind === "detail" && selectedCard && sourceColumn && snapshot && (
          <BugDetailDialog
            key={selectedCard.id}
            card={selectedCard}
            projects={snapshot.projects}
            sourceColumnLabel={m(sourceColumn.label)}
            canOperate={canOperate && !selectedCard.assistOnly}
            canResolve={canOperate && isResolvable(selectedCard)}
            dispatching={dispatchingIds.has(selectedCard.id)}
            onClose={() => setDialog(null)}
            onDispatchFix={dispatchFix}
            onResolve={() => setDialog({ kind: "resolve", id: selectedCard.id })}
            onStartThread={(card) => {
              setDialog(null);
              void startBugThread(card, snapshot.projects);
            }}
          />
        )}
        {dialog?.kind === "resolve" && selectedCard && !selectedCard.assistOnly && sourceColumn && (
          <BugResolveDialog
            key={`${selectedCard.id}:${selectedCard.meegleProjectKey}`}
            card={selectedCard}
            cachedFields={snapshot?.resolveFieldsByProject?.[selectedCard.meegleProjectKey]}
            sourceColumnLabel={m(sourceColumn.label)}
            canResolve={canOperate && isResolvable(selectedCard)}
            onClose={() => setDialog(null)}
            onResolved={() => {
              setDialog(null);
              void refreshBugBoard();
            }}
          />
        )}
      </div>
    </>
  );
}
