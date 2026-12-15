import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { JtaoDeploySyncBar } from "./JtaoDeploySyncBar";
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
  const bar = (target: DeployTargetStatus) => <JtaoDeploySyncBar targets={[target]} canOperate />;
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
  await using screen = await render(<JtaoDeploySyncBar targets={[running]} canOperate />);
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
    <JtaoDeploySyncBar targets={[{ ...APP, syncState: "failed", activeJob: failed }]} canOperate />,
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
  await using screen = await render(<JtaoDeploySyncBar targets={targets} canOperate={false} />);
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  const restart = (name: string) =>
    screen.getByRole("article", { name, exact: true }).getByRole("button", { name: "Restart" });
  await screen.rerender(
    <JtaoDeploySyncBar targets={[...targets, { ...APP, syncState: "running" }]} canOperate />,
  );
  const hint = screen.getByText("Wait for deployments to finish before restarting jtao.");
  await expect.element(restart("jtao")).toBeDisabled();
  await expect.element(hint).toBeVisible();
  await expect.element(restart("jtao-bridge")).toBeEnabled();
  await expect.element(restart("Worker")).toBeEnabled();
  await screen.rerender(<JtaoDeploySyncBar targets={targets} canOperate />);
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
      detect: { strategy: "binary_mtime", command: "", path: "/apps/T3 Code", processMatch: "" },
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
