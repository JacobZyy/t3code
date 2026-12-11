import { Loader2Icon, PauseIcon, PlayIcon, RotateCcwIcon, UploadIcon, ZapIcon } from "lucide-react";
import { memo, type KeyboardEvent, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { JtaoDeliveryBadge } from "./JtaoDeliveryBadge";
import { JtaoStepProgressBar } from "./JtaoStepProgressBar";
import { LiveElapsed } from "./LiveElapsed";
import {
  STATE_META,
  effectiveStateLabel,
  isDonePushed,
  isDoneToPush,
  resolvePrimaryAction,
} from "./format";
import type { WorkItemActionKind, WorkItemProgress } from "./types";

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

function resolveStateTextClass(item: WorkItemProgress): string {
  if (item.state === "blocked") return "font-medium text-destructive-foreground";
  if (item.state === "merge_pending") return "font-medium text-warning-foreground";
  if (item.state === "running") return "font-medium text-primary";
  if (item.state === "waiting") return "text-info-foreground";
  if (isDoneToPush(item)) return "font-medium text-info-foreground";
  if (isDonePushed(item)) return "text-success-foreground";
  if (item.state === "paused") return "text-warning-foreground";
  return "text-secondary-label";
}

function resolveStateText(item: WorkItemProgress): string {
  if (item.state === "blocked") return effectiveStateLabel(item);
  if (item.state === "merge_pending") return "待合入";
  if (item.state === "running") return "执行中";
  if (item.state === "waiting") return "等待依赖";
  if (isDoneToPush(item)) return "待推送";
  if (isDonePushed(item)) return "已推送";
  if (item.state === "paused") return "已暂停";
  return STATE_META[item.state].shortLabel;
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
  const stateTextClass = resolveStateTextClass(item);
  const stateText = resolveStateText(item);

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
    <li className="list-none py-0.5 [content-visibility:auto] [contain-intrinsic-size:auto_4.25rem]">
      <div
        role="button"
        tabIndex={0}
        aria-current={selected ? "page" : undefined}
        data-testid="jtao-sidebar-card"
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
        <div className="relative z-10 px-(--sidebar-row-content-inset) py-1.5">
          {/* Row 1: semantic status dot + title (max 2 lines) + hover-only quick action */}
          <div className="relative flex min-w-0 items-start gap-2">
            <span
              aria-hidden
              className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", meta.dotClass)}
            />
            <span
              className={cn(
                "min-w-0 flex-1 line-clamp-2 text-sm leading-snug font-medium",
                dimmed && !selected && "font-normal text-secondary-label",
              )}
            >
              {item.title}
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
                      "absolute top-0 right-0 inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-2xs font-medium shadow-xs transition-opacity outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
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
          </div>

          {/* Row 2: segmented step bar + fraction + concise state signal */}
          <div className="mt-1.5 flex h-4 min-w-0 items-center gap-2 pl-3.5 text-xs">
            <JtaoStepProgressBar item={item} className="w-16" />

            <span className="shrink-0 font-mono text-2xs tabular-nums text-secondary-label">
              {item.doneNodes}/{item.totalNodes}
            </span>

            <span
              className={cn(
                "ml-auto inline-flex min-w-0 items-center gap-1 truncate text-2xs",
                stateTextClass,
              )}
            >
              <span className="truncate">{stateText}</span>
              <JtaoDeliveryBadge item={item} />
              {item.state === "running" && item.activeStartedAt ? (
                <LiveElapsed
                  startedAt={item.activeStartedAt}
                  active={item.liveProcess}
                  prefix="· "
                  className="shrink-0 font-mono tabular-nums"
                />
              ) : null}
            </span>
          </div>
        </div>
      </div>
    </li>
  );
});
