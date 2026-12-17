import { T, useGT, useMessages, Var } from "gt-react";
import { ClockIcon, GitBranchIcon, GitCommitHorizontalIcon } from "lucide-react";
import { useId, useState } from "react";

import { formatRelativeTimeLabel } from "../../../timestampFormat";
import { cn } from "~/lib/utils";
import { Badge } from "../../ui/badge";
import { Button, InlineButton } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { useWorkspaceActions, useWorkspacePolicy } from "../jtaoStore";
import { JtaoDeliveryBadge } from "../JtaoDeliveryBadge";
import { JtaoStepProgressBar } from "../JtaoStepProgressBar";
import { LiveElapsed } from "../LiveElapsed";
import { isMergeAndPushDelivery } from "../format";
import type { WorkItemCommit, WorkItemProgress } from "../types";
import { DetailCopyButton, type DetailCopy } from "./DetailCopyButton";

function Objective({ text }: { readonly text: string }) {
  const gt = useGT();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const collapsible = text.length > 160 || text.includes("\n");

  return (
    <div className="border-s-2 border-border ps-3 text-sm leading-relaxed text-muted-foreground">
      <p id={id} className={cn("whitespace-pre-wrap", collapsible && !expanded && "line-clamp-2")}>
        {text}
      </p>
      {collapsible && (
        <div className="text-xs text-primary">
          <InlineButton
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? gt`Collapse objective` : gt`Show more`}
          </InlineButton>
        </div>
      )}
    </div>
  );
}

function ProjectChecklist({ path }: { readonly path: string }) {
  const { policy } = useWorkspacePolicy(path);
  const gt = useGT();
  const actions = useWorkspaceActions(path) ?? policy?.finishActions;
  const labels = {
    git_push: gt`Push`,
    open_pr: gt`Push and open PR`,
    agent_handoff: gt`Agent release`,
    deploy_target: gt`Local install`,
    command: gt`Command`,
    prune_worktrees: gt`Clean up worktrees`,
  };
  if (!actions?.length && !policy?.completionChecklist?.length) return null;
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">{gt`Project delivery checklist`}</summary>
      <ul className="list-disc ps-4">
        {actions?.map((action) => (
          <li key={action.id}>
            {action.label && action.label !== action.id ? action.label : labels[action.kind]}{" "}
            {action.provider || action.targetId}
          </li>
        ))}
        {policy?.completionChecklist?.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ul>
    </details>
  );
}

export function DetailSummary({ item }: { readonly item: WorkItemProgress }) {
  const gt = useGT();
  const m = useMessages();
  const retries = item.nodes.reduce((sum, node) => sum + node.retryCount, 0);
  const ticking = item.state === "running" && item.liveProcess && Boolean(item.activeStartedAt);
  return (
    <>
      <ProjectChecklist key={item.workspacePath} path={item.workspacePath} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
        <span className="inline-flex items-center gap-2 font-medium text-foreground">
          <span aria-hidden>
            <JtaoStepProgressBar item={item} className="w-20" />
          </span>
          {gt`Steps ${{ done: item.doneNodes }}/${{ total: item.totalNodes }}`}
        </span>
        {(ticking || item.totalElapsedMs > 0) && (
          <span className="inline-flex items-center gap-1">
            <ClockIcon className="size-3" />
            <LiveElapsed
              startedAt={item.activeStartedAt}
              active={ticking}
              baseElapsedMs={item.totalElapsedMs}
            />
          </span>
        )}
        {item.maxIterations ? (
          <span>
            {gt`Iteration ${{ current: item.currentIteration ?? 0 }}/${{ total: item.maxIterations }}`}
          </span>
        ) : null}
        {retries > 0 && (
          <span className="text-warning-foreground">
            <T>
              Total retries: <Var>{retries}</Var>
            </T>
          </span>
        )}
        <span>{gt`Updated ${{ time: formatRelativeTimeLabel(item.updatedAt, undefined, m) }}`}</span>
      </div>
      {item.objective && <Objective text={item.objective} />}
    </>
  );
}

function DeliveryStatus({
  item,
  commit,
}: {
  readonly item: WorkItemProgress;
  readonly commit: WorkItemCommit;
}) {
  const gt = useGT();
  if (!isMergeAndPushDelivery(item)) return <JtaoDeliveryBadge item={item} />;
  if (!commit.integrated) {
    if (item.state === "merge_pending" || (item.state === "blocked" && item.integration))
      return null;
    return <Badge size="sm" variant="warning">{gt`Awaiting merge`}</Badge>;
  }
  if (commit.pushed) return <Badge size="sm" variant="success">{gt`Pushed`}</Badge>;
  return <Badge size="sm" variant="info">{gt`Merged`}</Badge>;
}

export function GitDeliveryBar({
  item,
  commit,
  branch,
  copy,
}: {
  readonly item: WorkItemProgress;
  readonly commit: WorkItemCommit;
  readonly branch: string | undefined;
  readonly copy: DetailCopy;
}) {
  const gt = useGT();
  const label = gt`Commit hash ${{ hash: commit.shortHash }}`;
  const copied = copy.copiedKey === "commitHash";
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border/70 bg-muted/25 px-2 py-1.5 text-xs text-muted-foreground">
      <DeliveryStatus item={item} commit={commit} />
      {branch && (
        <span className="inline-flex min-w-0 max-w-1/2 items-center gap-1 font-mono text-2xs">
          <GitBranchIcon className="size-3 shrink-0" />
          <SharedTooltipTrigger render={<span className="truncate" />} label={branch}>
            {branch}
          </SharedTooltipTrigger>
        </span>
      )}
      <Button
        size="micro"
        variant="secondary"
        aria-label={copied ? gt`Copied ${{ label }}` : gt`Copy ${{ label }}`}
        onClick={() => copy.onCopy("commitHash", label, commit.hash)}
      >
        <GitCommitHorizontalIcon />
        <span className="font-mono">{copied ? gt`✓ Copied` : commit.shortHash}</span>
      </Button>
      {commit.message && (
        <span className="flex min-w-0 flex-1 basis-40 items-center gap-1">
          <SharedTooltipTrigger render={<span className="truncate" />} label={commit.message}>
            {commit.message}
          </SharedTooltipTrigger>
          <DetailCopyButton
            copy={copy}
            copyKey="commitMessage"
            label={gt`Commit message`}
            value={commit.message}
          />
        </span>
      )}
    </div>
  );
}
