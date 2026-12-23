import { fileBasename } from "@t3tools/shared/path";
import { useGT } from "gt-react";
import { HardDriveIcon } from "lucide-react";
import { useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import {
  AlertDialog,
  AlertDialogPopup,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { forceRemoveJtaoWorktree, isJtaoApiError, pruneWorktrees } from "./api";
import { copyTextSafe } from "./format";
import { refreshJtaoOverview, useWorktreeHealth } from "./jtaoStore";
import type { JtaoWorktreeSkipItem, WorktreeHealth, WorktreePruneResult } from "./types";
import { worktreeReason } from "./worktreeReason";

function Breakdown({ health }: { readonly health: WorktreeHealth }) {
  const gt = useGT();
  const repos = new Map<string, number>();
  for (const tree of health.worktrees ?? []) {
    repos.set(tree.workspacePath, (repos.get(tree.workspacePath) ?? 0) + tree.bytes);
  }
  return (
    <>
      <div>{gt`Worktrees (${{ count: health.worktreeCount }}) use ${{ size: formatBytes(health.worktreeBytes) }}`}</div>
      {[...repos]
        .sort((a, b) => b[1] - a[1])
        .map(([path, bytes]) => (
          <div key={path} className="flex justify-between gap-2">
            <span className="font-mono">{path}</span>
            <span className="shrink-0 tabular-nums">{formatBytes(bytes)}</span>
          </div>
        ))}
      {health.errors?.map((message) => (
        <div key={message}>{message}</div>
      ))}
    </>
  );
}

function HealthSummary({ health }: { readonly health: WorktreeHealth | undefined }) {
  const gt = useGT();
  let tone = "text-muted-foreground";
  let label = gt`Worktree disk usage`;
  if (health?.status === "critical") {
    tone = "text-destructive-foreground";
    label = gt`Critically low disk space`;
  } else if (health?.status === "warning") {
    tone = "text-warning-foreground";
    label = gt`Low disk space`;
  }
  return (
    <>
      <span className={tone}>
        <HardDriveIcon className="mr-1 inline size-3.5" />
        {label}
      </span>
      {health && health.totalBytes > 0 && (
        <span>{gt`${{ free: formatBytes(health.freeBytes) }} free of ${{ total: formatBytes(health.totalBytes) }}`}</span>
      )}
      {health?.refreshing && <span>{gt`Scanning…`}</span>}
    </>
  );
}

function WorktreeContext({ item }: { readonly item: JtaoWorktreeSkipItem }) {
  const gt = useGT();
  const {
    workspacePath,
    workItemTitle,
    workItemId,
    head,
    integratedCommit,
    primaryBranch,
    integratedBranch,
    bytes,
    path,
    ignoredFiles,
  } = item;
  const commit = head || integratedCommit;
  return (
    <div className="space-y-1 wrap-anywhere">
      <div className="flex flex-wrap gap-x-3">
        <strong>{fileBasename(workspacePath) || workspacePath}</strong>
        <span>{workItemTitle || workItemId}</span>
        {bytes !== undefined && <span>{formatBytes(bytes)}</span>}
      </div>
      <div className="flex flex-wrap gap-x-3 text-muted-foreground">
        {commit && <code>{commit.slice(0, 8)}</code>}
        {primaryBranch && <span>{gt`Primary branch: ${{ branch: primaryBranch }}`}</span>}
        {integratedBranch && <span>{gt`Integrated into: ${{ branch: integratedBranch }}`}</span>}
      </div>
      {path && <div className="font-mono text-muted-foreground">{path}</div>}
      {ignoredFiles?.slice(0, 3).map((file) => (
        <div key={file} className="font-mono">
          {file}
        </div>
      ))}
    </div>
  );
}

function canDelete(item: JtaoWorktreeSkipItem): item is JtaoWorktreeSkipItem & {
  path: string;
  head: string;
  runId: string;
  workItemId: string;
} {
  return !!(item.canForceRemove && item.path && item.head && item.runId && item.workItemId);
}

type ViewWorkItem = (workspacePath: string, id: string) => void;

function PruneDetails({
  result,
  busy,
  onViewWorkItem,
  onDelete,
}: {
  readonly result: WorktreePruneResult;
  readonly busy: boolean;
  readonly onViewWorkItem: ViewWorkItem;
  readonly onDelete: ((item: JtaoWorktreeSkipItem) => void) | undefined;
}) {
  const gt = useGT();
  async function copyPath(path: string) {
    const ok = await copyTextSafe(path);
    toastManager.add({
      type: ok ? "success" : "error",
      title: ok ? gt`Path copied` : gt`Could not copy path`,
    });
  }

  return (
    <>
      <div>{gt`Removed ${{ count: result.removed }} worktrees and freed ${{ size: formatBytes(result.freedBytes) }}`}</div>
      {result.errors?.map(({ workspacePath, path, code, detail }) => (
        <div
          role="alert"
          key={JSON.stringify([workspacePath, path, code, detail])}
          className="text-destructive-foreground"
        >
          <strong>{worktreeReason(gt, code).title}</strong> · {path || workspacePath}
          <div>{detail}</div>
        </div>
      ))}
      {result.skipped.length > 0 && <strong>{gt`Skipped`}</strong>}
      {result.skipped.map((item) => {
        const { title, explanation } = worktreeReason(gt, item.reason);
        const { workspacePath, workItemId, path } = item;
        return (
          <article
            key={JSON.stringify([workspacePath, workItemId, item.runId, item.nodeId, path])}
            className="space-y-1 border-t py-2"
          >
            <strong>{title}</strong>
            <p className="text-muted-foreground">{explanation}</p>
            <WorktreeContext item={item} />
            <div className="flex flex-wrap gap-1">
              {workItemId && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => onViewWorkItem(workspacePath, workItemId)}
                >{gt`View work item`}</Button>
              )}
              {path && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void copyPath(path)}
                >{gt`Copy path`}</Button>
              )}
              {onDelete && canDelete(item) && (
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => onDelete(item)}
                >{gt`Force delete…`}</Button>
              )}
            </div>
          </article>
        );
      })}
    </>
  );
}

export function JtaoWorktreeHealthBar({
  health: snapshot,
  open,
  onOpenChange,
  canOperate,
  onViewWorkItem,
}: {
  readonly health: WorktreeHealth | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly canOperate: boolean;
  readonly onViewWorkItem: ViewWorkItem;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<JtaoWorktreeSkipItem>();
  const [refusal, setRefusal] = useState<string>();
  const [result, setResult] = useState<WorktreePruneResult>();
  const { health, error } = useWorktreeHealth(open, busy, snapshot);
  const reason = refusal ? worktreeReason(gt, refusal) : undefined;
  const critical = health?.status === "critical";
  const warning = health?.status === "warning";
  if (!open && !warning && !critical) return null;

  async function remove() {
    if (busy || !canOperate || !selected || !canDelete(selected)) return;
    setBusy(true);
    setRefusal(undefined);
    const { workspacePath, workItemId, runId, nodeId, path, head } = selected;
    try {
      const removed = await forceRemoveJtaoWorktree({
        workspacePath,
        workItemId,
        runId,
        ...(nodeId ? { nodeId } : {}),
        path,
        expectedHead: head,
        confirm: true,
      });
      setResult(
        (current) =>
          current && { ...current, skipped: current.skipped.filter((item) => item !== selected) },
      );
      setSelected(undefined);
      toastManager.add({
        type: "success",
        title: gt`Worktree deleted. Freed ${{ size: formatBytes(removed.freedBytes) }}.`,
      });
      void refreshJtaoOverview();
    } catch (cause) {
      setRefusal(isJtaoApiError(cause) && cause.code ? cause.code : "");
    }
    setBusy(false);
  }

  async function prune(stripStale: boolean) {
    if (busy || !canOperate) return;
    setBusy(true);
    try {
      const next = await pruneWorktrees(stripStale);
      setResult(next);
      onOpenChange(true);
      toastManager.add({
        type: next.errors?.length ? "error" : "success",
        title: gt`Removed ${{ count: next.removed }} worktrees and freed ${{ size: formatBytes(next.freedBytes) }}`,
        description: gt`Stripped artifacts from ${{ count: next.strippedCount }} worktrees. Skipped ${{ skipped: next.skipped.length }}.`,
      });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not prune worktrees`,
        description: String(cause),
      });
    }
    setBusy(false);
  }

  return (
    <section
      aria-label={gt`Worktree disk usage`}
      className="mx-5 mt-2 shrink-0 rounded-md border bg-card px-3 py-1 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <HealthSummary health={health} />
        <div className="ml-auto flex flex-wrap gap-1">
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={open}
            onClick={() => onOpenChange(!open)}
          >
            {open ? gt`Hide details` : gt`Details`}
          </Button>
          {canOperate && health && (
            <>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void prune(false)}
              >{gt`Safe prune (all workspaces)`}</Button>
              {open && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void prune(true)}
                >{gt`Prune all and strip stale artifacts`}</Button>
              )}
            </>
          )}
        </div>
      </div>
      {open && (
        <div className="max-h-[40dvh] space-y-2 overflow-y-auto py-2 wrap-anywhere">
          {error && <div>{error}</div>}
          {health && health.status !== "pending" && <Breakdown health={health} />}
          {result && (
            <PruneDetails
              result={result}
              busy={busy}
              onViewWorkItem={onViewWorkItem}
              onDelete={
                canOperate
                  ? (item) => {
                      setRefusal(undefined);
                      setSelected(item);
                    }
                  : undefined
              }
            />
          )}
        </div>
      )}
      {selected && canOperate && (
        <AlertDialog
          open
          onOpenChange={(next) => {
            if (!next && !busy) setSelected(undefined);
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{gt`Force delete this worktree?`}</AlertDialogTitle>
              <AlertDialogDescription>{gt`This permanently deletes the worktree and its local files. Uncommitted changes and unique commits may be lost.`}</AlertDialogDescription>
              <WorktreeContext item={selected} />
              {refusal !== undefined && (
                <div role="alert" className="text-destructive-foreground">
                  <strong>{gt`Could not delete worktree`}</strong>
                  {reason && (
                    <div>
                      {reason.title} · {reason.explanation}
                    </div>
                  )}
                </div>
              )}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogAction
                variant="outline"
                disabled={busy}
                onClick={() => setSelected(undefined)}
              >{gt`Cancel`}</AlertDialogAction>
              <Button
                variant="destructive"
                disabled={busy || refusal !== undefined}
                onClick={() => void remove()}
              >{gt`Force delete`}</Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      )}
    </section>
  );
}
