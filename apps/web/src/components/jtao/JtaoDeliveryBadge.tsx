import { T } from "gt-react";
import { GitBranchIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import type { WorkItemProgress } from "./types";

export function JtaoDeliveryBadge({ item }: { readonly item: WorkItemProgress }) {
  if (item.deliveryMode !== "branch_release") return null;

  const ready = item.deliveryState === "ready_for_release";
  return (
    <Badge size="sm" variant={ready ? "info" : "secondary"} title={item.deliveryRef}>
      <GitBranchIcon className="size-3" aria-hidden />
      {ready ? <T>Ready for release</T> : <T>Branch release</T>}
    </Badge>
  );
}
