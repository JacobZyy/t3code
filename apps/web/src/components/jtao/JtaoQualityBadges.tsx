import { useMessages } from "gt-react";

import { Badge } from "../ui/badge";
import { formatQualityBadges } from "./format";
import type { WorkItemProgress } from "./types";

export function JtaoQualityBadges({ item }: { readonly item: WorkItemProgress }) {
  const m = useMessages();
  return formatQualityBadges(item, m).map(({ label, variant }) => (
    <Badge key={label} size="sm" variant={variant}>
      {label}
    </Badge>
  ));
}
