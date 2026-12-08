import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { useCallback, useMemo } from "react";

import { JtaoDependencyGraphView } from "../components/jtao/JtaoDependencyGraphView";
import { JtaoWorkItemDetailView } from "../components/jtao/JtaoWorkItemDetailView";
import { matchesJtaoFilter, workItemKey } from "../components/jtao/format";
import { runJtaoWorkItemAction, useJtaoOverview } from "../components/jtao/jtaoStore";
import { parseJtaoRouteSearch, type JtaoRouteSearch } from "../components/jtao/routeState";
import type { JtaoFilterKey, WorkItemActionKind, WorkItemProgress } from "../components/jtao/types";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";

function JtaoPage() {
  const navigate = useNavigate();
  const search = Route.useSearch();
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

  const activeFilter: JtaoFilterKey = search.filter ?? "all";
  const workspaces = snapshot?.workspaces ?? [];
  const allItems = snapshot?.items ?? [];

  const effectiveProject =
    search.project && workspaces.some((ws) => ws.path === search.project) ? search.project : "all";
  const activeProjectLabel =
    effectiveProject === "all"
      ? null
      : (workspaces.find((ws) => ws.path === effectiveProject)?.label ?? effectiveProject);

  const visibleItems = useMemo(() => {
    return allItems.filter((item) => {
      if (!matchesJtaoFilter(item, activeFilter)) return false;
      if (effectiveProject !== "all" && (item.projectPath || item.workspacePath) !== effectiveProject) {
        return false;
      }
      return true;
    });
  }, [activeFilter, allItems, effectiveProject]);

  const selectedKey =
    search.workspace && search.workItem ? workItemKey(search.workspace, search.workItem) : null;
  const selectedItem = useMemo(() => {
    if (!selectedKey) return null;
    return allItems.find((item) => workItemKey(item.workspacePath, item.id) === selectedKey) ?? null;
  }, [allItems, selectedKey]);

  const updateSearch = useCallback(
    (patch: Partial<JtaoRouteSearch>, opts?: { readonly replace?: boolean }) => {
      const next: JtaoRouteSearch = { ...search, ...patch };
      void navigate({
        to: "/jtao",
        replace: opts?.replace ?? false,
        search: parseJtaoRouteSearch(next as Record<string, unknown>),
      });
    },
    [navigate, search],
  );

  const handleSelectItem = useCallback(
    (workspacePath: string, workItemId: string) => {
      updateSearch({ workspace: workspacePath, workItem: workItemId, node: undefined });
    },
    [updateSearch],
  );

  const handleBackToGraph = useCallback(() => {
    updateSearch({ workspace: undefined, workItem: undefined, node: undefined });
  }, [updateSearch]);

  const handleSelectNodeId = useCallback(
    (nodeId: string) => {
      updateSearch({ node: nodeId }, { replace: true });
    },
    [updateSearch],
  );

  const handleFilterChange = useCallback(
    (filter: JtaoFilterKey | undefined) => {
      updateSearch({ filter });
    },
    [updateSearch],
  );

  const handleResetFilters = useCallback(() => {
    updateSearch({ filter: undefined, project: undefined });
  }, [updateSearch]);

  const handleAction = useCallback(async (item: WorkItemProgress, action: WorkItemActionKind) => {
    try {
      const message = await runJtaoWorkItemAction(item, action);
      toastManager.add({ type: "success", title: message });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: err instanceof Error ? err.message : "操作失败",
      });
    }
  }, []);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {selectedItem ? (
        <JtaoWorkItemDetailView
          key={selectedKey ?? undefined}
          item={selectedItem}
          allItems={allItems}
          selectedNodeIdFromUrl={search.node}
          busy={selectedKey !== null && busyKeys.has(selectedKey)}
          onBackToGraph={handleBackToGraph}
          onSelectItem={handleSelectItem}
          onSelectNodeId={handleSelectNodeId}
          onAction={(target, action) => void handleAction(target, action)}
        />
      ) : selectedKey !== null && snapshot !== null ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <div className="text-sm font-medium text-foreground">未找到该工单</div>
          <p className="max-w-sm font-mono text-xs text-muted-foreground">{search.workItem}</p>
          <Button type="button" size="sm" variant="outline" onClick={handleBackToGraph}>
            <ArrowLeftIcon className="size-3.5" />
            <span>返回工单依赖总图</span>
          </Button>
        </div>
      ) : (
        <JtaoDependencyGraphView
          snapshot={snapshot}
          visibleItems={visibleItems}
          activeFilter={activeFilter}
          activeProjectLabel={activeProjectLabel}
          connection={connection}
          backendStatus={backendStatus}
          error={error}
          scanning={scanning}
          syncingFromT3={syncingFromT3}
          restarting={restarting}
          onSelectItem={(item) => handleSelectItem(item.workspacePath, item.id)}
          onFilterChange={handleFilterChange}
          onResetFilters={handleResetFilters}
        />
      )}
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/jtao")({
  validateSearch: parseJtaoRouteSearch,
  component: JtaoPage,
});
