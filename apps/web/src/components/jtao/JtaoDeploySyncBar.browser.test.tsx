import { JtaoMergePreview } from "./JtaoMergePreview";
import { workItemKey } from "./format";
import { JtaoWorktreeHealthBar } from "./JtaoWorktreeHealthBar";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { JtaoWorkspacePolicyForm } from "./JtaoWorkspacePolicyForm";
import { JtaoProjectDeliveryBar } from "./JtaoProjectDeliveryBar";
import { JtaoDeployTargetsDialog } from "./JtaoDeployTargetsDialog";
import type { DeployJob, DeployTargetConfig, DeployTargetStatus } from "./types";

const APP: DeployTargetStatus = {
  id: "t3code",
  label: "T3 Code",
  kind: "app",
  workspacePath: "/repos/t3code",
  syncState: "outdated",
  headCommit: "12345678",
  headShortHash: "12345678",
  headSubject: "Fix sidebar",
  installedCommit: "aaabbbcc",
  installedShortHash: "aaabbbcc",
  pendingCount: 12,
  pendingCommits: [
    {
      hash: "12345678",
      shortHash: "12345678",
      subject: "Fix sidebar",
      committedAt: "2026-12-12T22:33:44Z",
    },
  ],
  dirtyWorktree: true,
  runningVersionStale: false,
  runningDetail: "",
  canInstall: true,
  canRestart: false,
  restartMode: "manual_app",
};

const JOB: DeployJob = {
  jobId: "job1",
  action: "install",
  status: "running",
  startedAt: "2026-12-13T22:33:44Z",
  logTail: "Building…",
};

function stubRequests(handle: (path: string, request: Request) => Response | Promise<Response>) {
  const nativeFetch = globalThis.fetch;
  return stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/api/jtao")) return nativeFetch(input, init);
    if (path === "/api/jtao/overview" && request.method === "GET")
      return Response.json({ items: [] });
    return handle(path, request);
  });
}

it("keeps the board quiet when synced and never sends a restart for a manual app", async () => {
  const unexpected = vi.fn(() => Response.json({}));
  using _requests = stubRequests(unexpected);
  const bar = (target: DeployTargetStatus) => (
    <JtaoProjectDeliveryBar targets={[target]} canOperate />
  );
  await using screen = await render(bar({ ...APP, syncState: "synced" }), { locale: "zh" });
  await expect.element(screen.getByRole("region")).not.toBeInTheDocument();
  await screen.rerender(bar(APP));
  await expect.element(screen.getByText("未提交的更改")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "更新安装" })).toBeEnabled();
  await screen.getByRole("button", { name: /待部署提交.*12/ }).click();
  await expect.element(screen.getByText("12345678")).toBeVisible();
  await expect.element(screen.getByText("Fix sidebar")).toBeVisible();
  await screen.getByRole("button", { name: "手动重启" }).click();
  const dialog = page.getByRole("dialog", { name: "手动重启 T3 Code" });
  await expect.element(dialog.getByText(/不会关闭 T3 Code/)).toBeVisible();
  await dialog.getByRole("button", { name: "关闭" }).click();
  expect(unexpected).not.toHaveBeenCalled();
});

it("keeps a running build locked and updates its open log through failure and retry", async () => {
  const requests: string[] = [];
  using _requests = stubRequests(async (path, request) => {
    requests.push(`${request.method} ${path} ${await request.text()}`);
    return Response.json({ error: "Deploy job already running" }, { status: 409 });
  });
  const running = { ...APP, activeJob: JOB, syncState: "running" } as const;
  await using screen = await render(<JtaoProjectDeliveryBar targets={[running]} canOperate />);
  const install = screen.getByRole("button", { name: "Install" });
  await expect.element(install).toBeDisabled();
  await screen.getByRole("button", { name: "Build log" }).click();
  await expect.element(screen.getByText(JOB.logTail)).toBeVisible();
  const failed = {
    ...JOB,
    status: "failed",
    logTail: "Build exited 1",
    error: "Compile failed",
  } as const;
  await screen.rerender(
    <JtaoProjectDeliveryBar
      targets={[{ ...APP, syncState: "failed", activeJob: failed }]}
      canOperate
    />,
  );
  await expect.element(screen.getByText(failed.logTail)).toBeVisible();
  await expect.element(screen.getByText(failed.error)).toBeVisible();
  expect(requests).toEqual([]);
  await install.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Deploy job already running");
  expect(requests).toEqual(['POST /api/jtao/deploy/install {"targetId":"t3code"}']);
});

it("routes managed services through T3 and sends only the target ID for a command restart", async () => {
  const requests: string[] = [];
  using _requests = stubRequests(async (path, request) => {
    requests.push(`${request.method} ${path} ${await request.text()}`.trim());
    return Response.json({ ok: true });
  });
  const service = {
    ...APP,
    syncState: "restart_required",
    kind: "service",
    pendingCount: 0,
    dirtyWorktree: false,
  } as const;
  const targets: DeployTargetStatus[] = [
    { ...service, id: "self", label: "jtao", restartMode: "jtao_self" },
    { ...service, id: "bridge", label: "jtao-bridge", restartMode: "t3_bridge" },
    { ...service, id: "custom", label: "Worker", restartMode: "command", canRestart: true },
    { ...service, id: "disabled", label: "No command", restartMode: "command" },
  ];
  await using screen = await render(
    <JtaoProjectDeliveryBar targets={targets} canOperate={false} />,
  );
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  const restart = (name: string) =>
    screen.getByRole("article", { name, exact: true }).getByRole("button", { name: "Restart" });
  await screen.rerender(
    <JtaoProjectDeliveryBar targets={[...targets, { ...APP, syncState: "running" }]} canOperate />,
  );
  const hint = screen.getByText("Wait for deployments to finish before restarting jtao.");
  await expect.element(restart("jtao")).toBeDisabled();
  await expect.element(hint).toBeVisible();
  await expect.element(restart("jtao-bridge")).toBeEnabled();
  await expect.element(restart("Worker")).toBeEnabled();
  await screen.rerender(<JtaoProjectDeliveryBar targets={targets} canOperate />);
  await expect.element(hint).not.toBeInTheDocument();
  await expect.element(restart("No command")).not.toBeInTheDocument();
  expect(requests).toEqual([]);
  for (const name of ["jtao", "jtao-bridge", "Worker"]) {
    await restart(name).click();
    await expect.element(restart(name)).toBeEnabled();
  }
  expect(requests).toEqual([
    "POST /api/jtao/restart",
    "POST /api/jtao-bridge/restart",
    'POST /api/jtao/deploy/restart {"targetId":"custom"}',
  ]);
});

it("edits, adds and removes targets without losing other targets or executing configured commands", async () => {
  const worker: DeployTargetConfig = {
    id: "worker",
    label: "Worker",
    workspacePath: "/repos/worker",
    kind: "service",
    detect: { strategy: "command", command: "cat version", path: "", processMatch: "worker" },
    actions: {
      installCommand: "make install",
      restartMode: "command",
      restartCommand: "make restart",
      timeoutSec: 60,
    },
  };
  let saved = [worker];
  const methods: string[] = [];
  using _requests = stubRequests(async (path, request) => {
    methods.push(`${request.method} ${path}`);
    if (request.method === "POST") {
      const data: { deployTargets: DeployTargetConfig[] } = await request.json();
      if (data.deployTargets.some((target) => target.workspacePath === "relative")) {
        return Response.json({ error: "Invalid workspace path" }, { status: 400 });
      }
      saved = data.deployTargets;
    }
    return Response.json({ deployTargets: saved });
  });

  await using screen = await render(<JtaoDeployTargetsDialog targets={[]} canOperate />);
  expect(methods).toEqual([]);
  await screen.getByRole("button", { name: "Deploy targets" }).click();
  const dialog = page.getByRole("dialog");
  const button = (name: string | RegExp) => dialog.getByRole("button", { name });
  const field = (name: string) => dialog.getByRole("textbox", { name });
  await button("Edit Worker").click();
  await field("Display name").fill("API");
  await button("Save").click();
  await button("Add target").click();
  await field("Target ID").fill("t3code");
  await field("Workspace path").fill("relative");
  await field("Installed path").fill("/apps/T3 Code");
  await field("Install command").fill("make desktop");
  const restart = dialog.getByRole("combobox", { name: "Restart method" });
  await restart.click();
  await page.getByRole("option", { name: "Command" }).click();
  await field("Restart command").fill("old command");
  await restart.click();
  await page.getByRole("option", { name: "Restart manually" }).click();
  await button("Save").click();
  await expect.element(dialog.getByRole("alert")).toHaveTextContent("Invalid workspace path");
  await expect.element(field("Install command")).toHaveValue("make desktop");
  await field("Workspace path").fill(APP.workspacePath);
  await button("Save").click();
  await button("Remove API").click();
  expect(saved).toEqual([
    { ...worker, label: "API" },
    {
      id: "t3code",
      label: "",
      workspacePath: APP.workspacePath,
      kind: "app",
      detect: {
        strategy: "symlink_commit_dir",
        command: "",
        path: "/apps/T3 Code",
        processMatch: "",
      },
      actions: {
        restartMode: "manual_app",
        installCommand: "make desktop",
        restartCommand: "",
        timeoutSec: 0,
      },
    },
  ]);
  await button("Confirm removal").click();
  await expect.element(button("Remove API")).not.toBeInTheDocument();
  await expect.element(button("Edit t3code")).toBeEnabled();
  expect(saved.map((target) => target.id)).toEqual(["t3code"]);
  await screen.rerender(<JtaoDeployTargetsDialog targets={[]} canOperate={false} />);
  await expect.element(dialog.getByText(APP.workspacePath)).toBeVisible();
  await expect.element(button(/Add target|Edit t3code|Remove t3code/)).not.toBeInTheDocument();
  expect(methods).toEqual([
    "GET /api/jtao/deploy/config",
    ...Array(4).fill("POST /api/jtao/deploy/config"),
  ]);
});

it("pushes once per workspace and previews the configured handoff without executing it locally", async () => {
  const calls: unknown[] = [];
  using _requests = stubRequests(async (path, request) => {
    calls.push([path, await request.json()]);
    return Response.json({});
  });
  const workspace = {
    path: APP.workspacePath,
    label: "Demo",
    workItemCount: 2,
    deliverySummary: {
      aheadCount: 2,
      branch: "main",
      pendingWorkItemIds: ["one", "two"],
    },
  };
  await using screen = await render(
    <JtaoProjectDeliveryBar targets={[]} workspaces={[workspace]} canOperate />,
  );
  await screen.getByRole("button", { name: "Push", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Push", exact: true })).toBeEnabled();
  expect(calls).toEqual([["/api/jtao/workspaces/push", { workspacePath: workspace.path }]]);
  await screen.rerender(
    <JtaoProjectDeliveryBar
      targets={[]}
      workspaces={[
        {
          ...workspace,
          finishActions: [
            {
              id: "release",
              kind: "agent_handoff",
              primary: true,
              localExecutable: false,
              promptTemplate: "Ship {{branch}} for {{workItemIds}}",
            },
          ],
        },
      ]}
      canOperate
    />,
  );
  await screen.getByRole("button", { name: "Agent release" }).click();
  await expect.element(page.getByText("Ship main for one, two")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(calls).toHaveLength(1);
});

it("groups pushed commits awaiting a PR in one project card and keeps details off its face", async () => {
  const branch = "jtao/project/jtao-wt-runsolo123";
  const workspace = {
    path: APP.workspacePath,
    label: "Demo",
    workItemCount: 2,
    finishActions: [
      { id: "review", kind: "open_pr", primary: true, localExecutable: false },
    ] as const,
    deliverySummary: {
      branch,
      defaultBranch: "main",
      aheadCount: 0,
      aheadOfDefaultCount: 2,
      pendingWorkItemIds: null,
      pendingItems: [
        { workItemId: "one", title: "Fix sidebar" },
        { workItemId: "two", title: "Fix theme" },
      ],
    },
  };
  await using screen = await render(
    <JtaoProjectDeliveryBar
      targets={[]}
      workspaces={[workspace, { ...workspace, path: "/clean", label: "Clean", finishActions: [] }]}
      canOperate
    />,
  );
  const grid = screen.getByRole("region");
  expect(getComputedStyle(grid.element()).display).toBe("grid");
  expect(grid.element().children).toHaveLength(1);
  await expect.element(grid.getByText("2 commits")).toBeVisible();
  expect(grid.element().textContent).not.toMatch(/jtao-wt|Fix sidebar|Fix theme/);
  await grid.getByRole("heading", { name: "Demo" }).hover();
  await expect.element(page.getByText(branch, { exact: false })).toBeVisible();
  await expect.element(page.getByText("Fix theme")).toBeVisible();
  await grid.getByRole("button", { name: "Push and open PR" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText(branch + " → main")).toBeVisible();
  await expect.element(dialog.getByText(/Fix sidebar/)).toBeVisible();
  await expect.element(dialog.getByText(/Fix theme/)).toBeVisible();
  await expect.element(dialog.getByText(/open or update a pull request/)).toBeVisible();
});

it("preserves other finish actions when switching to PR mode", async () => {
  const calls: unknown[] = [];
  const workspacePath = "/repo a&b";
  const other = { id: "cleanup", kind: "prune_worktrees", primary: false };
  using _requests = stubRequests(async (path, request) => {
    if (request.method === "GET") {
      calls.push(new URL(request.url).searchParams.get("workspace"));
      return Response.json({
        deliveryMode: "merge_and_push",
        finishActions: [{ id: "ship", kind: "git_push", primary: true }, other],
      });
    }
    calls.push([path, await request.json()]);
    return Response.json({});
  });
  await using screen = await render(<JtaoWorkspacePolicyForm workspacePath={workspacePath} />);
  await screen.getByRole("button", { name: "PR mode" }).click();
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Saved" })).toBeVisible();
  expect(calls).toEqual([
    workspacePath,
    [
      "/api/jtao/config/workspace-policy",
      {
        workspacePath,
        deliveryMode: "merge_and_push",
        finishActions: [{ id: "ship", kind: "open_pr", primary: true }, other],
      },
    ],
  ]);
});

it("requires operator confirmation and preserves skipped worktrees after a refusal", async () => {
  const health = {
    status: "warning",
    refreshing: false,
    scannedAt: "2026-12-17T00:00:00Z",
    freeBytes: 100,
    totalBytes: 1000,
    worktreeCount: 2,
    worktreeBytes: 300,
    worktrees: [
      { workspacePath: "/repo", path: "/a", bytes: 100 },
      { workspacePath: "/repo", path: "/b", bytes: 200 },
    ],
  } as const;
  const bodies: string[] = [];
  const removals: unknown[] = [];
  const view = vi.fn();
  const skipped = {
    workspacePath: "/repo",
    workItemId: "task",
    workItemTitle: "Fix sidebar",
    runId: "run",
    nodeId: "node",
    path: "/b",
    head: "abcdef1234567890",
    canForceRemove: true,
  };
  using _requests = stubRequests(async (path, request) => {
    if (path === "/api/jtao/worktrees/health")
      return Response.json({
        ...health,
        scannedAt: "2026-12-17T00:01:00Z",
        freeBytes: removals.length === 2 ? 300 : 100,
      });
    if (path === "/api/jtao/worktrees/force-remove") {
      removals.push({ method: request.method, body: await request.json() });
      return removals.length === 1
        ? Response.json(
            { code: "head-changed", error: "Worktree removal refused (head-changed)" },
            { status: 409 },
          )
        : Response.json({ removed: 1, freedBytes: 200, path: "/b" });
    }
    bodies.push(await request.text());
    return Response.json(
      {
        removed: 1,
        strippedCount: 0,
        freedBytes: 100,
        dryRun: false,
        candidates: ["/a"],
        workspaces: ["/repo"],
        skipped: [
          {
            ...skipped,
            reason: "primary-branch-changed",
            primaryBranch: "main",
            integratedBranch: "feature",
            bytes: 200,
          },
          {
            ...skipped,
            nodeId: "other",
            path: "/c",
            reason: "ignored-local-files",
            ignoredFiles: [".env", "tmp/local.txt", "logs/app.log", "hidden.txt"],
          },
          {
            ...skipped,
            nodeId: "active",
            path: "/d",
            reason: "active-lease",
            canForceRemove: false,
          },
        ],
        errors: [{ workspacePath: "/repo", code: "prune-failed", detail: "Permission denied" }],
      },
      { status: 500 },
    );
  });
  const bar = (open: boolean, canOperate: boolean) => (
    <JtaoWorktreeHealthBar
      health={health}
      onViewWorkItem={view}
      open={open}
      onOpenChange={vi.fn()}
      canOperate={canOperate}
    />
  );
  await using screen = await render(bar(false, false));
  await expect.element(screen.getByText("Low disk space")).toBeVisible();
  await expect.element(screen.getByText(/Safe prune/)).not.toBeInTheDocument();
  await screen.rerender(bar(true, true));
  await expect.element(screen.getByText("/repo")).toBeVisible();
  expect(bodies).toEqual([]);
  await screen.getByRole("button", { name: /Safe prune/ }).click();
  await expect.element(screen.getByText("Primary branch changed")).toBeVisible();
  await expect.element(screen.getByText("Permission denied")).toBeVisible();
  await expect.element(screen.getByText("Worktree in use")).toBeVisible();
  await expect.element(screen.getByText("Ignored local files")).toBeVisible();
  for (const file of [".env", "tmp/local.txt", "logs/app.log"])
    await expect.element(screen.getByText(file)).toBeVisible();
  await expect.element(screen.getByText("hidden.txt")).not.toBeInTheDocument();
  const force = screen.getByRole("button", { name: "Force delete…" });
  expect(force.all()).toHaveLength(2);
  await screen.rerender(bar(true, false));
  await expect.element(force).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "View work item" }).first().click();
  expect(view).toHaveBeenCalledWith("/repo", "task");
  await screen.rerender(bar(true, true));
  const dialog = page.getByRole("alertdialog");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const confirm = dialog.getByRole("button", { name: "Force delete", exact: true });
  await force.first().click();
  for (const text of [
    "Fix sidebar",
    "abcdef12",
    "Primary branch: main",
    "Integrated into: feature",
    "200 B",
  ])
    await expect.element(dialog.getByText(text)).toBeVisible();
  await cancel.click();
  expect(removals).toEqual([]);
  await force.first().click();
  await confirm.click();
  await expect.element(dialog.getByText(/Worktree commit changed/)).toBeVisible();
  await cancel.click();
  await expect.element(screen.getByText("Primary branch changed")).toBeVisible();
  await force.first().click();
  await confirm.click();
  await expect.element(screen.getByText("Primary branch changed")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Ignored local files")).toBeVisible();
  await expect.element(screen.getByText(/300 B free/)).toBeVisible();
  const expected = {
    method: "POST",
    body: {
      workspacePath: "/repo",
      workItemId: "task",
      runId: "run",
      nodeId: "node",
      path: "/b",
      expectedHead: skipped.head,
      confirm: true,
    },
  };
  expect(removals).toEqual([expected, expected]);
  expect(bodies).toEqual([JSON.stringify({ allWorkspaces: true, stripStale: false })]);
});

it("bounds conflict chips and jumps to a peer in the same workspace", async () => {
  const select = vi.fn();
  await using screen = await render(
    <JtaoMergePreview
      item={{
        workspacePath: "/repo",
        mergePreview: {
          status: "conflict",
          primaryHead: "a",
          sourceHead: "b",
          conflictFiles: ["src/a.ts", "b.ts", "c.ts"],
        },
        overlapPeers: [{ workItemId: "wi-2", files: ["b.ts"] }],
      }}
      itemKeys={new Set([workItemKey("/repo", "wi-2")])}
      onSelectItem={select}
    />,
  );
  await expect.element(screen.getByText("Merge preview: conflict")).toBeVisible();
  await expect.element(screen.getByText("a.ts")).toBeVisible();
  await expect.element(screen.getByText("+1")).toBeVisible();
  await screen.getByRole("button", { name: "Overlaps wi-2" }).click();
  expect(select).toHaveBeenCalledWith("/repo", "wi-2");
});

it("requires a successful preview before running a local command and preserves conflict output", async () => {
  const workspacePath = APP.workspacePath;
  const calls: unknown[] = [];
  using _requests = stubRequests(async (path, request) => {
    expect(path).toBe("/api/jtao/workspaces/finish-action");
    const body = await request.json();
    calls.push(body);
    if (calls.length === 1)
      return Response.json({ error: "Conflict", output: "Missing input" }, { status: 409 });
    return Response.json({
      ...body,
      ok: true,
      output: body.mode === "preview" ? "Would update" : "Updated",
    });
  });
  const workspace = {
    path: workspacePath,
    label: "Demo",
    workItemCount: 0,
    finishActions: [
      { id: "update", label: "Update", kind: "command", localExecutable: true, hasPreview: true },
      { id: "hidden", kind: "command", localExecutable: false },
      { id: "check", label: "Check", kind: "command", localExecutable: true },
    ] as const,
  };
  const bar = (targets: DeployTargetStatus[]) => (
    <JtaoProjectDeliveryBar workspaces={[workspace]} targets={targets} canOperate />
  );
  await using screen = await render(bar([]));
  expect(screen.getByRole("region").query()).toBeNull();
  await screen.rerender(bar([APP]));
  expect(screen.getByRole("button", { name: "hidden" }).query()).toBeNull();
  await screen.getByRole("button", { name: "Update", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Update" });
  await expect.element(dialog.getByText("Missing input")).toBeVisible();
  await expect.element(confirm).toBeDisabled();
  await dialog.getByRole("button", { name: "Re-run preview" }).click();
  await expect.element(dialog.getByText("Would update")).toBeVisible();
  expect(calls).toHaveLength(2);
  await confirm.click();
  await expect.element(dialog.getByText("Updated")).toBeVisible();
  expect(calls).toEqual(
    ["preview", "preview", "run"].map((mode) => ({ workspacePath, actionId: "update", mode })),
  );
  await dialog.getByRole("button", { name: "Close" }).first().click();
  await screen.getByRole("button", { name: "Check", exact: true }).click();
  await expect.element(dialog.getByRole("button", { name: "Check" })).toBeVisible();
  expect(calls).toHaveLength(3);
  await dialog.getByRole("button", { name: "Check" }).click();
  await expect.element(dialog.getByText("Updated")).toBeVisible();
  expect(calls.at(-1)).toEqual({ workspacePath, actionId: "check", mode: "run" });
});

it("edits custom commands without changing the delivery preset", async () => {
  const primary = { id: "ship", kind: "open_pr", primary: true };
  const calls: unknown[] = [];
  using _requests = stubRequests(async (_, request) => {
    if (request.method === "POST") calls.push(await request.json());
    return Response.json({ deliveryMode: "merge_and_push", finishActions: [primary] });
  });
  await using screen = await render(<JtaoWorkspacePolicyForm workspacePath="/demo" />);
  await screen.getByText("Custom commands").click();
  await screen.getByRole("button", { name: "Add command" }).click();
  const save = screen.getByRole("button", { name: "Save", exact: true });
  await expect.element(save).toBeDisabled();
  await screen.getByLabelText("Label").fill("Sync");
  await screen.getByLabelText("Preview command (optional)").fill("sync --dry-run");
  await screen.getByLabelText("Command", { exact: true }).fill("sync");
  await save.click();
  await expect.element(screen.getByText("Saved")).toBeVisible();
  await screen.getByRole("button", { name: "Remove command" }).click();
  await save.click();
  await expect.element(screen.getByText("Saved")).toBeVisible();
  const base = { workspacePath: "/demo", deliveryMode: "merge_and_push" };
  expect(calls).toEqual([
    {
      ...base,
      finishActions: [
        primary,
        {
          id: expect.any(String),
          kind: "command",
          label: "Sync",
          command: "sync",
          previewCommand: "sync --dry-run",
        },
      ],
    },
    { ...base, finishActions: [primary] },
  ]);
});
