import { normalizeRepoPath, resolveBugProjectMapping } from "@t3tools/shared/jtaoBugProject";
import type { BugOverviewSnapshot } from "../jtao/bugTypes";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { ProjectFolderDot } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  isAssistantCoordinatorThreadId,
  isBugInvestigationThreadId,
  isListedThreadLineage,
} from "@t3tools/contracts";
import { groupBy } from "effect/Array";

import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { isDoneToPush, matchesJtaoFilter } from "../jtao/format";
import type { OverviewSnapshot, WorkItemProgress } from "../jtao/types";

export type AssistantCompletedItem =
  | { readonly kind: "thread"; readonly thread: EnvironmentThreadShell }
  | { readonly kind: "workItem"; readonly item: WorkItemProgress };

function completedTime(entry: AssistantCompletedItem) {
  return Date.parse(entry.kind === "thread" ? entry.thread.updatedAt : entry.item.updatedAt);
}

export interface AssistantSidebarProject {
  readonly project: EnvironmentProject;
  readonly projectKey: string;
  readonly coordinator: EnvironmentThreadShell | null;
  readonly activeChildThreads: readonly EnvironmentThreadShell[];
  readonly completedBugItems: readonly BugItem[];
  readonly activeBugItems: readonly BugItem[];
  readonly activeWorkItems: readonly WorkItemProgress[];
  readonly completedItems: readonly AssistantCompletedItem[];
  readonly standaloneThreads: readonly EnvironmentThreadShell[];
  readonly dot: ProjectFolderDot | null;
}

function isActive(shell: EnvironmentThreadShell) {
  return shell.archivedAt === null && shell.deletedAt === null;
}

export function resolveAssistantCoordinatorThread(
  projectShells: readonly EnvironmentThreadShell[],
) {
  let latest: EnvironmentThreadShell | null = null;
  for (const shell of projectShells) {
    if (
      isAssistantCoordinatorThreadId(shell.id) &&
      isActive(shell) &&
      (!latest || shell.updatedAt > latest.updatedAt)
    ) {
      latest = shell;
    }
  }
  return latest;
}

export function resolveDefaultAssistantProject(
  projects: readonly EnvironmentProject[],
  shells: readonly EnvironmentThreadShell[],
) {
  const active = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    if (project.archivedAt == null) {
      active.set(scopedProjectKey(scopeProjectRef(project.environmentId, project.id)), project);
    }
  }
  const latest = resolveAssistantCoordinatorThread(
    shells.filter(
      (shell) => isAssistantCoordinatorThreadId(shell.id) && active.has(scopedProjectKey(shell)),
    ),
  );
  return latest ? active.get(scopedProjectKey(latest)) : active.values().next().value;
}

const DOT_PRIORITY = {
  attention: 4,
  failed: 3,
  working: 2,
  unread: 1,
} satisfies Record<ProjectFolderDot, number>;

function urgency(dot: ProjectFolderDot | null) {
  return dot === null ? 0 : DOT_PRIORITY[dot];
}

function threadRow(
  thread: EnvironmentThreadShell,
  visits: Readonly<Record<string, string>> | undefined,
) {
  const lastVisitedAt = resolveThreadLastVisitedAt(
    thread.lastVisitedAt,
    visits?.[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
  );
  return lastVisitedAt === thread.lastVisitedAt ? thread : { ...thread, lastVisitedAt };
}

export function workItemDot(item: WorkItemProgress): ProjectFolderDot | null {
  if (item.state === "done" || item.state === "cancelled") return null;
  if (matchesJtaoFilter(item, "attention")) return "attention";
  if (
    item.runStatus === "failed" ||
    item.workItemStatus === "failed" ||
    item.nodes.some((node) => node.status === "failed")
  ) {
    return "failed";
  }
  return item.state === "running" || item.state === "waiting" ? "working" : null;
}

type Ranked<T> = { row: T; priority: number };

function sortedRows<T extends { readonly updatedAt: string }>(rows: Ranked<T>[]) {
  return rows
    .sort(
      (a, b) =>
        b.priority - a.priority || Date.parse(b.row.updatedAt) - Date.parse(a.row.updatedAt),
    )
    .map(({ row }) => row);
}

export function buildAssistantSidebarModel(input: {
  readonly projects: readonly EnvironmentProject[];
  /** Use visibleThreadShellsAtom or the project shells. Chat lists omit coordinators. */
  readonly shells: readonly EnvironmentThreadShell[];
  readonly snapshot: OverviewSnapshot | null;
  readonly threadLastVisitedAtById?: Readonly<Record<string, string>>;
  readonly selectedProjectKey?: string | undefined;
  readonly draftProjectKeys?: ReadonlySet<string>;
  readonly bugSnapshot?: BugOverviewSnapshot | null;
  readonly query?: string;
}) {
  const shellsByProject = groupBy(input.shells, (shell) => scopedProjectKey(shell));
  const itemsByOrigin = groupBy(
    input.snapshot?.items ?? [],
    (item) => item.originSessionId?.trim() ?? "",
  );
  const query = input.query?.trim().toLowerCase() ?? "";
  const matches = (value: string) => value.toLowerCase().includes(query);
  const rows: AssistantSidebarProject[] = [];
  const archivedProjects: EnvironmentProject[] = [];
  const archivedCoordinators = new Map<EnvironmentProject, EnvironmentThreadShell | null>();

  const investigations = bugInvestigationRows(
    input.bugSnapshot ?? null,
    input.shells,
    input.threadLastVisitedAtById ?? {},
    "",
    true,
    input.projects,
  );
  const doneBugItems: BugItem[] = [];
  const unmatchedBugItems: BugItem[] = [];
  const bugsByProject = new Map<EnvironmentProject, BugItem[]>();
  for (const bug of investigations) {
    if (bug.done) {
      if (matchesBug(bug, query)) doneBugItems.push(bug);
    }
    if (!bug.project || bug.project.archivedAt != null) {
      if (!bug.done && matchesBug(bug, query)) unmatchedBugItems.push(bug);
    } else {
      const items = bugsByProject.get(bug.project) ?? [];
      items.push(bug);
      bugsByProject.set(bug.project, items);
    }
  }

  for (const project of input.projects) {
    if (project.archivedAt != null) {
      const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
      const coordinator = resolveAssistantCoordinatorThread(shellsByProject[key] ?? []);
      if (
        matches(project.title) ||
        matches(project.workspaceRoot) ||
        (coordinator && matches(coordinator.title))
      ) {
        archivedProjects.push(project);
        archivedCoordinators.set(project, coordinator);
      }
      continue;
    }
    const projectKey = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    const shells = shellsByProject[projectKey] ?? [];
    const coordinator = resolveAssistantCoordinatorThread(shells);
    const showAll =
      !query ||
      matches(project.title) ||
      matches(project.workspaceRoot) ||
      (coordinator && matches(coordinator.title));
    const children: Ranked<EnvironmentThreadShell>[] = [];
    const items: Ranked<WorkItemProgress>[] = [];
    const standaloneThreads: EnvironmentThreadShell[] = [];
    const completedItems: AssistantCompletedItem[] = [];
    let dot = coordinator
      ? resolveSidebarFolderDot([threadRow(coordinator, input.threadLastVisitedAtById)])
      : null;

    const activeBugItems: BugItem[] = [];
    const completedBugItems: BugItem[] = [];
    for (const bug of bugsByProject.get(project) ?? []) {
      if (urgency(bug.dot) > urgency(dot)) dot = bug.dot;
      if (!showAll && !matchesBug(bug, query)) continue;
      if (bug.done) completedBugItems.push(bug);
      else activeBugItems.push(bug);
    }

    // Search narrows the rows while the dot still describes the whole coordinator family.
    for (const shell of shells) {
      if (!isActive(shell) || isBugInvestigationThreadId(shell.id)) continue;
      if (coordinator && shell.lineage.parentThreadId === coordinator.id) {
        const row = threadRow(shell, input.threadLastVisitedAtById);
        const childDot = resolveSidebarFolderDot([row]);
        const priority = urgency(childDot);
        if (priority > urgency(dot)) dot = childDot;
        if (!showAll && !matches(shell.title)) continue;
        if (
          resolveThreadListRowStatus(row) === "ready" &&
          !(shell.interactionMode === "plan" && shell.hasActionableProposedPlan)
        ) {
          completedItems.push({ kind: "thread", thread: shell });
        } else {
          children.push({ row: shell, priority });
        }
      } else if (
        isListedThreadLineage(shell.lineage) &&
        !isAssistantCoordinatorThreadId(shell.id) &&
        (showAll || matches(shell.title))
      ) {
        standaloneThreads.push(shell);
      }
    }

    for (const item of coordinator ? (itemsByOrigin[coordinator.id] ?? []) : []) {
      if (item.archived) continue;
      const itemDot = workItemDot(item);
      if (urgency(itemDot) > urgency(dot)) dot = itemDot;
      if (showAll || matches(item.title) || matches(item.id)) {
        if (item.state === "cancelled" || (item.state === "done" && !isDoneToPush(item))) {
          completedItems.push({ kind: "workItem", item });
        } else {
          items.push({ row: item, priority: Number(itemDot !== null) });
        }
      }
    }

    if (
      !query &&
      !coordinator &&
      !standaloneThreads.length &&
      !bugsByProject.has(project) &&
      projectKey !== input.selectedProjectKey &&
      !input.draftProjectKeys?.has(projectKey)
    )
      continue;
    if (
      !showAll &&
      !activeBugItems.length &&
      !completedBugItems.length &&
      !children.length &&
      !items.length &&
      !completedItems.length &&
      !standaloneThreads.length
    )
      continue;
    rows.push({
      project,
      projectKey,
      coordinator,
      activeBugItems,
      completedBugItems,
      activeChildThreads: sortedRows(children),
      activeWorkItems: sortedRows(items),
      completedItems: completedItems.sort((a, b) => completedTime(b) - completedTime(a)),
      standaloneThreads,
      dot,
    });
  }
  // Archive snapshots can briefly lag behind the live shell after a restore.
  const liveKeys = new Set(
    input.shells
      .filter(isActive)
      .map((shell) => scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id))),
  );
  const archivedThreads = input.shells
    .filter(
      (shell) =>
        shell.archivedAt != null &&
        !liveKeys.has(scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id))) &&
        shell.deletedAt == null &&
        !isAssistantCoordinatorThreadId(shell.id) &&
        !isBugInvestigationThreadId(shell.id) &&
        matches(shell.title),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    projects: rows,
    archivedProjects,
    archivedCoordinators,
    archivedThreads,
    unmatchedBugItems,
    doneBugItems,
    doneCount: archivedProjects.length + archivedThreads.length + doneBugItems.length,
  };
}

interface BugItem {
  readonly shell: EnvironmentThreadShell;
  readonly card: BugOverviewSnapshot["cards"][number] | undefined;
  readonly project: EnvironmentProject | undefined;
  readonly link: ReturnType<typeof scopeThreadRef>;
  readonly title: string;
  readonly label: string | undefined;
  readonly done: boolean;
  readonly dot: ProjectFolderDot | null;
  readonly time: number;
}

function matchesBug({ title, label, shell, project }: BugItem, query: string) {
  return (
    !query ||
    [title, label, shell.title, project?.title, project?.workspaceRoot].some((field) =>
      field?.toLowerCase().includes(query),
    )
  );
}

export function bugInvestigationRows(
  snapshot: BugOverviewSnapshot | null,
  shells: readonly EnvironmentThreadShell[],
  visits: Readonly<Record<string, string>>,
  query: string,
  includeArchived = false,
  projects: readonly EnvironmentProject[] = [],
): BugItem[] {
  const cards = new Map<string, BugOverviewSnapshot["cards"][number]>();
  for (const card of snapshot?.cards ?? []) {
    for (const link of card.linkedThreads ?? []) {
      const key = scopedThreadKey(scopeThreadRef(link.environmentId, link.threadId));
      if (!cards.has(key)) cards.set(key, card);
    }
  }
  const term = query.trim().toLowerCase();
  const seen = new Set<string>();
  return shells
    .flatMap((shell) => {
      if (
        !isBugInvestigationThreadId(shell.id) ||
        shell.deletedAt != null ||
        (!includeArchived && !isActive(shell))
      )
        return [];
      const link = scopeThreadRef(shell.environmentId, shell.id);
      const key = scopedThreadKey(link);
      if (seen.has(key)) return [];
      seen.add(key);
      const card = cards.get(key);
      const mapping =
        card &&
        resolveBugProjectMapping(
          { ...card, workspaceRoot: card.workspaceRoot ?? "" },
          snapshot?.projects ?? [],
        );
      const root = normalizeRepoPath(mapping?.storyWorkspaceRoot ?? "");
      const project =
        projects.find((p) => p.environmentId === shell.environmentId && p.id === shell.projectId) ??
        (root
          ? projects.find(
              (p) =>
                p.environmentId === shell.environmentId &&
                p.archivedAt == null &&
                normalizeRepoPath(p.workspaceRoot) === root,
            )
          : undefined);
      const label =
        card?.meegleStoryName || mapping?.meegleStoryName || project?.title || mapping?.name;
      const title =
        (card?.meegleWorkItemId ? "#" + card.meegleWorkItemId + " " : "") +
        (card?.title || shell.title);
      const done = shell.archivedAt != null || card?.columnStatus === "resolved";
      return [
        {
          shell,
          card,
          link,
          project,
          title,
          label,
          done,
          dot: done ? null : resolveSidebarFolderDot([threadRow(shell, visits)]),
          time: Date.parse(shell.updatedAt),
        },
      ];
    })
    .filter((row) => matchesBug(row, term))
    .sort((a, b) => urgency(b.dot) - urgency(a.dot) || b.time - a.time);
}

export function assistantHoverActions(
  items: readonly { id: string; label: string; disabled: boolean }[],
  screenLabel: string,
) {
  const hover = items.filter((item) => item.id === "done" || item.id === "delete");
  if (!hover.some((item) => item.id === "delete")) {
    hover.push({ id: "screen", label: screenLabel, disabled: false });
  }
  return hover;
}
