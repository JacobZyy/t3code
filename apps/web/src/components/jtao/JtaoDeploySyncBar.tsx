import { T, useGT } from "gt-react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  DownloadIcon,
  GitCommitHorizontalIcon,
  RotateCwIcon,
  TerminalIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import {
  restartJtaoBackend,
  restartJtaoBridge,
  triggerDeployInstall,
  triggerDeployRestart,
} from "./api";
import { refreshJtaoOverview } from "./jtaoStore";
import type { DeployTargetStatus } from "./types";

function DeployState({ target }: { readonly target: DeployTargetStatus }) {
  const gt = useGT();
  switch (target.syncState) {
    case "synced":
      return <Badge variant="success">{gt`Up to date`}</Badge>;
    case "outdated":
      return <Badge variant="warning">{gt`Outdated`}</Badge>;
    case "restart_required":
      return <Badge variant="warning">{gt`Restart required`}</Badge>;
    case "running":
      return (
        <Badge variant="info">
          <Spinner size="xs" />
          {target.activeJob?.action === "restart" ? gt`Restarting…` : gt`Installing…`}
        </Badge>
      );
    case "failed":
      return <Badge variant="error">{gt`Failed`}</Badge>;
    case "unknown":
      return <Badge variant="secondary">{gt`Unknown`}</Badge>;
  }
}

export function DeployTargetSummary({
  target,
  children,
}: {
  readonly target: DeployTargetStatus;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [showCommits, setShowCommits] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const job = target.activeJob;
  const error = job?.error || target.error;
  const count = target.pendingCount;

  return (
    <article aria-label={target.label || target.id} className="min-w-0 space-y-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-2">
          <span className="truncate font-semibold">{target.label || target.id}</span>
          <DeployState target={target} />
          {count > 0 || target.syncState === "outdated" ? (
            <InlineButton
              aria-expanded={showCommits}
              disabled={target.pendingCommits.length === 0}
              onClick={() => setShowCommits(!showCommits)}
            >
              <GitCommitHorizontalIcon className="size-3.5" />
              {gt`Pending commits`}
              <span className="font-mono tabular-nums">{count}</span>
              {target.pendingCommits.length > 0 && (
                <ChevronDownIcon className={showCommits ? "size-3 rotate-180" : "size-3"} />
              )}
            </InlineButton>
          ) : null}
          {target.dirtyWorktree && (
            <span className="inline-flex items-center gap-1 text-warning-foreground">
              <AlertTriangleIcon className="size-3.5" />
              <T>Uncommitted changes</T>
            </span>
          )}
          {job && (
            <InlineButton tone="muted" aria-expanded={showLog} onClick={() => setShowLog(!showLog)}>
              <TerminalIcon className="size-3.5" />
              <T>Build log</T>
              <ChevronDownIcon className={showLog ? "size-3 rotate-180" : "size-3"} />
            </InlineButton>
          )}
        </div>
        {children}
      </div>
      {error && <p className="wrap-anywhere text-destructive-foreground">{error}</p>}
      {showCommits && target.pendingCommits.length > 0 && (
        <ul className="space-y-1 rounded-md bg-background/75 px-3 py-2">
          {target.pendingCommits.map((commit) => (
            <li key={commit.hash} className="flex gap-2">
              <code className="text-muted-foreground">{commit.shortHash}</code>
              <span className="wrap-anywhere">{commit.subject}</span>
            </li>
          ))}
          {count > target.pendingCommits.length && (
            <li className="text-muted-foreground">
              {gt`Showing the latest ${{ limit: target.pendingCommits.length }} commits.`}
            </li>
          )}
        </ul>
      )}
      {showLog && job && (
        <div className="flex max-h-48 flex-col-reverse overflow-auto rounded-md bg-muted">
          <pre className="shrink-0 px-3 py-2 font-mono wrap-anywhere whitespace-pre-wrap select-text">
            {job.logTail || gt`No output yet.`}
          </pre>
        </div>
      )}
    </article>
  );
}

function DeployActions({
  target,
  hasAnyRunningDeploy,
}: {
  readonly target: DeployTargetStatus;
  readonly hasAnyRunningDeploy: boolean;
}) {
  const gt = useGT();
  const [pending, setPending] = useState<"install" | "restart" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = pending !== null || target.syncState === "running";
  const restartBlocked = target.restartMode === "jtao_self" && hasAnyRunningDeploy;
  // T3 owns the two managed services even when jtao has no native restart hook.
  const restart = {
    jtao_self: restartJtaoBackend,
    t3_bridge: restartJtaoBridge,
    command: target.canRestart ? () => triggerDeployRestart(target.id) : null,
    manual_app: null,
    none: null,
  }[target.restartMode];

  async function run(action: "install" | "restart", request: () => Promise<unknown>) {
    if (busy) return;
    setPending(action);
    setError(null);
    try {
      await request();
      await refreshJtaoOverview();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Action failed`);
    }
    setPending(null);
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {target.canInstall && (
          <Button
            size="xs"
            variant={target.syncState === "outdated" ? "default" : "outline"}
            disabled={busy}
            onClick={() => void run("install", () => triggerDeployInstall(target.id))}
          >
            {pending === "install" ? <Spinner /> : <DownloadIcon />}
            {gt({ context: "update a deploy target" })`Install`}
          </Button>
        )}
        {restart && (
          <Button
            size="xs"
            variant={target.syncState === "restart_required" ? "default" : "outline"}
            disabled={busy || restartBlocked}
            onClick={() => void run("restart", restart)}
          >
            {pending === "restart" ? <Spinner /> : <RotateCwIcon />}
            {gt({ context: "restart a service" })`Restart`}
          </Button>
        )}
        {restartBlocked && (
          <span className="text-muted-foreground">
            <T>Wait for deployments to finish before restarting jtao.</T>
          </span>
        )}
        {target.restartMode === "manual_app" && (
          <Dialog>
            <DialogTrigger disabled={busy} render={<Button size="xs" variant="outline" />}>
              <RotateCwIcon />
              {gt`Restart manually`}
            </DialogTrigger>
            <DialogPopup showCloseButton={false}>
              <DialogHeader>
                <DialogTitle>{gt`Restart ${{ name: target.label || target.id }} manually`}</DialogTitle>
                <DialogDescription>
                  <T>
                    Save your work, then quit and reopen the app on its host. This dialog will not
                    close T3 Code.
                  </T>
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button />}>{gt`Close`}</DialogClose>
              </DialogFooter>
            </DialogPopup>
          </Dialog>
        )}
      </div>
      {error && (
        <p role="alert" className="w-full wrap-anywhere text-destructive-foreground">
          {error}
        </p>
      )}
    </>
  );
}

export function JtaoDeploySyncBar({
  targets,
  canOperate,
}: {
  readonly targets: readonly DeployTargetStatus[];
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const visible = targets.filter(
    (target) => target.syncState !== "synced" && (target.syncState !== "unknown" || target.error),
  );
  if (!visible.length) return null;
  const hasAnyRunningDeploy = targets.some((target) => target.syncState === "running");
  return (
    <section
      aria-label={gt`Deploy targets`}
      className="mx-5 mt-3 max-h-[35%] shrink-0 divide-y divide-border/65 overflow-y-auto rounded-lg border border-warning/35 bg-warning/5"
    >
      {visible.map((target) => (
        <div key={target.id} className="px-3 py-2">
          <DeployTargetSummary target={target}>
            {canOperate && (
              <DeployActions target={target} hasAnyRunningDeploy={hasAnyRunningDeploy} />
            )}
          </DeployTargetSummary>
        </div>
      ))}
    </section>
  );
}
