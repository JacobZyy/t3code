import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  Loader2Icon,
  MessageSquarePlusIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  UploadIcon,
  XCircleIcon,
  ZapIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { DialogHeader, DialogTitle } from "../../ui/dialog";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../../ui/menu";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { JtaoDeliveryBadge } from "../JtaoDeliveryBadge";
import { JtaoQualityBadges } from "../JtaoQualityBadges";
import {
  STATE_META,
  buildRuntimeSummaryText,
  effectiveStateLabel,
  type PrimaryActionSpec,
} from "../format";
import { refreshJtaoOverview } from "../jtaoStore";
import type { WorkItemActionKind, WorkItemProgress } from "../types";
import type { DetailCopy } from "./DetailCopyButton";

interface ActionProps {
  readonly item: WorkItemProgress;
  readonly busy: boolean;
  readonly onAction: (action: WorkItemActionKind) => void;
  readonly copy: DetailCopy;
}

function ActionIcon({ kind }: { readonly kind: WorkItemActionKind }) {
  switch (kind) {
    case "pause":
      return <PauseIcon />;
    case "start_now":
      return <ZapIcon />;
    case "retry":
      return <RotateCcwIcon />;
    case "push":
      return <UploadIcon />;
    default:
      return <PlayIcon />;
  }
}

function MoreActions({ item, busy, onAction, copy }: ActionProps) {
  const gt = useGT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const terminal = item.state === "done" || item.state === "cancelled";
  const { commit } = item;
  const worktreePath = item.worktreePath || item.integration?.worktreePath;

  return (
    <>
      <Menu>
        <MenuTrigger
          ref={trigger}
          render={<Button size="icon-xs" variant="ghost" aria-label={gt`More actions`} />}
        >
          <MoreHorizontalIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => copy.onCopy("menuId", "workItemId", item.id)}>
            <MenuItemLabel>
              <T>Copy work item ID</T>
            </MenuItemLabel>
          </MenuItem>
          <MenuItem
            onClick={() =>
              copy.onCopy("menuSummary", gt`Run summary`, buildRuntimeSummaryText(item))
            }
          >
            <MenuItemLabel>
              <T>Copy run summary</T>
            </MenuItemLabel>
          </MenuItem>
          {commit && (
            <MenuItem onClick={() => copy.onCopy("menuCommit", gt`Commit hash`, commit.hash)}>
              <MenuItemLabel>
                <T>Copy full commit hash</T>
              </MenuItemLabel>
            </MenuItem>
          )}
          {worktreePath && (
            <MenuItem onClick={() => copy.onCopy("menuWorktree", gt`Worktree path`, worktreePath)}>
              <MenuItemLabel>
                <T>Copy worktree path</T>
              </MenuItemLabel>
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem onClick={() => void refreshJtaoOverview()}>
            <MenuItemLabel>
              <T>Refresh status</T>
            </MenuItemLabel>
          </MenuItem>
          {terminal ? (
            <MenuItem
              disabled={busy}
              onClick={() => onAction(item.archived ? "unarchive" : "archive")}
            >
              {item.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
              <MenuItemLabel>{item.archived ? gt`Unarchive` : gt`Archive work item`}</MenuItemLabel>
            </MenuItem>
          ) : (
            <MenuItem variant="destructive" disabled={busy} onClick={() => setConfirmCancel(true)}>
              <XCircleIcon />
              <MenuItemLabel>
                <T>Cancel run</T>
              </MenuItemLabel>
            </MenuItem>
          )}
        </MenuPopup>
      </Menu>
      {!terminal && (
        <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
          <AlertDialogPopup finalFocus={trigger}>
            <AlertDialogHeader>
              <AlertDialogTitle>
                <T>Cancel run</T>
              </AlertDialogTitle>
              <AlertDialogDescription>
                <T>
                  Cancel “<Var>{item.title}</Var>”? This stops all scheduled runs for this work
                  item.
                </T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <AlertDialogClose
                render={<Button variant="destructive" />}
                disabled={busy}
                onClick={() => onAction("cancel")}
              >
                <T>Confirm cancellation</T>
              </AlertDialogClose>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      )}
    </>
  );
}

export function DetailHeader({
  primaryAction,
  onStartThread,
  ...actions
}: ActionProps & {
  readonly primaryAction: PrimaryActionSpec | null;
  readonly onStartThread: () => void;
}) {
  const m = useMessages();
  const { item, busy, onAction } = actions;
  const state = STATE_META[item.state];
  return (
    <DialogHeader className="shrink-0">
      <div className="flex min-w-0 items-start gap-1.5 pe-6 sm:gap-2 sm:pe-8">
        <span
          className={cn(
            "mt-0.5 inline-flex max-w-[35%] shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs font-medium wrap-anywhere sm:gap-1.5 sm:px-2 sm:text-xs",
            state.pillClass,
          )}
        >
          <span className={cn("size-1.5 shrink-0 rounded-full", state.dotClass)} />
          {effectiveStateLabel(item, m)}
        </span>
        <DialogTitle className="max-h-[3lh] min-w-0 overflow-y-auto">{item.title}</DialogTitle>
        <SharedTooltipTrigger
          label={item.projectLabel}
          render={
            <span className="mt-0.5 max-w-1/5 shrink-0 truncate rounded border border-border/80 bg-muted/50 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground sm:max-w-1/4" />
          }
        >
          {item.projectLabel}
        </SharedTooltipTrigger>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {primaryAction && (
          <Button
            size="xs-multiline"
            aria-label={primaryAction.label}
            disabled={busy || primaryAction.disabled}
            onClick={() => onAction(primaryAction.kind)}
          >
            {busy ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <ActionIcon kind={primaryAction.kind} />
            )}
            <span className="hidden sm:inline">{primaryAction.label}</span>
            <span className="sm:hidden">{primaryAction.compactLabel}</span>
          </Button>
        )}
        <Button size="xs-multiline" variant="outline" onClick={onStartThread}>
          <MessageSquarePlusIcon />
          <T>Start thread</T>
        </Button>
        <MoreActions {...actions} />
        <JtaoDeliveryBadge item={item} />
        <JtaoQualityBadges item={item} />
      </div>
    </DialogHeader>
  );
}
