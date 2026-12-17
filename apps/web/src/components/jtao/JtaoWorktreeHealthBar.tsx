import { useGT } from "gt-react";
import { HardDriveIcon } from "lucide-react";
import { useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { pruneWorktrees } from "./api";
import { useWorktreeHealth } from "./jtaoStore";
import type { WorktreeHealth, WorktreePruneResult } from "./types";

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

export function JtaoWorktreeHealthBar({
  health: snapshot,
  open,
  onOpenChange,
  canOperate,
}: {
  readonly health: WorktreeHealth | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WorktreePruneResult>();
  const { health, error } = useWorktreeHealth(open, busy, snapshot);
  const critical = health?.status === "critical";
  const warning = health?.status === "warning";
  if (!open && !warning && !critical) return null;

  async function prune(stripStale: boolean) {
    if (busy || !canOperate) return;
    setBusy(true);
    try {
      const next = await pruneWorktrees(stripStale);
      setResult(next);
      onOpenChange(true);
      toastManager.add({
        type: "success",
        title: gt`Removed ${{ count: next.removed }} worktrees and freed ${{ size: formatBytes(next.freedBytes) }}`,
        description: gt`Stripped artifacts from ${{ count: next.strippedCount }} worktrees. Skipped ${{ skipped: next.skipped?.length ?? 0 }}.`,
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
        <div className="max-h-40 space-y-1 overflow-y-auto py-2 break-all">
          {error && <div>{error}</div>}
          {health && health.status !== "pending" && <Breakdown health={health} />}
          {!!result?.skipped?.length && (
            <>
              <strong>{gt`Skipped`}</strong>
              {result.skipped.map((reason) => (
                <div key={reason}>{reason}</div>
              ))}
            </>
          )}
        </div>
      )}
    </section>
  );
}
