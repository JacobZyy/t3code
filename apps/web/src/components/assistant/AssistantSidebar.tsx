import { clearScreen } from "../chat/timelineScreenClear";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  threadRuntimeCanArchive,
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { useClearThread } from "~/hooks/useClearThread";
import { useThreadActions } from "~/hooks/useThreadActions";
import { readLocalApi } from "~/localApi";
import { projectEnvironment } from "~/state/projects";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { toastManager } from "../ui/toast";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { archiveBugProject, reopenBug } from "../jtao/bugApi";
import {
  setAssistantProjectArchived,
  onAssistantReveal,
  revealAssistantItem,
} from "./assistantSidebarActions";
import { refreshBugOverview, useBugOverview } from "../jtao/bugStore";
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
import {
  buildProjectGroups,
  memberIconFallbacks,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  AuthOrchestrationOperateScope,
  isAssistantCoordinatorThreadId,
  isBugInvestigationThreadId,
  type ContextMenuSource,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import {
  BugIcon,
  CheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  EraserIcon,
  GitForkIcon,
  Trash2Icon,
} from "lucide-react";
import { type ComponentProps, type MouseEvent, useEffect, useRef, useState } from "react";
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
import {
  readThreadShell,
  useHiddenThreadKeys,
  useProjects,
  useServerConfigs,
} from "~/state/entities";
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
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import { Button } from "../ui/button";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import {
  workItemDot,
  assistantHoverActions,
  bugInvestigationRows,
  buildAssistantSidebarModel,
  type AssistantSidebarProject,
} from "./assistantSidebarModel";
import { bugThreadRoute, parseAssistantRouteSearch, type AssistantRouteSearch } from "./routeState";

const projectKeysSchema = Schema.Array(Schema.String);
const EMPTY_PROVIDERS: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const noop = () => {};

const homeTriageDefaults = {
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
  const hiddenName = rowLayout.hidden.find((token) => token.id === "projectName");
  const projectLine = (tokens: typeof rowLayout.top) => {
    const line = tokens.flatMap((token) =>
      token.id !== "title" ? [token] : hiddenName ? [hiddenName] : [],
    );
    return line.some((token) => token.id === "projectName")
      ? line.filter((token) => token.id !== "spacer")
      : line;
  };
  const coordinatorLayout = {
    ...rowLayout,
    top: projectLine(rowLayout.top),
    middle: projectLine(rowLayout.middle),
    bottom: projectLine(rowLayout.bottom),
    hidden: rowLayout.hidden.filter((token) => token !== hiddenName),
  };
  return {
    coordinatorLayout,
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
  active,
  lastInGroup,
  onOpen,
}: {
  item: WorkItemProgress;
  parentKey: string | undefined;
  selected: boolean;
  active: boolean;
  lastInGroup: boolean;
  onOpen: () => void;
}) {
  const resolve = useMessages();
  const dot = workItemDot(item);
  return (
    <li className="relative list-none ps-5">
      <SidebarOutlineConnector activeGroup={selected} lastInGroup={lastInGroup} />
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        data-sidebar-row={workItemKey(item.workspacePath, item.id)}
        data-sidebar-parent={parentKey}
        onClick={onOpen}
        className="group/sidebar-row aria-current:bg-sidebar-row-active aria-current:text-sidebar-foreground relative flex w-full cursor-pointer flex-col justify-center overflow-hidden rounded-md px-2.5 py-1.5 ps-3 text-left text-sidebar-muted-foreground/75 outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
          {dot && <SidebarProjectFolderDot dot={dot} />}
          <span className="truncate">{effectiveStateLabel(item, resolve)}</span>
          <span className="ms-auto shrink-0 tabular-nums">
            <RelativeTimeLabel timestamp={item.updatedAt} />
          </span>
        </span>
      </button>
    </li>
  );
}

const revealActions =
  "pointer-events-none flex shrink-0 items-center gap-0.5 opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";

function useAssistantActions(
  search: AssistantRouteSearch,
  rows: AssistantSidebarProject[],
  projects: readonly EnvironmentProject[],
  writable: ReadonlySet<EnvironmentId>,
  bridge: ReturnType<typeof useBugOverview>,
) {
  const gt = useGT();
  const router = useRouter();
  const update = useOrchestrationCommand(projectEnvironment.update);
  const { unarchiveThread, archiveThread, confirmAndDeleteThread } = useThreadActions();
  const clear = useClearThread();
  const location = useLocation();
  const pendingSync = useRef(new Map<string, Promise<void>>());
  function replace(next: AssistantRouteSearch) {
    if (router.state.location === location)
      void router.navigate({ to: "/assistant", search: next, replace: true });
  }
  function setArchived(project: EnvironmentProject, archived: boolean) {
    return setAssistantProjectArchived(project, archived, {
      update,
      stories: bridge.connection === "live" ? bridge.snapshot?.projects : undefined,
      sync: async (request) => {
        // A quick Undo must reach the bridge after its archive request.
        const pending = pendingSync.current;
        const previous = pending.get(request.projectId);
        const write = (previous ?? Promise.resolve()).then(async () => {
          await archiveBugProject(request);
        });
        const settled = write.catch(noop);
        pending.set(request.projectId, settled);
        await settled;
        if (pending.get(request.projectId) === settled) pending.delete(request.projectId);
        await write;
        await refreshBugOverview();
      },
      onSyncFailure: () =>
        toastManager.add({ type: "error", title: gt`Could not update story archive status` }),
    });
  }
  async function archiveProject(project: EnvironmentProject, archived: boolean) {
    const success = await setArchived(project, archived);
    if (!success || !archived) return;
    const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    if ((search.project ?? search.inboxProject) === key) {
      const index = rows.findIndex((row) => row.projectKey === key);
      const next = rows[index + 1] ?? rows.find((row) => row.projectKey !== key);
      const fallback = projects.find((p) => p !== project && p.archivedAt == null);
      replace(
        next
          ? { project: next.projectKey }
          : fallback
            ? { project: scopedProjectKey(scopeProjectRef(fallback.environmentId, fallback.id)) }
            : {},
      );
    }
    const id = toastManager.add({
      type: "success",
      title: gt`Project marked as done`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(id);
          void setArchived(project, false);
        },
      },
    });
  }
  function actions(
    thread: EnvironmentThreadShell | null,
    project?: EnvironmentProject,
    draft?: DraftId,
    history?: { resolvedBugId?: string },
    selectProject?: () => void,
  ) {
    const environmentId = project?.environmentId ?? thread?.environmentId;
    if (!environmentId || !writable.has(environmentId)) return {};
    const ref = thread ? scopeThreadRef(environmentId, thread.id) : null;
    const running = !threadRuntimeCanArchive(thread?.runtime);
    const target = ref ?? draft;
    async function act(id: string) {
      if (id === "screen") {
        selectProject?.();
        if (ref) clearScreen(scopedThreadKey(ref));
      } else if (id === "clear") {
        if (target && !running) await clear(target);
      } else if (project) {
        if (id === "done") await archiveProject(project, true);
      } else if (ref && thread) {
        const close = () => {
          if (search.thread === ref.threadId && search.env === ref.environmentId)
            replace(search.project ? { project: search.project } : {});
        };
        if (id === "done" && !running) {
          const result = await archiveThread(ref, { onArchived: close });
          if (result._tag === "Failure")
            toastManager.add({ type: "error", title: gt`Failed to archive thread` });
        } else if (id === "delete") {
          const result = await confirmAndDeleteThread(ref, thread.title, true);
          if (result._tag === "Failure")
            toastManager.add({ type: "error", title: gt`Failed to delete thread` });
          else if (!readThreadShell(ref)) close();
        }
      }
    }
    const items = [
      ...(history
        ? []
        : [
            {
              id: "done",
              label: gt({ context: "mark sidebar item done" })`Done`,
              disabled: !project && running,
            },
          ]),
      ...(project ? [] : [{ id: "delete", label: gt`Delete`, disabled: false, destructive: true }]),
      ...(target
        ? [{ id: "clear", label: gt`Wipe conversation`, disabled: running, destructive: true }]
        : []),
    ];
    async function restore() {
      const parent =
        project ??
        projects.find((p) => p.environmentId === environmentId && p.id === thread?.projectId);
      if (parent?.archivedAt != null && !(await setArchived(parent, false))) return;
      if (ref && thread?.archivedAt != null) {
        const result = await unarchiveThread(ref);
        if (result._tag === "Failure") {
          toastManager.add({ type: "error", title: gt`Failed to unarchive thread` });
          return;
        }
      }
      if (history?.resolvedBugId) {
        try {
          await reopenBug(history.resolvedBugId);
          await refreshBugOverview();
        } catch {
          toastManager.add({ type: "error", title: gt`Could not reopen bug` });
        }
      }
      revealAssistantItem(parent, project ? null : ref);
    }
    function show(position: { x: number; y: number }, source: ContextMenuSource) {
      void readLocalApi()
        ?.contextMenu.show(items, position, source)
        .then((id) => {
          if (id) void act(id);
        });
    }
    return {
      onContextMenu: (
        _: ScopedThreadRef,
        position: { x: number; y: number },
        source: ContextMenuSource,
      ) => show(position, source),
      menu: (event: MouseEvent) => {
        event.preventDefault();
        show({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
      },
      rowActions: history ? (
        <>
          <span className={revealActions}>
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={(event) => {
                event.stopPropagation();
                void restore();
              }}
            >{gt`Restore`}</Button>
          </span>
          {items.length > 0 && (
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`More actions`}
              onClick={(event) => {
                event.stopPropagation();
                show({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
              }}
            >
              <EllipsisIcon aria-hidden />
            </Button>
          )}
        </>
      ) : (
        <span className={revealActions}>
          {assistantHoverActions(items, gt`Clear screen`).map((item) => {
            const Icon =
              item.id === "done" ? CheckIcon : item.id === "screen" ? EraserIcon : Trash2Icon;
            const label = item.label;
            return (
              <SharedTooltipTrigger
                key={item.id}
                render={<span />}
                label={item.disabled ? gt`Wait for the run to finish` : label}
              >
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={label}
                  disabled={item.disabled}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    void act(item.id);
                  }}
                >
                  <Icon aria-hidden />
                </Button>
              </SharedTooltipTrigger>
            );
          })}
        </span>
      ),
    };
  }
  return { actions };
}
type RowActions = ReturnType<typeof useAssistantActions>["actions"];

function CompletedToggle({
  label,
  count,
  rowKey,
  parentKey,
  expanded,
  toggle,
  activeGroup,
  lastInGroup,
}: {
  label: string;
  count: number;
  rowKey: string;
  parentKey: string;
  expanded: boolean;
  toggle: () => void;
  activeGroup: boolean;
  lastInGroup: boolean;
}) {
  return (
    <li className="relative list-none ps-5">
      <SidebarOutlineConnector activeGroup={activeGroup} lastInGroup={lastInGroup} />
      <button
        type="button"
        data-sidebar-row={rowKey}
        data-sidebar-parent={parentKey}
        data-testid="assistant-completed-toggle"
        aria-expanded={expanded}
        onClick={toggle}
        className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-3 text-xs text-sidebar-muted-foreground outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
        />
        <span className="truncate">{label}</span>
        <span className="shrink-0 tabular-nums">{count}</span>
      </button>
    </li>
  );
}

function ProjectRows({
  actions,
  row,
  presentation,
  draftId,
  search,
  searching,
  collapsed,
  isExpanded,
  toggleCompleted,
  toggle,
  select,
  openItem,
}: {
  actions: RowActions;
  row: AssistantSidebarProject;
  presentation: ReturnType<typeof useRowPresentation>;
  draftId: DraftId | undefined;
  search: AssistantRouteSearch;
  searching: boolean;
  collapsed: boolean;
  isExpanded: (key: string) => boolean;
  toggleCompleted: (key: string) => void;
  toggle: (key: string) => void;
  select: (next: AssistantRouteSearch) => void;
  openItem: (item: WorkItemProgress, projectKey: string) => void;
}) {
  const gt = useGT();
  const {
    project,
    projectKey,
    coordinator,
    activeChildThreads,
    activeBugItems,
    completedBugItems,
    activeWorkItems,
    completedItems,
  } = row;
  const selected = (search.project ?? search.inboxProject) === projectKey;
  const { environmentId } = project;
  const isCurrentBug = ({ link }: AssistantSidebarProject["activeBugItems"][number]) =>
    search.thread === link.threadId && search.env === link.environmentId;
  const currentCompletedBug = completedBugItems.some(isCurrentBug);
  const activeGroup = selected || currentCompletedBug || activeBugItems.some(isCurrentBug);
  const hasBugs = activeBugItems.length + completedBugItems.length > 0;
  const bugKey = "completed-bugs:" + projectKey;
  const bugsExpanded = currentCompletedBug || isExpanded(bugKey);
  const completedExpanded = isExpanded(projectKey);
  const coordinatorRef =
    coordinator && !collapsed ? scopeThreadRef(environmentId, coordinator.id) : null;
  useOpenThreadFamily(coordinatorRef, true);
  const parentKey = coordinatorRef ? scopedThreadKey(coordinatorRef) : projectKey;
  const group = presentation.byProject.get(projectKey);
  const projectDisplayName = group?.projectDisplayName ?? project.title;
  const rowProps = {
    ...homeTriageDefaults,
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
  const { menu, ...projectActions } = actions(
    coordinator,
    project,
    draftId,
    undefined,
    selectProject,
  );
  const cardProps = {
    ...rowProps,
    ...projectActions,
    layout: presentation.coordinatorLayout,
    prominentProjectName: true,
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
      {...actions(thread)}
      key={thread.id}
      thread={thread}
      variant="outline"
      navigationParent={navigationParent}
      lastInGroup={lastInGroup}
      activeGroup={activeGroup}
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
      selected={activeGroup}
      active={selected && search.workItem === item.id && search.workspace === item.workspacePath}
      lastInGroup={lastInGroup}
      onOpen={() => openItem(item, projectKey)}
    />
  );

  function renderBug(bug: AssistantSidebarProject["activeBugItems"][number], index: number) {
    const { shell, title, link, card, done } = bug;
    const active = isCurrentBug(bug);
    const open = () => select(bugThreadRoute(link).search);
    return (
      <SidebarThreadRow
        {...rowProps}
        {...actions(
          shell,
          undefined,
          undefined,
          done ? (card?.columnStatus === "resolved" ? { resolvedBugId: card.id } : {}) : undefined,
        )}
        key={shell.id}
        thread={{ ...shell, title }}
        variant="outline"
        outlineIcon={<BugIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />}
        navigationParent={done ? bugKey : parentKey}
        lastInGroup={
          done
            ? index === completedBugItems.length - 1
            : !completedBugItems.length && index === activeBugItems.length - 1
        }
        activeGroup={activeGroup}
        isActive={active}
        isRouteThread={active}
        onThreadClick={open}
        onThreadActivate={open}
      />
    );
  }
  // Releasing a collapsed family can remove every child from the shell. Keep its way back in.
  const hasChildren =
    hasBugs ||
    row.standaloneThreads.length > 0 ||
    activeChildThreads.length > 0 ||
    activeWorkItems.length > 0 ||
    completedItems.length > 0;
  const disclosure =
    hasChildren || (coordinator && collapsed) ? (
      <Button
        type="button"
        size="icon-xs"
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

  const projectControls = (
    <span className="ms-auto flex shrink-0 items-center gap-0.5">
      {disclosure}
      {projectActions.rowActions}
    </span>
  );
  return (
    <>
      {coordinator ? (
        <SidebarThreadRow
          {...cardProps}
          key={coordinator.id}
          thread={coordinator}
          variant="card"
          rowActions={projectControls}
        />
      ) : draftId ? (
        <CoordinatorDraftCard {...cardProps} draftId={draftId} rowActions={projectControls} />
      ) : searching || hasBugs || row.standaloneThreads.length > 0 || selected ? (
        <li
          className="group/sidebar-row not-first:mt-2 flex min-w-0 list-none items-center gap-0.5 rounded-md px-2 py-1 hover:bg-sidebar-row-hover has-[aria-current]:bg-sidebar-row-active"
          onContextMenu={menu}
        >
          <button
            aria-current={selected ? "page" : undefined}
            className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-start text-sm font-medium text-sidebar-foreground"
            type="button"
            data-sidebar-row={projectKey}
            onClick={selectProject}
          >
            <ProjectFavicon
              project={project}
              fallbackProjects={group?.projectIconFallbacks ?? []}
              className="size-4 shrink-0"
            />
            <span className="min-w-0 flex-1 truncate" dir={textDirection(projectDisplayName)}>
              {projectDisplayName}
            </span>
          </button>
          {projectControls}
        </li>
      ) : null}
      {!collapsed &&
        activeChildThreads.map((thread, index) =>
          renderThread(
            thread,
            parentKey,
            index === activeChildThreads.length - 1 &&
              !hasBugs &&
              !activeWorkItems.length &&
              !completedItems.length,
          ),
        )}

      {!collapsed &&
        activeWorkItems.map((item, index) =>
          renderWorkItem(
            item,
            parentKey,
            index === activeWorkItems.length - 1 && !completedItems.length && !hasBugs,
          ),
        )}
      {!collapsed && completedItems.length > 0 && (
        <CompletedToggle
          label={gt`Completed`}
          count={completedItems.length}
          rowKey={completedKey}
          parentKey={parentKey}
          expanded={completedExpanded}
          toggle={() => toggleCompleted(projectKey)}
          activeGroup={activeGroup}
          lastInGroup={!visibleCompleted.length && !hasBugs}
        />
      )}
      {!collapsed &&
        visibleCompleted.map((entry, index) => {
          const last = index === visibleCompleted.length - 1 && !hasBugs;
          return entry.kind === "thread"
            ? renderThread(entry.thread, completedKey, last)
            : renderWorkItem(entry.item, completedKey, last);
        })}
      {!collapsed && hasBugs && (
        <>
          <li className="relative list-none ps-5">
            <SidebarOutlineConnector activeGroup={activeGroup} lastInGroup={false} />
            <h3 className="flex h-7 items-center px-3 text-xs font-medium text-sidebar-muted-foreground">{gt`Bug triage`}</h3>
          </li>
          {activeBugItems.map(renderBug)}
          {completedBugItems.length > 0 && (
            <CompletedToggle
              label={gt`Completed triage`}
              count={completedBugItems.length}
              rowKey={bugKey}
              parentKey={parentKey}
              expanded={bugsExpanded}
              toggle={() => toggleCompleted(bugKey)}
              activeGroup={activeGroup}
              lastInGroup={!bugsExpanded}
            />
          )}
          {bugsExpanded && completedBugItems.map(renderBug)}
        </>
      )}
      {!collapsed &&
        row.standaloneThreads.map((thread) => (
          <SidebarThreadRow
            {...drawerProps}
            {...actions(thread)}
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

  const bridge = useBugOverview();
  const [done, setDone] = useState(false);
  const reveal = useStableCallback(
    (parent: EnvironmentProject | undefined, ref: ScopedThreadRef | null) => {
      const project = parent && scopedProjectKey(scopeProjectRef(parent.environmentId, parent.id));
      setDone(false);
      filter("");
      if (project) setCollapsedKeys((current) => current.filter((key) => key !== project));
      if (ref && isBugInvestigationThreadId(ref.threadId)) select(bugThreadRoute(ref).search);
      else if (ref && !isAssistantCoordinatorThreadId(ref.threadId))
        select({ ...(project && { project }), env: ref.environmentId, thread: ref.threadId });
      else if (project) select({ project });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listen for restores and successful sends while the Assistant sidebar is mounted.
  useEffect(() => onAssistantReveal(reveal), [reveal]);
  const { snapshots } = useArchivedThreadSnapshots(environments.map((env) => env.environmentId));
  const allShells = [
    ...shells,
    ...snapshots.flatMap(({ environmentId, snapshot }) =>
      snapshot.threads.map((thread) => presentThreadShell(environmentId, thread)),
    ),
  ];
  const {
    projects: rows,
    archivedProjects,
    archivedCoordinators,
    archivedThreads,
    unmatchedBugItems,
    doneBugItems,
    doneCount,
  } = buildAssistantSidebarModel({
    projects,
    shells: allShells,
    bugSnapshot: bridge.snapshot,
    snapshot,
    selectedProjectKey,
    draftProjectKeys: new Set(draftIds.keys()),
    threadLastVisitedAtById: visits,
    query,
  });
  const { actions } = useAssistantActions(search, rows, projects, writable, bridge);

  function historyRow(thread: EnvironmentThreadShell | null, project?: EnvironmentProject) {
    const controls = actions(thread, project, undefined, {});
    const projectKey =
      project && scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    const ref = thread && scopeThreadRef(thread.environmentId, thread.id);
    const active = projectKey
      ? selectedProjectKey === projectKey
      : search.thread === ref?.threadId && search.env === ref?.environmentId;
    return (
      <div
        key={projectKey ?? (ref && scopedThreadKey(ref))}
        className="group/sidebar-row flex min-w-0 items-center gap-0.5"
        onContextMenu={controls.menu}
      >
        <button
          type="button"
          aria-current={active ? "page" : undefined}
          className="min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-start text-sm hover:bg-sidebar-row-hover aria-current:bg-sidebar-row-active"
          onClick={() =>
            select(
              projectKey
                ? { project: projectKey }
                : { thread: thread!.id, env: thread!.environmentId },
            )
          }
        >
          {project?.title ?? thread?.title}
        </button>
        {controls.rowActions}
      </div>
    );
  }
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
                setDone(false);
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
            <div className="mt-1">
              <ToggleGroup
                variant="segmented"
                size="segmented"
                className="w-full"
                value={[done ? "done" : "active"]}
                onValueChange={([value]) => {
                  if (value) setDone(value === "done");
                }}
              >
                {[false, true].map((value) => (
                  <Toggle
                    key={String(value)}
                    value={value ? "done" : "active"}
                    className="min-w-0 flex-1"
                  >
                    {value ? gt({ context: "completed sidebar projects" })`Done` : gt`In progress`}
                    {value && (
                      <Badge size="sm" variant="secondary">
                        {doneCount}
                      </Badge>
                    )}
                  </Toggle>
                ))}
              </ToggleGroup>
            </div>
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {(done ? !doneCount : searching && !unmatchedBugItems.length && !rows.length) && (
            <p
              role="status"
              className="px-2 py-4 text-center text-sm text-sidebar-muted-foreground"
            >
              {searching ? gt`No results found.` : gt`Nothing done yet.`}
            </p>
          )}
          {done ? (
            <>
              {archivedProjects.length > 0 && (
                <section className="not-first:mt-2 not-first:border-t not-first:border-sidebar-border not-first:pt-2">
                  <h3 className="px-2 py-1 text-xs text-sidebar-muted-foreground">{gt`Projects`}</h3>
                  {archivedProjects.map((project) =>
                    historyRow(archivedCoordinators.get(project) ?? null, project),
                  )}
                </section>
              )}
              {archivedThreads.length > 0 && (
                <section className="not-first:mt-2 not-first:border-t not-first:border-sidebar-border not-first:pt-2">
                  <h3 className="px-2 py-1 text-xs text-sidebar-muted-foreground">{gt`Threads`}</h3>
                  {archivedThreads.map((thread) => historyRow(thread))}
                </section>
              )}
            </>
          ) : (
            <ul
              ref={attachSidebarTree}
              role="presentation"
              className="relative flex flex-col gap-px"
            >
              {rows.map((row) => (
                <ProjectRows
                  actions={actions}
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
                  isExpanded={(key) =>
                    searching
                      ? !collapsedCompletedMatches.has(key)
                      : expandedCompleted.includes(key)
                  }
                  toggleCompleted={toggleCompleted}
                  toggle={toggle}
                  select={select}
                  openItem={openItem}
                />
              ))}
            </ul>
          )}
          <BugInvestigationSection
            actions={actions}
            key={JSON.stringify([query, done])}
            rows={done ? doneBugItems : unmatchedBugItems}
            search={search}
            select={select}
          />
        </SidebarGroup>
      </SidebarContent>
      <SidebarChromeFooter isElectron={isElectron} />
    </div>
  );
}

function BugInvestigationSection({
  actions,
  rows,
  select,
  search,
}: {
  actions: RowActions;
  rows: ReturnType<typeof bugInvestigationRows>;
  select: (next: AssistantRouteSearch) => void;
  search: AssistantRouteSearch;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(true);

  if (!rows.length) return null;

  function row({ done, card, link, dot, shell, title, label }: (typeof rows)[number]) {
    const controls = actions(
      shell,
      undefined,
      undefined,
      done ? (card?.columnStatus === "resolved" ? { resolvedBugId: card.id } : {}) : undefined,
    );
    const active = search.thread === link.threadId && search.env === link.environmentId;
    return (
      <div
        key={scopedThreadKey(scopeThreadRef(link.environmentId, link.threadId))}
        className="group/sidebar-row flex items-center"
        onContextMenu={controls.menu}
      >
        <button
          type="button"
          aria-current={active ? "page" : undefined}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-sidebar-row-hover aria-current:bg-sidebar-row-active"
          onClick={() => select(bugThreadRoute(link).search)}
        >
          {dot && <SidebarProjectFolderDot dot={dot} />}
          <span className="min-w-0 flex-1 truncate">
            {label && label + " · "}
            {title}
          </span>
          {card && (
            <Badge size="sm" variant="secondary">
              {m(bugColumnLabel(card))}
            </Badge>
          )}
        </button>
        {controls.rowActions}
      </div>
    );
  }
  return (
    <section className="not-first:mt-2 not-first:border-t not-first:border-sidebar-border not-first:pt-2">
      <CollapsibleSectionHeader expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {rows[0]?.done ? gt`Bug investigations` : gt`Other investigations`}
      </CollapsibleSectionHeader>
      {expanded && rows.map(row)}
    </section>
  );
}
