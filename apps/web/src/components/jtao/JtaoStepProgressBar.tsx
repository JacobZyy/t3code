import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import type { NodeProgress, WorkItemProgress } from "./types";

function segmentClass(node: NodeProgress, item: WorkItemProgress): string {
  if (item.state === "merge_pending" && node.id === item.integrationNodeId) {
    return "bg-warning";
  }
  switch (node.status) {
    case "done":
      return "bg-success";
    case "active":
      return item.liveProcess ? "bg-primary" : "bg-primary/70";
    case "blocked":
    case "failed":
      return "bg-destructive";
    case "skipped":
      return "bg-muted-foreground/30";
    default:
      return "bg-sidebar-border";
  }
}

export function JtaoStepProgressBar(props: {
  readonly item: WorkItemProgress;
  readonly className?: string;
  readonly maxSegments?: number;
}) {
  const gt = useGT();
  const { item, className, maxSegments = 12 } = props;
  if (item.totalNodes <= 0) return null;

  const label = gt`Node progress ${{ done: item.doneNodes }}/${{ total: item.totalNodes }}`;
  const useSegments = item.nodes.length > 0 && item.nodes.length <= maxSegments;
  const pct = Math.round((item.doneNodes / item.totalNodes) * 100);

  if (useSegments) {
    return (
      <span aria-label={label} className={cn("flex h-1 shrink-0 items-center gap-0.5", className)}>
        {item.nodes.map((node) => (
          <span
            key={node.id}
            className={cn("h-full flex-1 rounded-full", segmentClass(node, item))}
          />
        ))}
      </span>
    );
  }

  return (
    <span
      aria-label={label}
      className={cn("h-1 shrink-0 overflow-hidden rounded-full bg-sidebar-border", className)}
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
  );
}
