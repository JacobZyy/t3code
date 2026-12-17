import type { BugOverviewSnapshot } from "../jtao/bugTypes";
import { setAssistantProjectArchived } from "./assistantSidebarActions";
import { parseAssistantRouteSearch } from "./routeState";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
  ThreadRunSummary,
} from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";
import { EMPTY_OVERVIEW_COUNTS } from "../jtao/format";
import type { OverviewSnapshot, WorkItemProgress } from "../jtao/types";
import {
  assistantHoverActions,
  buildAssistantSidebarModel,
  resolveAssistantCoordinatorThread,
  resolveDefaultAssistantProject,
} from "./assistantSidebarModel";

const earlier = "2026-01-01T10:00:00.000Z";
const later = "2026-01-01T11:00:00.000Z";
const coordinator = makeThreadFixture({
  id: ThreadId.make("thread:assistant:current"),
  title: "Coordinate rollout",
  updatedAt: earlier,
});
const project: EnvironmentProject = {
  environmentId: coordinator.environmentId,
  id: coordinator.projectId,
  title: "Dashboard",
  workspaceRoot: "/repo/Frontend",
  defaultModelSelection: null,
  scripts: [],
  createdAt: earlier,
  updatedAt: earlier,
};
const completed: ThreadRunSummary = {
  runId: RunId.make("run"),
  status: "completed",
  requestedAt: earlier,
  startedAt: earlier,
  completedAt: later,
  assistantMessageId: null,
};

function child(title: string, overrides: Partial<EnvironmentThreadShell> = {}) {
  return makeThreadFixture({
    id: ThreadId.make(title),
    title,
    lineage: {
      rootThreadId: coordinator.id,
      parentThreadId: coordinator.id,
      relationshipToParent: "subagent",
    },
    ...overrides,
  });
}

function item(id: string, overrides: Partial<WorkItemProgress> = {}): WorkItemProgress {
  return {
    id,
    title: id,
    originSessionId: coordinator.id,
    workspacePath: "/repo",
    projectPath: "/repo/api",
    projectLabel: "API",
    isGitRepo: true,
    canPush: false,
    workItemStatus: "executing",
    state: "idle",
    liveProcess: false,
    doneNodes: 0,
    totalNodes: 1,
    totalElapsedMs: 0,
    statusLine: "",
    updatedAt: earlier,
    nodes: [],
    ...overrides,
  };
}

function snapshot(...items: WorkItemProgress[]): OverviewSnapshot {
  return { items, workspaces: [], counts: EMPTY_OVERVIEW_COUNTS, generatedAt: later };
}

describe("Assistant sidebar", () => {
  it("lists active projects, the selected project and unsent assistant drafts by default", () => {
    const older = makeThreadFixture({ id: ThreadId.make("thread:assistant:older") });
    const archived = makeThreadFixture({
      id: ThreadId.make("thread:assistant:archived"),
      updatedAt: later,
      archivedAt: later,
    });
    const deleted = makeThreadFixture({
      id: ThreadId.make("thread:assistant:deleted"),
      updatedAt: later,
      deletedAt: later,
    });
    const local = makeThreadFixture({ updatedAt: later });
    const remote = { ...project, environmentId: EnvironmentId.make("remote") };
    const remoteChat = { ...local, environmentId: remote.environmentId, title: "Remote notes" };
    const empty = { ...project, id: ProjectId.make("empty") };
    const inactive = { ...project, id: ProjectId.make("inactive") };
    const retired = {
      ...project,
      id: ProjectId.make("retired"),
      title: "Retired",
      archivedAt: later,
    };
    const key = (p: EnvironmentProject) => scopedProjectKey(scopeProjectRef(p.environmentId, p.id));
    const shells = [coordinator, older, local, archived, deleted];
    expect(resolveAssistantCoordinatorThread([older, coordinator])).toBe(coordinator);
    expect(resolveAssistantCoordinatorThread([archived, deleted, local])).toBeNull();

    const input = {
      projects: [empty, remote, project, inactive, retired],
      shells: [
        ...shells,
        { ...local, id: ThreadId.make("thread:bug:test") },
        remoteChat,
        child("other environment", { environmentId: remote.environmentId }),
        { ...archived, projectId: inactive.id },
        { ...deleted, projectId: inactive.id },
        { ...coordinator, projectId: retired.id, updatedAt: later },
      ],
      snapshot: snapshot(
        item("old", { originSessionId: older.id }),
        item("missing", { originSessionId: " " }),
      ),
    };
    const { projects: rows, archivedProjects } = buildAssistantSidebarModel(input);
    expect(archivedProjects).toEqual([retired]);
    expect(buildAssistantSidebarModel({ ...input, query: "RETIRED" })).toMatchObject({
      projects: [],
      archivedProjects: [retired],
    });
    expect(
      buildAssistantSidebarModel({ ...input, query: "remote notes" }).archivedProjects,
    ).toEqual([]);
    expect(rows.map((row) => row.projectKey)).toEqual([key(remote), key(project)]);
    expect(rows[1]?.coordinator).toBe(coordinator);
    expect(rows[1]?.standaloneThreads).toEqual([local]);
    expect(rows.flatMap((row) => row.activeChildThreads)).toEqual([]);
    expect(rows.flatMap((row) => row.activeWorkItems)).toEqual([]);
    expect(rows.flatMap((row) => row.completedItems)).toEqual([]);
    const withDraft = {
      ...input,
      selectedProjectKey: key(empty),
      draftProjectKeys: new Set([key(remote)]),
    };
    expect(activeRows(withDraft).map((row) => row.projectKey)).toEqual(
      [empty, remote, project].map(key),
    );
    expect(activeRows({ ...withDraft, query: "remote notes" })).toMatchObject([
      { projectKey: key(remote), coordinator: null, standaloneThreads: [remoteChat] },
    ]);
    expect(resolveDefaultAssistantProject(input.projects, input.shells)).toBe(project);
    expect(resolveDefaultAssistantProject([retired, empty, remote], input.shells)).toBe(empty);
    expect(
      resolveDefaultAssistantProject(input.projects, [
        ...input.shells,
        { ...coordinator, environmentId: remote.environmentId, updatedAt: later },
      ]),
    ).toBe(remote);
  });

  it("shows a standalone thread before the project has a coordinator", () => {
    const thread = makeThreadFixture({});
    const input = { projects: [project], shells: [thread], snapshot: null };
    expect(activeRows(input)).toMatchObject([{ coordinator: null, standaloneThreads: [thread] }]);
    expect(activeRows({ ...input, shells: [] })).toEqual([]);
    expect(
      activeRows({
        ...input,
        shells: [
          { ...thread, archivedAt: later },
          { ...thread, deletedAt: later },
          child("orphan"),
        ],
      }),
    ).toEqual([]);
  });

  it("keeps direct subagents, side chats and forks once and leaves other listed threads separate", () => {
    const agent = child("agent");
    const fork = child("fork", {
      lineage: { ...agent.lineage, relationshipToParent: "fork" },
    });
    const side = child("side", { lineage: { ...fork.lineage, sideChat: true } });
    const nested = child("nested", {
      lineage: { ...agent.lineage, parentThreadId: agent.id },
      hasPendingApprovals: true,
    });
    const otherFork = child("other fork", {
      lineage: { ...fork.lineage, parentThreadId: fork.id },
      hasPendingUserInput: true,
    });
    const rows = activeRows({
      projects: [project],
      shells: [
        agent,
        side,
        fork,
        coordinator,
        nested,
        otherFork,
        child("archived", { archivedAt: later, remoteWorking: true }),
        child("deleted", { deletedAt: later, hasPendingApprovals: true }),
        makeThreadFixture({ archivedAt: earlier }),
      ],
      snapshot: null,
    });
    expect(rows[0]?.completedItems).toEqual(
      [agent, side, fork].map((thread) => ({ kind: "thread", thread })),
    );
    expect(rows[0]?.standaloneThreads).toEqual([otherFork]);
    expect(rows[0]?.dot).toBeNull();
  });

  it("orders children by folder urgency and then newest update, and combines alerts across sources", () => {
    const unread = child("unread", { latestRun: completed, runtime: null, lastVisitedAt: earlier });
    const idle = child("idle", { updatedAt: later });
    const working = child("working", { remoteWorking: true, updatedAt: earlier });
    const recent = child("recent", { remoteWorking: true, updatedAt: later });
    const failed = child("failed", {
      runtime: {
        status: "failed",
        activeRunId: null,
        providerInstanceId: coordinator.providerInstanceId,
        providerName: null,
        lastError: "Run failed",
        updatedAt: earlier,
      },
    });
    const approval = child("approval", { hasPendingApprovals: true });
    const row = (children: EnvironmentThreadShell[], ...items: WorkItemProgress[]) =>
      activeRows({
        projects: [project],
        shells: [coordinator, ...children],
        snapshot: snapshot(...items),
      })[0]!;
    const running = item("live", { state: "running" });
    const all = row([idle, unread, working, failed, approval, recent], running);
    expect(all.activeChildThreads).toEqual([approval, failed, recent, working]);
    expect(all.completedItems).toEqual([
      { kind: "thread", thread: idle },
      { kind: "thread", thread: unread },
    ]);
    expect(all.dot).toBe("attention");
    expect(row([failed], item("blocked", { state: "blocked" })).dot).toBe("attention");
    expect(row([failed], running).dot).toBe("failed");
    expect(row([working], item("failure", { runStatus: "failed" })).dot).toBe("failed");
    expect(row([unread], running).dot).toBe("working");
    expect(row([unread], item("finished", { state: "done" })).dot).toBe("unread");
  });

  it("folds unread completions while keeping waiting, reconnecting and plan-ready agents active", () => {
    const runtime = {
      status: "running",
      activeRunId: RunId.make("active"),
      providerInstanceId: coordinator.providerInstanceId,
      providerName: null,
      lastError: null,
      updatedAt: earlier,
    } as const;
    const waiting = child("waiting", { runtime, blockedOnThreadWait: true });
    const reconnecting = child("reconnecting", { runtime, connectionPhase: "reconnecting" });
    const plan = child("plan", { interactionMode: "plan", hasActionableProposedPlan: true });
    const unread = child("unread", { latestRun: completed, runtime: null, lastVisitedAt: earlier });
    const [row] = activeRows({
      projects: [project],
      shells: [coordinator, unread, waiting, reconnecting, plan],
      snapshot: null,
    });
    expect(row?.activeChildThreads).toHaveLength(3);
    expect(row?.activeChildThreads).toEqual(expect.arrayContaining([waiting, reconnecting, plan]));
    expect(row?.completedItems).toEqual([{ kind: "thread", thread: unread }]);
  });

  it("uses scoped local visits only when the server supplies no watermark", () => {
    const thread = { ...coordinator, latestRun: completed };
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const dot = (shell: EnvironmentThreadShell, local: string) =>
      activeRows({
        projects: [project],
        shells: [shell],
        snapshot: null,
        threadLastVisitedAtById: { [key]: local },
      })[0]?.dot;
    expect(dot(thread, earlier)).toBe("unread");
    expect(dot({ ...thread, lastVisitedAt: later }, earlier)).toBeNull();
    expect(dot({ ...thread, lastVisitedAt: earlier }, later)).toBe("unread");
    expect(dot({ ...thread, lastVisitedAt: null }, earlier)).toBeNull();
  });

  it("links by exact trimmed origin and puts live and attention items ahead of newer settled work", () => {
    const pending = item("pending", { state: "merge_pending" });
    const live = item("live", {
      state: "running",
      updatedAt: later,
      originSessionId: ` ${coordinator.id} `,
    });
    const waiting = item("waiting", { state: "waiting" });
    const done = item("done", { state: "done", updatedAt: later });
    const push = item("push", { state: "done", canPush: true, updatedAt: later });
    const cancelled = item("cancelled", { state: "cancelled" });
    const [row] = activeRows({
      projects: [project],
      shells: [coordinator],
      snapshot: snapshot(
        cancelled,
        push,
        done,
        pending,
        waiting,
        live,
        item("unrelated", { originSessionId: `${coordinator.id}-other`, state: "blocked" }),
        item("archived", { archived: true, state: "running" }),
      ),
    });
    expect(row?.activeWorkItems).toEqual([live, pending, waiting, push]);
    expect(row?.activeChildThreads).toEqual([]);
    expect(row?.completedItems).toEqual([
      { kind: "workItem", item: done },
      { kind: "workItem", item: cancelled },
    ]);
    expect(row?.dot).toBe("attention");
  });

  it("keeps to_push active and interleaves settled jtao items and threads by descending updatedAt", () => {
    const commit = { hash: "abc", shortHash: "abc", integrated: true, pushed: false };
    const toPush = item("to_push", { state: "done", commit });
    const pushed = item("pushed", {
      state: "done",
      commit: { ...commit, pushed: true },
      updatedAt: later,
    });
    const local = item("local", {
      state: "done",
      deliveryMode: "local_only",
      commit,
      updatedAt: "2026-01-01T10:30:00.000Z",
    });
    const cancelled = item("cancelled", { state: "cancelled" });
    const older = child("older", { updatedAt: "2026-01-01T10:15:00.000Z" });
    const newer = child("newer", { updatedAt: "2026-01-01T10:45:00.000Z" });
    const [row] = activeRows({
      projects: [project],
      shells: [coordinator, older, newer],
      snapshot: snapshot(cancelled, toPush, local, pushed),
    });
    expect(row?.activeWorkItems).toEqual([toPush]);
    expect(row?.activeChildThreads).toEqual([]);
    expect(row?.completedItems).toEqual([
      { kind: "workItem", item: pushed },
      { kind: "thread", thread: newer },
      { kind: "workItem", item: local },
      { kind: "thread", thread: older },
      { kind: "workItem", item: cancelled },
    ]);
  });

  it("searches projects and sessions case-insensitively without surfacing archived work", () => {
    const agent = child("Analyze build");
    const local = makeThreadFixture({ title: "Review notes" });
    const linked = item("WI-42", { title: "Publish docs", state: "running" });
    const archived = item("WI-15", { title: "Legacy migration", state: "blocked", archived: true });
    const search = (query: string) =>
      activeRows({
        projects: [
          project,
          { ...project, id: ProjectId.make("other"), title: "Other", workspaceRoot: "/other" },
        ],
        shells: [coordinator, agent, local],
        snapshot: snapshot(linked, archived),
        query,
      });
    const full = search("  ");
    expect(full).toHaveLength(1);
    expect(full[0]?.activeWorkItems).toEqual([linked]);
    expect(search("OTHER")).toMatchObject([{ project: { title: "Other" }, coordinator: null }]);
    expect(search("rollout")).toEqual(full);
    expect(search("dAsH")).toEqual([full[0]]);
    expect(search(" /REPO/front ")).toEqual([full[0]]);
    expect(search("BUILD")).toMatchObject([
      {
        completedItems: [{ kind: "thread", thread: agent }],
        activeChildThreads: [],
        standaloneThreads: [],
        activeWorkItems: [],
        dot: "working",
      },
    ]);
    expect(search("NoTes")).toMatchObject([
      { activeChildThreads: [], standaloneThreads: [local], activeWorkItems: [] },
    ]);
    expect(search("DOCS")).toMatchObject([
      { activeChildThreads: [], standaloneThreads: [], activeWorkItems: [linked] },
    ]);
    expect(search("wi-15")).toEqual([]);
    expect(search("legacy")).toEqual([]);
    expect(search("unmatched")).toEqual([]);
  });
});

it("opens a bug without retaining a coordinator or a drawer", () => {
  expect(
    parseAssistantRouteSearch({
      project: "old",
      env: "local",
      thread: "thread:bug:42",
      bug: "42",
      focus: "old",
    }),
  ).toEqual({ env: "local", thread: "thread:bug:42" });
});

function activeRows(input: Parameters<typeof buildAssistantSidebarModel>[0]) {
  return buildAssistantSidebarModel(input).projects;
}

describe("AssistantSidebar project actions", () => {
  it.each([true, false])("syncs only the bound story when archived is %s", async (archived) => {
    const update = vi.fn(async () => ({ _tag: "Success" }));
    const sync = vi.fn(async () => undefined);
    const stories = [
      { id: "nested", storyWorkspaceRoot: project.workspaceRoot + "/nested" },
      { id: "bound", storyWorkspaceRoot: project.workspaceRoot + "/" },
    ];
    expect(
      await setAssistantProjectArchived(project, archived, {
        update,
        sync,
        stories,
        onSyncFailure: vi.fn(),
      }),
    ).toBe(true);
    expect(update).toHaveBeenCalledWith({
      environmentId: project.environmentId,
      input: { projectId: project.id, archived },
    });
    expect(sync.mock.calls).toEqual([[{ projectId: "bound", archived }]]);
  });
  it("does not stop polling if T3 rejects Done", async () => {
    const sync = vi.fn(async () => undefined);
    expect(
      await setAssistantProjectArchived(project, true, {
        update: async () => ({ _tag: "Failure" }),
        sync,
        stories: [{ id: "bound", storyWorkspaceRoot: project.workspaceRoot }],
        onSyncFailure: vi.fn(),
      }),
    ).toBe(false);
    expect(sync).not.toHaveBeenCalled();
  });
});

it("counts archived projects and searchable threads without counting coordinators or deleted rows", () => {
  const archived = child("manual", { title: "Payment", archivedAt: later });
  const input = {
    projects: [{ ...project, archivedAt: later }],
    shells: [
      archived,
      { ...coordinator, archivedAt: later },
      child("deleted", { deletedAt: later, archivedAt: earlier }),
    ],
    snapshot: null,
  };
  expect(buildAssistantSidebarModel(input)).toMatchObject({
    doneCount: 2,
    archivedThreads: [archived],
    projects: [],
  });
  expect(buildAssistantSidebarModel({ ...input, query: "PAY" }).doneCount).toBe(1);
});

it("keeps a running coordinator's wipe in the context menu only", () => {
  const menu = [
    { id: "done", label: "Done", disabled: false },
    { id: "clear", label: "Wipe conversation", disabled: true, destructive: true },
  ];
  expect(assistantHoverActions(menu, "Clear screen")).toEqual([
    menu[0],
    { id: "screen", label: "Clear screen", disabled: false },
  ]);
  expect(menu[1]).toMatchObject({ id: "clear", disabled: true, destructive: true });
});

it("groups investigations by environment and project, falling back to the story path without a coordinator", () => {
  const bug = child("thread:bug:42", { remoteWorking: true, projectId: ProjectId.make("missing") });
  const remote = { ...project, title: "Remote", environmentId: EnvironmentId.make("remote") };
  const link = {
    ...scopeThreadRef(bug.environmentId, bug.id),
    bugId: "issue",
    projectId: bug.projectId,
    title: bug.title,
    createdAt: earlier,
    updatedAt: later,
  };
  const card: Partial<BugOverviewSnapshot["cards"][number]> = {
    id: "issue",
    projectId: "story",
    title: "Checkout failure",
    meegleWorkItemId: "42",
    linkedThreads: [link, link],
    columnStatus: "triaging",
  };
  const bugSnapshot: Pick<BugOverviewSnapshot, "projects" | "cards"> = {
    projects: [
      {
        id: "story",
        storyWorkspaceRoot: "/repo\\Frontend/",
        meegleStoryName: "Storefront",
      } as BugOverviewSnapshot["projects"][number],
    ],
    cards: [card as BugOverviewSnapshot["cards"][number]],
  };
  const input = {
    projects: [remote, project],
    shells: [bug],
    snapshot: null,
    bugSnapshot: bugSnapshot as BugOverviewSnapshot,
  };
  for (const query of ["", "#42", "storefront", "Dashboard", "checkout"]) {
    const model = buildAssistantSidebarModel({ ...input, query });
    expect(model.projects).toMatchObject([
      { project, activeBugItems: [{ shell: bug }], dot: "working" },
    ]);
    expect(model.unmatchedBugItems).toEqual([]);
    expect(model.doneCount).toBe(0);
  }
  expect(buildAssistantSidebarModel({ ...input, query: "absent" }).projects).toEqual([]);
  expect(
    buildAssistantSidebarModel({
      ...input,
      query: "checkout",
      bugSnapshot: {
        ...input.bugSnapshot,
        cards: input.bugSnapshot.cards.map((card) => ({
          ...card,
          columnStatus: "resolved" as const,
        })),
      },
    }),
  ).toMatchObject({
    projects: [{ project, activeBugItems: [], completedBugItems: [{ shell: bug }], dot: null }],
    doneCount: 1,
  });
  const direct = { ...project, id: bug.projectId, workspaceRoot: "/other" };
  expect(
    buildAssistantSidebarModel({ ...input, projects: [project, direct] }).projects.map(
      (row) => row.project,
    ),
  ).toEqual([direct]);
  const archived = { ...direct, archivedAt: later };
  expect(
    buildAssistantSidebarModel({ ...input, projects: [remote, archived] }).unmatchedBugItems,
  ).toMatchObject([{ shell: bug }]);
  expect(
    buildAssistantSidebarModel({ ...input, shells: [{ ...bug, archivedAt: later }] }),
  ).toMatchObject({
    projects: [
      { project, activeBugItems: [], completedBugItems: [{ shell: { id: bug.id } }], dot: null },
    ],
    archivedThreads: [],
    doneCount: 1,
    doneBugItems: [{ label: "Storefront" }],
  });
});
