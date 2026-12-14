import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  Columns3Icon,
  CopyIcon,
  EllipsisIcon,
  FolderSearchIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitForkIcon,
  LayoutDashboardIcon,
  LayoutListIcon,
  Link2Icon,
  ListFilterIcon,
  Loader2Icon,
  MessageSquarePlusIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SettingsIcon,
  UploadIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { memo, useState } from "react";

import { isElectron } from "../../env";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { cn } from "~/lib/utils";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { JtaoDagCanvas, type DagEdgeItem, type DagNodeItem, type DagTone } from "./JtaoDagCanvas";
import { JtaoDeploySyncBar } from "./JtaoDeploySyncBar";
import { JtaoDeployTargetsDialog } from "./JtaoDeployTargetsDialog";
import { JtaoKanbanBoard } from "./JtaoKanbanBoard";
import { JtaoStepProgressBar } from "./JtaoStepProgressBar";
import { LiveElapsed } from "./LiveElapsed";
import {
  INTEGRATION_COPY,
  STATE_META,
  computeFilterCounts,
  copyTextSafe,
  effectiveStateLabel,
  findFocusNode,
  formatDurationMs,
  formatShortRelativeTime,
  isDonePushed,
  isDoneToPush,
  matchesJtaoFilter,
  matchesJtaoSearch,
  resolvePrimaryAction,
  workItemKey,
} from "./format";
import {
  refreshJtaoOverview,
  retryJtaoConnection,
  runJtaoScan,
  runJtaoSyncFromT3,
} from "./jtaoStore";
import { itemMatchesRepoScope, type ResolvedRepoScope } from "./t3Context";
import type {
  JtaoBackendStatus,
  JtaoConnectionState,
  JtaoFilterKey,
  OverviewSnapshot,
  ProgressState,
  WorkItemActionKind,
  WorkItemDepProgress,
  WorkItemProgress,
} from "./types";

const INITIAL_COMPLETED_LIMIT = 20;

function workItemTone(state: ProgressState): DagTone {
  switch (state) {
    case "done":
      return "done";
    case "running":
      return "active";
    case "waiting":
      return "waiting";
    case "blocked":
      return "blocked";
    case "merge_pending":
      return "warning";
    default:
      return "pending";
  }
}

function dependencyTone(dep: WorkItemDepProgress, fallback: DagTone): DagTone {
  if (dep.satisfied) return "done";
  if (dep.failed) return "blocked";
  if (dep.status === "merge_pending") return "warning";
  return fallback;
}

function ActionIcon(props: { readonly kind: WorkItemActionKind }) {
  switch (props.kind) {
    case "pause":
      return <PauseIcon className="size-3" />;
    case "start_now":
      return <ZapIcon className="size-3" />;
    case "retry":
      return <RotateCcwIcon className="size-3" />;
    case "push":
      return <UploadIcon className="size-3" />;
    default:
      return <PlayIcon className="size-3" />;
  }
}

function actionPillToneClass(
  tone: "primary" | "warning" | "destructive" | "info" | "neutral",
): string {
  switch (tone) {
    case "primary":
      return "border-primary/35 bg-primary/12 text-primary hover:bg-primary/20";
    case "warning":
      return "border-warning/35 bg-warning/14 text-warning-foreground hover:bg-warning/22";
    case "destructive":
      return "border-destructive/35 bg-destructive/14 text-destructive-foreground hover:bg-destructive/22";
    case "info":
      return "border-info/35 bg-info/14 text-info-foreground hover:bg-info/22";
    default:
      return "border-border bg-muted/60 text-foreground hover:bg-muted";
  }
}

export interface JtaoOverviewBoardProps {
  readonly snapshot: OverviewSnapshot | null;
  readonly canOperate: boolean;
  readonly visibleItems: readonly WorkItemProgress[];
  readonly activeFilter: JtaoFilterKey;
  readonly repoScope: ResolvedRepoScope;
  readonly sessionScopeOption: { readonly title: string; readonly matchedCount: number } | null;
  readonly viewMode: "kanban" | "list" | "graph";
  readonly connection: JtaoConnectionState;
  readonly backendStatus: JtaoBackendStatus | null;
  readonly error: string | null;
  readonly busyKeys: ReadonlySet<string>;
  readonly scanning: boolean;
  readonly syncingFromT3: boolean;
  readonly restarting: boolean;
  readonly onSelectItem: (item: WorkItemProgress) => void;
  readonly onFilterChange: (filter: JtaoFilterKey | undefined) => void;
  readonly onProjectChange: (project: string | undefined) => void;
  readonly onUseSessionScope: () => void;
  readonly onClearSessionScope: () => void;
  readonly onViewModeChange: (viewMode: "kanban" | "list" | "graph") => void;
  readonly onResetFilters: () => void;
  readonly onAction: (item: WorkItemProgress, action: WorkItemActionKind) => void;
  readonly onStartThread: (item: WorkItemProgress) => void;
}

export const JtaoOverviewBoard = memo(function JtaoOverviewBoard({
  snapshot,
  canOperate,
  visibleItems: scopedMatches,
  activeFilter,
  repoScope,
  sessionScopeOption,
  viewMode,
  connection,
  backendStatus,
  error,
  busyKeys,
  scanning,
  syncingFromT3,
  restarting,
  onSelectItem,
  onFilterChange,
  onProjectChange,
  onUseSessionScope,
  onClearSessionScope,
  onViewModeChange,
  onResetFilters: resetScope,
  onAction,
  onStartThread,
}: JtaoOverviewBoardProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [scanPath, setScanPath] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [onlyLinked, setOnlyLinked] = useState(true);
  const [showAllCompleted, setShowAllCompleted] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const workspaces = snapshot?.workspaces ?? [];
  const deployTargets = snapshot?.deployTargets ?? [];
  const allItems = snapshot?.items ?? [];
  const workspaceBusy = scanning || syncingFromT3;
  const showManualScan = () => setScanPath(scanPath ?? "~/Documents");
  const scopedItems = allItems.filter((item) =>
    itemMatchesRepoScope(item, repoScope.workspacePaths),
  );
  const scopedFilterCounts = computeFilterCounts(scopedItems);
  const totalFilterCounts = computeFilterCounts(allItems);
  const visibleItems = query.trim()
    ? scopedMatches.filter((item) => matchesJtaoSearch(item, query))
    : scopedMatches;
  const onResetFilters = () => {
    setQuery("");
    resetScope();
  };

  const allItemsByKey = new Map<string, WorkItemProgress>();
  for (const item of allItems) {
    allItemsByKey.set(workItemKey(item.workspacePath, item.id), item);
  }

  let depEdgeCount = 0;
  for (const item of allItems) {
    if (!item.archived) depEdgeCount += item.dependsOn?.length ?? 0;
  }

  const graphData = (() => {
    const linkedKeys = new Set<string>();
    const rawEdges: DagEdgeItem[] = [];
    const edgeSeen = new Set<string>();

    for (const item of visibleItems) {
      if (!item.dependsOn || item.dependsOn.length === 0) continue;
      const toKey = workItemKey(item.workspacePath, item.id);
      for (const dep of item.dependsOn) {
        const fromKey = workItemKey(dep.workspacePath, dep.workItemId);
        const sig = `${fromKey}->${toKey}`;
        if (edgeSeen.has(sig)) continue;
        edgeSeen.add(sig);
        linkedKeys.add(fromKey);
        linkedKeys.add(toKey);
        rawEdges.push({
          from: fromKey,
          to: toKey,
          label: dep.require === "pushed" ? gt`Push required` : gt`After completion`,
          tone: dependencyTone(dep, "waiting"),
        });
      }
    }

    const crossDeps = rawEdges.length > 0;
    const displayMap = new Map<string, DagNodeItem>();
    const resolved = new Map<string, WorkItemProgress>();

    const toDagNode = (item: WorkItemProgress): DagNodeItem => ({
      id: workItemKey(item.workspacePath, item.id),
      eyebrow: item.projectLabel,
      tag: `${item.doneNodes}/${item.totalNodes}`,
      title: item.title,
      meta: isDonePushed(item)
        ? gt`Pushed ✓`
        : isDoneToPush(item)
          ? gt`Awaiting push`
          : effectiveStateLabel(item, m),
      tone: workItemTone(item.state),
      badge:
        item.integration && item.state !== "merge_pending"
          ? gt`Merge blocked`
          : item.nodes.some((n) => n.retryCount > 0) && item.state !== "done"
            ? gt`Retried`
            : undefined,
      progressRatio: item.totalNodes > 0 ? item.doneNodes / item.totalNodes : 0,
      interactive: true,
    });

    for (const item of visibleItems) {
      const key = workItemKey(item.workspacePath, item.id);
      if (crossDeps && onlyLinked && !linkedKeys.has(key)) continue;
      displayMap.set(key, toDagNode(item));
      resolved.set(key, item);
    }

    if (crossDeps) {
      for (const key of linkedKeys) {
        if (displayMap.has(key)) continue;
        const found = allItemsByKey.get(key);
        if (found) {
          displayMap.set(key, toDagNode(found));
          resolved.set(key, found);
        }
      }
      for (const item of visibleItems) {
        for (const dep of item.dependsOn ?? []) {
          const fromKey = workItemKey(dep.workspacePath, dep.workItemId);
          if (!displayMap.has(fromKey)) {
            displayMap.set(fromKey, {
              id: fromKey,
              eyebrow: dep.projectLabel,
              tag: dep.status === "merge_pending" ? gt`Awaiting merge` : dep.status,
              title: dep.title || dep.workItemId,
              meta: dep.reason || gt`Upstream work item not registered`,
              tone: dependencyTone(dep, "pending"),
              interactive: false,
            });
          }
        }
      }
    }

    return {
      nodes: Array.from(displayMap.values()),
      edges: rawEdges,
      itemByKey: resolved,
      hasCrossDeps: crossDeps,
      linkedItemCount: linkedKeys.size,
    };
  })();

  const statusMatchedAll = allItems.filter((item) => matchesJtaoFilter(item, activeFilter));
  const projectCounts = new Map<string, number>();
  for (const item of statusMatchedAll) {
    const pKey = item.projectPath || item.workspacePath;
    projectCounts.set(pKey, (projectCounts.get(pKey) ?? 0) + 1);
  }

  const handleCopy = async (key: string, label: string, value: string) => {
    const ok = await copyTextSafe(value);
    if (!ok) {
      toastManager.add({ type: "error", title: gt`Could not copy ${{ label }}` });
      return;
    }
    setCopiedKey(key);
    toastManager.add({ type: "success", title: gt`Copied ${{ label }}` });
    window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 1_800);
  };

  const handleSync = async () => {
    try {
      const res = await runJtaoSyncFromT3();
      toastManager.add({
        type: res.discovered > 0 ? "success" : "info",
        title:
          res.discovered > 0
            ? gt`jtao repositories synced: ${{ count: res.discovered }}`
            : gt`No new .jtao databases found in the T3 projects checked (${{ count: res.checked }}).`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: err instanceof Error ? err.message : gt`Sync failed`,
      });
    }
  };

  const handleScan = async (path?: string) => {
    const picker = window.desktopBridge?.pickFolder;
    if (path === undefined && !picker) {
      showManualScan();
      return;
    }
    try {
      const root = path ?? (await picker?.());
      if (!root) return;
      const { discovered } = await runJtaoScan(root);
      setScanPath(null);
      toastManager.add({
        type: "success",
        title: gt`jtao repositories found: ${{ discovered }}`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: err instanceof Error ? err.message : gt`Could not scan folder`,
      });
    }
  };

  const attentionItems = visibleItems.filter(
    (item) => item.state === "blocked" || item.state === "merge_pending",
  );
  const liveItems = visibleItems.filter(
    (item) => item.state === "running" || item.state === "waiting",
  );
  const toPushItems = visibleItems.filter((item) => isDoneToPush(item));
  const pendingItems = visibleItems.filter(
    (item) => item.state === "paused" || item.state === "idle",
  );
  const completedItems = visibleItems.filter(
    (item) => (item.state === "done" && !isDoneToPush(item)) || item.state === "cancelled",
  );

  const archivedGroups = (() => {
    if (activeFilter !== "archived") return [];
    const byProject = new Map<string, { label: string; items: WorkItemProgress[] }>();
    for (const item of visibleItems) {
      const key = item.projectPath || item.workspacePath;
      const existing = byProject.get(key);
      if (existing) existing.items.push(item);
      else byProject.set(key, { label: item.projectLabel, items: [item] });
    }
    return Array.from(byProject.entries())
      .map(([projectKey, group]) => ({ projectKey, ...group }))
      .sort((a, b) => a.label.localeCompare(b.label));
  })();

  const workspaceErrors = workspaces.filter((ws) => Boolean(ws.error));

  const liveBadge =
    connection === "live"
      ? { dot: "bg-success", text: gt`Live sync` }
      : connection === "connecting"
        ? { dot: "bg-warning", text: gt`Connecting` }
        : connection === "unavailable"
          ? { dot: "bg-muted-foreground/40", text: gt`Not ready` }
          : { dot: "bg-destructive", text: gt`Reconnecting` };

  const kpiCards: ReadonlyArray<{
    readonly filterKey: JtaoFilterKey;
    readonly title: string;
    readonly count: number;
    readonly sublabel: string;
    readonly activeToneClass: string;
    readonly accentTextClass: string;
    readonly dotClass: string;
  }> = [
    {
      filterKey: "attention",
      title: gt`Needs intervention`,
      count: scopedFilterCounts.attention,
      sublabel: scopedFilterCounts.attention > 0 ? gt`Blocked or awaiting merge` : gt`No blockers`,
      activeToneClass: "border-destructive/45 bg-destructive/8",
      accentTextClass:
        scopedFilterCounts.attention > 0 ? "text-destructive-foreground" : "text-foreground",
      dotClass: scopedFilterCounts.attention > 0 ? "bg-destructive" : "bg-muted-foreground/40",
    },
    {
      filterKey: "running",
      title: gt`Running`,
      count: scopedFilterCounts.running,
      sublabel:
        scopedFilterCounts.waiting > 0
          ? gt`Waiting for dependencies: ${{ count: scopedFilterCounts.waiting }}`
          : gt`Active background tasks`,
      activeToneClass: "border-primary/45 bg-primary/8",
      accentTextClass: scopedFilterCounts.running > 0 ? "text-primary" : "text-foreground",
      dotClass: scopedFilterCounts.running > 0 ? "bg-primary" : "bg-muted-foreground/40",
    },
    {
      filterKey: "to_push",
      title: gt`Ready to push`,
      count: scopedFilterCounts.to_push,
      sublabel: scopedFilterCounts.to_push > 0 ? gt`Merged and ready to push` : gt`All synced`,
      activeToneClass: "border-info/45 bg-info/8",
      accentTextClass: scopedFilterCounts.to_push > 0 ? "text-info-foreground" : "text-foreground",
      dotClass: scopedFilterCounts.to_push > 0 ? "bg-info" : "bg-muted-foreground/40",
    },
    {
      filterKey: "done",
      title: gt`Completed`,
      count: scopedFilterCounts.done,
      sublabel: gt`Pushed: ${{ count: scopedFilterCounts.pushed }}`,
      activeToneClass: "border-success/45 bg-success/8",
      accentTextClass: "text-foreground",
      dotClass: "bg-success",
    },
  ];

  const renderAttentionCard = (item: WorkItemProgress) => {
    const key = workItemKey(item.workspacePath, item.id);
    const busy = busyKeys.has(key);
    const mergePending = item.state === "merge_pending";
    const meta = STATE_META[item.state];
    const primaryAction = resolvePrimaryAction(item, m);
    const integration = item.integration;
    const integrationCopy = integration ? INTEGRATION_COPY[integration.status] : null;
    const focusNode = findFocusNode(item);
    const files =
      integration?.conflictFiles && integration.conflictFiles.length > 0
        ? integration.conflictFiles
        : integration?.dirtyFiles && integration.dirtyFiles.length > 0
          ? integration.dirtyFiles
          : null;

    return (
      <div
        key={key}
        role="button"
        tabIndex={0}
        onClick={() => onSelectItem(item)}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            (event.key === "Enter" || event.key === " ")
          ) {
            event.preventDefault();
            onSelectItem(item);
          }
        }}
        className={cn(
          "group flex cursor-pointer flex-col gap-2.5 rounded-xl border p-3.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
          mergePending
            ? "border-warning/35 bg-warning/6 hover:border-warning/55"
            : "border-destructive/35 bg-destructive/6 hover:border-destructive/55",
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5 text-2xs">
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5 font-medium",
                  meta.pillClass,
                )}
              >
                <span className={cn("size-1.5 rounded-full", meta.dotClass)} />
                {effectiveStateLabel(item, m)}
              </span>
              <span className="rounded border border-border/80 bg-card/80 px-1.5 py-0.5 font-mono text-muted-foreground">
                {item.projectLabel}
              </span>
              <span className="font-mono tabular-nums text-muted-foreground">
                {gt`Steps ${{ done: item.doneNodes }}/${{ total: item.totalNodes }}`}
              </span>
            </div>
            <h3 className="text-sm leading-snug font-semibold text-foreground">{item.title}</h3>
          </div>

          <div
            className="flex shrink-0 items-center gap-1.5"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => onStartThread(item)}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-card/90 px-2 text-2xs font-medium text-foreground transition-colors hover:bg-card"
            >
              <MessageSquarePlusIcon className="size-3 text-muted-foreground" />
              <span>
                <T>Start thread</T>
              </span>
            </button>
            {integration?.worktreePath ? (
              <button
                type="button"
                onClick={() =>
                  void handleCopy(`wt-${key}`, gt`Worktree path`, integration.worktreePath!)
                }
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-card/90 px-2 text-2xs font-medium text-foreground transition-colors hover:bg-card"
              >
                {copiedKey === `wt-${key}` ? (
                  <CheckIcon className="size-3 text-success-foreground" />
                ) : (
                  <CopyIcon className="size-3 text-muted-foreground" />
                )}
                <span>
                  <T>Copy worktree path</T>
                </span>
              </button>
            ) : null}
            {primaryAction ? (
              <button
                type="button"
                disabled={busy || primaryAction.disabled}
                onClick={() => onAction(item, primaryAction.kind)}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  actionPillToneClass(primaryAction.tone),
                )}
              >
                {busy ? (
                  <Loader2Icon className="size-3 animate-spin" />
                ) : (
                  <ActionIcon kind={primaryAction.kind} />
                )}
                <span>{primaryAction.label}</span>
              </button>
            ) : null}
          </div>
        </div>

        <div className="space-y-1.5 rounded-lg border border-border/60 bg-card/80 px-3 py-2 text-xs">
          {integrationCopy ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                <AlertTriangleIcon
                  className={cn(
                    "size-3.5 shrink-0",
                    mergePending ? "text-warning-foreground" : "text-destructive-foreground",
                  )}
                />
                <span>{m(integrationCopy.title)}</span>
                {integration?.targetBranch ? (
                  <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                    <GitBranchIcon className="size-2.5" />
                    {integration.targetBranch}
                  </span>
                ) : null}
              </div>
              <p className="text-2xs text-muted-foreground">{m(integrationCopy.hint)}</p>
              {files ? (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {files.slice(0, 4).map((file) => (
                    <span
                      key={file}
                      className="rounded border border-border/80 bg-muted/50 px-1.5 py-0.5 font-mono text-3xs text-foreground/85"
                    >
                      {file}
                    </span>
                  ))}
                  {files.length > 4 ? (
                    <span className="px-1 font-mono text-3xs text-muted-foreground">
                      <T>
                        +<Var>{files.length - 4}</Var> more
                      </T>
                    </span>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : focusNode ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                <AlertTriangleIcon className="size-3.5 shrink-0 text-destructive-foreground" />
                <span className="truncate">{focusNode.title}</span>
                {focusNode.lastFailureLabel ? (
                  <span className="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-3xs text-destructive-foreground">
                    {focusNode.lastFailureLabel}
                  </span>
                ) : null}
                {focusNode.retryCount > 0 ? (
                  <span className="rounded bg-warning/15 px-1.5 py-0.5 font-mono text-3xs text-warning-foreground">
                    {gt`Retry ${{ count: focusNode.retryCount }}/${{ max: focusNode.maxRetries }}`}
                  </span>
                ) : null}
              </div>
              {focusNode.retryReason || item.statusLine ? (
                <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
                  {focusNode.retryReason || item.statusLine}
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-2xs text-muted-foreground">{item.statusLine}</p>
          )}
        </div>

        <div className="flex items-center gap-2.5 text-2xs text-muted-foreground">
          <JtaoStepProgressBar item={item} className="flex-1" />
          <span className="shrink-0 font-mono tabular-nums">
            {gt`Updated ${{ time: formatRelativeTimeLabel(item.updatedAt, undefined, m) }}`}
          </span>
        </div>
      </div>
    );
  };

  const renderLiveRunCard = (item: WorkItemProgress) => {
    const key = workItemKey(item.workspacePath, item.id);
    const busy = busyKeys.has(key);
    const meta = STATE_META[item.state];
    const primaryAction = resolvePrimaryAction(item, m);
    const focusNode = findFocusNode(item);
    const retriedNodeCount = item.nodes.filter((n) => n.retryCount > 0).length;

    return (
      <div
        key={key}
        role="button"
        tabIndex={0}
        onClick={() => onSelectItem(item)}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            (event.key === "Enter" || event.key === " ")
          ) {
            event.preventDefault();
            onSelectItem(item);
          }
        }}
        className="flex cursor-pointer flex-col gap-2.5 rounded-xl border border-border/85 bg-card p-3.5 text-left transition-colors hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5 text-2xs">
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5 font-medium",
                  meta.pillClass,
                )}
              >
                <span className={cn("size-1.5 rounded-full", meta.dotClass)} />
                {effectiveStateLabel(item, m)}
              </span>
              <span className="rounded border border-border/80 bg-muted/50 px-1.5 py-0.5 font-mono text-muted-foreground">
                {item.projectLabel}
              </span>
              {retriedNodeCount > 0 ? (
                <span className="rounded bg-warning/15 px-1.5 py-0.5 font-mono text-3xs font-medium text-warning-foreground">
                  <T>Retried</T>
                </span>
              ) : null}
            </div>
            <h3 className="line-clamp-2 text-sm leading-snug font-semibold text-foreground">
              {item.title}
            </h3>
          </div>

          <div
            className="flex shrink-0 items-center gap-1.5"
            onClick={(event) => event.stopPropagation()}
          >
            <SharedTooltipTrigger
              side="top"
              label={gt`Start a thread from this work item`}
              render={
                <button
                  type="button"
                  aria-label={gt`Start a thread from work item ${{ title: item.title }}`}
                  onClick={() => onStartThread(item)}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border bg-card/90 text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
                />
              }
            >
              <MessageSquarePlusIcon className="size-3" />
            </SharedTooltipTrigger>
            {primaryAction ? (
              <button
                type="button"
                disabled={busy || primaryAction.disabled}
                onClick={() => onAction(item, primaryAction.kind)}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-2xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  actionPillToneClass(primaryAction.tone),
                )}
              >
                {busy ? (
                  <Loader2Icon className="size-3 animate-spin" />
                ) : (
                  <ActionIcon kind={primaryAction.kind} />
                )}
                <span>{primaryAction.compactLabel}</span>
              </button>
            ) : null}
          </div>
        </div>

        {item.state === "waiting" && item.dependsOn && item.dependsOn.length > 0 ? (
          <div
            className="flex flex-wrap items-center gap-1.5 text-2xs"
            onClick={(event) => event.stopPropagation()}
          >
            <span className="text-muted-foreground">
              <T>Waiting for</T>
            </span>
            {item.dependsOn.map((dep) => {
              const depKey = workItemKey(dep.workspacePath, dep.workItemId);
              const depTarget = allItemsByKey.get(depKey);
              return (
                <button
                  key={depKey}
                  type="button"
                  disabled={!depTarget}
                  onClick={() => {
                    if (depTarget) onSelectItem(depTarget);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-3xs",
                    depTarget ? "cursor-pointer hover:brightness-95" : "cursor-default opacity-75",
                    dep.satisfied
                      ? "border-success/30 bg-success/10 text-success-foreground"
                      : dep.failed
                        ? "border-destructive/30 bg-destructive/10 text-destructive-foreground"
                        : "border-info/30 bg-info/8 text-info-foreground",
                  )}
                >
                  {dep.satisfied ? <CheckCircle2Icon className="size-2.5" /> : null}
                  <span className="max-w-44 truncate">
                    {dep.projectLabel}/{dep.title || dep.workItemId}
                  </span>
                  {depTarget ? <ArrowUpRightIcon className="size-2.5 opacity-60" /> : null}
                </button>
              );
            })}
          </div>
        ) : focusNode ? (
          <div className="rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs">
            <span className="text-2xs text-muted-foreground">
              <T>Current step</T>
            </span>{" "}
            <span className="font-medium text-foreground/95">{focusNode.title}</span>
          </div>
        ) : (
          <div className="truncate text-xs text-muted-foreground">{item.statusLine}</div>
        )}

        <div className="mt-auto flex items-center gap-2.5 pt-0.5 text-2xs text-muted-foreground">
          <JtaoStepProgressBar item={item} className="flex-1" />
          <span className="shrink-0 font-mono tabular-nums">
            {item.doneNodes}/{item.totalNodes}
          </span>
          {item.maxIterations ? (
            <span className="shrink-0 font-mono tabular-nums">
              iter {item.currentIteration ?? 0}/{item.maxIterations}
            </span>
          ) : null}
          {item.state === "running" && item.activeStartedAt ? (
            <LiveElapsed
              startedAt={item.activeStartedAt}
              active={item.liveProcess}
              className="shrink-0 font-mono font-medium tabular-nums text-primary"
            />
          ) : (
            <span className="shrink-0 font-mono tabular-nums">
              {formatShortRelativeTime(item.updatedAt, m)}
            </span>
          )}
        </div>
      </div>
    );
  };

  const renderPushRow = (item: WorkItemProgress) => {
    const key = workItemKey(item.workspacePath, item.id);
    const busy = busyKeys.has(key);
    const primaryAction = resolvePrimaryAction(item, m);
    const branchName = item.commit?.branch || item.primaryBranch;

    return (
      <div
        key={key}
        role="button"
        tabIndex={0}
        onClick={() => onSelectItem(item)}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            (event.key === "Enter" || event.key === " ")
          ) {
            event.preventDefault();
            onSelectItem(item);
          }
        }}
        className="flex cursor-pointer flex-wrap items-center justify-between gap-3 rounded-xl border border-info/25 bg-info/5 px-3.5 py-2.5 text-left transition-colors hover:border-info/45 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-border/80 bg-card px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
              {item.projectLabel}
            </span>
            <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {branchName ? (
              <span className="inline-flex items-center gap-1 font-mono text-2xs">
                <GitBranchIcon className="size-3" />
                {branchName}
              </span>
            ) : null}
            {item.commit ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  void handleCopy(
                    `push-hash-${key}`,
                    gt`Commit hash ${{ hash: item.commit!.shortHash }}`,
                    item.commit!.hash,
                  );
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-border/80 bg-card px-1.5 py-0.5 font-mono text-2xs text-foreground/85 hover:border-foreground/30"
              >
                <GitCommitHorizontalIcon className="size-3 text-muted-foreground" />
                <span>
                  {copiedKey === `push-hash-${key}` ? gt`✓ Copied` : item.commit.shortHash}
                </span>
              </button>
            ) : null}
            {item.commit?.message ? (
              <span className="min-w-0 truncate text-2xs">{item.commit.message}</span>
            ) : null}
          </div>
        </div>

        <div
          className="flex shrink-0 items-center gap-2"
          onClick={(event) => event.stopPropagation()}
        >
          {primaryAction ? (
            <button
              type="button"
              disabled={busy || primaryAction.disabled}
              onClick={() => onAction(item, primaryAction.kind)}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                actionPillToneClass(primaryAction.tone),
              )}
            >
              {busy ? (
                <Loader2Icon className="size-3 animate-spin" />
              ) : (
                <ActionIcon kind={primaryAction.kind} />
              )}
              <span>{primaryAction.label}</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  const renderOperationalRow = (item: WorkItemProgress) => {
    const key = workItemKey(item.workspacePath, item.id);
    const busy = busyKeys.has(key);
    const meta = STATE_META[item.state];
    const primaryAction = resolvePrimaryAction(item, m);
    const deliveryTag = isDonePushed(item)
      ? gt`Pushed`
      : isDoneToPush(item)
        ? gt`Awaiting push`
        : item.state === "done"
          ? gt`Completed`
          : effectiveStateLabel(item, m);

    return (
      <div
        key={key}
        role="button"
        tabIndex={0}
        onClick={() => onSelectItem(item)}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            (event.key === "Enter" || event.key === " ")
          ) {
            event.preventDefault();
            onSelectItem(item);
          }
        }}
        className="group flex cursor-pointer items-center gap-3 rounded-lg border border-border/70 bg-card/65 px-3 py-2 text-left transition-colors hover:border-foreground/20 hover:bg-card focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className={cn("size-2 shrink-0 rounded-full", meta.dotClass)} aria-hidden />
        <span className="hidden w-36 shrink-0 truncate font-mono text-2xs text-muted-foreground sm:inline">
          {item.projectLabel}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {item.title}
        </span>

        <div className="hidden shrink-0 items-center gap-2 md:flex">
          <JtaoStepProgressBar item={item} className="w-16" />
          <span className="w-9 text-right font-mono text-2xs tabular-nums text-muted-foreground">
            {item.doneNodes}/{item.totalNodes}
          </span>
        </div>

        <span
          className={cn(
            "shrink-0 rounded border px-1.5 py-0.5 text-3xs font-medium",
            isDonePushed(item)
              ? "border-success/25 bg-success/10 text-success-foreground"
              : isDoneToPush(item)
                ? "border-info/30 bg-info/10 text-info-foreground"
                : meta.pillClass,
          )}
        >
          {deliveryTag}
        </span>

        {item.totalElapsedMs > 0 ? (
          <span className="hidden w-14 shrink-0 text-right font-mono text-2xs tabular-nums text-muted-foreground lg:inline">
            {formatDurationMs(item.totalElapsedMs)}
          </span>
        ) : null}

        <span className="w-10 shrink-0 text-right font-mono text-2xs tabular-nums text-muted-foreground">
          {formatShortRelativeTime(item.updatedAt, m)}
        </span>

        {primaryAction ? (
          <button
            type="button"
            disabled={busy || primaryAction.disabled}
            onClick={(event) => {
              event.stopPropagation();
              onAction(item, primaryAction.kind);
            }}
            className={cn(
              "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded border px-2 text-2xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              actionPillToneClass(primaryAction.tone),
            )}
          >
            {busy ? (
              <Loader2Icon className="size-3 animate-spin" />
            ) : (
              <ActionIcon kind={primaryAction.kind} />
            )}
            <span>{primaryAction.compactLabel}</span>
          </button>
        ) : null}
      </div>
    );
  };

  const renderBoardBody = () => {
    if (activeFilter === "archived") {
      return (
        <div className="space-y-5">
          {archivedGroups.map((group) => (
            <section key={group.projectKey} className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs font-semibold text-foreground">
                  {group.label}
                </span>
                <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                  <T>
                    Work items: <Var>{group.items.length}</Var>
                  </T>
                </span>
                <span className="h-px flex-1 bg-border/60" />
              </div>
              <div className="space-y-1.5">{group.items.map(renderOperationalRow)}</div>
            </section>
          ))}
        </div>
      );
    }

    if (
      activeFilter === "attention" ||
      activeFilter === "blocked" ||
      activeFilter === "merge_pending"
    ) {
      return (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {gt`Needs intervention`} ({visibleItems.length})
            </span>
            <span>
              <T>Select a card to view steps and logs.</T>
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {visibleItems.map(renderAttentionCard)}
          </div>
        </section>
      );
    }

    if (activeFilter === "running" || activeFilter === "waiting") {
      return (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {activeFilter === "running" ? gt`Running` : gt`Waiting for dependencies`} (
              {visibleItems.length})
            </span>
            <span>
              <T>Select a card to view live steps and logs.</T>
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {visibleItems.map(renderLiveRunCard)}
          </div>
        </section>
      );
    }

    if (activeFilter === "to_push") {
      return (
        <section className="space-y-2">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {gt`Ready to push`} ({visibleItems.length})
            </span>
          </div>
          <div className="space-y-2">{visibleItems.map(renderPushRow)}</div>
        </section>
      );
    }

    if (activeFilter !== "all") {
      return (
        <section className="space-y-2">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {gt`Work item list`} ({visibleItems.length})
            </span>
          </div>
          <div className="space-y-1.5">{visibleItems.map(renderOperationalRow)}</div>
        </section>
      );
    }

    const combinedTail = [...pendingItems, ...completedItems];
    const cappedTail = showAllCompleted
      ? combinedTail
      : combinedTail.slice(0, pendingItems.length + INITIAL_COMPLETED_LIMIT);
    const hiddenCompletedCount = Math.max(0, combinedTail.length - cappedTail.length);

    return (
      <div className="space-y-6">
        {attentionItems.length > 0 ? (
          <section className="space-y-2.5">
            <div className="flex items-center gap-2">
              <span className="size-2 rounded-full bg-destructive" aria-hidden />
              <h2 className="text-xs font-semibold tracking-wide text-foreground">
                <T>Needs immediate attention</T>
              </h2>
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {attentionItems.length}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {attentionItems.map(renderAttentionCard)}
            </div>
          </section>
        ) : null}

        {liveItems.length > 0 ? (
          <section className="space-y-2.5">
            <div className="flex items-center gap-2">
              <span className="size-2 rounded-full bg-primary" aria-hidden />
              <h2 className="text-xs font-semibold tracking-wide text-foreground">
                <T>Running and queued</T>
              </h2>
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {liveItems.length}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {liveItems.map(renderLiveRunCard)}
            </div>
          </section>
        ) : null}

        {toPushItems.length > 0 ? (
          <section className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="size-2 rounded-full bg-info" aria-hidden />
              <h2 className="text-xs font-semibold tracking-wide text-foreground">
                <T>Ready to push</T>
              </h2>
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {toPushItems.length}
              </span>
            </div>
            <div className="space-y-2">{toPushItems.map(renderPushRow)}</div>
          </section>
        ) : null}

        {combinedTail.length > 0 ? (
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-xs font-semibold tracking-wide text-foreground">
                  <T>Pending and recent work items</T>
                </h2>
                <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                  {combinedTail.length}
                </span>
              </div>
              {hiddenCompletedCount > 0 ? (
                <button
                  type="button"
                  onClick={() => setShowAllCompleted(true)}
                  className="cursor-pointer text-xs font-medium text-primary hover:underline"
                >
                  <T>
                    Show more completed work items (<Var>{hiddenCompletedCount}</Var>)
                  </T>
                </button>
              ) : showAllCompleted && completedItems.length > INITIAL_COMPLETED_LIMIT ? (
                <button
                  type="button"
                  onClick={() => setShowAllCompleted(false)}
                  className="cursor-pointer text-xs text-muted-foreground hover:text-foreground"
                >
                  <T>Hide older work items</T>
                </button>
              ) : null}
            </div>
            <div className="space-y-1.5">{cappedTail.map(renderOperationalRow)}</div>
            {hiddenCompletedCount > 0 ? (
              <div className="pt-1 text-center">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setShowAllCompleted(true)}
                >
                  <T>
                    Show more completed work items (<Var>{hiddenCompletedCount}</Var>)
                  </T>
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    );
  };

  const filterLabels: Record<JtaoFilterKey, string> = {
    all: gt`All`,
    attention: gt`Needs attention`,
    running: gt`Running`,
    waiting: gt`Waiting for dependencies`,
    blocked: gt`Blocked`,
    merge_pending: gt`Awaiting merge`,
    to_push: gt`Awaiting push`,
    paused: gt`Paused`,
    idle: gt`Not started`,
    done: gt`Completed`,
    pushed: gt`Pushed`,
    cancelled: gt`Cancelled`,
    archived: gt`Archived`,
  };
  const workItemFilters = (
    <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
      <div className="min-w-0 flex-1 sm:w-48">
        <Input
          type="search"
          size="compact"
          value={query}
          aria-label={gt`Search work items`}
          placeholder={gt`Search work items`}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </div>
      <Menu>
        <MenuTrigger render={<Button size="compact" variant="outline" />}>
          <ListFilterIcon aria-hidden />
          <span className="max-w-32 truncate">{filterLabels[activeFilter]}</span>
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuRadioGroup
            value={activeFilter}
            onValueChange={(key: JtaoFilterKey) => onFilterChange(key === "all" ? undefined : key)}
          >
            {(Object.keys(filterLabels) as JtaoFilterKey[]).map((key) => (
              <MenuRadioItem key={key} value={key} closeOnClick>
                <span className="flex items-center justify-between gap-4">
                  {filterLabels[key]}
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {scopedFilterCounts[key]}
                  </span>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </div>
  );
  const showProjectBadge = repoScope.mode === "all" || (repoScope.workspacePaths?.length ?? 0) > 1;

  const operationsTopStrip = (
    <div className="flex flex-col gap-3.5">
      {/* 4-Card KPI Operations Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpiCards.map((card) => {
          const selected = activeFilter === card.filterKey;
          return (
            <button
              key={card.filterKey}
              type="button"
              onClick={() => onFilterChange(selected ? undefined : card.filterKey)}
              className={cn(
                "flex cursor-pointer flex-col justify-between gap-1.5 rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                selected
                  ? card.activeToneClass
                  : "border-border/80 bg-card/75 hover:border-foreground/25 hover:bg-card",
              )}
            >
              <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn("size-1.5 rounded-full", card.dotClass)} />
                  <span>{card.title}</span>
                </span>
                {selected ? (
                  <span className="font-mono text-3xs text-primary">
                    <T>Filtered</T>
                  </span>
                ) : null}
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span
                  className={cn(
                    "font-mono text-2xl leading-none font-semibold tabular-nums",
                    card.accentTextClass,
                  )}
                >
                  {card.count}
                </span>
                <span className="truncate text-2xs text-muted-foreground">{card.sublabel}</span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {workItemFilters}
        <div className="flex min-w-0 flex-1 items-center gap-3 empty:hidden">
          {workspaces.length > 1 || sessionScopeOption !== null ? (
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {sessionScopeOption ? (
                repoScope.mode === "session" ? (
                  <span
                    data-testid="jtao-session-scope-chip"
                    className="inline-flex shrink-0 items-center rounded-md border border-primary/45 bg-primary/12 text-xs font-medium text-primary"
                  >
                    <span className="inline-flex items-center gap-1.5 py-1 pl-2.5">
                      <Link2Icon className="size-3 shrink-0" />
                      <span>
                        <T>
                          Current thread: <Var>{sessionScopeOption.title}</Var>
                        </T>
                      </span>
                      <span className="font-mono text-2xs tabular-nums opacity-80">
                        {sessionScopeOption.matchedCount}
                      </span>
                    </span>
                    <SharedTooltipTrigger
                      side="top"
                      label={gt`Clear current thread filter`}
                      render={
                        <button
                          type="button"
                          aria-label={gt`Clear repository filter for the current thread`}
                          data-testid="jtao-session-scope-clear"
                          onClick={onClearSessionScope}
                          className="mr-1 ml-0.5 inline-flex size-5 cursor-pointer items-center justify-center rounded transition-colors hover:bg-primary/20 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                        />
                      }
                    >
                      <XIcon className="size-3" />
                    </SharedTooltipTrigger>
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="jtao-session-scope-enable"
                    onClick={onUseSessionScope}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/80 bg-card/70 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <Link2Icon className="size-3 shrink-0" />
                    <span>
                      <T>
                        Current thread: <Var>{sessionScopeOption.title}</Var>
                      </T>
                    </span>
                    <span className="font-mono text-2xs tabular-nums opacity-75">
                      {sessionScopeOption.matchedCount}
                    </span>
                  </button>
                )
              ) : null}

              <button
                type="button"
                data-testid="jtao-scope-all-btn"
                onClick={() => onProjectChange(undefined)}
                className={cn(
                  "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                  repoScope.mode === "all"
                    ? "border-primary/40 bg-primary/12 font-medium text-primary"
                    : "border-border/80 bg-card/70 text-muted-foreground hover:text-foreground",
                )}
              >
                <span>
                  <T>All repositories</T>
                </span>
                <span className="font-mono text-2xs tabular-nums opacity-80">
                  {statusMatchedAll.length}
                </span>
              </button>

              {workspaces.map((ws) => {
                const count = projectCounts.get(ws.path) ?? 0;
                const selected =
                  repoScope.mode === "manual" && repoScope.workspacePaths?.[0] === ws.path;
                return (
                  <button
                    key={ws.path}
                    type="button"
                    onClick={() => onProjectChange(selected ? undefined : ws.path)}
                    className={cn(
                      "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-xs transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                      selected
                        ? "border-primary/40 bg-primary/12 font-medium text-primary"
                        : "border-border/80 bg-card/70 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span>{ws.label}</span>
                    <span className="text-2xs tabular-nums opacity-75">{count}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {query || activeFilter !== "all" || repoScope.mode !== "all" ? (
            <button
              type="button"
              onClick={onResetFilters}
              className="ms-auto shrink-0 cursor-pointer text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              <T>Reset filters</T>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* 52px Top Bar */}
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/70"
      >
        <div className="flex min-w-0 items-center gap-2.5 max-sm:[&>svg]:hidden">
          {viewMode === "graph" ? (
            <GitForkIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : viewMode === "list" ? (
            <LayoutListIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <Columns3Icon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
            {viewMode === "graph"
              ? gt`Work item dependencies`
              : viewMode === "list"
                ? gt`Work item list`
                : gt`Work item board`}
          </h1>
          {repoScope.label ? (
            <span
              className={cn(
                "hidden max-w-48 items-center gap-1 truncate rounded-md border px-2 py-0.5 font-mono text-2xs sm:inline-flex",
                repoScope.mode === "session"
                  ? "border-primary/35 bg-primary/10 text-primary"
                  : "border-border bg-muted/60 text-muted-foreground",
              )}
            >
              {repoScope.mode === "session" ? <Link2Icon className="size-3 shrink-0" /> : null}
              <span className="truncate">{repoScope.label}</span>
            </span>
          ) : null}
          <span className="hidden font-mono text-xs tabular-nums text-muted-foreground sm:inline">
            <T>
              Repositories: <Var>{workspaces.length}</Var> · Work items:{" "}
              <Var>{totalFilterCounts.all}</Var>
            </T>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag] sm:gap-2">
          <div
            role="group"
            aria-label={gt`Work item views`}
            className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-2xs"
          >
            <button
              type="button"
              data-testid="jtao-view-kanban"
              onClick={() => onViewModeChange("kanban")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-xs px-2.5 py-0.5 font-medium transition-colors",
                viewMode === "kanban"
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Columns3Icon className="size-3" />
              <span className="max-sm:sr-only">{gt`Kanban`}</span>
            </button>
            <button
              type="button"
              data-testid="jtao-view-list"
              onClick={() => onViewModeChange("list")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-xs px-2.5 py-0.5 font-medium transition-colors",
                viewMode === "list"
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <LayoutListIcon className="size-3" />
              <span className="max-sm:sr-only">{gt`List`}</span>
            </button>
            <button
              type="button"
              data-testid="jtao-view-graph"
              onClick={() => onViewModeChange("graph")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-xs px-2.5 py-0.5 font-medium transition-colors",
                viewMode === "graph"
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <GitForkIcon className="size-3 sm:hidden" />
              <span className="max-sm:sr-only">{gt`Dependency graph`}</span>
              {depEdgeCount > 0 ? (
                <span className="font-mono text-3xs tabular-nums opacity-75">{depEdgeCount}</span>
              ) : null}
            </button>
          </div>

          <span className="hidden items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-2xs text-muted-foreground md:inline-flex">
            <span className={cn("size-1.5 rounded-full", liveBadge.dot)} />
            <span>{liveBadge.text}</span>
          </span>

          <JtaoDeployTargetsDialog targets={deployTargets} canOperate={canOperate} />

          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={workspaceBusy}
            onClick={() => void handleScan()}
          >
            {scanning ? (
              <Loader2Icon className="size-3 animate-spin" />
            ) : (
              <FolderSearchIcon className="size-3" />
            )}
            <span className="max-sm:sr-only">{gt`Scan folder`}</span>
          </Button>
          <Menu>
            <MenuTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label={gt`Workspace actions`} />}
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem disabled={workspaceBusy} onClick={showManualScan}>
                <FolderSearchIcon aria-hidden />
                {gt`Enter folder path to scan`}
              </MenuItem>
              <MenuItem disabled={workspaceBusy} onClick={() => void handleSync()}>
                <Link2Icon aria-hidden />
                {gt`Sync from T3 projects`}
              </MenuItem>
              <MenuItem onClick={() => void refreshJtaoOverview()}>
                <RefreshCwIcon aria-hidden />
                {gt`Refresh`}
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => void navigate({ to: "/settings" })}>
                <SettingsIcon aria-hidden />
                {gt`Settings`}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </WorkspacePageHeader>

      {scanPath !== null && (
        <form
          className="flex items-center gap-2 border-b border-border px-3 py-2 sm:px-5"
          onSubmit={(event) => {
            event.preventDefault();
            void handleScan(scanPath.trim());
          }}
        >
          <Input
            font="mono"
            aria-label={gt`Folder path`}
            value={scanPath}
            disabled={scanning}
            onChange={(event) => setScanPath(event.currentTarget.value)}
          />
          <Button type="submit" size="sm" disabled={workspaceBusy || !scanPath.trim()}>
            {gt`Scan`}
          </Button>
          <Button size="sm" variant="ghost" disabled={scanning} onClick={() => setScanPath(null)}>
            {gt`Cancel`}
          </Button>
        </form>
      )}

      <JtaoDeploySyncBar targets={deployTargets} canOperate={canOperate} />

      {workspaceErrors.length > 0 ? (
        <div className="mx-5 mt-3 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {workspaceErrors.map((ws) => (
            <div key={ws.path}>
              <T>
                Could not read <Var>{ws.label}</Var>: <Var>{ws.error}</Var>
              </T>
            </div>
          ))}
        </div>
      ) : null}

      {/* Main Content */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {connection === "unavailable" ? (
          <div className="m-auto flex max-w-md flex-col items-center gap-3 rounded-2xl border border-border bg-card/80 p-8 text-center shadow-xs">
            <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-muted/60">
              <LayoutDashboardIcon className="size-5 text-muted-foreground" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">
                <T>Local jtao service unavailable</T>
              </h2>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {backendStatus?.hint ??
                  error ??
                  gt`Install the latest version of jtao with support for ${{ command: "jtao ui" }}.`}
              </p>
              {backendStatus?.binaryPath ? (
                <p className="pt-1 font-mono text-2xs text-muted-foreground/80">
                  {backendStatus.binaryPath}
                </p>
              ) : null}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={restarting}
              onClick={() => void retryJtaoConnection()}
            >
              {restarting ? (
                <Loader2Icon className="size-3.5 animate-spin" />
              ) : (
                <RefreshCwIcon className="size-3.5" />
              )}
              <span>
                <T>Check again and start</T>
              </span>
            </Button>
          </div>
        ) : snapshot === null ? (
          <div className="m-auto flex flex-col items-center gap-2.5 text-sm text-muted-foreground">
            <Loader2Icon className="size-5 animate-spin" />
            <span>
              <T>Connecting to the local jtao service…</T>
            </span>
          </div>
        ) : allItems.length === 0 ? (
          <div className="m-auto flex max-w-md flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-card/50 p-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-muted/60">
              <LayoutDashboardIcon className="size-5 text-muted-foreground" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">
                <T>No jtao work items yet</T>
              </h2>
              <p className="text-xs leading-relaxed text-muted-foreground">
                <T>
                  Find <Var>.jtao/workflow/workflow.db</Var> in your T3 Code projects or scan a
                  local folder.
                </T>
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                disabled={workspaceBusy}
                onClick={() => void handleSync()}
              >
                {syncingFromT3 ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
                <span>{gt`Sync from T3 projects`}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={workspaceBusy}
                onClick={() => void handleScan()}
              >
                <FolderSearchIcon className="size-3.5" />
                <span>{gt`Scan folder`}</span>
              </Button>
            </div>
          </div>
        ) : viewMode === "graph" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 p-5">
            {workItemFilters}
            {graphData.hasCrossDeps ? (
              <>
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-2xs tabular-nums">
                      <T>
                        Dependencies: <Var>{graphData.edges.length}</Var> · Linked work items:{" "}
                        <Var>{graphData.linkedItemCount}</Var>
                      </T>
                    </span>
                    <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-2xs">
                      <button
                        type="button"
                        onClick={() => setOnlyLinked(true)}
                        className={cn(
                          "cursor-pointer rounded-xs px-2 py-0.5 font-medium transition-colors",
                          onlyLinked
                            ? "bg-card text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <T>Linked only</T> ({graphData.linkedItemCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setOnlyLinked(false)}
                        className={cn(
                          "cursor-pointer rounded-xs px-2 py-0.5 font-medium transition-colors",
                          !onlyLinked
                            ? "bg-card text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {gt`All`} ({visibleItems.length})
                      </button>
                    </div>
                  </div>
                  <span className="hidden text-2xs sm:inline">
                    <T>Select a work item for details · Drag to pan · ⌘/Ctrl + scroll to zoom</T>
                  </span>
                </div>
                <JtaoDagCanvas
                  nodes={graphData.nodes}
                  edges={graphData.edges}
                  nodeWidth={236}
                  nodeHeight={88}
                  pannable
                  highlightConnectedOnHover
                  className="min-h-0 flex-1"
                  onSelect={(key) => {
                    const found = graphData.itemByKey.get(key);
                    if (found) onSelectItem(found);
                  }}
                />
              </>
            ) : (
              <div className="m-auto flex max-w-md flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-card/50 p-8 text-center">
                <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-muted/60">
                  <GitForkIcon className="size-5 text-muted-foreground" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-foreground">
                    <T>No dependencies between work items</T>
                  </h2>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    <T>
                      No matching work items declare{" "}
                      <code className="font-mono">
                        <Var>depends_on</Var>
                      </code>
                      . Use the board to track progress and manage delivery.
                    </T>
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onViewModeChange("kanban")}
                >
                  <T>Back to the work item board</T>
                </Button>
              </div>
            )}
          </div>
        ) : viewMode === "kanban" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 pt-4 pb-4">
            <div className="shrink-0">{operationsTopStrip}</div>
            {visibleItems.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-border bg-card/40 py-14 text-center text-xs text-muted-foreground">
                <span>
                  <T>No work items match these filters.</T>
                </span>
                <Button type="button" size="xs" variant="outline" onClick={onResetFilters}>
                  <T>Show all work items</T>
                </Button>
              </div>
            ) : (
              <JtaoKanbanBoard
                items={visibleItems}
                activeFilter={activeFilter}
                showProjectBadge={showProjectBadge}
                busyKeys={busyKeys}
                onSelectItem={onSelectItem}
                onAction={onAction}
                onStartThread={onStartThread}
              />
            )}
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-5 py-5">
              {operationsTopStrip}

              {visibleItems.length === 0 ? (
                <div className="flex flex-col items-center gap-2.5 rounded-xl border border-dashed border-border bg-card/40 py-14 text-center text-xs text-muted-foreground">
                  <span>
                    <T>No work items match these filters.</T>
                  </span>
                  <Button type="button" size="xs" variant="outline" onClick={onResetFilters}>
                    <T>Show all work items</T>
                  </Button>
                </div>
              ) : (
                renderBoardBody()
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
