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
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { SidebarInset } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentScope } from "../state/session";

function JtaoPage() {
  const { mode, bug } = Route.useSearch();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canOperate = useEnvironmentScope(primaryEnvironmentId, AuthOrchestrationOperateScope);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {mode === "bugs" ? (
        <JtaoBugKanbanBoard focusedBugId={bug} canOperate={canOperate} />
      ) : (
        <JtaoEngineeringPage canOperate={canOperate} />
      )}
    </SidebarInset>
  );
}

function JtaoEngineeringPage({ canOperate }: { readonly canOperate: boolean }) {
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
  const loadError =
    error ??
    (connection === "unavailable"
      ? (backendStatus?.hint ?? gt`The jtao service is unavailable.`)
      : null);

  const updateSearch = (patch: Partial<JtaoRouteSearch>, opts?: { readonly replace?: boolean }) => {
    const next: JtaoRouteSearch = { ...search, ...patch };
    void navigate({
      to: "/jtao",
      replace: opts?.replace ?? false,
      search: parseJtaoRouteSearch(next as Record<string, unknown>),
    });
  };

  const handleSelectItem = (workspacePath: string, workItemId: string) => {
    updateSearch(
      { workspace: workspacePath, workItem: workItemId, node: undefined },
      { replace: selectedKey !== null },
    );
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
      <JtaoOverviewBoard
        snapshot={snapshot}
        canOperate={canOperate}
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
      <Dialog
        open={selectedKey !== null}
        onOpenChange={(open) => {
          if (!open) {
            updateSearch(
              { workspace: undefined, workItem: undefined, node: undefined },
              { replace: true },
            );
          }
        }}
      >
        <DialogPopup className="max-h-[90dvh] max-w-6xl sm:w-[94vw]">
          {selectedItem && selectedKey !== null ? (
            <JtaoWorkItemDetailView
              key={selectedKey}
              item={selectedItem}
              allItems={allItems}
              selectedNodeIdFromUrl={search.node}
              busy={busyKeys.has(selectedKey)}
              onSelectItem={handleSelectItem}
              onSelectNodeId={handleSelectNodeId}
              onAction={(target, action) => void handleAction(target, action)}
              onStartThread={(target, focusNode) => void startWorkItemThread(target, focusNode)}
            />
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>
                  {snapshot ? <T>Work item not found</T> : (loadError ?? <T>Loading…</T>)}
                </DialogTitle>
                <DialogDescription>
                  <span className="wrap-anywhere">{search.workItem}</span>
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button size="sm" variant="outline" />}>
                  <ArrowLeftIcon />
                  <T>Back to the work item board</T>
                </DialogClose>
              </DialogFooter>
            </>
          )}
        </DialogPopup>
      </Dialog>
    </div>
  );
}

export const Route = createFileRoute("/_chat/jtao")({
  validateSearch: parseJtaoRouteSearch,
  component: JtaoPage,
});
