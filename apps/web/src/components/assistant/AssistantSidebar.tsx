import { useBugOverview } from "../jtao/bugStore";
import { bugColumnLabel } from "../jtao/bugColumns";
import { SidebarProjectFolderDot } from "../sidebar/SidebarProjectFolderHeader";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Badge } from "../ui/badge";
import { useAtomValue } from "@effect/atom-react";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  buildProjectGroups,
  memberIconFallbacks,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  AuthOrchestrationOperateScope,
  isAssistantCoordinatorThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, GitForkIcon } from "lucide-react";
import { type ComponentProps, type MouseEvent, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftModelState,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { attachSidebarTree } from "~/lib/sidebarTree";
import { cn } from "~/lib/utils";
import {
  NO_PROVIDER_MODEL_SELECTION,
  resolveProjectDefaultProviderModelSelection,
} from "~/providerInstances";
import { useSearchQueryHistoryStore } from "~/searchQueryHistoryStore";
import { useHiddenThreadKeys, useProjects, useServerConfigs } from "~/state/entities";
import {
  useEnvironmentIdentities,
  useEnvironmentMachines,
  useEnvironmentProviders,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { useEnvironmentsWithScope } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { textDirection } from "~/textDirection";
import { useUiStateStore } from "~/uiStateStore";
import { buildLocalDraftThread } from "../ChatView.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { effectiveStateLabel, workItemKey } from "../jtao/format";
import { useJtaoOverview } from "../jtao/jtaoStore";
import type { WorkItemProgress } from "../jtao/types";
import { SidebarChromeFooter } from "../sidebar/SidebarChrome";
import { SidebarThreadHeader } from "../sidebar/SidebarThreadHeader";
import {
  RelativeTimeLabel,
  SidebarOutlineConnector,
  SidebarThreadRow,
  type SidebarProviderEntry,
} from "../sidebar/SidebarThreadRow";
import { resolveSidebarRowLayout } from "../sidebar/sidebarRowLayout";
import { Button } from "../ui/button";
import { SidebarContent, SidebarGroup, SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import {
  bugInvestigationRows,
  buildAssistantSidebarModel,
  type AssistantSidebarProject,
} from "./assistantSidebarModel";
import { bugThreadRoute, parseAssistantRouteSearch, type AssistantRouteSearch } from "./routeState";

const projectKeysSchema = Schema.Array(Schema.String);
const EMPTY_PROVIDERS: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const noop = () => {};

// Assistant owns navigation only. Its coordinators never participate in Home's triage shelves.
const navigationOnly = {
  variantAction: "settle",
  settlementSupported: false,
  snoozeSupported: false,
  pinningSupported: false,
  isPinned: false,
  dropVerb: null,
  dragOverPinned: false,
  sweepAction: null,
  snoozeWakeLabelText: null,
  wokeAt: null,
  jumpLabel: null,
  readOpensPullRequestsInRightPanel: () => false,
  isRenaming: false,
  renamingTitle: "",
  onStartRename: noop,
  onRenameTitleChange: noop,
  onCommitRename: noop,
  onCancelRename: noop,
  onContextMenu: noop,
  onSettle: noop,
  onActionSweepStart: noop,
  onUnsettle: noop,
  onSnooze: noop,
  onUnsnooze: noop,
  onUnpin: noop,
  onAcknowledgeWoke: noop,
} as const;

function useRowPresentation() {
  const resolve = useMessages();
  const projects = useProjects();
  const settings = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const groups = buildProjectGroups(
    {
      projects,
      settings,
      preferredEnvironmentId: primaryEnvironmentId,
      groupScratchProjects: true,
    },
    resolve,
  );
  const byProject = new Map(
    groups.flatMap((group) => {
      const members = group.members.map((member) => member.project);
      return group.memberProjectRefs.map(
        (ref) =>
          [
            scopedProjectKey(ref),
            {
              projectDisplayName: group.label,
              projectIconFallbacks: memberIconFallbacks(members, group.representative, {
                environmentId: ref.environmentId,
                id: ref.projectId,
              }),
            },
          ] as const,
      );
    }),
  );
  const environments = useEnvironmentIdentities();
  const labels = new Map(environments.map((env) => [env.environmentId, env.label]));
  const machines = useEnvironmentMachines();
  const providers = useAtomValue(sidebarProviderEntriesAtom);
  const configs = useServerConfigs();
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const rowLayout = resolveSidebarRowLayout(useClientSettings((s) => s.sidebarRowLayout));
  return {
    projects,
    environments,
    byProject,
    labels,
    machines,
    providers,
    configs,
    rowLayout,
    timestampFormat,
  };
}

function CoordinatorDraftCard({
  draftId,
  ...props
}: Omit<ComponentProps<typeof SidebarThreadRow>, "thread" | "variant"> & { draftId: DraftId }) {
  const resolve = useMessages();
  const draft = useComposerDraftStore((store) => store.getDraftSession(draftId));
  const { activeProvider, modelSelectionByProvider } = useComposerDraftModelState(draftId);
  const configs = useServerConfigs();
  const providers = useEnvironmentProviders();
  const { project } = props;
  if (!draft || !project) return null;
  const settings = configs.get(project.environmentId)?.settings;
  const selectedModel = activeProvider ? modelSelectionByProvider[activeProvider] : null;
  const model =
    selectedModel ??
    (settings
      ? (resolveProjectSettings(settings, project.id, project).settings.defaultModelSelection ??
        resolveProjectDefaultProviderModelSelection(
          providers.get(project.environmentId) ?? [],
          settings,
          project.id,
        ))
      : project.defaultModelSelection);
  const thread = buildLocalDraftThread(
    draft.threadId,
    draft,
    model ?? NO_PROVIDER_MODEL_SELECTION,
    resolve,
  );
  // A draft has no server detail for the native row to prefetch on hover.
  return <SidebarThreadRow {...props} preview variant="card" thread={thread} />;
}

function WorkItemRow({
  item,
  parentKey,
  selected,
  lastInGroup,
  onOpen,
}: {
  item: WorkItemProgress;
  parentKey: string | undefined;
  selected: boolean;
  lastInGroup: boolean;
  onOpen: () => void;
}) {
  const resolve = useMessages();
  return (
    <li className="relative list-none ps-5">
      <SidebarOutlineConnector activeGroup={selected} lastInGroup={lastInGroup} />
      <button
        type="button"
        data-sidebar-row={workItemKey(item.workspacePath, item.id)}
        data-sidebar-parent={parentKey}
        onClick={onOpen}
        className="group/sidebar-row relative flex w-full cursor-pointer flex-col justify-center overflow-hidden rounded-md px-2.5 py-1.5 ps-3 text-left text-sidebar-muted-foreground/75 outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex h-6 min-w-0 items-center gap-2.5">
          <GitForkIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
          <span
            className="min-w-12 basis-0 grow-[100] truncate text-start text-sm font-normal text-sidebar-foreground/75 group-hover/sidebar-row:text-sidebar-foreground group-focus-visible/sidebar-row:text-sidebar-foreground"
            dir={textDirection(item.title)}
          >
            {item.title}
          </span>
        </span>
        <span className="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-x-clip text-secondary-label text-xs">
          <span className="truncate">{effectiveStateLabel(item, resolve)}</span>
          <span className="ms-auto shrink-0 tabular-nums">
            <RelativeTimeLabel timestamp={item.updatedAt} />
          </span>
        </span>
      </button>
    </li>
  );
}

function ProjectRows({
  row,
  presentation,
  draftId,
  search,
  searching,
  collapsed,
  completedExpanded,
  toggleCompleted,
  toggle,
  select,
  openItem,
}: {
  row: AssistantSidebarProject;
  presentation: ReturnType<typeof useRowPresentation>;
  draftId: DraftId | undefined;
  search: AssistantRouteSearch;
  searching: boolean;
  collapsed: boolean;
  completedExpanded: boolean;
  toggleCompleted: (key: string) => void;
  toggle: (key: string) => void;
  select: (next: AssistantRouteSearch) => void;
  openItem: (item: WorkItemProgress, projectKey: string) => void;
}) {
  const gt = useGT();
  const { project, projectKey, coordinator, activeChildThreads, activeWorkItems, completedItems } =
    row;
  const selected = (search.project ?? search.inboxProject) === projectKey;
  const { environmentId } = project;
  const coordinatorRef =
    coordinator && !collapsed ? scopeThreadRef(environmentId, coordinator.id) : null;
  useOpenThreadFamily(coordinatorRef, true);
  const parentKey = coordinatorRef ? scopedThreadKey(coordinatorRef) : undefined;
  const group = presentation.byProject.get(projectKey);
  const projectDisplayName = group?.projectDisplayName ?? project.title;
  const rowProps = {
    ...navigationOnly,
    layout: presentation.rowLayout,
    timestampFormat: presentation.timestampFormat,
    project,
    projectDisplayName,
    projectIconFallbacks: group?.projectIconFallbacks,
    environmentLabel: presentation.labels.get(environmentId) ?? null,
    environmentMachine: presentation.machines.get(environmentId) ?? "server",
    providerEntryByInstanceId: presentation.providers.get(environmentId) ?? EMPTY_PROVIDERS,
    multiplePullRequestsSupported: presentation.configs.has(environmentId),
  };
  const selectProject = () => select({ project: projectKey });
  const cardProps = {
    ...rowProps,
    isActive: selected,
    isRouteThread: selected,
    onThreadClick: selectProject,
    onThreadActivate: selectProject,
  };
  const openThread = (ref: ScopedThreadRef) =>
    select({ project: projectKey, env: ref.environmentId, thread: ref.threadId });
  const drawerProps = {
    ...rowProps,
    onThreadClick: (_: MouseEvent, ref: ScopedThreadRef) => openThread(ref),
    onThreadActivate: openThread,
  };
  const drawerId = selected && search.env === environmentId ? search.thread : undefined;

  const completedKey = "completed:" + projectKey;
  const visibleCompleted = completedExpanded
    ? completedItems
    : drawerId
      ? completedItems.filter((entry) => entry.kind === "thread" && entry.thread.id === drawerId)
      : [];
  const renderThread = (
    thread: EnvironmentThreadShell,
    navigationParent: string | undefined,
    lastInGroup: boolean,
  ) => (
    <SidebarThreadRow
      {...drawerProps}
      key={thread.id}
      thread={thread}
      variant="outline"
      navigationParent={navigationParent}
      lastInGroup={lastInGroup}
      activeGroup={selected}
      isActive={thread.id === drawerId}
      isRouteThread={thread.id === drawerId}
    />
  );
  const renderWorkItem = (
    item: WorkItemProgress,
    parentKey: string | undefined,
    lastInGroup: boolean,
  ) => (
    <WorkItemRow
      key={workItemKey(item.workspacePath, item.id)}
      item={item}
      parentKey={parentKey}
      selected={selected}
      lastInGroup={lastInGroup}
      onOpen={() => openItem(item, projectKey)}
    />
  );

  // Releasing a collapsed family can remove every child from the shell. Keep its way back in.
  const hasChildren =
    activeChildThreads.length > 0 || activeWorkItems.length > 0 || completedItems.length > 0;
  const disclosure =
    coordinator && (hasChildren || collapsed) ? (
      <Button
        type="button"
        size="icon-micro"
        variant="ghost-muted"
        aria-label={gt`Sessions and work items in ${{ project: projectDisplayName }}`}
        aria-expanded={!collapsed}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          toggle(projectKey);
        }}
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 transition-transform", collapsed && "-rotate-90")}
        />
      </Button>
    ) : null;

  return (
    <>
      {coordinator ? (
        <SidebarThreadRow
          {...cardProps}
          key={coordinator.id}
          thread={coordinator}
          variant="card"
          cardDisclosure={disclosure}
        />
      ) : draftId ? (
        <CoordinatorDraftCard {...cardProps} draftId={draftId} />
      ) : searching ? (
        <li className="list-none">
          <SidebarMenuButton type="button" data-sidebar-row={projectKey} onClick={selectProject}>
            <ProjectFavicon
              project={project}
              fallbackProjects={group?.projectIconFallbacks ?? []}
              className="size-4 shrink-0"
            />
            <span dir={textDirection(projectDisplayName)}>{projectDisplayName}</span>
          </SidebarMenuButton>
        </li>
      ) : null}
      {!collapsed &&
        activeChildThreads.map((thread, index) =>
          renderThread(
            thread,
            parentKey,
            index === activeChildThreads.length - 1 &&
              !activeWorkItems.length &&
              !completedItems.length,
          ),
        )}
      {!collapsed &&
        activeWorkItems.map((item, index) =>
          renderWorkItem(
            item,
            parentKey,
            index === activeWorkItems.length - 1 && !completedItems.length,
          ),
        )}
      {!collapsed && completedItems.length > 0 && (
        <li className="relative list-none ps-5">
          <SidebarOutlineConnector activeGroup={selected} lastInGroup={!visibleCompleted.length} />
          <button
            type="button"
            data-sidebar-row={completedKey}
            data-sidebar-parent={parentKey}
            data-testid="assistant-completed-toggle"
            aria-expanded={completedExpanded}
            onClick={() => toggleCompleted(projectKey)}
            className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-md px-3 text-sm text-sidebar-muted-foreground outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0 transition-transform",
                !completedExpanded && "-rotate-90",
              )}
            />
            <span className="truncate">{gt`Completed`}</span>
            <span className="shrink-0 text-xs tabular-nums">{completedItems.length}</span>
          </button>
        </li>
      )}
      {!collapsed &&
        visibleCompleted.map((entry, index) => {
          const last = index === visibleCompleted.length - 1;
          return entry.kind === "thread"
            ? renderThread(entry.thread, completedKey, last)
            : renderWorkItem(entry.item, completedKey, last);
        })}
      {searching &&
        row.standaloneThreads.map((thread) => (
          <SidebarThreadRow
            {...drawerProps}
            key={thread.id}
            thread={thread}
            variant="slim"
            isActive={thread.id === drawerId}
            isRouteThread={thread.id === drawerId}
          />
        ))}
    </>
  );
}

function toggleProjectKey(current: readonly string[], key: string) {
  return current.includes(key)
    ? current.filter((value) => value !== key)
    : [...current, key].slice(-100);
}

function toggleKey(current: ReadonlySet<string>, key: string) {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function AssistantSidebar() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const search = useLocation({ select: (location) => parseAssistantRouteSearch(location.search) });
  const selectedProjectKey = search.project ?? search.inboxProject;
  const presentation = useRowPresentation();
  const { projects, environments } = presentation;
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const draftIds = useComposerDraftStore(
    useShallow((store) => {
      const ids = new Map<string, DraftId>();
      for (const [id, draft] of Object.entries(store.draftThreadsByThreadKey)) {
        if (draft.promotedTo != null || !isAssistantCoordinatorThreadId(draft.threadId)) continue;
        const key = scopedProjectKey(draft);
        if (
          key === selectedProjectKey ||
          composerDraftHasUserContent(store.draftsByThreadKey[id])
        ) {
          ids.set(key, DraftId.make(id));
        }
      }
      return ids;
    }),
  );
  const writable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  // A coordinator hidden by tag filters still owns its project.
  const allThreads =
    useHiddenThreadKeys().size > 0
      ? environmentThreadShells.threadShellsAtom
      : environmentThreadShells.quietThreadShellsAtom;
  const newProjectKey = useAtomValue(allThreads, (allShells) => {
    const occupied = new Set(
      allShells
        .filter(
          (thread) =>
            isAssistantCoordinatorThreadId(thread.id) &&
            thread.archivedAt === null &&
            thread.deletedAt === null,
        )
        .map(scopedProjectKey),
    );
    for (const project of projects) {
      if (project.archivedAt != null || !writable.has(project.environmentId)) continue;
      const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
      if (key !== selectedProjectKey && !occupied.has(key) && !draftIds.has(key)) return key;
    }
    return null;
  });
  const { snapshot } = useJtaoOverview();
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [collapsedKeys, setCollapsedKeys] = useLocalStorage(
    "t3code:assistant:collapsed-projects",
    [],
    projectKeysSchema,
  );
  const [collapsedMatches, setCollapsedMatches] = useState(() => new Set<string>());
  const searching = query.trim().length > 0;
  const [expandedCompleted, setExpandedCompleted] = useLocalStorage(
    "t3code:assistant:expanded-completed-projects",
    [],
    projectKeysSchema,
  );
  const [collapsedCompletedMatches, setCollapsedCompletedMatches] = useState(
    () => new Set<string>(),
  );
  const toggleCompleted = useStableCallback((key: string) => {
    if (searching) {
      setCollapsedCompletedMatches((current) => toggleKey(current, key));
      return;
    }
    setExpandedCompleted((current) => toggleProjectKey(current, key));
  });

  function filter(value: string) {
    setQuery(value);
    setCollapsedMatches(new Set());
    setCollapsedCompletedMatches(new Set());
  }

  function clearSearch() {
    useSearchQueryHistoryStore.getState().remember(query);
    filter("");
  }

  const toggle = useStableCallback((key: string) => {
    if (searching) setCollapsedMatches((current) => toggleKey(current, key));
    else setCollapsedKeys((current) => toggleProjectKey(current, key));
  });

  const select = useStableCallback((next: AssistantRouteSearch) => {
    if (searching) useSearchQueryHistoryStore.getState().remember(query);
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/assistant", search: next });
  });

  const openItem = useStableCallback((item: WorkItemProgress, projectKey: string) => {
    if (searching) useSearchQueryHistoryStore.getState().remember(query);
    if (isMobile) setOpenMobile(false);
    select({ workspace: item.workspacePath, workItem: item.id, project: projectKey });
  });

  const bugs = bugInvestigationRows(useBugOverview().snapshot, shells, visits, query);
  const rows = buildAssistantSidebarModel({
    projects,
    shells,
    snapshot,
    selectedProjectKey,
    draftProjectKeys: new Set(draftIds.keys()),
    threadLastVisitedAtById: visits,
    query,
  });

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
      <SidebarContent
        className="min-h-full"
        fixedHeader={
          <SidebarGroup className="z-[1]">
            <SidebarThreadHeader
              hasProjects={projects.length > 0}
              projectScope={null}
              onNewThread={() => {
                if (newProjectKey === null) return;
                filter("");
                select({ project: newProjectKey });
              }}
              newThreadDisabled={newProjectKey === null}
              newThreadShortcutLabel={null}
              newThreadInProjectShortcutLabel={null}
              showNewThreadInProjectHint={false}
              searchInputRef={inputRef}
              searchQuery={query}
              onSearchQueryChange={filter}
              onSearchKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Escape" && searching) {
                  event.preventDefault();
                  event.stopPropagation();
                  clearSearch();
                }
              }}
              isSearching={searching}
              // Assistant filters the tree in place, with no separate result listbox.
              searchResultCount={0}
              activeSearchResultIndex={0}
              onClearSearch={clearSearch}
            />
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {searching && !bugs.length && rows.length === 0 && (
            <p
              role="status"
              className="px-2 py-4 text-center text-sm text-sidebar-muted-foreground"
            >
              {gt`No results found.`}
            </p>
          )}
          <ul ref={attachSidebarTree} role="presentation" className="relative flex flex-col gap-px">
            {rows.map((row) => (
              <ProjectRows
                key={row.projectKey}
                row={row}
                presentation={presentation}
                draftId={draftIds.get(row.projectKey)}
                search={search}
                searching={searching}
                collapsed={
                  searching
                    ? collapsedMatches.has(row.projectKey)
                    : collapsedKeys.includes(row.projectKey)
                }
                completedExpanded={
                  searching
                    ? !collapsedCompletedMatches.has(row.projectKey)
                    : expandedCompleted.includes(row.projectKey)
                }
                toggleCompleted={toggleCompleted}
                toggle={toggle}
                select={select}
                openItem={openItem}
              />
            ))}
          </ul>
          <BugInvestigationSection
            key={query}
            rows={bugs}
            search={search}
            select={select}
            searching={searching}
          />
        </SidebarGroup>
      </SidebarContent>
      <SidebarChromeFooter isElectron={isElectron} />
    </div>
  );
}

function BugInvestigationSection({
  rows,
  select,
  search,
  searching,
}: {
  rows: ReturnType<typeof bugInvestigationRows>;
  select: (next: AssistantRouteSearch) => void;
  search: AssistantRouteSearch;
  searching: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(true);
  const [resolved, setResolved] = useState(searching);
  if (!rows.length) return null;
  const done = rows.filter(({ card }) => card.columnStatus === "resolved");
  function row({ card, link, dot }: (typeof rows)[number]) {
    const active = search.thread === link.threadId && search.env === link.environmentId;
    return (
      <button
        type="button"
        key={card.id}
        aria-current={active ? "page" : undefined}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-sidebar-row-hover aria-current:bg-sidebar-row-active"
        onClick={() => select(bugThreadRoute(link).search)}
      >
        {dot && <SidebarProjectFolderDot dot={dot} />}
        <span className="min-w-0 flex-1 truncate">
          {card.meegleWorkItemId && "#" + card.meegleWorkItemId + " "}
          {card.title}
        </span>
        <Badge size="sm" variant="secondary">
          {m(bugColumnLabel(card))}
        </Badge>
      </button>
    );
  }
  return (
    <section>
      <CollapsibleSectionHeader
        expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >{gt`Bug investigations`}</CollapsibleSectionHeader>
      {expanded && (
        <>
          {rows.filter(({ card }) => card.columnStatus !== "resolved").map(row)}
          {done.length > 0 && (
            <>
              <CollapsibleSectionHeader
                expanded={resolved}
                onClick={() => setResolved(!resolved)}
              >{gt`Resolved`}</CollapsibleSectionHeader>
              {resolved && done.map(row)}
            </>
          )}
        </>
      )}
    </section>
  );
}
