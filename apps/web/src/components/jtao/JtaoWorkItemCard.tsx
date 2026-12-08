import {
  Loader2Icon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  UploadIcon,
  ZapIcon,
} from "lucide-react";
import { memo, type KeyboardEvent, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { LiveElapsed } from "./LiveElapsed";
import {
  STATE_META,
  effectiveStateLabel,
  formatRelativeTimeZh,
  isDonePushed,
  isDoneToPush,
  resolvePrimaryAction,
} from "./format";
import type { NodeProgress, WorkItemActionKind, WorkItemProgress } from "./types";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function segmentClass(node: NodeProgress, item: WorkItemProgress): string {
  if (item.state === "merge_pending" && node.id === item.integrationNodeId) {
    return "bg-warning";
  }
  switch (node.status) {
    case "done":
      return "bg-success";
    case "active":
      return item.liveProcess ? "bg-primary animate-pulse" : "bg-primary/70";
    case "blocked":
    case "failed":
      return "bg-destructive";
    case "skipped":
      return "bg-muted-foreground/30";
    default:
      return "bg-sidebar-border";
  }
}

function QuickActionIcon(props: { readonly kind: WorkItemActionKind }) {
  switch (props.kind) {
    case "pause":
      return <PauseIcon className="size-3" />;
    case "start_now":
      return <ZapIcon className="size-3" />;
    case "retry":
      return <RotateCcwIcon className="size-3" />;
    case "push":
      return <UploadIcon className="size-3" />;
    default:
      return <PlayIcon className="size-3" />;
  }
}

function resolveBottomMeta(item: WorkItemProgress): { readonly label: string; readonly className: string } {
  if (item.state === "blocked") {
    return {
      label: effectiveStateLabel(item),
      className: "text-destructive-foreground font-medium",
    };
  }
  if (item.state === "merge_pending") {
    return { label: "待合入", className: "text-warning-foreground font-medium" };
  }
  if (item.state === "running") {
    return {
      label: item.activeNodeId ? `执行 ${item.activeNodeId}` : "执行中",
      className: "text-primary font-mono",
    };
  }
  if (item.state === "waiting") {
    const depCount = item.dependsOn?.filter((d) => !d.satisfied).length ?? 0;
    return {
      label: depCount > 0 ? `等 ${depCount} 个依赖` : "等待依赖",
      className: "text-info-foreground",
    };
  }
  if (isDoneToPush(item)) {
    return { label: "待推送", className: "text-info-foreground font-medium" };
  }
  if (isDonePushed(item)) {
    return { label: "已推送", className: "text-success-foreground" };
  }
  if (item.state === "paused") {
    return { label: "已暂停", className: "text-warning-foreground" };
  }
  return { label: STATE_META[item.state].shortLabel, className: "text-secondary-label" };
}

export interface JtaoWorkItemCardProps {
  readonly item: WorkItemProgress;
  readonly selected: boolean;
  readonly busy: boolean;
  readonly dimmed?: boolean;
  readonly onSelect: (item: WorkItemProgress) => void;
  readonly onAction: (item: WorkItemProgress, action: WorkItemActionKind) => void;
}

export const JtaoWorkItemCard = memo(function JtaoWorkItemCard({
  item,
  selected,
  busy,
  dimmed = false,
  onSelect,
  onAction,
}: JtaoWorkItemCardProps) {
  const meta = STATE_META[item.state];
  const primaryAction = resolvePrimaryAction(item);
  const bottomMeta = resolveBottomMeta(item);
  const useSegments = item.nodes.length > 0 && item.nodes.length <= 12;
  const pct = item.totalNodes > 0 ? Math.round((item.doneNodes / item.totalNodes) * 100) : 0;
  const hasRetries = item.nodes.some((n) => n.retryCount > 0);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(item);
    }
  };

  const handleQuickAction = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!primaryAction || busy || primaryAction.disabled) return;
    onAction(item, primaryAction.kind);
  };

  return (
    <li className="list-none py-0.5 [content-visibility:auto] [contain-intrinsic-size:auto_4.75rem]">
      <div
        role="button"
        tabIndex={0}
        aria-current={selected ? "page" : undefined}
        data-testid="jtao-sidebar-card"
        title={`${item.projectLabel} · ${item.title}\n${item.statusLine}`}
        onClick={() => onSelect(item)}
        onKeyDown={handleKeyDown}
        className={cn(
          "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selected
            ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
            : dimmed
              ? "text-sidebar-muted-foreground/80 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
        )}
      >
        <div className="relative z-10 px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)">
          {/* Top line: project label + time / hover quick action (matches T3 sidebar-row-card) */}
          <div className="flex h-4.5 min-w-0 items-center gap-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate text-secondary-label">
              {item.projectLabel}
            </span>
            {hasRetries && item.state !== "done" ? (
              <span className="shrink-0 font-mono text-[10px] text-warning-foreground">重试</span>
            ) : null}
            <span className="relative ml-auto flex h-4.5 shrink-0 items-center justify-end">
              <span
                className={cn(
                  "text-xs tabular-nums text-secondary-label transition-opacity",
                  primaryAction &&
                    !busy &&
                    "group-any-hover/sidebar-row:opacity-0 group-focus-within/sidebar-row:opacity-0",
                )}
              >
                {item.state === "running" && item.activeStartedAt ? (
                  <LiveElapsed
                    startedAt={item.activeStartedAt}
                    active={item.liveProcess}
                    className="font-mono text-[11px] text-primary"
                  />
                ) : (
                  formatRelativeTimeZh(item.updatedAt)
                )}
              </span>

              {primaryAction ? (
                <SharedTooltipTrigger
                  side="right"
                  label={primaryAction.label}
                  render={
                    <button
                      type="button"
                      disabled={busy || primaryAction.disabled}
                      aria-label={primaryAction.label}
                      onClick={handleQuickAction}
                      className={cn(
                        "absolute right-0 inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-opacity outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                        busy
                          ? "opacity-100 text-muted-foreground"
                          : "pointer-events-none opacity-0 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100",
                        "bg-sidebar-control-surface text-sidebar-foreground hover:bg-accent",
                      )}
                    />
                  }
                >
                  {busy ? (
                    <Loader2Icon className="size-3 animate-spin" />
                  ) : (
                    <QuickActionIcon kind={primaryAction.kind} />
                  )}
                  <span className="leading-none">{primaryAction.compactLabel}</span>
                </SharedTooltipTrigger>
              ) : null}
            </span>
          </div>

          {/* Middle line: status dot + title */}
          <div className="mt-0.5 flex h-5 min-w-0 items-center gap-1.5">
            <span className="relative inline-flex size-2 shrink-0 items-center justify-center" aria-hidden>
              {meta.pulse && item.liveProcess ? (
                <span className={cn("absolute inset-0 rounded-full opacity-70 animate-ping", meta.dotClass)} />
              ) : null}
              <span className={cn("relative size-1.5 rounded-full", meta.dotClass)} />
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm leading-5 font-medium",
                dimmed && !selected && "font-normal text-secondary-label",
              )}
            >
              {item.title}
            </span>
          </div>

          {/* Bottom line: mini progress segments + node fraction + concise state signal */}
          <div className="mt-1 flex h-4 min-w-0 items-center gap-2 text-xs">
            {item.totalNodes > 0 ? (
              useSegments ? (
                <span
                  aria-label={`节点进度 ${item.doneNodes}/${item.totalNodes}`}
                  className="flex h-1 w-14 shrink-0 items-center gap-0.5"
                >
                  {item.nodes.map((node) => (
                    <span
                      key={node.id}
                      className={cn("h-full flex-1 rounded-full", segmentClass(node, item))}
                    />
                  ))}
                </span>
              ) : (
                <span
                  aria-label={`节点进度 ${item.doneNodes}/${item.totalNodes}`}
                  className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-sidebar-border"
                >
                  <span
                    className={cn(
                      "block h-full rounded-full transition-[width]",
                      item.state === "blocked"
                        ? "bg-destructive"
                        : item.state === "done"
                          ? "bg-success"
                          : "bg-primary",
                    )}
                    style={{ width: `${pct}%` }}
                  />
                </span>
              )
            ) : null}

            <span className="shrink-0 font-mono text-[11px] tabular-nums text-secondary-label">
              {item.doneNodes}/{item.totalNodes}
            </span>

            <span className={cn("ml-auto min-w-0 truncate text-[11px]", bottomMeta.className)}>
              {bottomMeta.label}
            </span>
          </div>
        </div>
      </div>
    </li>
  );
});
