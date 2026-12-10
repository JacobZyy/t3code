import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  Columns3Icon,
  CopyIcon,
  FolderSearchIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitForkIcon,
  LayoutDashboardIcon,
  LayoutListIcon,
  Link2Icon,
  Loader2Icon,
  MessageSquarePlusIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  UploadIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { memo, useState } from "react";

import { isElectron } from "../../env";
import { cn } from "~/lib/utils";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { JtaoDagCanvas, type DagEdgeItem, type DagNodeItem, type DagTone } from "./JtaoDagCanvas";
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
  formatRelativeTimeZh,
  isDonePushed,
  isDoneToPush,
  matchesJtaoFilter,
  resolvePrimaryAction,
  workItemKey,
} from "./format";
import { retryJtaoConnection, runJtaoScan, runJtaoSyncFromT3 } from "./jtaoStore";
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
  visibleItems,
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
  onResetFilters,
  onAction,
  onStartThread,
}: JtaoOverviewBoardProps) {
  const [onlyLinked, setOnlyLinked] = useState(true);
  const [showAllCompleted, setShowAllCompleted] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const workspaces = snapshot?.workspaces ?? [];
  const allItems = snapshot?.items ?? [];
  const scopedItems = allItems.filter((item) =>
    itemMatchesRepoScope(item, repoScope.workspacePaths),
  );
  const scopedFilterCounts = computeFilterCounts(scopedItems);
  const totalFilterCounts = computeFilterCounts(allItems);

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
          label: dep.require === "pushed" ? "需推送" : "完成后",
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
        ? "已推送 ✓"
        : isDoneToPush(item)
          ? "待推送"
          : effectiveStateLabel(item),
      tone: workItemTone(item.state),
      badge:
        item.integration && item.state !== "merge_pending"
          ? "合入阻塞"
          : item.nodes.some((n) => n.retryCount > 0) && item.state !== "done"
            ? "含重试"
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
              tag: dep.status === "merge_pending" ? "待合入" : dep.status,
              title: dep.title || dep.workItemId,
              meta: dep.reason || "未注册上游",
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
      toastManager.add({ type: "error", title: `复制 ${label} 失败` });
      return;
    }
    setCopiedKey(key);
    toastManager.add({ type: "success", title: `已复制 ${label}` });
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
            ? `已同步 ${res.discovered} 个 jtao 仓库`
            : `已检查 ${res.checked} 个 T3 项目，未发现新的 .jtao 工单库`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: err instanceof Error ? err.message : "同步失败",
      });
    }
  };

  const handleScan = async () => {
    const picker = window.desktopBridge?.pickFolder;
    if (typeof picker !== "function") {
      toastManager.add({ type: "info", title: "请在左侧搜索栏右侧菜单中输入目录路径扫描" });
      return;
    }
    try {
      const picked = await picker();
      if (!picked) return;
      const res = await runJtaoScan(picked);
      toastManager.add({
        type: "success",
        title: `扫描完成，发现 ${res.discovered} 个 jtao 仓库`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: err instanceof Error ? err.message : "扫描失败",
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
      ? { dot: "bg-success", text: "实时同步" }
      : connection === "connecting"
        ? { dot: "bg-warning", text: "连接中" }
        : connection === "unavailable"
          ? { dot: "bg-muted-foreground/40", text: "未就绪" }
          : { dot: "bg-destructive", text: "重连中" };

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
      title: "需人工介入",
      count: scopedFilterCounts.attention,
      sublabel: scopedFilterCounts.attention > 0 ? "阻塞 / 待合入" : "当前无阻塞",
      activeToneClass: "border-destructive/45 bg-destructive/8",
      accentTextClass:
        scopedFilterCounts.attention > 0 ? "text-destructive-foreground" : "text-foreground",
      dotClass: scopedFilterCounts.attention > 0 ? "bg-destructive" : "bg-muted-foreground/40",
    },
    {
      filterKey: "running",
      title: "执行中",
      count: scopedFilterCounts.running,
      sublabel:
        scopedFilterCounts.waiting > 0 ? `等待依赖 ${scopedFilterCounts.waiting}` : "后台活跃任务",
      activeToneClass: "border-primary/45 bg-primary/8",
      accentTextClass: scopedFilterCounts.running > 0 ? "text-primary" : "text-foreground",
      dotClass: scopedFilterCounts.running > 0 ? "bg-primary" : "bg-muted-foreground/40",
    },
    {
      filterKey: "to_push",
      title: "待推送交付",
      count: scopedFilterCounts.to_push,
      sublabel: scopedFilterCounts.to_push > 0 ? "已合入，待推送远端" : "已全部同步",
      activeToneClass: "border-info/45 bg-info/8",
      accentTextClass: scopedFilterCounts.to_push > 0 ? "text-info-foreground" : "text-foreground",
      dotClass: scopedFilterCounts.to_push > 0 ? "bg-info" : "bg-muted-foreground/40",
    },
    {
      filterKey: "done",
      title: "已完成",
      count: scopedFilterCounts.done,
      sublabel: `已推送 ${scopedFilterCounts.pushed}`,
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
    const primaryAction = resolvePrimaryAction(item);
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
                {effectiveStateLabel(item)}
              </span>
              <span className="rounded border border-border/80 bg-card/80 px-1.5 py-0.5 font-mono text-muted-foreground">
                {item.projectLabel}
              </span>
              <span className="font-mono tabular-nums text-muted-foreground">
                {item.doneNodes}/{item.totalNodes} 步骤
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
              <span>发起会话</span>
            </button>
            {integration?.worktreePath ? (
              <button
                type="button"
                onClick={() =>
                  void handleCopy(`wt-${key}`, "Worktree 路径", integration.worktreePath!)
                }
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-card/90 px-2 text-2xs font-medium text-foreground transition-colors hover:bg-card"
              >
                {copiedKey === `wt-${key}` ? (
                  <CheckIcon className="size-3 text-success-foreground" />
                ) : (
                  <CopyIcon className="size-3 text-muted-foreground" />
                )}
                <span>复制 Worktree</span>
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
                <span>{integrationCopy.title}</span>
                {integration?.targetBranch ? (
                  <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                    <GitBranchIcon className="size-2.5" />
                    {integration.targetBranch}
                  </span>
                ) : null}
              </div>
              <p className="text-2xs text-muted-foreground">{integrationCopy.hint}</p>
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
                      +{files.length - 4} 文件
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
                    重试 {focusNode.retryCount}/{focusNode.maxRetries}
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
            更新于 {formatRelativeTimeZh(item.updatedAt)}
          </span>
        </div>
      </div>
    );
  };

  const renderLiveRunCard = (item: WorkItemProgress) => {
    const key = workItemKey(item.workspacePath, item.id);
    const busy = busyKeys.has(key);
    const meta = STATE_META[item.state];
    const primaryAction = resolvePrimaryAction(item);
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
                {effectiveStateLabel(item)}
              </span>
              <span className="rounded border border-border/80 bg-muted/50 px-1.5 py-0.5 font-mono text-muted-foreground">
                {item.projectLabel}
              </span>
              {retriedNodeCount > 0 ? (
                <span className="rounded bg-warning/15 px-1.5 py-0.5 font-mono text-3xs font-medium text-warning-foreground">
                  含重试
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
              label="用此工单发起会话"
              render={
                <button
                  type="button"
                  aria-label={`用工单 ${item.title} 发起会话`}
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
            <span className="text-muted-foreground">等待前置：</span>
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
            <span className="text-2xs text-muted-foreground">当前步骤：</span>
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
              {formatRelativeTimeZh(item.updatedAt)}
            </span>
          )}
        </div>
      </div>
    );
  };

  const renderPushRow = (item: WorkItemProgress) => {
    const key = workItemKey(item.workspacePath, item.id);
    const busy = busyKeys.has(key);
    const primaryAction = resolvePrimaryAction(item);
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
                    `提交哈希 ${item.commit!.shortHash}`,
                    item.commit!.hash,
                  );
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-border/80 bg-card px-1.5 py-0.5 font-mono text-2xs text-foreground/85 hover:border-foreground/30"
              >
                <GitCommitHorizontalIcon className="size-3 text-muted-foreground" />
                <span>{copiedKey === `push-hash-${key}` ? "✓ 已复制" : item.commit.shortHash}</span>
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
    const primaryAction = resolvePrimaryAction(item);
    const deliveryTag = isDonePushed(item)
      ? "已推送"
      : isDoneToPush(item)
        ? "待推送"
        : item.state === "done"
          ? "已完成"
          : effectiveStateLabel(item);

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
          {formatRelativeTimeZh(item.updatedAt)}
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
                  {group.items.length} 单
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
            <span className="font-medium text-foreground">需人工介入 ({visibleItems.length})</span>
            <span>点击卡片进入步骤与日志详情</span>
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
              {activeFilter === "running" ? "执行中" : "等待依赖"} ({visibleItems.length})
            </span>
            <span>点击卡片查看实时步骤与日志</span>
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
            <span className="font-medium text-foreground">待推送交付 ({visibleItems.length})</span>
          </div>
          <div className="space-y-2">{visibleItems.map(renderPushRow)}</div>
        </section>
      );
    }

    if (activeFilter !== "all") {
      return (
        <section className="space-y-2">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-medium text-foreground">工单列表 ({visibleItems.length})</span>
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
              <h2 className="text-xs font-semibold tracking-wide text-foreground">需立即处理</h2>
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
                正在执行与排队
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
              <h2 className="text-xs font-semibold tracking-wide text-foreground">待推送交付</h2>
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
                  待处理与近期工单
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
                  展开其余 {hiddenCompletedCount} 条已完成
                </button>
              ) : showAllCompleted && completedItems.length > INITIAL_COMPLETED_LIMIT ? (
                <button
                  type="button"
                  onClick={() => setShowAllCompleted(false)}
                  className="cursor-pointer text-xs text-muted-foreground hover:text-foreground"
                >
                  收起历史工单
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
                  展开其余 {hiddenCompletedCount} 条已完成工单
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    );
  };

  const showRepoBar =
    workspaces.length > 1 || sessionScopeOption !== null || activeFilter !== "all";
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
                {selected ? <span className="font-mono text-3xs text-primary">已筛选</span> : null}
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

      {/* Single-row Session Quick-Filter + Project Filter Bar */}
      {showRepoBar ? (
        <div className="flex items-center justify-between gap-3">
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
                      <span>当前会话：{sessionScopeOption.title}</span>
                      <span className="font-mono text-2xs tabular-nums opacity-80">
                        {sessionScopeOption.matchedCount}
                      </span>
                    </span>
                    <SharedTooltipTrigger
                      side="top"
                      label="取消当前会话快筛"
                      render={
                        <button
                          type="button"
                          aria-label="取消当前会话仓库筛选"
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
                    <span>当前会话：{sessionScopeOption.title}</span>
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
                <span>全部仓库</span>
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
          ) : (
            <div />
          )}

          {activeFilter !== "all" || repoScope.mode !== "all" ? (
            <button
              type="button"
              onClick={onResetFilters}
              className="shrink-0 cursor-pointer text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              重置筛选
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* 52px Top Bar */}
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/70 px-5"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {viewMode === "graph" ? (
            <GitForkIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : viewMode === "list" ? (
            <LayoutListIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <Columns3Icon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
            {viewMode === "graph" ? "工单依赖图" : viewMode === "list" ? "工单列表" : "工单看板"}
          </h1>
          {repoScope.label ? (
            <span
              className={cn(
                "inline-flex max-w-48 items-center gap-1 truncate rounded-md border px-2 py-0.5 font-mono text-2xs",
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
            {workspaces.length} 仓库 · {totalFilterCounts.all} 单
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <div
            role="group"
            aria-label="总览视图切换"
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
              <span>看板</span>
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
              <span>列表</span>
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
              <span>依赖图</span>
              {depEdgeCount > 0 ? (
                <span className="font-mono text-3xs tabular-nums opacity-75">{depEdgeCount}</span>
              ) : null}
            </button>
          </div>

          <span className="hidden items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-2xs text-muted-foreground md:inline-flex">
            <span className={cn("size-1.5 rounded-full", liveBadge.dot)} />
            <span>{liveBadge.text}</span>
          </span>

          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={scanning}
            onClick={() => void handleScan()}
          >
            {scanning ? (
              <Loader2Icon className="size-3 animate-spin" />
            ) : (
              <FolderSearchIcon className="size-3" />
            )}
            <span>扫描目录</span>
          </Button>
        </div>
      </WorkspacePageHeader>

      {workspaceErrors.length > 0 ? (
        <div className="mx-5 mt-3 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {workspaceErrors.map((ws) => (
            <div key={ws.path}>
              无法读取 {ws.label}：{ws.error}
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
              <h2 className="text-sm font-semibold text-foreground">本地 jtao 服务未就绪</h2>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {backendStatus?.hint ?? error ?? "请确认已安装支持 `jtao ui` 的最新版本。"}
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
              <span>重新检测并启动</span>
            </Button>
          </div>
        ) : snapshot === null ? (
          <div className="m-auto flex flex-col items-center gap-2.5 text-sm text-muted-foreground">
            <Loader2Icon className="size-5 animate-spin" />
            <span>正在连接本地 jtao 工单服务…</span>
          </div>
        ) : allItems.length === 0 ? (
          <div className="m-auto flex max-w-md flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-card/50 p-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-muted/60">
              <LayoutDashboardIcon className="size-5 text-muted-foreground" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">还没有可展示的 jtao 工单</h2>
              <p className="text-xs leading-relaxed text-muted-foreground">
                可以从当前 T3 Code 已添加的项目中自动发现
                `.jtao/workflow/workflow.db`，或手动扫描本地代码根目录。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                disabled={syncingFromT3}
                onClick={() => void handleSync()}
              >
                {syncingFromT3 ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
                <span>从 T3 项目同步</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={scanning}
                onClick={() => void handleScan()}
              >
                <FolderSearchIcon className="size-3.5" />
                <span>扫描目录</span>
              </Button>
            </div>
          </div>
        ) : viewMode === "graph" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 p-5">
            {graphData.hasCrossDeps ? (
              <>
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-2xs tabular-nums">
                      {graphData.edges.length} 条依赖链路 · {graphData.linkedItemCount} 个关联工单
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
                        仅依赖 ({graphData.linkedItemCount})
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
                        全部 ({visibleItems.length})
                      </button>
                    </div>
                  </div>
                  <span className="hidden text-2xs sm:inline">
                    点击工单节点进入详情 · 拖拽平移 · ⌘/Ctrl + 滚轮缩放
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
                  <h2 className="text-sm font-semibold text-foreground">暂无跨工单依赖连线</h2>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    当前筛选下没有声明 <code className="font-mono">depends_on</code>{" "}
                    的工单；日常进度与交付操作可直接在「看板」视图完成。
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onViewModeChange("kanban")}
                >
                  返回工单看板
                </Button>
              </div>
            )}
          </div>
        ) : viewMode === "kanban" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 pt-4 pb-4">
            <div className="shrink-0">{operationsTopStrip}</div>
            {visibleItems.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-border bg-card/40 py-14 text-center text-xs text-muted-foreground">
                <span>当前筛选条件下没有匹配的工单</span>
                <Button type="button" size="xs" variant="outline" onClick={onResetFilters}>
                  显示全部工单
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
                  <span>当前筛选条件下没有匹配的工单</span>
                  <Button type="button" size="xs" variant="outline" onClick={onResetFilters}>
                    显示全部工单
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
