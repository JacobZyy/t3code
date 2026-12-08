import {
  FolderSearchIcon,
  GitForkIcon,
  Loader2Icon,
  RefreshCwIcon,
} from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";

import { isElectron } from "../../env";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { JtaoDagCanvas, type DagEdgeItem, type DagNodeItem, type DagTone } from "./JtaoDagCanvas";
import { LiveElapsed } from "./LiveElapsed";
import {
  EMPTY_OVERVIEW_COUNTS,
  STATE_META,
  computeFilterCounts,
  effectiveStateLabel,
  formatRelativeTimeZh,
  isDonePushed,
  isDoneToPush,
  workItemKey,
} from "./format";
import {
  retryJtaoConnection,
  runJtaoScan,
  runJtaoSyncFromT3,
} from "./jtaoStore";
import type {
  JtaoBackendStatus,
  JtaoConnectionState,
  JtaoFilterKey,
  OverviewSnapshot,
  ProgressState,
  WorkItemDepProgress,
  WorkItemProgress,
} from "./types";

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

export interface JtaoDependencyGraphViewProps {
  readonly snapshot: OverviewSnapshot | null;
  readonly visibleItems: readonly WorkItemProgress[];
  readonly activeFilter: JtaoFilterKey;
  readonly activeProjectLabel: string | null;
  readonly connection: JtaoConnectionState;
  readonly backendStatus: JtaoBackendStatus | null;
  readonly error: string | null;
  readonly scanning: boolean;
  readonly syncingFromT3: boolean;
  readonly restarting: boolean;
  readonly onSelectItem: (item: WorkItemProgress) => void;
  readonly onFilterChange: (filter: JtaoFilterKey | undefined) => void;
  readonly onResetFilters: () => void;
}

export const JtaoDependencyGraphView = memo(function JtaoDependencyGraphView({
  snapshot,
  visibleItems,
  activeFilter,
  activeProjectLabel,
  connection,
  backendStatus,
  error,
  scanning,
  syncingFromT3,
  restarting,
  onSelectItem,
  onFilterChange,
  onResetFilters,
}: JtaoDependencyGraphViewProps) {
  const [onlyLinked, setOnlyLinked] = useState(false);

  const allItems = snapshot?.items ?? [];
  const counts = snapshot?.counts ?? EMPTY_OVERVIEW_COUNTS;
  const filterCounts = useMemo(() => computeFilterCounts(allItems), [allItems]);

  const { nodes, edges, itemByKey, hasCrossDeps, linkedItemCount } = useMemo(() => {
    const allByKey = new Map<string, WorkItemProgress>();
    for (const item of allItems) {
      allByKey.set(workItemKey(item.workspacePath, item.id), item);
    }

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
      pulse: (item.state === "running" || item.state === "waiting") && item.liveProcess,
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
        const found = allByKey.get(key);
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
  }, [allItems, onlyLinked, visibleItems]);

  const groupedFallback = useMemo(() => {
    if (hasCrossDeps) return [];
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
  }, [hasCrossDeps, visibleItems]);

  const handleSync = useCallback(async () => {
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
  }, []);

  const handleScan = useCallback(async () => {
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
  }, []);

  const summaryPills: ReadonlyArray<{
    readonly key: JtaoFilterKey;
    readonly label: string;
    readonly count: number;
    readonly dotClass: string;
  }> = [
    { key: "running", label: "执行中", count: counts.running, dotClass: "bg-primary" },
    { key: "blocked", label: "阻塞", count: counts.blocked, dotClass: "bg-destructive" },
    { key: "merge_pending", label: "待合入", count: counts.mergePending, dotClass: "bg-warning" },
    { key: "waiting", label: "等待依赖", count: counts.waiting, dotClass: "bg-info" },
    { key: "to_push", label: "待推送", count: filterCounts.to_push, dotClass: "bg-info" },
    { key: "done", label: "已完成", count: counts.done, dotClass: "bg-success" },
  ];

  const workspaceErrors = (snapshot?.workspaces ?? []).filter((ws) => Boolean(ws.error));

  const liveBadge =
    connection === "live"
      ? { dot: "bg-success", text: "实时同步" }
      : connection === "connecting"
        ? { dot: "bg-warning animate-pulse", text: "连接中" }
        : connection === "unavailable"
          ? { dot: "bg-muted-foreground/40", text: "未就绪" }
          : { dot: "bg-destructive", text: "重连中" };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Top titlebar matching T3 Code 52px chrome */}
      <header
        className={cn(
          "flex h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5",
          "in-[[data-sidebar-state=collapsed]]:pl-[calc(var(--workspace-controls-left)+var(--workspace-titlebar-control-size)+0.75rem)]",
          isElectron && "drag-region",
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <GitForkIcon className="size-4 shrink-0 text-muted-foreground" />
          <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
            工单依赖总图
          </h1>
          {activeProjectLabel ? (
            <span className="truncate rounded-md border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
              {activeProjectLabel}
            </span>
          ) : null}
          {hasCrossDeps ? (
            <span className="hidden font-mono text-xs tabular-nums text-muted-foreground sm:inline">
              {edges.length} 条链路 · {linkedItemCount} 关联工单
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">
          {hasCrossDeps ? (
            <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-[11px]">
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
                仅依赖 ({linkedItemCount})
              </button>
            </div>
          ) : null}

          <span className="hidden items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground md:inline-flex">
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
            {scanning ? <Loader2Icon className="size-3 animate-spin" /> : <FolderSearchIcon className="size-3" />}
            <span>扫描目录</span>
          </Button>
        </div>
      </header>

      {/* Interactive quick-filter status bar */}
      {snapshot && allItems.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/15 px-5 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {summaryPills
              .filter((p) => p.count > 0 || activeFilter === p.key)
              .map((pill) => {
                const selected = activeFilter === pill.key;
                return (
                  <button
                    key={pill.key}
                    type="button"
                    onClick={() => onFilterChange(selected ? undefined : pill.key)}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs transition-colors",
                      selected
                        ? "border-primary/40 bg-primary/12 font-medium text-primary"
                        : "border-border/80 bg-card/80 text-muted-foreground hover:border-foreground/20 hover:text-foreground",
                    )}
                  >
                    <span className={cn("size-1.5 rounded-full", pill.dotClass)} />
                    <span>{pill.label}</span>
                    <span className="font-mono text-[11px] tabular-nums opacity-80">
                      {pill.count}
                    </span>
                  </button>
                );
              })}
            {activeFilter !== "all" || activeProjectLabel ? (
              <button
                type="button"
                onClick={onResetFilters}
                className="cursor-pointer px-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                清除筛选
              </button>
            ) : null}
          </div>

          <span className="hidden text-[11px] text-muted-foreground lg:inline">
            点击任意工单节点查看内部 DAG 与实时日志
            {hasCrossDeps ? " · 拖拽平移 · ⌘/Ctrl + 滚轮缩放" : ""}
          </span>
        </div>
      ) : null}

      {workspaceErrors.length > 0 ? (
        <div className="mx-5 mt-3 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {workspaceErrors.map((ws) => (
            <div key={ws.path}>
              无法读取 {ws.label}：{ws.error}
            </div>
          ))}
        </div>
      ) : null}

      {/* Main content area */}
      <div className="flex min-h-0 flex-1 flex-col p-5">
        {connection === "unavailable" ? (
          <div className="m-auto flex max-w-md flex-col items-center gap-3 rounded-2xl border border-border bg-card/80 p-8 text-center shadow-xs">
            <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-muted/60">
              <GitForkIcon className="size-5 text-muted-foreground" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">本地 jtao 服务未就绪</h2>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {backendStatus?.hint ?? error ?? "请确认已安装支持 `jtao ui` 的最新版本。"}
              </p>
              {backendStatus?.binaryPath ? (
                <p className="pt-1 font-mono text-[11px] text-muted-foreground/80">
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
              <GitForkIcon className="size-5 text-muted-foreground" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">还没有可展示的 jtao 工单</h2>
              <p className="text-xs leading-relaxed text-muted-foreground">
                可以从当前 T3 Code 已添加的项目中自动发现 `.jtao/workflow/workflow.db`，或手动扫描本地代码根目录。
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
        ) : visibleItems.length === 0 ? (
          <div className="m-auto flex flex-col items-center gap-2.5 text-center text-xs text-muted-foreground">
            <span>当前筛选条件下没有匹配的工单</span>
            <Button type="button" size="xs" variant="outline" onClick={onResetFilters}>
              显示全部工单
            </Button>
          </div>
        ) : hasCrossDeps ? (
          <JtaoDagCanvas
            nodes={nodes}
            edges={edges}
            nodeWidth={236}
            nodeHeight={88}
            pannable
            highlightConnectedOnHover
            className="min-h-0 flex-1"
            onSelect={(key) => {
              const found = itemByKey.get(key);
              if (found) onSelectItem(found);
            }}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
            <div className="flex shrink-0 items-center justify-between gap-3 rounded-xl border border-dashed border-border bg-muted/25 px-4 py-2.5 text-xs text-muted-foreground">
              <span>
                当前筛选下尚无跨工单 <code className="font-mono text-foreground/80">depends_on</code>{" "}
                依赖连线；建单时声明依赖后此处会自动渲染有向依赖图。以下按项目平铺展示，点击任意卡片进入详情。
              </span>
            </div>

            <div className="space-y-5">
              {groupedFallback.map((group) => (
                <section key={group.projectKey} className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-foreground">
                      {group.label}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {group.items.length} 单
                    </span>
                    <span className="h-px flex-1 bg-border/60" />
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {group.items.map((item) => {
                      const meta = STATE_META[item.state];
                      const pct =
                        item.totalNodes > 0
                          ? Math.round((item.doneNodes / item.totalNodes) * 100)
                          : 0;
                      return (
                        <button
                          key={workItemKey(item.workspacePath, item.id)}
                          type="button"
                          onClick={() => onSelectItem(item)}
                          className="group relative flex cursor-pointer flex-col gap-2 overflow-hidden rounded-xl border border-border/85 bg-card p-3.5 text-left transition-all hover:border-foreground/25 hover:shadow-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          <span
                            aria-hidden
                            className={cn("absolute inset-y-0 left-0 w-1", meta.dotClass)}
                          />
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5 font-medium",
                                meta.pillClass,
                              )}
                            >
                              <span className={cn("size-1.5 rounded-full", meta.dotClass)} />
                              {effectiveStateLabel(item)}
                            </span>
                            <span className="font-mono tabular-nums text-muted-foreground">
                              {item.state === "running" && item.activeStartedAt ? (
                                <LiveElapsed
                                  startedAt={item.activeStartedAt}
                                  active={item.liveProcess}
                                />
                              ) : (
                                formatRelativeTimeZh(item.updatedAt)
                              )}
                            </span>
                          </div>

                          <div className="line-clamp-2 text-sm leading-snug font-medium text-foreground">
                            {item.title}
                          </div>

                          <div className="truncate text-xs text-muted-foreground">
                            {item.statusLine}
                          </div>

                          <div className="mt-auto flex items-center gap-2 pt-1 text-[11px] text-muted-foreground">
                            <span className="h-1 flex-1 overflow-hidden rounded-full bg-border/70">
                              <span
                                className={cn("block h-full rounded-full", meta.dotClass)}
                                style={{ width: `${pct}%` }}
                              />
                            </span>
                            <span className="font-mono tabular-nums">
                              {item.doneNodes}/{item.totalNodes}
                            </span>
                            {isDoneToPush(item) ? (
                              <span className="font-medium text-info-foreground">待推送</span>
                            ) : isDonePushed(item) ? (
                              <span className="text-success-foreground">已推送</span>
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
