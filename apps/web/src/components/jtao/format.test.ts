import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { computeConnectedHighlightSet, computeDagLayout } from "./JtaoDagCanvas";
import {
  buildRuntimeSummaryText,
  computeFilterCounts,
  defaultSelectedNodeId,
  findDownstreamDependents,
  findFocusNode,
  formatDeliveryModeLabel,
  formatDurationMs,
  formatQualityBadges,
  matchesJtaoFilter,
  nodeStatusText,
  primaryDeliveryAction,
  resolveKanbanColumn,
  resolveKanbanDropAction,
  resolvePrimaryAction,
  resolveRailIndicatorTone,
} from "./format";
import {
  isBugsLocation,
  parseJtaoRouteSearch,
  readLastBugsHref,
  readLastJtaoHref,
  rememberBugsHref,
  rememberJtaoHref,
} from "./routeState";
import {
  buildWorkItemSessionPrompt,
  findMatchingT3Project,
  jtaoProjectScopes,
  matchJtaoWorkspacesForProject,
  pathsOverlap,
  resolveActiveRepoScope,
  workspacePathForItem,
} from "./t3Context";
import type { WorkItemProgress, WorkspaceSummary } from "./types";

function makeItem(overrides: Partial<WorkItemProgress> = {}): WorkItemProgress {
  return {
    id: "wi-1",
    title: "Test item",
    workspacePath: "/repo/a",
    projectPath: "/repo/a",
    projectLabel: "a",
    isGitRepo: true,
    canPush: false,
    workItemStatus: "executing",
    state: "idle",
    liveProcess: false,
    doneNodes: 0,
    totalNodes: 2,
    totalElapsedMs: 0,
    statusLine: "待开始",
    updatedAt: "2026-12-07T09:00:00Z",
    nodes: [
      {
        id: "N1",
        title: "Plan",
        role: "planner",
        nodeKind: "task",
        status: "done",
        elapsedMs: 1000,
        retryCount: 0,
        maxRetries: 2,
      },
      {
        id: "N2",
        title: "Build",
        role: "implementer",
        nodeKind: "task",
        status: "pending",
        elapsedMs: 0,
        retryCount: 0,
        maxRetries: 2,
      },
    ],
    ...overrides,
  };
}

describe("jtao web helpers", () => {
  it("only selects explicitly primary delivery actions", () => {
    const pr = { id: "review", kind: "open_pr" } as const;
    expect(primaryDeliveryAction([pr])).toBeUndefined();
    expect(primaryDeliveryAction([{ ...pr, primary: false }])).toBeUndefined();
  });

  it("keeps the combined review verdict independent of standards counts and check status", () => {
    expect(formatQualityBadges(makeItem())).toEqual([]);
    expect(
      formatQualityBadges(
        makeItem({
          reviewVerdict: "changes-requested",
          standardsSummary: { hard: 0, judgement: 0, checkStatus: "done" },
        }),
      ),
    ).toEqual([
      { label: "Changes requested", variant: "warning" },
      { label: "Check passed", variant: "secondary" },
    ]);
    expect(
      formatQualityBadges(
        makeItem({
          standardsSummary: { hard: 2, judgement: 1 },
        }),
      ),
    ).toEqual([{ label: "Standards · blocking 2 · judgement 1", variant: "error" }]);
    expect(formatQualityBadges(makeItem({ reviewVerdict: "pass" }))).toEqual([
      { label: "Review passed", variant: "success" },
    ]);
  });

  it.each([
    ["local_only", "Local only"],
    ["report_only", "Report only"],
  ] as const)("keeps %s distinct from pushable deliveries", (deliveryMode, label) => {
    const item = makeItem({ deliveryMode, state: "done", canPush: true });
    expect(formatDeliveryModeLabel(deliveryMode)).toBe(label);
    expect(buildRuntimeSummaryText(item)).toContain(`deliveryMode: ${deliveryMode}`);
    expect(matchesJtaoFilter(item, "to_push")).toBe(false);
  });

  it("formats durations cleanly", () => {
    expect(formatDurationMs(0)).toBe("0s");
    expect(formatDurationMs(45_000)).toBe("45s");
    expect(formatDurationMs(125_000)).toBe("2m 5s");
    expect(formatDurationMs(3_720_000)).toBe("1h 2m");
  });

  it("counts attention and delivery states for the work item filters", () => {
    const items = [
      makeItem({ id: "1", state: "blocked" }),
      makeItem({ id: "2", state: "merge_pending" }),
      makeItem({ id: "3", state: "running" }),
      makeItem({ id: "4", state: "waiting" }),
      makeItem({ id: "5", state: "done", canPush: true }),
      makeItem({
        id: "6",
        state: "done",
        commit: { hash: "abc", shortHash: "abc", integrated: true, pushed: true },
      }),
      makeItem({ id: "7", state: "paused" }),
      makeItem({ id: "8", state: "running", archived: true }),
      makeItem({ id: "9", state: "done", canPush: true, deliveryMode: "local_only" }),
    ];
    const counts = computeFilterCounts(items);
    expect(counts.all).toBe(8);
    expect(counts.attention).toBe(2);
    expect(counts.running).toBe(1);
    expect(counts.archived).toBe(1);
    expect(counts.to_push).toBe(1);
    expect(counts.pushed).toBe(1);
    for (const filter of ["all", "running", "attention", "to_push", "archived"] as const) {
      expect(items.filter((item) => matchesJtaoFilter(item, filter))).toHaveLength(counts[filter]);
    }
  });

  it("prioritizes default selected node and primary actions", () => {
    const mergeItem = makeItem({
      state: "merge_pending",
      integrationNodeId: "N2",
    });
    expect(defaultSelectedNodeId(mergeItem)).toBe("N2");
    expect(resolvePrimaryAction(mergeItem)?.kind).toBe("retry");

    const pushable = makeItem({ state: "done", canPush: true, primaryAhead: 2 });
    expect(resolvePrimaryAction(pushable)).toBeNull();
  });

  it("derives downstream dependents across projects", () => {
    const upstream = makeItem({ id: "wi-up", workspacePath: "/repo/up" });
    const child = makeItem({
      id: "wi-down",
      workspacePath: "/repo/down",
      dependsOn: [
        {
          workspacePath: "/repo/up",
          projectPath: "/repo/up",
          projectLabel: "up",
          workItemId: "wi-up",
          require: "pushed",
          status: "running",
          satisfied: false,
          failed: false,
          pushed: false,
        },
      ],
    });
    const archivedChild = makeItem({ ...child, id: "wi-arch", archived: true });
    expect(findDownstreamDependents(upstream, [upstream, child, archivedChild])).toEqual([
      { item: child, require: "pushed" },
    ]);
  });

  it("picks highest severity rail dot tone", () => {
    expect(
      resolveRailIndicatorTone({
        total: 3,
        running: 1,
        waiting: 1,
        blocked: 1,
        mergePending: 1,
        paused: 0,
        idle: 0,
        done: 0,
        cancelled: 0,
        archived: 0,
      }),
    ).toBe("blocked");
    expect(
      resolveRailIndicatorTone({
        total: 2,
        running: 1,
        waiting: 0,
        blocked: 0,
        mergePending: 1,
        paused: 0,
        idle: 0,
        done: 0,
        cancelled: 0,
        archived: 0,
      }),
    ).toBe("warning");
    expect(
      resolveRailIndicatorTone({
        total: 1,
        running: 1,
        waiting: 0,
        blocked: 0,
        mergePending: 0,
        paused: 0,
        idle: 0,
        done: 0,
        cancelled: 0,
        archived: 0,
      }),
    ).toBe("running");
  });

  it("validates route search params safely", () => {
    expect(
      parseJtaoRouteSearch({
        mode: "bugs",
        bug: " bug-42 ",
        story: " space:24 ",
        filter: "blocked",
      }),
    ).toEqual({
      mode: "bugs",
      bug: "bug-42",
      story: "space:24",
      filter: "blocked",
    });
    expect(
      parseJtaoRouteSearch({
        bug: "bug-42",
        story: "space:24",
        workspace: "/repo/a",
        workItem: "wi-1",
      }),
    ).toEqual({
      workspace: "/repo/a",
      workItem: "wi-1",
    });
    expect(
      parseJtaoRouteSearch({
        workspace: "/repo/a",
        workItem: "wi-1",
        node: "N2",
        filter: "blocked",
        view: "graph",
      }),
    ).toEqual({
      workspace: "/repo/a",
      workItem: "wi-1",
      node: "N2",
      filter: "blocked",
      view: "graph",
    });
    expect(parseJtaoRouteSearch({ view: "graph", filter: "running" })).toEqual({
      filter: "running",
      view: "graph",
    });
    expect(parseJtaoRouteSearch({ view: "list", scope: "all" })).toEqual({
      view: "list",
      scope: "all",
    });
    expect(
      parseJtaoRouteSearch({ project: "t3:env-1:story", scope: "all", filter: "running" }),
    ).toEqual({ project: "t3:env-1:story", filter: "running" });
    expect(
      parseJtaoRouteSearch({
        project: "/repo/a",
        scope: "all",
      }),
    ).toEqual({
      project: "/repo/a",
    });
    expect(
      parseJtaoRouteSearch({
        workspace: "/repo/a",
        filter: "bogus",
        project: "all",
        view: "board",
      }),
    ).toEqual({});
  });

  it("keeps the last bug and engineering links independent", () => {
    expect(readLastBugsHref()).toBe("/jtao?mode=bugs");
    expect(readLastJtaoHref()).toBe("/jtao");

    const engineeringHref = "/jtao?workspace=%2Frepo%2Fa&workItem=wi-1&node=N2";
    const bugHref = "/jtao?bug=bug-42&mode=bugs#details";
    rememberJtaoHref(engineeringHref);
    rememberBugsHref(bugHref);
    rememberJtaoHref(bugHref);
    rememberBugsHref(engineeringHref);
    rememberBugsHref("/jtao#?mode=bugs");
    expect(readLastJtaoHref()).toBe(engineeringHref);
    expect(readLastBugsHref()).toBe(bugHref);

    expect(isBugsLocation("/jtao", "?bug=bug-42&mode=bugs")).toBe(true);
    expect(isBugsLocation("/settings", "?mode=bugs")).toBe(false);
    expect(isBugsLocation("/jtao", "?mode=bugs&mode=engineering")).toBe(false);
  });

  it("finds the focus node and formats node status text", () => {
    const runningItem = makeItem({
      state: "running",
      nodes: [
        {
          id: "N1",
          title: "Step 1",
          role: "planner",
          nodeKind: "task",
          status: "done",
          elapsedMs: 5000,
          retryCount: 0,
          maxRetries: 2,
        },
        {
          id: "N2",
          title: "Step 2",
          role: "implementer",
          nodeKind: "task",
          status: "active",
          elapsedMs: 0,
          retryCount: 0,
          maxRetries: 2,
        },
      ],
    });
    const focus = findFocusNode(runningItem);
    expect(focus?.id).toBe("N2");
    expect(nodeStatusText(focus!, false)).toBe("执行中");
    expect(nodeStatusText(focus!, true)).toBe("待合入");
  });

  it("lays out DAG layers and highlights transitive paths", () => {
    const nodes = [
      { id: "A", eyebrow: "A", title: "A", tone: "done" as const },
      { id: "B", eyebrow: "B", title: "B", tone: "active" as const },
      { id: "C", eyebrow: "C", title: "C", tone: "pending" as const },
      { id: "D", eyebrow: "D", title: "D", tone: "pending" as const },
    ];
    const edges = [
      { from: "A", to: "B" },
      { from: "B", to: "C" },
      { from: "A", to: "C" },
    ];
    const layout = computeDagLayout(nodes, edges, 180, 76);
    expect(layout.byId.get("A")?.layer).toBe(0);
    expect(layout.byId.get("B")?.layer).toBe(1);
    expect(layout.byId.get("C")?.layer).toBe(2);
    expect(layout.routedEdges).toHaveLength(3);

    const connected = computeConnectedHighlightSet("B", edges);
    expect(connected).toEqual(new Set(["A", "B", "C"]));
  });

  it("maps items to kanban columns and valid drag-and-drop transitions", () => {
    const idleItem = makeItem({ state: "idle" });
    const pausedItem = makeItem({ state: "paused" });
    const waitingItem = makeItem({ state: "waiting" });
    const runningItem = makeItem({ state: "running" });
    const blockedItem = makeItem({ state: "blocked" });
    const mergeItem = makeItem({ state: "merge_pending" });
    const toPushItem = makeItem({ state: "done", canPush: true });
    const doneItem = makeItem({
      state: "done",
      canPush: false,
      commit: { hash: "abc", shortHash: "abc", integrated: true, pushed: true },
    });
    const cancelledItem = makeItem({ state: "cancelled" });
    const archivedItem = makeItem({ state: "done", archived: true });

    expect(resolveKanbanColumn(idleItem)).toBe("queue");
    expect(resolveKanbanColumn(pausedItem)).toBe("queue");
    expect(resolveKanbanColumn(waitingItem)).toBe("queue");
    expect(resolveKanbanColumn(runningItem)).toBe("running");
    expect(resolveKanbanColumn(blockedItem)).toBe("attention");
    expect(resolveKanbanColumn(mergeItem)).toBe("attention");
    expect(resolveKanbanColumn(toPushItem)).toBe("done");
    expect(resolveKanbanColumn(doneItem)).toBe("done");
    expect(resolveKanbanColumn(cancelledItem)).toBe("done");
    expect(resolveKanbanColumn(archivedItem)).toBe("archived");

    expect(resolveKanbanDropAction(runningItem, "queue")).toEqual({
      action: "pause",
      label: "Pause run",
    });
    expect(resolveKanbanDropAction(idleItem, "running")).toEqual({
      action: "start",
      label: "Start run",
    });
    expect(resolveKanbanDropAction(pausedItem, "running")).toEqual({
      action: "resume",
      label: "Resume run",
    });
    expect(resolveKanbanDropAction(waitingItem, "running")).toEqual({
      action: "start_now",
      label: "Skip dependencies and run now",
    });
    expect(resolveKanbanDropAction(blockedItem, "running")).toEqual({
      action: "retry",
      label: "Retry run",
    });
    expect(resolveKanbanDropAction(mergeItem, "running")).toEqual({
      action: "retry",
      label: "Retry merge",
    });
    expect(resolveKanbanDropAction(toPushItem, "done")).toBeNull();
    expect(resolveKanbanDropAction(doneItem, "archive")).toEqual({
      action: "archive",
      label: "Archive work item",
    });
    expect(resolveKanbanDropAction(archivedItem, "done")).toEqual({
      action: "unarchive",
      label: "Unarchive",
    });
    expect(resolveKanbanDropAction(runningItem, "cancel")).toEqual({
      action: "cancel",
      label: "Cancel work item",
      needsConfirm: true,
    });

    expect(resolveKanbanDropAction(runningItem, "running")).toBeNull();
    expect(resolveKanbanDropAction(runningItem, "done")).toBeNull();
    expect(resolveKanbanDropAction(doneItem, "running")).toBeNull();
    expect(resolveKanbanDropAction(doneItem, "cancel")).toBeNull();
    expect(resolveKanbanDropAction(idleItem, "archive")).toBeNull();
    expect(resolveKanbanDropAction(archivedItem, "running")).toBeNull();
  });

  it("matches session project paths, tracked folders, and resolves repo scope precedence", () => {
    expect(pathsOverlap("/repo/app/", "/repo/app")).toBe(true);
    expect(pathsOverlap("/repo/app", "/repo/app/packages/web")).toBe(true);
    expect(pathsOverlap("/repo/app", "/repo/app-other")).toBe(false);

    const project = {
      id: ProjectId.make("proj-1"),
      environmentId: EnvironmentId.make("env-1"),
      title: "App Monorepo",
      workspaceRoot: "/repo/app",
      trackedFolders: [{ path: "/repo/shared-lib", name: "shared" }],
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const workspaces: WorkspaceSummary[] = [
      { path: "/repo/app/sub", label: "app-sub", workItemCount: 3 },
      { path: "/repo/shared-lib", label: "shared-lib", workItemCount: 2 },
      { path: "/repo/unrelated", label: "unrelated", workItemCount: 4 },
    ];

    expect(matchJtaoWorkspacesForProject(project, null, workspaces).map((w) => w.path)).toEqual([
      "/repo/app/sub",
      "/repo/shared-lib",
    ]);

    const story = {
      ...project,
      id: ProjectId.make("story"),
      title: "Checkout",
      workspaceRoot: "/repo",
      trackedFolders: [
        { path: "/repo/shared-lib", name: "shared" },
        { path: "/repo/shared-lib/", name: "same repo" },
        { path: "/repo/unrelated", name: "other" },
      ],
    };
    const tree = { path: "/repo/shared-lib/.worktrees/fix", label: "fix", workItemCount: 1 };
    const registeredWorkspaces = [...workspaces, tree];
    const projects = jtaoProjectScopes(
      [story, project, { ...story, id: ProjectId.make("old"), archivedAt: project.createdAt }],
      "env-1:proj-1",
      tree.path,
      registeredWorkspaces,
    );
    expect(projects.map((candidate) => candidate.key)).toEqual([
      "t3:env-1:proj-1",
      "t3:env-1:story",
    ]);

    const resolve = (manualProject?: string, scope?: "all") =>
      resolveActiveRepoScope({ manualProject, scope, workspaces: registeredWorkspaces, projects });
    expect(resolve("/repo/unrelated")).toEqual({
      mode: "manual",
      workspacePaths: ["/repo/unrelated"],
      label: "unrelated",
    });

    const selected = resolve("t3:env-1:story");
    expect(selected).toEqual({
      mode: "manual",
      workspacePaths: ["/repo/shared-lib", "/repo/unrelated"],
      label: story.title,
    });
    const registered = new Set(registeredWorkspaces.map((workspace) => workspace.path));
    const worktree = makeItem({ workspacePath: tree.path, projectPath: "/repo/shared-lib" });
    expect(workspacePathForItem(worktree, registered)).toBe(tree.path);
    registered.delete(worktree.workspacePath);
    expect(workspacePathForItem(worktree, registered)).toBe("/repo/shared-lib");
    expect(resolve("t3:env-2:story").workspacePaths).toEqual([]);
    expect(resolve("t3:env-1:old").workspacePaths).toEqual([]);

    expect(resolve()).toEqual({
      mode: "session",
      workspacePaths: ["/repo/app/sub", "/repo/shared-lib", tree.path],
      label: "App Monorepo",
    });

    expect(resolve(undefined, "all")).toEqual({
      mode: "all",
      workspacePaths: null,
      label: null,
    });

    const matchedProject = findMatchingT3Project(makeItem({ projectPath: "/repo/shared-lib" }), [
      {
        id: "proj-archived",
        environmentId: "env-1",
        title: "Old",
        workspaceRoot: "/repo/shared-lib",
        archivedAt: "2026-01-01T00:00:00Z",
      },
      project,
    ]);
    expect(matchedProject?.id).toBe("proj-1");
  });

  it("builds structured prompts for work item follow-up sessions", () => {
    const blockedItem = makeItem({
      id: "fix-auth",
      title: "Fix token refresh",
      state: "blocked",
      worktreePath: "/repo/a/.worktrees/fix-auth",
      logPath: "/tmp/fix-auth.log",
      commit: {
        hash: "1234567890",
        shortHash: "1234567",
        branch: "feat/auth",
        integrated: false,
        pushed: false,
      },
      integration: {
        status: "conflict",
        summary: "Rebase 冲突",
        detail: "CONFLICT in src/auth.ts",
        conflictFiles: ["src/auth.ts"],
      },
      nodes: [
        {
          id: "N2",
          title: "Verify auth",
          role: "verifier",
          nodeKind: "task",
          status: "blocked",
          elapsedMs: 1200,
          retryCount: 1,
          maxRetries: 2,
          retryReason: "Test timed out",
          verifyCommand: "vp test run auth.test.ts",
        },
      ],
    });

    const prompt = buildWorkItemSessionPrompt(blockedItem);
    expect(prompt).toContain("Fix token refresh (fix-auth)");
    expect(prompt).toContain("Worktree：/repo/a/.worktrees/fix-auth");
    expect(prompt).toContain("src/auth.ts");
    expect(prompt).toContain("N2 · Verify auth");
    expect(prompt).toContain("vp test run auth.test.ts");
    expect(prompt).toContain("/tmp/fix-auth.log");
  });
});
