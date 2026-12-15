import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, FolderIcon, InboxIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import { parseAssistantRouteSearch, type AssistantRouteSearch } from "./routeState";

function ProjectRow({
  project,
  projectKey,
  threads,
  search,
  select,
}: {
  project: EnvironmentProject;
  projectKey: string;
  threads: readonly EnvironmentThreadShell[];
  search: AssistantRouteSearch;
  select: (next: AssistantRouteSearch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const selected = search.project === projectKey;
  const label = gt`Local sessions in ${{ project: project.title }}`;
  return (
    <div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center">
        <SharedTooltipTrigger
          label={project.workspaceRoot}
          side="right"
          render={
            <SidebarMenuButton
              type="button"
              isActive={selected}
              aria-pressed={selected}
              onClick={() => select({ project: projectKey })}
            />
          }
        >
          <FolderIcon aria-hidden />
          <span>{project.title}</span>
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          label={label}
          render={
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={label}
              aria-expanded={expanded}
              disabled={!threads.length}
              onClick={() => setExpanded(!expanded)}
            />
          }
        >
          <ChevronRightIcon aria-hidden className={expanded ? "rotate-90" : undefined} />
          <span className="tabular-nums">{threads.length}</span>
        </SharedTooltipTrigger>
      </div>
      {expanded && (
        <div className="ml-4 border-l border-sidebar-border pl-2">
          {threads.map((thread) => {
            const status = resolveThreadStatusPill({ thread });
            return (
              <SidebarMenuButton
                key={thread.id}
                type="button"
                size="sm"
                isActive={
                  selected && search.env === thread.environmentId && search.thread === thread.id
                }
                onClick={() =>
                  select({ project: projectKey, env: thread.environmentId, thread: thread.id })
                }
              >
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    status?.dotClass ?? "bg-muted-foreground/45",
                  )}
                  aria-hidden
                />
                <span>
                  {thread.title}
                  {status && <span className="sr-only"> {m(status.label)}</span>}
                </span>
              </SidebarMenuButton>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function AssistantSidebar() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const search = useLocation({ select: (location) => parseAssistantRouteSearch(location.search) });
  const projects = useProjects();
  const localSessions = useQuietThreadShells();
  const threads = new Map<string, EnvironmentThreadShell[]>();
  for (const shell of localSessions) {
    if (shell.archivedAt !== null || shell.deletedAt !== null) continue;
    const key = scopedProjectKey(shell);
    const group = threads.get(key);
    if (group) group.push(shell);
    else threads.set(key, [shell]);
  }
  const [activeOpen, setActiveOpen] = useState(true);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const archived = projects.filter((project) => project.archivedAt != null);

  function select(next: AssistantRouteSearch) {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/assistant", search: next });
  }

  function row(project: EnvironmentProject) {
    const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    return (
      <ProjectRow
        key={key}
        projectKey={key}
        project={project}
        threads={threads.get(key) ?? []}
        search={search}
        select={select}
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-2 py-1.5 group-data-[collapsible=icon]:hidden">
      <SidebarMenuButton
        type="button"
        isActive={!search.project}
        aria-pressed={!search.project}
        onClick={() => select({})}
      >
        <InboxIcon aria-hidden />
        <span>
          <T>Global Inbox</T>
        </span>
      </SidebarMenuButton>
      <div>
        <CollapsibleSectionHeader expanded={activeOpen} onClick={() => setActiveOpen(!activeOpen)}>
          <T>Active Projects</T>
        </CollapsibleSectionHeader>
        {activeOpen && projects.filter((project) => project.archivedAt == null).map(row)}
      </div>
      {archived.length > 0 && (
        <div className="mt-auto border-t border-sidebar-border pt-1">
          <CollapsibleSectionHeader
            expanded={archivedOpen}
            onClick={() => setArchivedOpen(!archivedOpen)}
            accessory={<span className="tabular-nums">{archived.length}</span>}
          >
            <T>Archived</T>
          </CollapsibleSectionHeader>
          {archivedOpen && archived.map(row)}
        </div>
      )}
    </div>
  );
}
