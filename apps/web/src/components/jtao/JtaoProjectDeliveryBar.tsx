import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { primaryDeliveryAction, renderDeliveryPrompt } from "./format";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogPanel,
  DialogTrigger,
} from "../ui/dialog";
import { DeployActions, DeployTargetSummary } from "./JtaoDeploySyncBar";
import { markReleased, pushWorkspace, runFinishAction } from "./api";
import { refreshJtaoOverview } from "./jtaoStore";
import type {
  WorkspaceSummary,
  DeployTargetStatus,
  PendingReleaseBranch,
  FinishAction,
} from "./types";
import { useStartDeliveryThread } from "./useT3JtaoBridge";

function Handoff({
  workspace,
  action,
  release,
}: {
  readonly workspace: WorkspaceSummary;
  readonly action: FinishAction | undefined;
  readonly release?: PendingReleaseBranch;
}) {
  const gt = useGT();
  const start = useStartDeliveryThread();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const provider = action?.provider || "codex";
  const template =
    action?.promptTemplate ||
    (release
      ? gt`Push branch {{branch}} at {{commitHash}} in {{workspacePath}} and open a pull request for {{workItemId}}. Return the pull request URL.`
      : gt`Release the pending commits on {{branch}} in {{workspacePath}} and report the result.`);
  const prompt = renderDeliveryPrompt(template, workspace, release);
  const title = release ? gt`Push and open PR` : gt`Agent release`;
  async function launch() {
    setBusy(true);
    setError(undefined);
    try {
      await start(workspace, provider, prompt, title);
    } catch (cause) {
      setError(String(cause));
    }
    setBusy(false);
  }
  return (
    <Dialog>
      <DialogTrigger render={<Button size="xs" />}>{title}</DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Start a thread with ${{ provider }}`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <p className="text-xs wrap-anywhere text-muted-foreground">{workspace.path}</p>
          <pre className="mt-2 whitespace-pre-wrap wrap-anywhere">{prompt}</pre>
          {error && <p role="alert">{error}</p>}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{gt`Cancel`}</DialogClose>
          <Button
            disabled={busy || !prompt.trim()}
            onClick={() => void launch()}
          >{gt`Start thread`}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ProjectRow({
  workspace,
  targets,
  canOperate,
  running,
}: {
  readonly workspace: WorkspaceSummary;
  readonly targets: readonly DeployTargetStatus[];
  readonly canOperate: boolean;
  readonly running: boolean;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const summary = workspace.deliverySummary;
  const releases = summary?.pendingReleaseBranches ?? [];
  const actions = workspace.finishActions ?? [];
  const primary = primaryDeliveryAction(actions);
  const ahead = summary?.aheadCount ?? 0;

  async function run(request: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await request();
      await refreshJtaoOverview();
    } catch (cause) {
      setError(String(cause));
    }
    setBusy(false);
  }
  return (
    <div className="space-y-1.5 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <SharedTooltipTrigger render={<strong className="truncate" />} label={workspace.path}>
          {workspace.label || workspace.path}
        </SharedTooltipTrigger>
        {ahead > 0 && (
          <>
            <code>{summary?.branch}</code>
            <span>{gt`Ahead by ${{ count: ahead }}`}</span>
            {canOperate && (
              <>
                {" "}
                {(!primary || primary.kind === "git_push") && (
                  <Button
                    size="xs"
                    disabled={busy}
                    onClick={() => void run(() => pushWorkspace(workspace.path))}
                  >{gt`Push`}</Button>
                )}
                {primary?.kind === "agent_handoff" && (
                  <Handoff workspace={workspace} action={primary} />
                )}
                {primary?.kind === "deploy_target" &&
                  primary.localExecutable &&
                  !targets.some((t) => t.id === primary.targetId) && (
                    <Button
                      size="xs"
                      disabled={busy}
                      onClick={() => void run(() => runFinishAction(workspace.path, primary.id))}
                    >{gt`Install`}</Button>
                  )}
              </>
            )}
          </>
        )}
      </div>
      {releases.map((release) => (
        <div key={release.workItemId} className="flex flex-wrap items-center gap-2">
          <SharedTooltipTrigger render={<code className="truncate" />} label={release.title}>
            {release.branch}
          </SharedTooltipTrigger>
          {canOperate && (
            <>
              <Handoff
                workspace={workspace}
                action={
                  primary?.kind === "open_pr" ? primary : actions.find((a) => a.kind === "open_pr")
                }
                release={release}
              />
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void run(() => markReleased(workspace.path, release.workItemId))}
              >{gt`Mark released`}</Button>
            </>
          )}
        </div>
      ))}
      {targets.map((target) => (
        <DeployTargetSummary key={target.id} target={target}>
          {canOperate && <DeployActions target={target} hasAnyRunningDeploy={running} />}
        </DeployTargetSummary>
      ))}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function JtaoProjectDeliveryBar({
  workspaces = [],
  targets,
  canOperate,
}: {
  readonly workspaces?: readonly WorkspaceSummary[];
  readonly targets: readonly DeployTargetStatus[];
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const rows = new Map<string, { workspace: WorkspaceSummary; targets: DeployTargetStatus[] }>();
  const visible = targets.filter(
    (t) => t.syncState !== "synced" && (t.syncState !== "unknown" || t.error),
  );
  const pendingPaths = new Set(visible.map((t) => t.workspacePath));
  for (const workspace of workspaces) {
    const summary = workspace.deliverySummary;
    if (
      (summary?.aheadCount ?? 0) > 0 ||
      summary?.pendingReleaseBranches?.length ||
      pendingPaths.has(workspace.path)
    )
      rows.set(workspace.path, { workspace, targets: [] });
  }
  for (const target of visible) {
    const path = target.workspacePath;
    const row = rows.get(path) ?? {
      workspace: { path, label: path.split("/").at(-1) || path, workItemCount: 0 },
      targets: [],
    };
    row.targets.push(target);
    rows.set(path, row);
  }
  if (!rows.size) return null;
  const running = targets.some((t) => t.syncState === "running");
  return (
    <section
      aria-label={gt`Project delivery`}
      className="mx-5 mt-3 max-h-[35%] shrink-0 divide-y divide-border/65 overflow-y-auto rounded-lg border border-warning/35 bg-warning/5"
    >
      {Array.from(rows.values(), (row) => (
        <ProjectRow key={row.workspace.path} {...row} canOperate={canOperate} running={running} />
      ))}
    </section>
  );
}
