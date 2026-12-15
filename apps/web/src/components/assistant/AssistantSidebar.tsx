import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  ChevronDownIcon,
  GitBranchIcon,
  GitForkIcon,
  InboxIcon,
  MessageSquareIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useHiddenThreadKeys, useProjects, useThreadShells } from "~/state/entities";
import { textDirection } from "~/textDirection";
import { useUiStateStore } from "~/uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { effectiveStateLabel, STATE_META, workItemKey } from "../jtao/format";
import { useJtaoOverview } from "../jtao/jtaoStore";
import type { WorkItemProgress } from "../jtao/types";
import { SidebarProjectFolderDot } from "../sidebar/SidebarProjectFolderHeader";
import { SidebarSearchField } from "../sidebar/SidebarThreadHeader";
import {
  RelativeTimeLabel,
  resolveThreadStatusPresentation,
  TopStatusIcon,
} from "../sidebar/SidebarThreadRow";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarContent, SidebarGroup, SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import { buildAssistantSidebarModel, type AssistantSidebarProject } from "./assistantSidebarModel";
import { parseAssistantRouteSearch, type AssistantRouteSearch } from "./routeState";

function TreeBranch({ children }: { children: ReactNode }) {
  return (
    <li className="group/branch relative ps-7">
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 start-4.5 w-2.5 text-sidebar-foreground opacity-20"
      >
        <span className="absolute inset-y-0 start-0 w-px bg-current group-last/branch:hidden" />
        <span className="absolute start-0 top-0 h-4 w-full rounded-es border-s border-b border-current" />
      </span>
      {children}
    </li>
  );
}

function ChildRow({
  title,
  icon,
  badge,
  timestamp,
  active,
  onClick,
}: {
  title: string;
  icon: ReactNode;
  badge: string | undefined;
  timestamp: string | null;
  active?: boolean;
  onClick: () => void;
}) {
  const time = (
    <span className="ms-auto shrink-0 text-2xs font-normal tabular-nums text-sidebar-muted-foreground">
      <RelativeTimeLabel timestamp={timestamp} />
    </span>
  );
  return (
    <TreeBranch>
      <SharedTooltipTrigger
        label={title}
        side="right"
        render={
          <SidebarMenuButton
            type="button"
            size={badge ? "lg" : "default"}
            isActive={active ?? false}
            aria-pressed={active}
            onClick={onClick}
          />
        }
      >
        <span className={cn("shrink-0", badge && "self-start")}>{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sidebar-foreground/90" dir={textDirection(title)}>
            {title}
          </span>
          {badge && (
            <span className="flex items-center gap-1.5">
              <Badge size="sm" variant="secondary" className="max-w-3/4">
                <span className="truncate">{badge}</span>
              </Badge>
              {time}
            </span>
          )}
        </span>
        {!badge && time}
      </SharedTooltipTrigger>
    </TreeBranch>
  );
}

function ThreadRow({
  thread,
  active,
  onClick,
}: {
  thread: EnvironmentThreadShell;
  active: boolean;
  onClick: () => void;
}) {
  const gt = useGT();
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const localVisit = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const row = {
    ...thread,
    lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisit),
  };
  const status = resolveThreadStatusPresentation(gt, {
    status: resolveThreadListRowStatus(row),
    goal: thread.goal?.status === "active",
    woke: false,
    unread: hasUnseenCompletion(row),
  });
  const { sideChat, relationshipToParent } = thread.lineage;
  const kind = sideChat
    ? gt`Side chat`
    : relationshipToParent === "subagent"
      ? gt`Subagent`
      : undefined;
  const Icon = sideChat
    ? MessageSquareIcon
    : relationshipToParent === "subagent"
      ? BotIcon
      : relationshipToParent === "fork"
        ? GitBranchIcon
        : MessageSquareIcon;
  return (
    <ChildRow
      title={thread.title}
      timestamp={resolveThreadActivityTimestamp(thread)}
      active={active}
      onClick={onClick}
      icon={
        status ? (
          <>
            <TopStatusIcon icon={status.icon} className={cn("size-3.5", status.className)} />
            {kind && <span className="sr-only">{status.label}</span>}
          </>
        ) : (
          <Icon aria-hidden className="size-3.5" />
        )
      }
      badge={kind ?? status?.label}
    />
  );
}

interface Disclosure {
  expanded: boolean;
  onClick: () => void;
}

function ProjectRow({
  row,
  search,
  select,
  openItem,
  disclosure,
  others,
}: {
  row: AssistantSidebarProject;
  search: AssistantRouteSearch;
  select: (next: AssistantRouteSearch) => void;
  openItem: (item: WorkItemProgress, projectKey: string) => void;
  disclosure: Disclosure;
  others: Disclosure;
}) {
  const gt = useGT();
  const m = useMessages();
  const {
    project,
    projectKey,
    coordinator,
    childThreads,
    standaloneThreads,
    linkedWorkItems,
    dot,
  } = row;
  const selected = search.project === projectKey;
  const count = childThreads.length + linkedWorkItems.length + standaloneThreads.length;
  const label = gt`Sessions and work items in ${{ project: project.title }}`;
  // The initial shell can omit every child. An empty coordinator must still be expandable.
  const coordinatorRef =
    disclosure.expanded && coordinator
      ? scopeThreadRef(coordinator.environmentId, coordinator.id)
      : null;
  useOpenThreadFamily(coordinatorRef, true);

  function threadRow(thread: EnvironmentThreadShell) {
    return (
      <ThreadRow
        key={thread.id}
        thread={thread}
        active={selected && search.env === thread.environmentId && search.thread === thread.id}
        onClick={() =>
          select({ project: projectKey, env: thread.environmentId, thread: thread.id })
        }
      />
    );
  }

  return (
    <div>
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_auto] items-center rounded-(--control-radius) hover:bg-sidebar-row-hover",
          selected && "bg-sidebar-row-selected",
        )}
      >
        <SharedTooltipTrigger
          label={project.workspaceRoot}
          side="right"
          render={
            <button
              type="button"
              aria-pressed={selected}
              onClick={() => select({ project: projectKey })}
              className="flex h-8 min-w-0 cursor-pointer items-center gap-2.5 rounded-(--control-radius) ps-(--sidebar-row-content-inset) pe-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <ProjectFavicon project={project} className="pointer-events-none size-4 shrink-0" />
          <span
            className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90"
            dir={textDirection(project.title)}
          >
            {project.title}
          </span>
          {dot && <SidebarProjectFolderDot dot={dot} />}
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          label={label}
          render={
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={label}
              aria-expanded={disclosure.expanded}
              disabled={!coordinator && count === 0}
              onClick={disclosure.onClick}
            />
          }
        >
          {count > 0 && (
            <Badge variant="secondary" size="sm">
              <span className="tabular-nums">{count}</span>
            </Badge>
          )}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 transition-transform", !disclosure.expanded && "-rotate-90")}
          />
        </SharedTooltipTrigger>
      </div>
      {disclosure.expanded && (
        <ul>
          {childThreads.map(threadRow)}
          {linkedWorkItems.map((item) => (
            <ChildRow
              key={workItemKey(item.workspacePath, item.id)}
              title={item.title}
              icon={
                <GitForkIcon
                  aria-hidden
                  className={cn("size-3.5", STATE_META[item.state].textClass)}
                />
              }
              badge={item.archived ? gt`Archived` : effectiveStateLabel(item, m)}
              timestamp={item.updatedAt}
              onClick={() => openItem(item, projectKey)}
            />
          ))}
          {standaloneThreads.length > 0 && (
            <TreeBranch>
              <CollapsibleSectionHeader {...others}>
                {gt`Other sessions (${{ count: standaloneThreads.length }})`}
              </CollapsibleSectionHeader>
            </TreeBranch>
          )}
          {others.expanded && standaloneThreads.map(threadRow)}
        </ul>
      )}
    </div>
  );
}

export function AssistantSidebar() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const search = useLocation({ select: (location) => parseAssistantRouteSearch(location.search) });
  const projects = useProjects();
  const shells = useThreadShells();
  const hidden = useHiddenThreadKeys();
  const { snapshot } = useJtaoOverview();
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(() => new Set(["active"]));
  const [collapsedMatches, setCollapsedMatches] = useState(() => new Set<string>());
  const searching = query.trim().length > 0;
  const rows = buildAssistantSidebarModel({
    projects,
    shells:
      hidden.size === 0
        ? shells
        : shells.filter(
            (shell) => !hidden.has(threadKey(scopeThreadRef(shell.environmentId, shell.id))),
          ),
    snapshot,
    threadLastVisitedAtById: visits,
    query,
  });
  const active = rows.filter(({ project }) => project.archivedAt == null);
  const archived = rows.filter(({ project }) => project.archivedAt != null);

  function filter(value: string) {
    setQuery(value);
    setCollapsedMatches(new Set());
  }

  function disclosure(key: string): Disclosure {
    const keys = searching ? collapsedMatches : expanded;
    return {
      expanded: searching ? !keys.has(key) : keys.has(key),
      onClick: () => {
        const next = new Set(keys);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        if (searching) setCollapsedMatches(next);
        else setExpanded(next);
      },
    };
  }

  function select(next: AssistantRouteSearch) {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/assistant", search: next });
  }

  function openItem(item: WorkItemProgress, projectKey: string) {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/jtao",
      search: { workspace: item.workspacePath, workItem: item.id, project: `t3:${projectKey}` },
    });
  }

  function projectRow(row: AssistantSidebarProject) {
    return (
      <ProjectRow
        key={row.projectKey}
        row={row}
        search={search}
        select={select}
        openItem={openItem}
        disclosure={disclosure(row.projectKey)}
        others={disclosure(`others:${row.projectKey}`)}
      />
    );
  }

  const activeSection = disclosure("active");
  const archivedSection = disclosure("archived");
  return (
    <div className="flex min-w-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
      <SidebarContent
        className="min-h-full"
        fixedHeader={
          <SidebarGroup>
            <SidebarSearchField
              searchInputRef={inputRef}
              searchQuery={query}
              onSearchQueryChange={filter}
              onClearSearch={() => filter("")}
              clearLabel={gt`Clear search`}
              aria-label={gt`Search projects, sessions, and work items`}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) filter("");
              }}
            />
            <SidebarMenuButton
              className="mt-1"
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
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1">
          {searching && rows.length === 0 && (
            <p
              role="status"
              className="px-2 py-4 text-center text-sm text-sidebar-muted-foreground"
            >
              {gt`No results found.`}
            </p>
          )}
          {(!searching || active.length > 0) && (
            <div>
              <CollapsibleSectionHeader {...activeSection}>
                <T>Active Projects</T>
              </CollapsibleSectionHeader>
              {activeSection.expanded && active.map(projectRow)}
            </div>
          )}
          {archived.length > 0 && (
            <div className="mt-auto border-t border-sidebar-border pt-1">
              <CollapsibleSectionHeader
                {...archivedSection}
                accessory={<span className="tabular-nums">{archived.length}</span>}
              >
                <T>Archived</T>
              </CollapsibleSectionHeader>
              {archivedSection.expanded && archived.map(projectRow)}
            </div>
          )}
        </SidebarGroup>
      </SidebarContent>
    </div>
  );
}
