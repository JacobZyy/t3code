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
import { msg, T, useGT, useMessages } from "gt-react";
import {
  CheckCircle2Icon,
  CircleHelpIcon,
  ClipboardCheckIcon,
  CloudDownloadIcon,
  GripVerticalIcon,
  InboxIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  WrenchIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { parseTimestampDate } from "../../timestampFormat";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { syncBugs } from "./bugApi";
import { refreshBugOverview, useBugOverview } from "./bugStore";
import type { BugCard, BugColumnStatus } from "./bugTypes";
import { BugConfigDrawer } from "./BugConfigDrawer";
import { BugDetailDialog } from "./BugDetailDialog";
import { BugIssueLink, BugWorkItemLinks } from "./BugLinks";
import { BugResolveDialog } from "./BugResolveDialog";
import { useStartBugThread } from "./useT3JtaoBridge";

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
] as const;

type BugDialog = { kind: "detail" | "resolve"; id: string };

function isResolvable(card: BugCard) {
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
  canResolve,
  onOpenDialog,
  onStartThread,
}: {
  readonly card: BugCard;
  readonly focused: boolean;
  readonly canResolve: boolean;
  readonly onOpenDialog: (dialog: BugDialog) => void;
  readonly onStartThread: (card: BugCard) => void;
}) {
  const gt = useGT();
  const headingId = useId();
  const retry = card.externalSyncStatus === "sync_failed";
  const canDrag = canResolve && card.columnStatus !== "resolved" && isResolvable(card);
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: card.id,
    disabled: !canDrag,
  });
  const summary = card.triageSummary || card.description;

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
        <div className="relative min-w-0 space-y-1.5 wrap-anywhere">
          <h3
            id={headingId}
            className="pt-0.5 text-sm leading-snug [--inline-button-text-align:start] [--inline-button-white-space:normal]"
            ref={focused ? revealLinkedBug : undefined}
            tabIndex={focused ? -1 : undefined}
          >
            <InlineButton
              aria-haspopup="dialog"
              onClick={() => onOpenDialog({ kind: "detail", id: card.id })}
            >
              <span className="after:absolute after:inset-0">{card.title}</span>
            </InlineButton>
          </h3>
          {summary && <p className="line-clamp-3 text-xs text-muted-foreground">{summary}</p>}
        </div>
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
      {(card.meegleWorkItemId || card.meegleUrl) && (
        <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <BugIssueLink card={card} />
        </div>
      )}
      {card.columnStatus === "needs_human" && card.decisionQuestions.length > 0 && (
        <ul className="list-disc space-y-1 ps-4 text-xs wrap-anywhere text-muted-foreground">
          {Array.from(new Set(card.decisionQuestions), (question) => (
            <li key={question}>{question}</li>
          ))}
        </ul>
      )}
      {card.columnStatus === "out_of_scope" &&
        card.boundaryReason &&
        card.boundaryReason !== summary && (
          <p className="line-clamp-3 text-xs wrap-anywhere text-muted-foreground">
            {card.boundaryReason}
          </p>
        )}
      {card.externalSyncStatus === "syncing" && (
        <Badge variant="info">
          <T>Syncing to Feishu</T>
        </Badge>
      )}
      {retry && (
        <div className="space-y-1">
          <Badge variant="error">
            <T>Feishu sync failed</T>
          </Badge>
          <p className="text-xs wrap-anywhere text-destructive-foreground">
            {card.externalSyncError}
          </p>
        </div>
      )}
      <BugWorkItemLinks card={card} />
      {(card.columnStatus !== "resolved" || (retry && canResolve)) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {card.columnStatus !== "resolved" && (
            <Button variant="ghost" size="xs-multiline" onClick={() => onStartThread(card)}>
              <MessageSquarePlusIcon aria-hidden />
              <T>Intervene in a T3 thread</T>
            </Button>
          )}
          {canResolve && (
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
  canResolve,
  onOpenDialog,
  onStartThread,
}: {
  readonly column: (typeof COLUMNS)[number];
  readonly cards: readonly BugCard[];
  readonly focusedBugId: string | undefined;
  readonly canResolve: boolean;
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
            canResolve={canResolve}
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
  const { snapshot, error } = useBugOverview();
  const startBugThread = useStartBugThread();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<BugDialog | null>(null);
  const [syncing, setSyncing] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const cards = snapshot?.cards;
  const { pollIntervalMinutes, nextPollAt } = snapshot?.health.meegle ?? {};
  const nextSync = nextPollAt && parseTimestampDate(nextPollAt)?.toTimeString().slice(0, 5);
  const draggedCard = cards?.find((card) => card.id === draggingId);
  const selectedCard = cards?.find((card) => card.id === dialog?.id);
  const sourceColumn = COLUMNS.find((column) => column.id === selectedCard?.columnStatus);
  const buckets: Record<BugColumnStatus, BugCard[]> = {
    triaging: [],
    fixing: [],
    needs_human: [],
    out_of_scope: [],
    pending_verify: [],
    resolved: [],
  };
  for (const card of cards ?? []) buckets[card.columnStatus].push(card);

  async function refreshBoard() {
    try {
      await refreshBugOverview();
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not refresh the bug board`,
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  async function syncBoard() {
    if (!canOperate || syncing) return;
    setSyncing(true);
    try {
      const { summary } = await syncBugs();
      await refreshBoard();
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

  function handleDrop({ active, over }: DragEndEvent) {
    setDraggingId(null);
    if (!canOperate || dialog || over?.id !== "resolved") return;
    const card = cards?.find((candidate) => candidate.id === active.id);
    if (card && card.columnStatus !== "resolved" && isResolvable(card)) {
      setDialog({ kind: "resolve", id: card.id });
    }
  }

  return (
    <>
      <WorkspacePageHeader
        electron={isElectron}
        className="@container justify-between border-b border-border"
      >
        <h1 className="truncate text-sm font-semibold">
          <T>Bug board</T>
        </h1>
        <div className="flex items-center gap-2 [-webkit-app-region:no-drag] @max-[360px]:gap-1.5">
          {pollIntervalMinutes !== undefined && (
            <span
              role="status"
              className="text-end text-xs leading-tight text-muted-foreground tabular-nums"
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
            onClick={() => void refreshBoard()}
          >
            <RefreshCwIcon aria-hidden />
          </Button>
          <BugConfigDrawer
            health={error ? undefined : snapshot?.health.lark}
            canOperate={canOperate}
            onSaved={() => void refreshBoard()}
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
        {snapshot && focusedBugId && !cards?.some((card) => card.id === focusedBugId) && (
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
            <div className="min-h-0 flex-1 overflow-x-auto">
              <div className="grid h-full grid-cols-[repeat(6,minmax(12rem,1fr))] gap-2.5">
                {COLUMNS.map((column) => (
                  <BugBoardColumn
                    key={column.id}
                    column={column}
                    cards={buckets[column.id]}
                    focusedBugId={focusedBugId}
                    canResolve={canOperate}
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
            canResolve={canOperate && isResolvable(selectedCard)}
            onClose={() => setDialog(null)}
            onResolve={() => setDialog({ kind: "resolve", id: selectedCard.id })}
            onStartThread={(card) => {
              setDialog(null);
              void startBugThread(card, snapshot.projects);
            }}
          />
        )}
        {dialog?.kind === "resolve" && selectedCard && sourceColumn && (
          <BugResolveDialog
            key={`${selectedCard.id}:${selectedCard.meegleProjectKey}`}
            card={selectedCard}
            cachedFields={snapshot?.resolveFieldsByProject?.[selectedCard.meegleProjectKey]}
            sourceColumnLabel={m(sourceColumn.label)}
            canResolve={canOperate && isResolvable(selectedCard)}
            onClose={() => setDialog(null)}
            onResolved={() => {
              setDialog(null);
              void refreshBoard();
            }}
          />
        )}
      </div>
    </>
  );
}
