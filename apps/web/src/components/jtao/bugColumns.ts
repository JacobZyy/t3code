import { msg } from "gt-react";
import {
  InboxIcon,
  WrenchIcon,
  CircleHelpIcon,
  ShieldAlertIcon,
  ClipboardCheckIcon,
  CheckCircle2Icon,
  HandHelpingIcon,
} from "lucide-react";
import type { BugCard } from "./bugTypes";
export const COLUMNS = [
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
  { id: "assist", label: msg("Can assist"), icon: HandHelpingIcon, tone: "text-info-foreground" },
] as const;

export function boardColumn(card: BugCard) {
  return card.assistOnly ? "assist" : card.columnStatus;
}

export type BugDialog = { kind: "detail" | "resolve"; id: string };

export function isResolvable(card: BugCard) {
  if (card.assistOnly) return false;
  return (
    card.externalSyncStatus === "sync_failed" ||
    (card.columnStatus !== "resolved" && card.externalSyncStatus !== "syncing")
  );
}

export function bugColumnLabel(card: BugCard) {
  return (COLUMNS.find((column) => column.id === boardColumn(card)) ?? COLUMNS[0]).label;
}
