import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  CircleAlertIcon,
  FolderGit2Icon,
  LayersIcon,
  Link2Icon,
  ListChecksIcon,
  PanelsTopLeftIcon,
  PlayIcon,
  UploadIcon,
  type LucideIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import { computeFilterCounts, JTAO_FILTER_LABELS, matchesJtaoFilter } from "./format";
import { useJtaoOverview } from "./jtaoStore";
import { parseJtaoRouteSearch, type JtaoRouteSearch } from "./routeState";
import { workspacePathForItem } from "./t3Context";
import { useJtaoBoardScope } from "./useT3JtaoBridge";

const QUICK_FILTERS = [
  ["all", ListChecksIcon],
  ["attention", CircleAlertIcon],
  ["running", PlayIcon],
  ["to_push", UploadIcon],
  ["archived", ArchiveIcon],
] as const;

function NavigationRow({
  icon: Icon,
  label,
  title,
  count,
  selected,
  onSelect,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly title?: string;
  readonly count: number;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <SharedTooltipTrigger
      label={title ?? label}
      side="right"
      render={
        <SidebarMenuButton
          type="button"
          isActive={selected}
          aria-pressed={selected}
          onClick={onSelect}
        />
      }
    >
      <Icon aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span
        className={cn(
          "min-w-5 shrink-0 rounded-md px-1.5 text-center text-xs leading-5 tabular-nums",
          selected ? "bg-primary/10 text-primary" : "bg-sidebar-control-surface",
        )}
      >
        {count}
      </span>
    </SharedTooltipTrigger>
  );
}

export function JtaoSidebar() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const search = useLocation({ select: (location) => parseJtaoRouteSearch(location.search) });
  const { snapshot } = useJtaoOverview();
  const workspaces = snapshot?.workspaces ?? [];
  const items = snapshot?.items ?? [];
  const { projects, repoScope } = useJtaoBoardScope(workspaces, search);
  const activeFilter = search.filter ?? "all";
  const counts = computeFilterCounts(items);
  const registeredPaths = new Set(workspaces.map((workspace) => workspace.path));
  const workspaceCounts = new Map<string, number>();
  for (const item of items) {
    if (!matchesJtaoFilter(item, activeFilter)) continue;
    const path = workspacePathForItem(item, registeredPaths);
    workspaceCounts.set(path, (workspaceCounts.get(path) ?? 0) + 1);
  }

  function select(patch: Pick<JtaoRouteSearch, "filter" | "project" | "scope">) {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/jtao",
      search: parseJtaoRouteSearch({ ...search, ...patch }),
    });
  }

  return (
    <div
      data-testid="jtao-sidebar"
      className="min-w-0 flex-1 space-y-3 overflow-y-auto px-2 py-1.5 group-data-[collapsible=icon]:hidden"
    >
      <div className="space-y-0.5">
        <h3 className="px-2.5 pb-1 text-xs font-medium text-sidebar-muted-foreground">
          {gt`Global status`}
        </h3>
        {QUICK_FILTERS.map(([key, icon]) => (
          <NavigationRow
            key={key}
            icon={icon}
            label={m(JTAO_FILTER_LABELS[key])}
            count={counts[key]}
            selected={activeFilter === key}
            onSelect={() => select({ filter: key })}
          />
        ))}
      </div>
      <div className="space-y-0.5 border-t border-sidebar-border pt-3">
        <h3 className="px-2.5 pb-1 text-xs font-medium text-sidebar-muted-foreground">
          {gt`Stories and projects`}
        </h3>
        <NavigationRow
          icon={LayersIcon}
          label={gt`All repositories`}
          count={counts[activeFilter]}
          selected={repoScope.mode === "all"}
          onSelect={() => select({ project: undefined, scope: "all" })}
        />
        {projects.map((project) => (
          <NavigationRow
            key={project.key}
            icon={project.isSession ? Link2Icon : PanelsTopLeftIcon}
            label={project.label}
            title={
              project.isSession ? gt`Current thread: ${{ title: project.label }}` : project.label
            }
            count={project.workspacePaths.reduce(
              (sum, path) => sum + (workspaceCounts.get(path) ?? 0),
              0,
            )}
            selected={
              search.project === project.key || (repoScope.mode === "session" && project.isSession)
            }
            onSelect={() => select({ project: project.key, scope: undefined })}
          />
        ))}
      </div>
      {workspaces.length > 0 && (
        <div className="space-y-0.5">
          <h3 className="px-2.5 pb-1 text-xs font-medium text-sidebar-muted-foreground">
            {gt`Repositories`}
          </h3>
          {workspaces.map((ws) => (
            <NavigationRow
              key={ws.path}
              icon={FolderGit2Icon}
              label={ws.label}
              title={ws.path}
              count={workspaceCounts.get(ws.path) ?? 0}
              selected={search.project === ws.path}
              onSelect={() => select({ project: ws.path, scope: undefined })}
            />
          ))}
        </div>
      )}
    </div>
  );
}
