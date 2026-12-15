import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, GitForkIcon, TerminalIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  findDownstreamDependents,
  formatAbsoluteTime,
  formatDeliveryModeLabel,
  workItemKey,
} from "../format";
import type { WorkItemDepProgress, WorkItemProgress } from "../types";
import { DetailCopyButton, type DetailCopy } from "./DetailCopyButton";
import { OriginThreadLink } from "./OriginThreadLink";

interface DependencyProps {
  readonly item: WorkItemProgress;
  readonly allItems: readonly WorkItemProgress[];
  readonly itemKeys: ReadonlySet<string>;
  readonly onSelectItem: (workspacePath: string, workItemId: string) => void;
}

function DependencyRow({
  project,
  title,
  disabled,
  onClick,
  children,
}: {
  readonly project: string;
  readonly title: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/50 bg-muted/25 px-3 py-2 text-left text-xs transition-colors enabled:hover:bg-muted/60 disabled:cursor-default disabled:opacity-70"
    >
      <span className="min-w-0 truncate">
        <span className="font-mono text-2xs text-muted-foreground">{project}/</span>
        <span className="font-medium text-foreground">{title}</span>
      </span>
      {children}
    </button>
  );
}

function DependencyStatus({ dep }: { readonly dep: WorkItemDepProgress }) {
  const gt = useGT();
  const satisfiedLabel = dep.require === "pushed" ? gt`Pushed ✓` : gt`Completed ✓`;
  const pendingClass = dep.failed
    ? "bg-destructive/15 text-destructive-foreground"
    : "bg-info/15 text-info-foreground";
  return (
    <span
      className={cn(
        "rounded px-1.5 py-0.5 text-3xs font-medium",
        dep.satisfied ? "bg-success/15 text-success-foreground" : pendingClass,
      )}
    >
      {dep.satisfied ? satisfiedLabel : dep.reason || dep.status}
    </span>
  );
}

function Dependencies({ item, allItems, itemKeys, onSelectItem }: DependencyProps) {
  const gt = useGT();
  const activeDeps = item.dependsOn ?? [];
  const downstream = findDownstreamDependents(item, allItems);
  if (activeDeps.length === 0 && downstream.length === 0) return null;
  return (
    <section className="space-y-2 border-b border-border/60 pb-4">
      <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
        <GitForkIcon className="size-3.5 text-muted-foreground" />
        <span>
          <T>Work item dependencies</T>
        </span>
      </h3>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>Dependencies</T> ({activeDeps.length})
          </div>
          {activeDeps.length === 0 ? (
            <div className="rounded-lg bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
              <T>No dependencies</T>
            </div>
          ) : (
            activeDeps.map((dep) => {
              const key = workItemKey(dep.workspacePath, dep.workItemId);
              return (
                <DependencyRow
                  key={key}
                  project={dep.projectLabel}
                  title={dep.title || dep.workItemId}
                  disabled={!itemKeys.has(key)}
                  onClick={() => onSelectItem(dep.workspacePath, dep.workItemId)}
                >
                  <DependencyStatus dep={dep} />
                </DependencyRow>
              );
            })
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>Dependent work items</T> ({downstream.length})
          </div>
          {downstream.length === 0 ? (
            <div className="rounded-lg bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
              <T>No other work items depend on this one.</T>
            </div>
          ) : (
            downstream.map(({ item: child, require }) => (
              <DependencyRow
                key={workItemKey(child.workspacePath, child.id)}
                project={child.projectLabel}
                title={child.title}
                onClick={() => onSelectItem(child.workspacePath, child.id)}
              >
                <span className="inline-flex shrink-0 items-center gap-1 font-mono text-3xs text-muted-foreground">
                  <span>{require === "pushed" ? gt`Push required` : gt`After completion`}</span>
                  <ArrowUpRightIcon className="size-3" />
                </span>
              </DependencyRow>
            ))
          )}
        </div>
      </div>
    </section>
  );
}

interface MetaFieldProps {
  readonly label: string;
  readonly value: string | undefined;
  readonly fallback?: string;
  readonly mono?: boolean;
  readonly copyKey?: string;
  readonly badge?: ReactNode;
  readonly link?: ReactNode;
}

function MetaField({ field, copy }: { readonly field: MetaFieldProps; readonly copy: DetailCopy }) {
  if (!field.value && !field.fallback) return null;
  return (
    <div className="flex items-start justify-between gap-2 rounded-lg border border-border/50 bg-muted/25 px-3 py-2">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
          <span>{field.label}</span>
          {field.badge}
        </div>
        {field.link}
        <div
          className={cn(
            "break-all whitespace-pre-wrap text-xs text-foreground/90",
            field.mono !== false && "font-mono",
          )}
        >
          {field.value || field.fallback}
        </div>
      </div>
      {field.copyKey && field.value && (
        <DetailCopyButton
          copy={copy}
          copyKey={field.copyKey}
          label={field.label}
          value={field.value}
          showLabel
        />
      )}
    </div>
  );
}

function primaryBranchStatus(item: WorkItemProgress, gt: ReturnType<typeof useGT>) {
  if (item.commit) return undefined;
  if (!item.primaryBranch) {
    return item.isGitRepo
      ? gt`Git repository with no work item commits yet`
      : gt`Not a Git repository`;
  }
  return item.primaryAhead
    ? gt`${{ branch: item.primaryBranch }} (ahead by ${{ count: item.primaryAhead }}) · No commits yet`
    : gt`${{ branch: item.primaryBranch }} · No commits yet`;
}

function RunEnvironment({
  item,
  copy,
}: {
  readonly item: WorkItemProgress;
  readonly copy: DetailCopy;
}) {
  const gt = useGT();
  const m = useMessages();
  const mode = item.mode
    ? `${item.mode.toUpperCase()}${item.provider ? ` · ${item.provider}` : ""}${item.runStatus ? ` (${item.runStatus})` : ""}`
    : gt`Background run has not started`;
  const fields: MetaFieldProps[] = [
    { label: "workItemId", value: item.id, copyKey: "metaWorkItemId" },
    { label: "runId", value: item.runId, fallback: gt`Not started`, copyKey: "metaRunId" },
    { label: gt`Run mode and status`, value: mode, mono: false },
    {
      label: gt`Process ID`,
      value: item.ownerPid ? String(item.ownerPid) : undefined,
      fallback: gt`No active process`,
      copyKey: "metaPid",
      badge: item.liveProcess && (
        <span className="rounded bg-success/15 px-1.5 py-0.5 text-3xs text-success-foreground">
          <T>Alive</T>
        </span>
      ),
    },
    { label: gt`Delivery mode`, value: formatDeliveryModeLabel(item.deliveryMode, m), mono: false },
    { label: "deliveryRef", value: item.deliveryRef, copyKey: "metaDeliveryRef" },
    { label: gt`Primary branch status`, value: primaryBranchStatus(item, gt), mono: false },
    { label: gt`Isolated worktree path`, value: item.worktreePath, copyKey: "metaWorktree" },
    { label: gt`Workspace path`, value: item.workspacePath, copyKey: "metaWs" },
    {
      label: gt`Primary repository`,
      value: item.projectPath !== item.workspacePath ? item.projectPath : undefined,
      copyKey: "metaProj",
    },
    { label: gt`Log file path`, value: item.logPath, copyKey: "metaLogPath" },
    {
      label: gt`Source thread`,
      value: item.originSessionId?.trim(),
      link: <OriginThreadLink item={item} />,
      copyKey: "metaOriginSession",
      badge: item.originClient && (
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs">
          {item.originClient}
        </span>
      ),
    },
    {
      label: gt`Original transcript file`,
      value: item.originTranscriptPath,
      copyKey: "metaTranscript",
    },
    { label: gt`Last updated`, value: formatAbsoluteTime(item.updatedAt, m) },
    {
      label: gt`Archived at`,
      value: item.archivedAt ? formatAbsoluteTime(item.archivedAt, m) : undefined,
    },
  ];

  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
        <TerminalIcon className="size-3.5 text-muted-foreground" />
        <span>
          <T>Run environment and origin</T>
        </span>
      </h3>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {fields.map((field) => (
          <MetaField key={field.label} field={field} copy={copy} />
        ))}
      </div>
    </section>
  );
}

export function MetadataTab({ copy, ...props }: DependencyProps & { readonly copy: DetailCopy }) {
  return (
    <div className="space-y-5 p-4 text-xs">
      <Dependencies {...props} />
      <RunEnvironment item={props.item} copy={copy} />
    </div>
  );
}
