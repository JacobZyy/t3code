import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { restrictToWindowEdges } from "@dnd-kit/modifiers";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  GitCommitHorizontalIcon,
  GripVerticalIcon,
  Loader2Icon,
  MessageSquarePlusIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  UploadIcon,
  XCircleIcon,
  ZapIcon,
} from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { JtaoDeliveryBadge } from "./JtaoDeliveryBadge";
import { JtaoQualityBadges } from "./JtaoQualityBadges";
import { JtaoStepProgressBar } from "./JtaoStepProgressBar";
import { LiveElapsed } from "./LiveElapsed";
import {
  STATE_META,
  effectiveStateLabel,
  findFocusNode,
  formatShortRelativeTime,
  resolveKanbanColumn,
  resolveKanbanDropAction,
  resolvePrimaryAction,
  workItemKey,
  type KanbanColumnId,
  type KanbanDropAction,
  type KanbanDropTargetId,
} from "./format";
import type { JtaoFilterKey, WorkItemActionKind, WorkItemProgress } from "./types";

const INITIAL_DONE_LIMIT = 20;

interface KanbanColumnSpec {
  readonly id: KanbanColumnId;
  readonly title: string;
  readonly dotClass: string;
  readonly emptyText: string;
}

const STANDARD_COLUMNS: readonly KanbanColumnSpec[] = [
  {
    id: "queue",
    title: msg("Queued"),
    dotClass: "bg-muted-foreground/50",
    emptyText: msg("No queued or paused work items"),
  },
  {
    id: "running",
    title: msg("Running"),
    dotClass: "bg-primary",
    emptyText: msg("Drag a queued or blocked work item here to start it."),
  },
  {
    id: "attention",
    title: msg("Needs attention"),
    dotClass: "bg-destructive",
    emptyText: msg("No blocked work items or conflicts"),
  },
  {
    id: "to_push",
    title: msg("Awaiting push"),
    dotClass: "bg-info",
    emptyText: msg("No merged commits awaiting push"),
  },
  {
    id: "done",
    title: msg("Completed"),
    dotClass: "bg-success",
    emptyText: msg("Drag a work item here from Awaiting push to push the primary branch."),
  },
];

const ARCHIVED_COLUMNS: readonly KanbanColumnSpec[] = [
  {
    id: "archived",
    title: msg("Archived"),
    dotClass: "bg-muted-foreground/45",
    emptyText: msg("No archived work items"),
  },
  {
    id: "done",
    title: msg("Restore to Completed"),
    dotClass: "bg-success",
    emptyText: msg("Drag an archived work item here to restore it."),
  },
];

function ActionIcon(props: { readonly kind: WorkItemActionKind }) {
  switch (props.kind) {
    case "pause":
      return <PauseIcon className="size-3" />;
    case "start_now":
      return <ZapIcon className="size-3" />;
    case "retry":
      return <RotateCcwIcon className="size-3" />;
    case "push":
      return <UploadIcon className="size-3" />;
    case "unarchive":
      return <ArchiveRestoreIcon className="size-3" />;
    default:
      return <PlayIcon className="size-3" />;
  }
}

function actionPillToneClass(
  tone: "primary" | "warning" | "destructive" | "info" | "neutral",
): string {
  switch (tone) {
    case "primary":
      return "border-primary/35 bg-primary/12 text-primary hover:bg-primary/20";
    case "warning":
      return "border-warning/35 bg-warning/14 text-warning-foreground hover:bg-warning/22";
    case "destructive":
      return "border-destructive/35 bg-destructive/14 text-destructive-foreground hover:bg-destructive/22";
    case "info":
      return "border-info/35 bg-info/14 text-info-foreground hover:bg-info/22";
    default:
      return "border-border bg-muted/60 text-foreground hover:bg-muted";
  }
}

function KanbanCardContextLine(props: {
  readonly item: WorkItemProgress;
  readonly columnId: KanbanColumnId;
}) {
  const gt = useGT();
  const { item, columnId } = props;
  const focusNode = findFocusNode(item);

  if (columnId === "attention") {
    const reason =
      item.integration?.summary ||
      focusNode?.retryReason ||
      focusNode?.lastFailureLabel ||
      item.statusLine;
    return (
      <div
        className={cn(
          "flex items-start gap-1.5 rounded-md border px-2 py-1 text-2xs leading-snug",
          item.state === "merge_pending"
            ? "border-warning/30 bg-warning/8 text-warning-foreground"
            : "border-destructive/30 bg-destructive/8 text-destructive-foreground",
        )}
      >
        <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" />
        <span className="line-clamp-2 min-w-0 flex-1">{reason}</span>
      </div>
    );
  }

  if (columnId === "running") {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/35 px-2 py-1 text-2xs">
        <span className="min-w-0 truncate text-foreground/90">
          {focusNode ? focusNode.title : item.statusLine}
        </span>
        {item.activeStartedAt ? (
          <LiveElapsed
            startedAt={item.activeStartedAt}
            active={item.liveProcess}
            className="shrink-0 font-mono font-medium tabular-nums text-primary"
          />
        ) : null}
      </div>
    );
  }

  if (columnId === "queue" && item.state === "waiting") {
    const unmetCount = (item.dependsOn ?? []).filter((dep) => !dep.satisfied).length;
    return (
      <div className="truncate text-2xs text-info-foreground">
        {unmetCount > 0
          ? gt`Waiting for upstream work items (${{ count: unmetCount }})`
          : gt`Waiting for dependencies`}
      </div>
    );
  }

  if ((columnId === "to_push" || columnId === "done") && item.commit) {
    return (
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <GitCommitHorizontalIcon className="size-3 shrink-0" />
        <span className="shrink-0 font-mono text-foreground/85">{item.commit.shortHash}</span>
        {item.commit.message ? (
          <span className="min-w-0 truncate">{item.commit.message}</span>
        ) : null}
      </div>
    );
  }

  if (item.statusLine && item.statusLine !== STATE_META[item.state].statusLine) {
    return <div className="truncate text-2xs text-muted-foreground">{item.statusLine}</div>;
  }

  return null;
}

interface DraggableKanbanCardProps {
  readonly item: WorkItemProgress;
  readonly columnId: KanbanColumnId;
  readonly showProjectBadge: boolean;
  readonly busy: boolean;
  readonly onSelectItem: (item: WorkItemProgress) => void;
  readonly onAction: (item: WorkItemProgress, action: WorkItemActionKind) => void;
  readonly onStartThread: (item: WorkItemProgress) => void;
}

function KanbanCardBody(props: {
  readonly item: WorkItemProgress;
  readonly columnId: KanbanColumnId;
  readonly showProjectBadge: boolean;
  readonly busy: boolean;
  readonly isOverlay?: boolean;
  readonly dropPreviewLabel?: string | null;
  readonly onSelectItem?: (item: WorkItemProgress) => void;
  readonly onAction?: (item: WorkItemProgress, action: WorkItemActionKind) => void;
  readonly onStartThread?: (item: WorkItemProgress) => void;
}) {
  const { item, columnId, showProjectBadge, busy, isOverlay, dropPreviewLabel } = props;
  const gt = useGT();
  const m = useMessages();
  const meta = STATE_META[item.state];
  const primaryAction = resolvePrimaryAction(item, m);
  const showStateBadge =
    columnId === "queue" ||
    columnId === "attention" ||
    (columnId === "done" && item.state === "cancelled");

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-1 text-2xs">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <GripVerticalIcon className="size-3 shrink-0 text-muted-foreground/50" />
          {showProjectBadge ? (
            <span className="max-w-20 truncate rounded border border-border/80 bg-muted/45 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
              {item.projectLabel}
            </span>
          ) : null}
          {showStateBadge ? (
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-3xs font-medium",
                meta.pillClass,
              )}
            >
              <span className={cn("size-1.5 rounded-full", meta.dotClass)} />
              <span>{effectiveStateLabel(item, m)}</span>
            </span>
          ) : null}
          <JtaoDeliveryBadge item={item} />
          <JtaoQualityBadges item={item} />
        </div>
        {dropPreviewLabel ? (
          <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-3xs font-medium text-primary">
            {dropPreviewLabel}
          </span>
        ) : (
          <span className="shrink-0 font-mono text-3xs tabular-nums text-muted-foreground">
            {formatShortRelativeTime(item.updatedAt, m)}
          </span>
        )}
      </div>

      <div className="line-clamp-2 text-xs leading-snug font-medium text-foreground">
        {item.title}
      </div>

      <KanbanCardContextLine item={item} columnId={columnId} />

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <JtaoStepProgressBar item={item} className="max-w-20 flex-1" />
          <span className="shrink-0 font-mono text-3xs tabular-nums text-muted-foreground">
            {item.doneNodes}/{item.totalNodes}
          </span>
        </div>

        {!isOverlay ? (
          <div
            className="flex shrink-0 items-center gap-1"
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <SharedTooltipTrigger
              side="top"
              label={gt`Start a thread from this work item`}
              render={
                <button
                  type="button"
                  aria-label={gt`Start a thread from work item ${{ title: item.title }}`}
                  onClick={() => props.onStartThread?.(item)}
                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded border border-border/80 bg-muted/40 text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                />
              }
            >
              <MessageSquarePlusIcon className="size-3" />
            </SharedTooltipTrigger>

            {primaryAction ? (
              <button
                type="button"
                disabled={busy || primaryAction.disabled}
                onClick={() => props.onAction?.(item, primaryAction.kind)}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1 rounded border px-2 text-3xs font-medium transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
                  actionPillToneClass(primaryAction.tone),
                )}
              >
                {busy ? (
                  <Loader2Icon className="size-3 animate-spin" />
                ) : (
                  <ActionIcon kind={primaryAction.kind} />
                )}
                <span>{primaryAction.compactLabel}</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DraggableKanbanCard(props: DraggableKanbanCardProps) {
  const itemKey = workItemKey(props.item.workspacePath, props.item.id);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: itemKey,
    data: { item: props.item },
  });

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      role="button"
      tabIndex={0}
      data-testid={`jtao-kanban-card-${props.item.id}`}
      onClick={() => props.onSelectItem(props.item)}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          props.onSelectItem(props.item);
        }
      }}
      className={cn(
        "cursor-grab rounded-lg border border-border/75 bg-card p-2.5 text-left shadow-2xs transition-colors select-none hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing",
        isDragging && "opacity-35",
      )}
    >
      <KanbanCardBody
        item={props.item}
        columnId={props.columnId}
        showProjectBadge={props.showProjectBadge}
        busy={props.busy}
        onSelectItem={props.onSelectItem}
        onAction={props.onAction}
        onStartThread={props.onStartThread}
      />
    </div>
  );
}

interface KanbanColumnProps {
  readonly spec: KanbanColumnSpec;
  readonly items: readonly WorkItemProgress[];
  readonly activeDragItem: WorkItemProgress | null;
  readonly dropAction: KanbanDropAction | null;
  readonly showProjectBadge: boolean;
  readonly busyKeys: ReadonlySet<string>;
  readonly showAllDone: boolean;
  readonly onToggleShowAllDone: () => void;
  readonly onSelectItem: (item: WorkItemProgress) => void;
  readonly onAction: (item: WorkItemProgress, action: WorkItemActionKind) => void;
  readonly onStartThread: (item: WorkItemProgress) => void;
}

function KanbanColumn(props: KanbanColumnProps) {
  const m = useMessages();
  const title = m(props.spec.title);
  const { setNodeRef, isOver } = useDroppable({
    id: props.spec.id,
  });

  const isSourceColumn =
    props.activeDragItem !== null && resolveKanbanColumn(props.activeDragItem) === props.spec.id;
  const isInvalidTarget =
    props.activeDragItem !== null && !isSourceColumn && props.dropAction === null;

  const isDoneColumn = props.spec.id === "done";
  const displayItems =
    isDoneColumn && !props.showAllDone ? props.items.slice(0, INITIAL_DONE_LIMIT) : props.items;
  const hiddenCount = props.items.length - displayItems.length;

  return (
    <section
      ref={setNodeRef}
      data-testid={`jtao-kanban-col-${props.spec.id}`}
      aria-label={title}
      className={cn(
        "flex h-full min-h-0 flex-1 flex-col rounded-xl border transition-colors",
        props.dropAction && isOver
          ? "border-primary bg-primary/8 ring-1 ring-inset ring-primary/35"
          : props.dropAction
            ? "border-primary/45 bg-primary/4"
            : "border-border/75 bg-muted/20",
        isInvalidTarget && "opacity-55",
      )}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", props.spec.dotClass)} aria-hidden />
          <h2 className="truncate text-xs font-semibold text-foreground">{title}</h2>
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs leading-none tabular-nums text-muted-foreground">
            {props.items.length}
          </span>
        </div>

        {props.dropAction ? (
          <span
            className={cn(
              "shrink-0 rounded px-1.5 py-0.5 text-3xs font-medium",
              isOver ? "bg-primary text-primary-foreground" : "bg-primary/14 text-primary",
            )}
          >
            <T>
              Drop · <Var>{m(props.dropAction.label)}</Var>
            </T>
          </span>
        ) : null}
      </header>

      {/* Keep the card and drop targets on the same scroll ancestor during horizontal drags. */}
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-2 p-2",
          isSourceColumn ? "overflow-hidden" : "overflow-y-auto",
        )}
      >
        {displayItems.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/60 p-4 text-center text-2xs leading-relaxed text-muted-foreground">
            {m(props.spec.emptyText)}
          </div>
        ) : (
          displayItems.map((item) => {
            const key = workItemKey(item.workspacePath, item.id);
            return (
              <DraggableKanbanCard
                key={key}
                item={item}
                columnId={props.spec.id}
                showProjectBadge={props.showProjectBadge}
                busy={props.busyKeys.has(key)}
                onSelectItem={props.onSelectItem}
                onAction={props.onAction}
                onStartThread={props.onStartThread}
              />
            );
          })
        )}

        {hiddenCount > 0 ? (
          <div className="pt-1 text-center">
            <Button type="button" size="xs" variant="outline" onClick={props.onToggleShowAllDone}>
              <T>
                Show <Var>{hiddenCount}</Var> more
              </T>
            </Button>
          </div>
        ) : isDoneColumn && props.showAllDone && props.items.length > INITIAL_DONE_LIMIT ? (
          <div className="pt-1 text-center">
            <Button type="button" size="xs" variant="ghost" onClick={props.onToggleShowAllDone}>
              <T>Hide older work items</T>
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ContextualDropDockZone(props: {
  readonly id: "archive" | "cancel";
  readonly label: string;
  readonly destructive?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: props.id });

  return (
    <div
      ref={setNodeRef}
      data-testid={`jtao-kanban-drop-${props.id}`}
      className={cn(
        "flex flex-1 items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-2 text-xs font-medium transition-colors",
        props.destructive
          ? isOver
            ? "border-destructive bg-destructive/14 text-destructive-foreground"
            : "border-destructive/40 bg-destructive/6 text-destructive-foreground/85"
          : isOver
            ? "border-primary bg-primary/14 text-primary"
            : "border-border bg-card/80 text-muted-foreground",
      )}
    >
      {props.destructive ? (
        <XCircleIcon className="size-3.5" />
      ) : (
        <ArchiveIcon className="size-3.5" />
      )}
      <span>{props.label}</span>
    </div>
  );
}

export interface JtaoKanbanBoardProps {
  readonly items: readonly WorkItemProgress[];
  readonly activeFilter: JtaoFilterKey;
  readonly showProjectBadge: boolean;
  readonly busyKeys: ReadonlySet<string>;
  readonly onSelectItem: (item: WorkItemProgress) => void;
  readonly onAction: (item: WorkItemProgress, action: WorkItemActionKind) => void;
  readonly onStartThread: (item: WorkItemProgress) => void;
}

export const JtaoKanbanBoard = memo(function JtaoKanbanBoard({
  items,
  activeFilter,
  showProjectBadge,
  busyKeys,
  onSelectItem,
  onAction,
  onStartThread,
}: JtaoKanbanBoardProps) {
  const m = useMessages();
  const gt = useGT();
  const [activeDragKey, setActiveDragKey] = useState<string | null>(null);
  const [overTargetId, setOverTargetId] = useState<KanbanDropTargetId | null>(null);
  const [pendingCancelItem, setPendingCancelItem] = useState<WorkItemProgress | null>(null);
  const [showAllDone, setShowAllDone] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  );

  const itemsByKey = new Map<string, WorkItemProgress>();
  const buckets: Record<KanbanColumnId, WorkItemProgress[]> = {
    queue: [],
    running: [],
    attention: [],
    to_push: [],
    done: [],
    archived: [],
  };

  for (const item of items) {
    const key = workItemKey(item.workspacePath, item.id);
    itemsByKey.set(key, item);
    buckets[resolveKanbanColumn(item)].push(item);
  }

  const columns = activeFilter === "archived" ? ARCHIVED_COLUMNS : STANDARD_COLUMNS;
  const scrollArea = useRef<HTMLDivElement>(null);
  const filteredColumn =
    activeFilter === "all" ? -1 : columns.findIndex((column) => buckets[column.id].length > 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the matching column without moving the other drag targets
  useLayoutEffect(() => {
    if (filteredColumn < 0) return;
    scrollArea.current?.children[filteredColumn]?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [filteredColumn]);

  const activeDragItem = activeDragKey ? (itemsByKey.get(activeDragKey) ?? null) : null;
  const activeHoverAction =
    activeDragItem && overTargetId ? resolveKanbanDropAction(activeDragItem, overTargetId) : null;

  const canDropArchive =
    activeDragItem !== null && resolveKanbanDropAction(activeDragItem, "archive") !== null;
  const canDropCancel =
    activeDragItem !== null && resolveKanbanDropAction(activeDragItem, "cancel") !== null;

  const handleDragStart = (event: DragStartEvent) => {
    setActiveDragKey(String(event.active.id));
    setOverTargetId(null);
  };

  const handleDragOver = (event: DragOverEvent) => {
    const overId = event.over?.id;
    setOverTargetId(overId ? (String(overId) as KanbanDropTargetId) : null);
  };

  const handleDragCancel = () => {
    setActiveDragKey(null);
    setOverTargetId(null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const dragged = itemsByKey.get(String(event.active.id)) ?? null;
    const overId = event.over?.id ? (String(event.over.id) as KanbanDropTargetId) : null;
    setActiveDragKey(null);
    setOverTargetId(null);

    if (!dragged || !overId) return;
    const dropAction = resolveKanbanDropAction(dragged, overId);
    if (!dropAction) return;

    if (dropAction.needsConfirm) {
      setPendingCancelItem(dragged);
      return;
    }

    onAction(dragged, dropAction.action);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      autoScroll={{ threshold: { x: 0.05, y: 0.2 } }}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragCancel={handleDragCancel}
      onDragEnd={handleDragEnd}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {pendingCancelItem ? (
          <div
            role="alert"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive/8 px-3.5 py-2 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2 text-destructive-foreground">
              <XCircleIcon className="size-4 shrink-0" />
              <span className="truncate font-medium">
                <T>
                  Cancel “<Var>{pendingCancelItem.title}</Var>”? This stops all scheduled runs for
                  this work item.
                </T>
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="destructive"
                onClick={() => {
                  const target = pendingCancelItem;
                  setPendingCancelItem(null);
                  onAction(target, "cancel");
                }}
              >
                <T>Confirm cancellation</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setPendingCancelItem(null)}
              >
                <T>Cancel</T>
              </Button>
            </div>
          </div>
        ) : null}

        <div
          ref={scrollArea}
          className={cn(
            "flex min-h-0 flex-1 gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]",
            activeFilter === "archived" ? "*:min-w-44" : "*:min-w-[20.75rem]",
          )}
        >
          {columns.map((spec) => {
            const dropAction = activeDragItem
              ? resolveKanbanDropAction(activeDragItem, spec.id)
              : null;
            return (
              <KanbanColumn
                key={spec.id}
                spec={spec}
                items={buckets[spec.id]}
                activeDragItem={activeDragItem}
                dropAction={dropAction}
                showProjectBadge={showProjectBadge}
                busyKeys={busyKeys}
                showAllDone={showAllDone}
                onToggleShowAllDone={() => setShowAllDone((prev) => !prev)}
                onSelectItem={onSelectItem}
                onAction={onAction}
                onStartThread={onStartThread}
              />
            );
          })}
        </div>

        {canDropArchive || canDropCancel ? (
          <div className="flex shrink-0 items-center gap-3">
            {canDropArchive ? (
              <ContextualDropDockZone id="archive" label={gt`Drop to archive work item`} />
            ) : null}
            {canDropCancel ? (
              <ContextualDropDockZone
                id="cancel"
                label={gt`Drop to cancel work item`}
                destructive
              />
            ) : null}
          </div>
        ) : null}
      </div>

      <DragOverlay
        className="pointer-events-none"
        dropAnimation={null}
        modifiers={[restrictToWindowEdges]}
      >
        {activeDragItem ? (
          <div className="rounded-lg border border-primary/50 bg-card p-2.5 shadow-lg">
            <KanbanCardBody
              item={activeDragItem}
              columnId={resolveKanbanColumn(activeDragItem)}
              showProjectBadge={showProjectBadge}
              busy={false}
              isOverlay
              dropPreviewLabel={activeHoverAction ? m(activeHoverAction.label) : null}
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
});
