import { T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, ChevronRightIcon, ClockIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../ui/collapsible";
import { LiveElapsed } from "../LiveElapsed";
import { formatDurationMs, nodeGateLabel, nodeStatusPillClass, nodeStatusText } from "../format";
import type { NodeAttempt, NodeProgress, WorkItemProgress } from "../types";
import { DetailCopyButton, type DetailCopy } from "./DetailCopyButton";

interface NodeProps {
  readonly item: WorkItemProgress;
  readonly node: NodeProgress;
}

function NodeHeader({ item, node }: NodeProps) {
  const gt = useGT();
  const m = useMessages();
  const gate = nodeGateLabel(node, item.integrationNodeId, m);
  const awaitingMerge = item.state === "merge_pending" && node.id === item.integrationNodeId;
  return (
    <div className="space-y-1.5 border-b border-border/60 pb-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h4 className="min-w-0 flex-1 text-sm leading-snug font-semibold text-foreground">
          {node.title}
        </h4>
        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums text-muted-foreground">
          <ClockIcon className="size-3" />
          <LiveElapsed
            startedAt={node.startedAt}
            baseElapsedMs={node.elapsedMs}
            active={node.status === "active" && item.liveProcess}
            emptyLabel={gt`Unavailable`}
          />
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={cn(
            "rounded border px-1.5 py-0.5 text-3xs font-medium",
            nodeStatusPillClass(node.status, awaitingMerge),
          )}
        >
          {nodeStatusText(node, awaitingMerge, m)}
        </span>
        {gate && (
          <span className="rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-3xs font-medium text-warning-foreground">
            {gate}
          </span>
        )}
        <span className="font-mono text-3xs text-muted-foreground">
          {node.role} · {node.id}
        </span>
      </div>
    </div>
  );
}

function attemptStatus(attempt: NodeAttempt, gt: ReturnType<typeof useGT>) {
  if (attempt.phaseState === "started") {
    return { dot: "bg-primary", pill: "bg-primary/15 text-primary", label: gt`Running` };
  }
  if (attempt.outcome === "success") {
    return { dot: "bg-success", pill: "bg-success/15 text-success-foreground", label: gt`Passed` };
  }
  return {
    dot: "bg-destructive",
    pill: "bg-warning/15 text-warning-foreground",
    label: attempt.failureLabel || attempt.outcome || attempt.phaseState,
  };
}

function AttemptRow({ attempt }: { readonly attempt: NodeAttempt }) {
  const gt = useGT();
  const status = attemptStatus(attempt, gt);
  const emptyTime = attempt.phaseState === "started" ? gt`In progress` : "-";
  return (
    <li className="relative list-none rounded-md border border-border/70 bg-card/90 px-2.5 py-2 text-2xs">
      <span
        aria-hidden
        className={cn(
          "absolute top-2.5 -left-4.5 size-2 rounded-full ring-2 ring-card",
          status.dot,
        )}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-1.5 font-mono">
          <span className="font-semibold text-foreground">
            <T>
              Attempt <Var>{attempt.attempt}</Var>
            </T>
          </span>
          <span className={cn("rounded px-1.5 py-0.5 text-3xs font-medium", status.pill)}>
            {status.label}
          </span>
          {attempt.failureClass && attempt.failureClass !== "none" ? (
            <span className="text-3xs text-muted-foreground">{attempt.failureClass}</span>
          ) : null}
        </span>
        <span className="font-mono tabular-nums text-muted-foreground">
          {attempt.elapsedMs > 0 ? formatDurationMs(attempt.elapsedMs) : emptyTime}
        </span>
      </div>
      {attempt.reason ? (
        <p className="mt-1.5 leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
          {attempt.reason}
        </p>
      ) : null}
    </li>
  );
}

function RetryTimeline({ node }: { readonly node: NodeProgress }) {
  const gt = useGT();
  const blocked = node.status === "blocked" || node.status === "failed";
  const attempts = node.attempts ?? [];
  return (
    <div
      className={cn(
        "space-y-2 rounded-lg border p-3",
        blocked ? "border-destructive/35 bg-destructive/6" : "border-warning/35 bg-warning/8",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 text-xs font-semibold",
            blocked ? "text-destructive-foreground" : "text-warning-foreground",
          )}
        >
          <AlertTriangleIcon className="size-3.5" />
          {attempts.length > 0 ? gt`Failures and retries` : gt`Reason for block`}
        </span>
        {node.retryCount > 0 ? (
          <span className="rounded border border-warning/35 bg-warning/15 px-1.5 py-0.5 font-mono text-3xs font-medium text-warning-foreground">
            {gt`Retry ${{ count: node.retryCount }}/${{ max: node.maxRetries }}`}
          </span>
        ) : null}
      </div>
      {attempts.length > 0 && (
        <ol className="relative m-0 space-y-2 border-l border-border/80 pl-3.5">
          {attempts.map((attempt) => (
            <AttemptRow key={`${attempt.attempt}-${attempt.iteration}`} attempt={attempt} />
          ))}
        </ol>
      )}
      {attempts.length === 0 && (node.retryReason || node.lastFailureLabel) && (
        <p className="leading-relaxed break-words whitespace-pre-wrap text-foreground/90">
          {node.lastFailureLabel ? `[${node.lastFailureLabel}] ` : ""}
          {node.retryReason}
        </p>
      )}
    </div>
  );
}

function StepDisclosure({
  label,
  children,
}: {
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="flex w-full items-center gap-1.5 rounded py-1 text-left text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 in-aria-expanded:rotate-90" />
        {label}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="pt-1.5">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function NodeInspector({ item, node, copy }: NodeProps & { readonly copy: DetailCopy }) {
  const gt = useGT();
  const hasIssues =
    node.retryCount > 0 ||
    node.status === "blocked" ||
    node.status === "failed" ||
    (node.attempts?.length ?? 0) > 1;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4 text-xs">
      <NodeHeader item={item} node={node} />
      {hasIssues && <RetryTimeline node={node} />}
      {node.summary ? (
        <div className="space-y-1">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>Output and handoff summary</T>
          </div>
          <div className="rounded-lg border border-border/60 bg-muted/25 p-3 leading-relaxed break-words whitespace-pre-wrap text-foreground/90">
            {node.summary}
          </div>
        </div>
      ) : null}
      {node.acceptance && (
        <StepDisclosure label={<T>Acceptance criteria</T>}>
          <div className="rounded-lg border border-border/60 bg-muted/25 p-3 leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
            {node.acceptance}
          </div>
        </StepDisclosure>
      )}
      {node.verifyCommand && (
        <StepDisclosure label={<T>Verification command (verifySpec)</T>}>
          <div className="flex items-start justify-between gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2">
            <code className="min-w-0 flex-1 font-mono text-2xs leading-relaxed break-all text-foreground">
              $ {node.verifyCommand}
            </code>
            <DetailCopyButton
              copy={copy}
              copyKey={`verify-${node.id}`}
              label={gt`Verification command`}
              value={node.verifyCommand}
            />
          </div>
        </StepDisclosure>
      )}
      {!hasIssues && !node.summary && !node.acceptance && !node.verifyCommand && (
        <div className="flex flex-1 items-center justify-center py-8 text-muted-foreground">
          <T>No summary or verification command for this step yet.</T>
        </div>
      )}
    </div>
  );
}
