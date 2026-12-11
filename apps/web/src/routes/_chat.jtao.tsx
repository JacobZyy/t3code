import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";

import { JtaoBugKanbanBoard } from "../components/jtao/JtaoBugKanbanBoard";
import { JtaoOverviewBoard } from "../components/jtao/JtaoOverviewBoard";
import { JtaoWorkItemDetailView } from "../components/jtao/JtaoWorkItemDetailView";
import { matchesJtaoFilter, workItemKey } from "../components/jtao/format";
import { runJtaoWorkItemAction, useJtaoOverview } from "../components/jtao/jtaoStore";
import { parseJtaoRouteSearch, type JtaoRouteSearch } from "../components/jtao/routeState";
import { itemMatchesRepoScope, resolveActiveRepoScope } from "../components/jtao/t3Context";
import type { JtaoFilterKey, WorkItemActionKind, WorkItemProgress } from "../components/jtao/types";
import {
  useActiveSessionRepoContext,
  useStartWorkItemThread,
} from "../components/jtao/useT3JtaoBridge";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentScope } from "../state/session";

function JtaoPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const { mode, bug } = search;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canOperate = useEnvironmentScope(primaryEnvironmentId, AuthOrchestrationOperateScope);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <div className="[-webkit-app-region:no-drag]">
          <ToggleGroup
            aria-label={gt`Jtao view`}
            value={[mode ?? "engineering"]}
            onValueChange={([next]) => {
              if (!next || next === (mode ?? "engineering")) return;
              void navigate({
                to: "/jtao",
                search: {
                  ...search,
                  mode: next === "bugs" ? "bugs" : undefined,
                  bug: undefined,
                },
              });
            }}
          >
            <Toggle value="engineering">
              <T>Engineering WorkItems</T>
            </Toggle>
            <Toggle value="bugs">
              <T>Feishu Bug Governance</T>
            </Toggle>
          </ToggleGroup>
        </div>
      </WorkspacePageHeader>
      {mode === "bugs" ? (
        <JtaoBugKanbanBoard focusedBugId={bug} canOperate={canOperate} />
      ) : (
        <JtaoEngineeringPage />
      )}
    </SidebarInset>
  );
}

function JtaoEngineeringPage() {
  const gt = useGT();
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

  const sessionContext = useActiveSessionRepoContext(workspaces);
  const startWorkItemThread = useStartWorkItemThread();

  const repoScope = resolveActiveRepoScope({
    manualProject: search.project,
    scope: search.scope,
    workspaces,
    sessionProjectTitle: sessionContext.project?.title ?? null,
    sessionWorkspacePaths: sessionContext.matchedWorkspacePaths,
  });

  const sessionScopeOption =
    sessionContext.project && sessionContext.matchedWorkspacePaths.length > 0
      ? {
          title: sessionContext.project.title,
          matchedCount: allItems.filter(
            (item) =>
              matchesJtaoFilter(item, activeFilter) &&
              itemMatchesRepoScope(item, sessionContext.matchedWorkspacePaths),
          ).length,
        }
      : null;

  const scopedItems = allItems.filter((item) =>
    itemMatchesRepoScope(item, repoScope.workspacePaths),
  );
  const visibleItems = scopedItems.filter((item) => matchesJtaoFilter(item, activeFilter));

  const viewMode: "kanban" | "list" | "graph" =
    search.view === "list" ? "list" : search.view === "graph" ? "graph" : "kanban";

  const selectedKey =
    search.workspace && search.workItem ? workItemKey(search.workspace, search.workItem) : null;
  const selectedItem = selectedKey
    ? (allItems.find((item) => workItemKey(item.workspacePath, item.id) === selectedKey) ?? null)
    : null;

  const updateSearch = (patch: Partial<JtaoRouteSearch>, opts?: { readonly replace?: boolean }) => {
    const next: JtaoRouteSearch = { ...search, ...patch };
    void navigate({
      to: "/jtao",
      replace: opts?.replace ?? false,
      search: parseJtaoRouteSearch(next as Record<string, unknown>),
    });
  };

  const handleSelectItem = (workspacePath: string, workItemId: string) => {
    updateSearch({ workspace: workspacePath, workItem: workItemId, node: undefined });
  };

  const handleBackToBoard = () => {
    updateSearch({ workspace: undefined, workItem: undefined, node: undefined });
  };

  const handleSelectNodeId = (nodeId: string) => {
    updateSearch({ node: nodeId }, { replace: true });
  };

  const handleFilterChange = (filter: JtaoFilterKey | undefined) => {
    updateSearch({ filter });
  };

  const handleProjectChange = (project: string | undefined) => {
    updateSearch(
      project === undefined ? { project: undefined, scope: "all" } : { project, scope: undefined },
    );
  };

  const handleUseSessionScope = () => {
    updateSearch({ project: undefined, scope: undefined });
  };

  const handleClearSessionScope = () => {
    updateSearch({ project: undefined, scope: "all" });
  };

  const handleViewModeChange = (nextViewMode: "kanban" | "list" | "graph") => {
    updateSearch({ view: nextViewMode === "kanban" ? undefined : nextViewMode });
  };

  const handleResetFilters = () => {
    updateSearch({ filter: undefined, project: undefined, scope: "all" });
  };

  const handleAction = async (item: WorkItemProgress, action: WorkItemActionKind) => {
    try {
      const message = await runJtaoWorkItemAction(item, action);
      toastManager.add({ type: "success", title: message });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: err instanceof Error ? err.message : gt`Action failed`,
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {selectedItem ? (
        <JtaoWorkItemDetailView
          key={selectedKey ?? undefined}
          item={selectedItem}
          allItems={allItems}
          selectedNodeIdFromUrl={search.node}
          busy={selectedKey !== null && busyKeys.has(selectedKey)}
          onBackToBoard={handleBackToBoard}
          onSelectItem={handleSelectItem}
          onSelectNodeId={handleSelectNodeId}
          onAction={(target, action) => void handleAction(target, action)}
          onStartThread={(target, focusNode) => void startWorkItemThread(target, focusNode)}
        />
      ) : selectedKey !== null && snapshot !== null ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <div className="text-sm font-medium text-foreground">
            <T>Work item not found</T>
          </div>
          <p className="max-w-sm font-mono text-xs text-muted-foreground">{search.workItem}</p>
          <Button type="button" size="sm" variant="outline" onClick={handleBackToBoard}>
            <ArrowLeftIcon className="size-3.5" />
            <T>Back to the work item board</T>
          </Button>
        </div>
      ) : (
        <JtaoOverviewBoard
          snapshot={snapshot}
          visibleItems={visibleItems}
          activeFilter={activeFilter}
          repoScope={repoScope}
          sessionScopeOption={sessionScopeOption}
          viewMode={viewMode}
          connection={connection}
          backendStatus={backendStatus}
          error={error}
          busyKeys={busyKeys}
          scanning={scanning}
          syncingFromT3={syncingFromT3}
          restarting={restarting}
          onSelectItem={(item) => handleSelectItem(item.workspacePath, item.id)}
          onFilterChange={handleFilterChange}
          onProjectChange={handleProjectChange}
          onUseSessionScope={handleUseSessionScope}
          onClearSessionScope={handleClearSessionScope}
          onViewModeChange={handleViewModeChange}
          onResetFilters={handleResetFilters}
          onAction={(target, action) => void handleAction(target, action)}
          onStartThread={(target) => void startWorkItemThread(target)}
        />
      )}
    </div>
  );
}

export const Route = createFileRoute("/_chat/jtao")({
  validateSearch: parseJtaoRouteSearch,
  component: JtaoPage,
});
