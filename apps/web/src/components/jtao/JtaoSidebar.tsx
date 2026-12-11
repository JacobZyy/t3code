import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  FolderIcon,
  FolderSearchIcon,
  LayoutDashboardIcon,
  ListFilterIcon,
  Loader2Icon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { memo, useState, type FormEvent } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../ui/sidebar";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { toastManager } from "../ui/toast";
import { JtaoWorkItemCard } from "./JtaoWorkItemCard";
import {
  computeFilterCounts,
  matchesJtaoFilter,
  matchesJtaoSearch,
  partitionSidebarItems,
  workItemKey,
} from "./format";
import {
  refreshJtaoOverview,
  retryJtaoConnection,
  runJtaoScan,
  runJtaoSyncFromT3,
  runJtaoWorkItemAction,
  useJtaoOverview,
} from "./jtaoStore";
import { parseJtaoRouteSearch, type JtaoRouteSearch } from "./routeState";
import { itemMatchesRepoScope, resolveActiveRepoScope } from "./t3Context";
import type { JtaoFilterKey, WorkItemActionKind, WorkItemProgress } from "./types";
import { useActiveSessionRepoContext } from "./useT3JtaoBridge";

const FILTER_OPTIONS: ReadonlyArray<{
  readonly key: JtaoFilterKey;
  readonly label: string;
  readonly alwaysShow?: boolean;
}> = [
  { key: "all", label: "全部工单", alwaysShow: true },
  { key: "attention", label: "需要关注（阻塞 / 待合入）", alwaysShow: true },
  { key: "running", label: "执行中", alwaysShow: true },
  { key: "waiting", label: "等待依赖" },
  { key: "blocked", label: "已阻塞" },
  { key: "merge_pending", label: "待合入" },
  { key: "to_push", label: "待推送", alwaysShow: true },
  { key: "paused", label: "已暂停" },
  { key: "idle", label: "待开始", alwaysShow: true },
  { key: "done", label: "已完成", alwaysShow: true },
  { key: "pushed", label: "已推送" },
  { key: "cancelled", label: "已终止" },
  { key: "archived", label: "已归档", alwaysShow: true },
];

export const JtaoSidebar = memo(function JtaoSidebar() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const rawSearch = useLocation({
    select: (loc) => loc.search as Record<string, unknown>,
  });
  const search = parseJtaoRouteSearch(rawSearch);
  const activeFilter: JtaoFilterKey = search.filter ?? "all";
  const activeProject = search.project ?? "all";
  const selectedKey =
    !search.mode && search.workspace && search.workItem
      ? workItemKey(search.workspace, search.workItem)
      : null;

  const {
    snapshot,
    backendStatus,
    connection,
    error,
    busyKeys,
    scanning,
    syncingFromT3,
    restarting,
  } = useJtaoOverview({ eager: true });

  const [query, setQuery] = useState("");
  const [showManualScan, setShowManualScan] = useState(false);
  const [scanPath, setScanPath] = useState("~/Documents");
  const [completedExpanded, setCompletedExpanded] = useState<boolean | null>(null);
  const [attentionExpanded, setAttentionExpanded] = useState(true);
  const [activeExpanded, setActiveExpanded] = useState(true);
  const [pendingExpanded, setPendingExpanded] = useState(true);

  const updateSearch = (
    patch: Partial<JtaoRouteSearch>,
    opts?: { readonly closeMobile?: boolean },
  ) => {
    const next: JtaoRouteSearch = {
      ...search,
      mode: undefined,
      bug: undefined,
      ...patch,
    };
    if (opts?.closeMobile && isMobile) {
      setOpenMobile(false);
    }
    void navigate({
      to: "/jtao",
      search: parseJtaoRouteSearch(next as Record<string, unknown>),
    });
  };

  const workspaces = snapshot?.workspaces ?? [];
  const allItems = snapshot?.items ?? [];
  const sessionContext = useActiveSessionRepoContext(workspaces);
  const repoScope = resolveActiveRepoScope({
    manualProject: search.project,
    scope: search.scope,
    workspaces,
    sessionProjectTitle: sessionContext.project?.title ?? null,
    sessionWorkspacePaths: sessionContext.matchedWorkspacePaths,
  });

  const scopedItems = allItems.filter((item) =>
    itemMatchesRepoScope(item, repoScope.workspacePaths),
  );
  const filterCounts = computeFilterCounts(scopedItems);

  const effectiveProject =
    activeProject !== "all" && workspaces.some((ws) => ws.path === activeProject)
      ? activeProject
      : "all";

  const visibleItems = scopedItems.filter((item) => {
    if (!matchesJtaoFilter(item, activeFilter)) return false;
    if (!matchesJtaoSearch(item, query)) return false;
    return true;
  });

  const groups = partitionSidebarItems(visibleItems);
  const hasOpenGroups =
    groups.attention.length > 0 || groups.active.length > 0 || groups.pending.length > 0;
  const showCompleted =
    activeFilter === "done" ||
    activeFilter === "pushed" ||
    activeFilter === "cancelled" ||
    query.trim().length > 0
      ? true
      : (completedExpanded ?? !hasOpenGroups);

  const archivedGroups = (() => {
    if (activeFilter !== "archived") return [];
    const byProject = new Map<string, { label: string; items: WorkItemProgress[] }>();
    for (const item of visibleItems) {
      const key = item.projectPath || item.workspacePath;
      const bucket = byProject.get(key);
      if (bucket) {
        bucket.items.push(item);
      } else {
        byProject.set(key, { label: item.projectLabel, items: [item] });
      }
    }
    return Array.from(byProject.entries())
      .map(([projectKey, group]) => ({ projectKey, ...group }))
      .sort((a, b) => a.label.localeCompare(b.label));
  })();

  const handleSelectItem = (item: WorkItemProgress) => {
    updateSearch(
      {
        workspace: item.workspacePath,
        workItem: item.id,
        node: undefined,
      },
      { closeMobile: true },
    );
  };

  const handleShowBoard = () => {
    updateSearch(
      {
        workspace: undefined,
        workItem: undefined,
        node: undefined,
        view: undefined,
      },
      { closeMobile: true },
    );
  };

  const handleAction = async (item: WorkItemProgress, action: WorkItemActionKind) => {
    try {
      const message = await runJtaoWorkItemAction(item, action);
      toastManager.add({ type: "success", title: message });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: err instanceof Error ? err.message : "操作失败",
      });
    }
  };

  const handlePickAndScan = async () => {
    const picker = window.desktopBridge?.pickFolder;
    if (typeof picker === "function") {
      try {
        const picked = await picker();
        if (!picked) return;
        const res = await runJtaoScan(picked);
        toastManager.add({
          type: "success",
          title: `扫描完成，发现 ${res.discovered} 个 jtao 仓库`,
        });
        return;
      } catch (err) {
        toastManager.add({
          type: "error",
          title: err instanceof Error ? err.message : "扫描目录失败",
        });
        return;
      }
    }
    setShowManualScan((prev) => !prev);
  };

  const handleManualScanSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = scanPath.trim();
    if (!trimmed) return;
    try {
      const res = await runJtaoScan(trimmed);
      toastManager.add({
        type: "success",
        title: `扫描完成，发现 ${res.discovered} 个 jtao 仓库`,
      });
      setShowManualScan(false);
    } catch (err) {
      toastManager.add({
        type: "error",
        title: err instanceof Error ? err.message : "扫描目录失败",
      });
    }
  };

  const handleSyncFromT3 = async () => {
    try {
      const res = await runJtaoSyncFromT3();
      toastManager.add({
        type: res.discovered > 0 ? "success" : "info",
        title:
          res.discovered > 0
            ? `已从 T3 项目同步 ${res.discovered} 个 jtao 仓库`
            : `已检查 ${res.checked} 个 T3 项目，未发现新的 .jtao 工单库`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: err instanceof Error ? err.message : "同步 T3 项目失败",
      });
    }
  };

  const activeFilterLabel =
    FILTER_OPTIONS.find((opt) => opt.key === activeFilter)?.label ?? activeFilter;
  const activeScopeChipLabel =
    repoScope.mode === "session"
      ? `会话 · ${repoScope.label ?? "当前项目"}`
      : repoScope.mode === "manual"
        ? repoScope.label
        : null;
  const hasSessionScopeOption =
    sessionContext.project !== null && sessionContext.matchedWorkspacePaths.length > 0;

  const boardBadge =
    filterCounts.attention > 0
      ? {
          text: `${filterCounts.attention} 待处理`,
          className: "bg-destructive/15 text-destructive-foreground",
        }
      : filterCounts.running > 0
        ? {
            text: `${filterCounts.running} 运行中`,
            className: "bg-primary/15 text-primary",
          }
        : null;

  const renderSection = (
    title: string,
    items: readonly WorkItemProgress[],
    expanded: boolean,
    onToggle: () => void,
    options?: { readonly dimmed?: boolean; readonly tone?: "muted" | "emphasized" | "accent" },
  ) => {
    if (items.length === 0) return null;
    return (
      <div className="mt-1">
        <div className="mx-0.5 h-8">
          <CollapsibleSectionHeader
            expanded={expanded}
            onClick={onToggle}
            tone={options?.tone ?? "muted"}
            accessory={<span className="font-normal tabular-nums">{items.length}</span>}
          >
            {title}
          </CollapsibleSectionHeader>
        </div>
        {expanded ? (
          <ul className="m-0 p-0">
            {items.map((item) => {
              const key = workItemKey(item.workspacePath, item.id);
              return (
                <JtaoWorkItemCard
                  key={key}
                  item={item}
                  selected={selectedKey === key}
                  busy={busyKeys.has(key)}
                  dimmed={Boolean(options?.dimmed)}
                  onSelect={handleSelectItem}
                  onAction={(target, action) => void handleAction(target, action)}
                />
              );
            })}
          </ul>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="jtao-sidebar">
      <SidebarContent
        className="min-h-full"
        fixedHeader={
          <SidebarGroup className="z-1">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1">
                <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
                  <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
                  <SidebarInput
                    nativeInput
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    placeholder="搜索工单"
                    aria-label="搜索 jtao 工单"
                    className="min-w-0 flex-1"
                  />
                  {query ? (
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="ghost-muted"
                      aria-label="清空搜索"
                      onClick={() => setQuery("")}
                    >
                      <XIcon className="size-3" />
                    </Button>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center">
                  {workspaces.length > 0 ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <SidebarHeaderIconButton
                            label={
                              activeScopeChipLabel ? `仓库：${activeScopeChipLabel}` : "按仓库筛选"
                            }
                          />
                        }
                      >
                        <FolderIcon className={cn(repoScope.mode !== "all" && "text-primary")} />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        {hasSessionScopeOption ? (
                          <MenuItem
                            onClick={() => updateSearch({ project: undefined, scope: undefined })}
                          >
                            <MenuItemLabel>
                              <span className="flex w-full items-center justify-between gap-4">
                                <span>跟随当前会话 · {sessionContext.project!.title}</span>
                                {repoScope.mode === "session" ? (
                                  <CheckIcon className="size-3.5 text-primary" />
                                ) : null}
                              </span>
                            </MenuItemLabel>
                          </MenuItem>
                        ) : null}
                        <MenuItem
                          onClick={() => updateSearch({ project: undefined, scope: "all" })}
                        >
                          <MenuItemLabel>
                            <span className="flex w-full items-center justify-between gap-4">
                              <span>全部仓库</span>
                              {repoScope.mode === "all" ? <CheckIcon className="size-3.5" /> : null}
                            </span>
                          </MenuItemLabel>
                        </MenuItem>
                        <MenuSeparator />
                        {workspaces.map((ws) => (
                          <MenuItem
                            key={ws.path}
                            onClick={() => updateSearch({ project: ws.path, scope: undefined })}
                          >
                            <MenuItemLabel>
                              <span className="flex w-full items-center justify-between gap-4">
                                <span className="truncate font-mono text-xs">{ws.label}</span>
                                <span className="flex items-center gap-1.5 font-mono text-2xs tabular-nums text-muted-foreground">
                                  <span>{ws.workItemCount}</span>
                                  {repoScope.mode === "manual" && effectiveProject === ws.path ? (
                                    <CheckIcon className="size-3.5 text-foreground" />
                                  ) : null}
                                </span>
                              </span>
                            </MenuItemLabel>
                          </MenuItem>
                        ))}
                      </MenuPopup>
                    </Menu>
                  ) : null}

                  <Menu>
                    <MenuTrigger
                      render={
                        <SidebarHeaderIconButton
                          label={
                            activeFilter === "all" ? "按状态筛选" : `状态：${activeFilterLabel}`
                          }
                        />
                      }
                    >
                      <ListFilterIcon className={cn(activeFilter !== "all" && "text-primary")} />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      {FILTER_OPTIONS.filter(
                        (opt) =>
                          opt.alwaysShow || filterCounts[opt.key] > 0 || activeFilter === opt.key,
                      ).map((opt) => (
                        <MenuItem
                          key={opt.key}
                          onClick={() =>
                            updateSearch({ filter: opt.key === "all" ? undefined : opt.key })
                          }
                        >
                          <MenuItemLabel>
                            <span className="flex w-full items-center justify-between gap-4">
                              <span>{opt.label}</span>
                              <span className="flex items-center gap-1.5 font-mono text-2xs tabular-nums text-muted-foreground">
                                <span>{filterCounts[opt.key]}</span>
                                {activeFilter === opt.key ? (
                                  <CheckIcon className="size-3.5 text-foreground" />
                                ) : null}
                              </span>
                            </span>
                          </MenuItemLabel>
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>

                  <Menu>
                    <MenuTrigger
                      render={
                        <SidebarHeaderIconButton
                          label="扫描与同步仓库"
                          disabled={scanning || syncingFromT3}
                        />
                      }
                    >
                      {scanning || syncingFromT3 ? (
                        <Loader2Icon className="animate-spin" />
                      ) : (
                        <FolderSearchIcon />
                      )}
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem onClick={() => void handlePickAndScan()}>
                        <MenuItemLabel>扫描目录发现工单库…</MenuItemLabel>
                      </MenuItem>
                      <MenuItem onClick={() => setShowManualScan((prev) => !prev)}>
                        <MenuItemLabel>手动输入路径扫描</MenuItemLabel>
                      </MenuItem>
                      <MenuItem onClick={() => void handleSyncFromT3()}>
                        <MenuItemLabel>从 T3 已添加项目同步</MenuItemLabel>
                      </MenuItem>
                      <MenuSeparator />
                      <MenuItem onClick={() => void refreshJtaoOverview()}>
                        <MenuItemLabel>立即刷新</MenuItemLabel>
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                </div>
              </div>

              {showManualScan ? (
                <form
                  onSubmit={(event) => void handleManualScanSubmit(event)}
                  className="flex items-center gap-1 rounded-md border border-sidebar-border bg-background/80 p-1"
                >
                  <input
                    type="text"
                    value={scanPath}
                    onChange={(event) => setScanPath(event.currentTarget.value)}
                    placeholder="~/Documents/workspace"
                    className="h-6 min-w-0 flex-1 bg-transparent px-1.5 font-mono text-xs text-foreground outline-none"
                  />
                  <Button type="submit" size="xs" disabled={scanning}>
                    {scanning ? "扫描中" : "扫描"}
                  </Button>
                  <Button
                    type="button"
                    size="icon-micro"
                    variant="ghost"
                    aria-label="取消扫描"
                    onClick={() => setShowManualScan(false)}
                  >
                    <XIcon className="size-3" />
                  </Button>
                </form>
              ) : null}

              <button
                type="button"
                data-testid="jtao-sidebar-board-entry"
                onClick={handleShowBoard}
                aria-current={selectedKey === null ? "page" : undefined}
                className={cn(
                  "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  selectedKey === null
                    ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                <LayoutDashboardIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
                <span className="min-w-0 flex-1 truncate">工单看板</span>
                {boardBadge ? (
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 font-mono text-3xs leading-none font-medium tabular-nums",
                      boardBadge.className,
                    )}
                  >
                    {boardBadge.text}
                  </span>
                ) : null}
              </button>

              {activeFilter !== "all" || activeScopeChipLabel ? (
                <div className="flex flex-wrap items-center gap-1 px-0.5 text-2xs">
                  {activeScopeChipLabel ? (
                    <button
                      type="button"
                      onClick={() => updateSearch({ project: undefined, scope: "all" })}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono transition-colors",
                        repoScope.mode === "session"
                          ? "bg-primary/12 text-primary hover:bg-primary/20"
                          : "bg-sidebar-control-surface text-sidebar-foreground hover:bg-accent",
                      )}
                    >
                      <span className="max-w-36 truncate">{activeScopeChipLabel}</span>
                      <XIcon className="size-2.5 opacity-70" />
                    </button>
                  ) : null}
                  {activeFilter !== "all" ? (
                    <button
                      type="button"
                      onClick={() => updateSearch({ filter: undefined })}
                      className="inline-flex cursor-pointer items-center gap-1 rounded bg-primary/12 px-1.5 py-0.5 text-primary hover:bg-primary/20"
                    >
                      <span>{activeFilterLabel}</span>
                      <XIcon className="size-2.5 opacity-75" />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1">
          <div className="pt-0.5 pb-4">
            {connection === "unavailable" ? (
              <div className="mx-1 mt-2 space-y-2 rounded-lg border border-sidebar-border bg-background/60 p-3 text-xs">
                <div className="font-medium text-foreground">jtao 服务未就绪</div>
                <p className="leading-relaxed text-muted-foreground">
                  {backendStatus?.hint ?? error ?? "请确认已安装支持 `jtao ui` 的最新版本。"}
                </p>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={restarting}
                  onClick={() => void retryJtaoConnection()}
                  className="w-full"
                >
                  {restarting ? (
                    <Loader2Icon className="size-3 animate-spin" />
                  ) : (
                    <RefreshCwIcon className="size-3" />
                  )}
                  <span>重新检测</span>
                </Button>
              </div>
            ) : snapshot === null ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-secondary-label">
                <Loader2Icon className="size-4 animate-spin" />
                <span>正在连接 jtao 工单服务…</span>
              </div>
            ) : allItems.length === 0 ? (
              <div className="mx-1 mt-2 space-y-2.5 rounded-lg border border-dashed border-sidebar-border p-3.5 text-center text-xs">
                <div className="font-medium text-sidebar-foreground">暂无已注册工单</div>
                <p className="leading-relaxed text-secondary-label">
                  同步当前 T3 项目或扫描本地代码目录即可自动接入已有 `.jtao` 工单库。
                </p>
                <div className="flex flex-col gap-1.5 pt-0.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={syncingFromT3}
                    onClick={() => void handleSyncFromT3()}
                  >
                    {syncingFromT3 ? <Loader2Icon className="size-3 animate-spin" /> : null}
                    <span>从 T3 项目同步</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={scanning}
                    onClick={() => void handlePickAndScan()}
                  >
                    <span>扫描本地目录…</span>
                  </Button>
                </div>
              </div>
            ) : visibleItems.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-10 text-center text-xs text-secondary-label">
                <span>当前筛选条件下暂无工单</span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setQuery("");
                    updateSearch({ filter: undefined, project: undefined, scope: "all" });
                  }}
                >
                  重置筛选
                </Button>
              </div>
            ) : activeFilter === "archived" ? (
              <div className="space-y-2">
                {archivedGroups.map((group) => (
                  <div key={group.projectKey}>
                    <div className="flex items-center justify-between px-2 py-1 text-2xs font-medium text-secondary-label">
                      <span className="truncate font-mono">{group.label}</span>
                      <span className="tabular-nums">{group.items.length}</span>
                    </div>
                    <ul className="m-0 p-0">
                      {group.items.map((item) => {
                        const key = workItemKey(item.workspacePath, item.id);
                        return (
                          <JtaoWorkItemCard
                            key={key}
                            item={item}
                            selected={selectedKey === key}
                            busy={busyKeys.has(key)}
                            dimmed
                            onSelect={handleSelectItem}
                            onAction={(target, action) => void handleAction(target, action)}
                          />
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            ) : (
              <div>
                {renderSection(
                  "需要关注",
                  groups.attention,
                  attentionExpanded,
                  () => setAttentionExpanded((prev) => !prev),
                  { tone: "emphasized" },
                )}
                {renderSection(
                  "进行中",
                  groups.active,
                  activeExpanded,
                  () => setActiveExpanded((prev) => !prev),
                  { tone: "accent" },
                )}
                {renderSection("待处理", groups.pending, pendingExpanded, () =>
                  setPendingExpanded((prev) => !prev),
                )}
                {renderSection(
                  "已完成",
                  groups.completed,
                  showCompleted,
                  () => setCompletedExpanded(!showCompleted),
                  { dimmed: true },
                )}
              </div>
            )}
          </div>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu className="flex-row items-center justify-between">
          <div className="flex items-center gap-0.5">
            <SidebarMenuItem className="shrink-0">
              <SharedTooltipTrigger
                label="设置"
                render={
                  <SidebarMenuButton
                    size="icon"
                    aria-label="设置"
                    onClick={() => {
                      if (isMobile) setOpenMobile(false);
                      void navigate({ to: "/settings" });
                    }}
                  >
                    <SettingsIcon />
                  </SidebarMenuButton>
                }
              />
            </SidebarMenuItem>
            <SidebarMenuItem className="shrink-0">
              <SharedTooltipTrigger
                label="刷新工单"
                render={
                  <SidebarMenuButton
                    size="icon"
                    aria-label="刷新工单"
                    onClick={() => void refreshJtaoOverview()}
                  >
                    <RefreshCwIcon />
                  </SidebarMenuButton>
                }
              />
            </SidebarMenuItem>
          </div>

          <span className="truncate pr-1 font-mono text-2xs tabular-nums text-secondary-label">
            {workspaces.length} 仓库 · {filterCounts.all} 单
          </span>
        </SidebarMenu>
      </SidebarFooter>
    </div>
  );
});
