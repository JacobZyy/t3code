import { T, useMessages } from "gt-react";
import { GitBranchIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { formatDeliveryModeLabel, isMergeAndPushDelivery } from "./format";
import type { WorkItemProgress } from "./types";

export function JtaoDeliveryBadge({ item }: { readonly item: WorkItemProgress }) {
  const m = useMessages();
  if (isMergeAndPushDelivery(item)) return null;

  const branchRelease = item.deliveryMode === "branch_release";
  const ready = branchRelease && item.deliveryState === "ready_for_release";
  return (
    <Badge size="sm" variant={ready ? "info" : "secondary"} title={item.deliveryRef}>
      {branchRelease && <GitBranchIcon className="size-3" aria-hidden />}
      {ready ? <T>Ready for release</T> : formatDeliveryModeLabel(item.deliveryMode, m)}
    </Badge>
  );
}
