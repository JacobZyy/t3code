import { localCommands, useFinishCommand } from "./JtaoFinishCommandDialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { deliveryCommitCount, primaryDeliveryAction, renderDeliveryPrompt } from "./format";
import { part, plural, useGT } from "gt-react";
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

function DeliveryDetails({
  workspace,
  release,
}: {
  readonly workspace: WorkspaceSummary;
  readonly release?: PendingReleaseBranch | undefined;
}) {
  const summary = workspace.deliverySummary;
  const releases = summary?.pendingReleaseBranches ?? [];
  return (
    <div className="max-w-sm space-y-1 text-xs wrap-anywhere">
      <div>{workspace.path}</div>
      <code>
        {summary?.branch}
        {summary?.defaultBranch && summary.defaultBranch !== summary.branch && (
          <> → {summary.defaultBranch}</>
        )}
      </code>
      {!release &&
        summary?.pendingItems
          ?.filter((item) => !releases.some((r) => r.workItemId === item.workItemId))
          .map((item) => <div key={item.workItemId}>{item.title}</div>)}
      {(release ? [release] : releases).map((item) => (
        <div key={item.workItemId}>
          {item.title}
          <code className="block">
            {item.branch} · {item.commitHash}
          </code>
        </div>
      ))}
    </div>
  );
}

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
  const isPr = !!release || action?.kind === "open_pr";
  const template =
    action?.promptTemplate ||
    (release
      ? gt`Push branch {{branch}} at {{commitHash}} in {{workspacePath}} and open a pull request for {{workItemId}}. Return the pull request URL.`
      : isPr
        ? gt`Push {{branch}} in {{workspacePath}} and open or update a pull request against the default branch. Return the pull request URL.`
        : gt`Release the pending commits on {{branch}} in {{workspacePath}} and report the result.`);
  const prompt = renderDeliveryPrompt(template, workspace, release);
  const title = isPr ? gt`Push and open PR` : gt`Agent release`;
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
          <DeliveryDetails workspace={workspace} release={release} />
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

function ProjectCard({
  workspace,
  targets,
  canOperate,
  running,
  onCommand,
}: {
  readonly workspace: WorkspaceSummary;
  readonly targets: readonly DeployTargetStatus[];
  readonly canOperate: boolean;
  readonly running: boolean;
  readonly onCommand: (path: string, action: FinishAction) => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const summary = workspace.deliverySummary;
  const releases = summary?.pendingReleaseBranches ?? [];
  const actions = workspace.finishActions ?? [];
  const primary = primaryDeliveryAction(actions);
  const ahead = deliveryCommitCount(workspace);
  const name = workspace.label || workspace.path.split("/").at(-1) || workspace.path;
  const formatted = ahead.toLocaleString();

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
    <div className="min-w-0 space-y-2 rounded-lg border border-border/70 bg-card/80 px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 basis-24">
          <SharedTooltipTrigger
            render={<h3 className="text-sm font-semibold truncate" />}
            label={<DeliveryDetails workspace={workspace} />}
          >
            {name}
          </SharedTooltipTrigger>
          <div className="text-muted-foreground">
            {ahead > 0
              ? gt`${plural({ count: ahead }, { one: part`${{ formatted }} commit`, other: part`${{ formatted }} commits` })}`
              : releases.length > 0
                ? gt`PR`
                : null}
          </div>
        </div>
        {ahead > 0 && canOperate && (
          <>
            {(!primary || primary.kind === "git_push") && (
              <Button
                size="xs"
                disabled={busy}
                onClick={() => void run(() => pushWorkspace(workspace.path))}
              >{gt`Push`}</Button>
            )}
            {(primary?.kind === "agent_handoff" || primary?.kind === "open_pr") && (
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
        {canOperate &&
          localCommands(workspace).map((action) => (
            <Button
              key={action.id}
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() => onCommand(workspace.path, action)}
            >
              {action.label || action.id}
            </Button>
          ))}
      </div>
      {releases.map((release, index) => (
        <div key={release.workItemId} className="flex flex-wrap items-center gap-2">
          {(releases.length > 1 || ahead > 0) && (
            <SharedTooltipTrigger
              render={<span className="text-muted-foreground" />}
              label={<DeliveryDetails workspace={workspace} release={release} />}
            >
              {gt`PR`} {index + 1}
            </SharedTooltipTrigger>
          )}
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
        <DeployTargetSummary key={target.id} target={target} compact={targets.length === 1}>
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
  const command = useFinishCommand();
  const rows = new Map<string, { workspace: WorkspaceSummary; targets: DeployTargetStatus[] }>();
  const visible = targets.filter(
    (t) => t.syncState !== "synced" && (t.syncState !== "unknown" || t.error),
  );
  const pendingPaths = new Set(visible.map((t) => t.workspacePath));
  for (const workspace of workspaces) {
    const summary = workspace.deliverySummary;
    if (
      deliveryCommitCount(workspace) > 0 ||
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
  const running = targets.some((t) => t.syncState === "running");
  return (
    <>
      {rows.size > 0 && (
        <section
          aria-label={gt`Project delivery`}
          className="mx-5 mt-3 grid max-h-[35%] shrink-0 grid-cols-1 gap-2.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3"
        >
          {Array.from(rows.values(), (row) => (
            <ProjectCard
              key={row.workspace.path}
              {...row}
              canOperate={canOperate}
              running={running}
              onCommand={command.open}
            />
          ))}
        </section>
      )}
      {canOperate && command.dialog}
    </>
  );
}
