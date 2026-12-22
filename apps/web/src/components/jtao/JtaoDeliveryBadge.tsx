import { useMessages } from "gt-react";

import { Badge } from "../ui/badge";
import { formatDeliveryModeLabel, isMergeAndPushDelivery } from "./format";
import type { WorkItemProgress } from "./types";

export function JtaoDeliveryBadge({ item }: { readonly item: WorkItemProgress }) {
  const m = useMessages();
  if (isMergeAndPushDelivery(item)) return null;

  return (
    <Badge size="sm" variant="secondary" title={item.deliveryRef}>
      {formatDeliveryModeLabel(item.deliveryMode, m)}
    </Badge>
  );
}
