import { describe, expect, it } from "vite-plus/test";

import { computeConnectedHighlightSet, computeDagLayout } from "./JtaoDagCanvas";
import {
  computeFilterCounts,
  defaultSelectedNodeId,
  findDownstreamDependents,
  formatDurationMs,
  partitionSidebarItems,
  resolvePrimaryAction,
  resolveRailIndicatorTone,
} from "./format";
import { parseJtaoRouteSearch } from "./routeState";
import type { WorkItemProgress } from "./types";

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
      { id: "N1", title: "Plan", role: "planner", nodeKind: "task", status: "done", elapsedMs: 1000, retryCount: 0, maxRetries: 2 },
      { id: "N2", title: "Build", role: "implementer", nodeKind: "task", status: "pending", elapsedMs: 0, retryCount: 0, maxRetries: 2 },
    ],
    ...overrides,
  };
}

describe("jtao web helpers", () => {
  it("formats durations cleanly", () => {
    expect(formatDurationMs(0)).toBe("0s");
    expect(formatDurationMs(45_000)).toBe("45s");
    expect(formatDurationMs(125_000)).toBe("2m 5s");
    expect(formatDurationMs(3_720_000)).toBe("1h 2m");
  });

  it("partitions sidebar items into attention, active, pending, and completed", () => {
    const items = [
      makeItem({ id: "1", state: "blocked" }),
      makeItem({ id: "2", state: "merge_pending" }),
      makeItem({ id: "3", state: "running" }),
      makeItem({ id: "4", state: "waiting" }),
      makeItem({ id: "5", state: "done", canPush: true }),
      makeItem({ id: "6", state: "done", commit: { hash: "abc", shortHash: "abc", integrated: true, pushed: true } }),
      makeItem({ id: "7", state: "paused" }),
    ];
    const groups = partitionSidebarItems(items);
    expect(groups.attention.map((i) => i.id)).toEqual(["1", "2"]);
    expect(groups.active.map((i) => i.id)).toEqual(["3", "4"]);
    expect(groups.pending.map((i) => i.id)).toEqual(["5", "7"]);
    expect(groups.completed.map((i) => i.id)).toEqual(["6"]);

    const counts = computeFilterCounts(items);
    expect(counts.all).toBe(7);
    expect(counts.attention).toBe(2);
    expect(counts.to_push).toBe(1);
    expect(counts.pushed).toBe(1);
  });

  it("prioritizes default selected node and primary actions", () => {
    const mergeItem = makeItem({
      state: "merge_pending",
      integrationNodeId: "N2",
    });
    expect(defaultSelectedNodeId(mergeItem)).toBe("N2");
    expect(resolvePrimaryAction(mergeItem)?.kind).toBe("retry");

    const pushable = makeItem({ state: "done", canPush: true, primaryAhead: 2 });
    expect(resolvePrimaryAction(pushable)).toMatchObject({ kind: "push", label: "推送主分支 (2)" });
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
        total: 3, running: 1, waiting: 1, blocked: 1, mergePending: 1, paused: 0, idle: 0, done: 0, cancelled: 0, archived: 0,
      }),
    ).toBe("blocked");
    expect(
      resolveRailIndicatorTone({
        total: 2, running: 1, waiting: 0, blocked: 0, mergePending: 1, paused: 0, idle: 0, done: 0, cancelled: 0, archived: 0,
      }),
    ).toBe("warning");
    expect(
      resolveRailIndicatorTone({
        total: 1, running: 1, waiting: 0, blocked: 0, mergePending: 0, paused: 0, idle: 0, done: 0, cancelled: 0, archived: 0,
      }),
    ).toBe("running");
  });

  it("validates route search params safely", () => {
    expect(parseJtaoRouteSearch({ workspace: "/repo/a", workItem: "wi-1", node: "N2", filter: "blocked" })).toEqual({
      workspace: "/repo/a",
      workItem: "wi-1",
      node: "N2",
      filter: "blocked",
    });
    expect(parseJtaoRouteSearch({ workspace: "/repo/a", filter: "bogus", project: "all" })).toEqual({});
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
});
