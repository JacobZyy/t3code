import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCorners,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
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
import { memo, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { JtaoDeliveryBadge } from "./JtaoDeliveryBadge";
import { JtaoStepProgressBar } from "./JtaoStepProgressBar";
import { LiveElapsed } from "./LiveElapsed";
import {
  STATE_META,
  effectiveStateLabel,
  findFocusNode,
  formatRelativeTimeZh,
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
    title: "待处理",
    dotClass: "bg-muted-foreground/50",
    emptyText: "暂无待启动或暂停的工单",
  },
  {
    id: "running",
    title: "执行中",
    dotClass: "bg-primary",
    emptyText: "拖拽待处理或阻塞工单到此处即可启动",
  },
  {
    id: "attention",
    title: "需介入",
    dotClass: "bg-destructive",
    emptyText: "当前无阻塞或冲突工单",
  },
  {
    id: "to_push",
    title: "待推送",
    dotClass: "bg-info",
    emptyText: "暂无已合入待推送的提交",
  },
  {
    id: "done",
    title: "已完成",
    dotClass: "bg-success",
    emptyText: "将待推送工单拖入此处即可推送主分支",
  },
];

const ARCHIVED_COLUMNS: readonly KanbanColumnSpec[] = [
  {
    id: "archived",
    title: "已归档",
    dotClass: "bg-muted-foreground/45",
    emptyText: "暂无已归档工单",
  },
  {
    id: "done",
    title: "恢复到已完成",
    dotClass: "bg-success",
    emptyText: "拖拽已归档工单到此处以取消归档",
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
        {unmetCount > 0 ? `等待 ${unmetCount} 个上游工单完成` : "等待前置依赖就绪"}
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

  if (item.statusLine && item.statusLine !== STATE_META[item.state].label) {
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
  const meta = STATE_META[item.state];
  const primaryAction = resolvePrimaryAction(item);
  const showStateBadge =
    columnId === "queue" ||
    columnId === "attention" ||
    (columnId === "done" && item.state === "cancelled");

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-1 text-2xs">
        <div className="flex min-w-0 items-center gap-1">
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
              <span>{effectiveStateLabel(item)}</span>
            </span>
          ) : null}
          <JtaoDeliveryBadge item={item} />
        </div>
        {dropPreviewLabel ? (
          <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-3xs font-medium text-primary">
            {dropPreviewLabel}
          </span>
        ) : (
          <span className="shrink-0 font-mono text-3xs tabular-nums text-muted-foreground">
            {formatRelativeTimeZh(item.updatedAt)}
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
              label="用此工单发起会话"
              render={
                <button
                  type="button"
                  aria-label={`用工单 ${item.title} 发起会话`}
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
      aria-label={props.spec.title}
      className={cn(
        "flex h-full min-h-0 min-w-44 flex-1 flex-col rounded-xl border transition-colors",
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
          <h2 className="truncate text-xs font-semibold text-foreground">{props.spec.title}</h2>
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
            松开 · {props.dropAction.label}
          </span>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {displayItems.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/60 p-4 text-center text-2xs leading-relaxed text-muted-foreground">
            {props.spec.emptyText}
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
              展开其余 {hiddenCount} 单
            </Button>
          </div>
        ) : isDoneColumn && props.showAllDone && props.items.length > INITIAL_DONE_LIMIT ? (
          <div className="pt-1 text-center">
            <Button type="button" size="xs" variant="ghost" onClick={props.onToggleShowAllDone}>
              收起历史工单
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
      <span>松开以{props.label}</span>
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
      collisionDetection={closestCorners}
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
                确认终止工单「{pendingCancelItem.title}」？终止后将停止调度执行。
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
                确认终止
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setPendingCancelItem(null)}
              >
                取消
              </Button>
            </div>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]">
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
            {canDropArchive ? <ContextualDropDockZone id="archive" label="归档工单" /> : null}
            {canDropCancel ? (
              <ContextualDropDockZone id="cancel" label="终止工单" destructive />
            ) : null}
          </div>
        ) : null}
      </div>

      <DragOverlay dropAnimation={null}>
        {activeDragItem ? (
          <div className="w-56 rounded-lg border border-primary/50 bg-card p-2.5 shadow-lg">
            <KanbanCardBody
              item={activeDragItem}
              columnId={resolveKanbanColumn(activeDragItem)}
              showProjectBadge={showProjectBadge}
              busy={false}
              isOverlay
              dropPreviewLabel={activeHoverAction?.label ?? null}
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
});
