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
import { isAssistantCoordinatorThreadId, isListedThreadLineage } from "@t3tools/contracts";
import { groupBy } from "effect/Array";

import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { matchesJtaoFilter } from "../jtao/format";
import type { OverviewSnapshot, WorkItemProgress } from "../jtao/types";

export interface AssistantSidebarProject {
  readonly project: EnvironmentProject;
  readonly projectKey: string;
  readonly coordinator: EnvironmentThreadShell | null;
  readonly childThreads: readonly EnvironmentThreadShell[];
  readonly linkedWorkItems: readonly WorkItemProgress[];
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

function threadDot(
  thread: EnvironmentThreadShell,
  visits: Readonly<Record<string, string>> | undefined,
) {
  const lastVisitedAt = resolveThreadLastVisitedAt(
    thread.lastVisitedAt,
    visits?.[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
  );
  const row = lastVisitedAt === thread.lastVisitedAt ? thread : { ...thread, lastVisitedAt };
  return resolveSidebarFolderDot([row]);
}

function workItemDot(item: WorkItemProgress): ProjectFolderDot | null {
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
  readonly query?: string;
}): AssistantSidebarProject[] {
  const shellsByProject = groupBy(input.shells, (shell) => scopedProjectKey(shell));
  const itemsByOrigin = groupBy(
    input.snapshot?.items ?? [],
    (item) => item.originSessionId?.trim() ?? "",
  );
  const query = input.query?.trim().toLowerCase() ?? "";
  const matches = (value: string) => value.toLowerCase().includes(query);
  const rows: AssistantSidebarProject[] = [];

  for (const project of input.projects) {
    if (project.archivedAt != null) continue;
    const projectKey = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    const shells = shellsByProject[projectKey] ?? [];
    const coordinator = resolveAssistantCoordinatorThread(shells);
    if (
      !query &&
      !coordinator &&
      projectKey !== input.selectedProjectKey &&
      !input.draftProjectKeys?.has(projectKey)
    )
      continue;
    const showAll =
      !query ||
      matches(project.title) ||
      matches(project.workspaceRoot) ||
      (coordinator && matches(coordinator.title));
    const children: Ranked<EnvironmentThreadShell>[] = [];
    const items: Ranked<WorkItemProgress>[] = [];
    const standaloneThreads: EnvironmentThreadShell[] = [];
    let dot = coordinator ? threadDot(coordinator, input.threadLastVisitedAtById) : null;

    // Search narrows the rows while the dot still describes the whole coordinator family.
    for (const shell of shells) {
      if (!isActive(shell)) continue;
      if (coordinator && shell.lineage.parentThreadId === coordinator.id) {
        const childDot = threadDot(shell, input.threadLastVisitedAtById);
        const priority = urgency(childDot);
        if (priority > urgency(dot)) dot = childDot;
        if (showAll || matches(shell.title)) children.push({ row: shell, priority });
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
        items.push({ row: item, priority: Number(itemDot !== null) });
      }
    }

    if (!showAll && !children.length && !items.length && !standaloneThreads.length) continue;
    rows.push({
      project,
      projectKey,
      coordinator,
      childThreads: sortedRows(children),
      linkedWorkItems: sortedRows(items),
      standaloneThreads,
      dot,
    });
  }
  return rows;
}
