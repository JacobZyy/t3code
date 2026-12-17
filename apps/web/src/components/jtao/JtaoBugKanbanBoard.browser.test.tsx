import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useLocation,
} from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import { AsyncResult, type Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { Route as JtaoRoute } from "../../routes/_chat.jtao";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentProjects, projectEnvironment } from "../../state/projects";
import { environmentSession } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { makeThreadFixture } from "../../test-fixtures";
import {
  assistantCoordinatorLogicalKey,
  ensureAssistantCoordinatorDraft,
} from "../assistant/assistantCoordinatorDraft";
import { AppSidebarLayout } from "../AppSidebarLayout";
import { startMainAppLocationTracking } from "../sidebar/mainAppLocation";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { ToastProvider } from "../ui/toast";
import { JtaoBugKanbanBoard } from "./JtaoBugKanbanBoard";
import { useBugStories } from "./bugStories";
import { refreshBugOverview } from "./bugStore";
import type {
  BotRegistrationStatus,
  BugBridgeConfig,
  BugBridgeHealth,
  BugCard,
  BugDetailResponse,
  BugOverviewSnapshot,
  BugProjectConfig,
  BugResolveFieldsResponse,
  BugSyncResult,
  BugThreadLink,
} from "./bugTypes";
import { refreshJtaoOverview } from "./jtaoStore";
import { parseJtaoRouteSearch, rememberBugsHref, rememberJtaoHref } from "./routeState";
import type { WorkItemProgress } from "./types";

const BUG: BugCard = {
  id: "bug-checkout",
  title: "Checkout loses the selected item",
  description: "The variant selection disappears after editing the delivery address.",
  sourceType: "lark_im",
  sourceChatId: "oc_development",
  sourceMessageId: "om_development",
  meegleProjectKey: "commerce",
  meegleWorkItemId: "42",
  meegleUrl: "",
  reporter: "QA",
  columnStatus: "pending_verify",
  boundaryVerdict: "frontend_local",
  boundaryReason: "",
  triageSummary: "Preserve the selected variant when the address changes.",
  evidenceRefs: [],
  handoffDraft: "",
  decisionQuestions: [],
  verifyGuide: "Change the address without leaving checkout.",
  resolutionReasonDraft: "The selected variant is now preserved.",
  resolutionReasonFinal: "",
  externalSyncStatus: "not_synced",
  externalSyncError: "",
  workspaceRoot: "/repos/commerce",
  linkedWorkItems: [],
  createdAt: "2026-12-10T12:00:00Z",
  updatedAt: "2026-12-10T12:00:00Z",
};

const PROJECT: BugProjectConfig = {
  id: "checkout",
  name: "Checkout mapping",
  meegleProjectKey: "commerce",
  workspaceRoot: "/repos/commerce",
  repoRole: "frontend",
  feishuChatIds: [],
  ownedPaths: [],
  apiClientPaths: [],
  deliveryMode: "local_only",
  meegleBugType: "",
  meegleResolveFieldKey: "",
  enabled: true,
};

const STORY = {
  ...PROJECT,
  meegleStoryName: "Improve checkout",
  boundRepos: [
    { name: "checkout-web", workspaceRoot: BUG.workspaceRoot },
    { name: "web alias", workspaceRoot: `${BUG.workspaceRoot}/` },
    { name: "checkout-api", workspaceRoot: "/repos/api" },
    { name: "docs", gitUrl: "https://example.com/docs.git" },
  ],
};

const LOCAL_PROJECT = {
  id: ProjectId.make("commerce"),
  environmentId: EnvironmentId.make("local"),
  title: "Commerce",
  workspaceRoot: BUG.workspaceRoot,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: BUG.createdAt,
  updatedAt: BUG.updatedAt,
};

const ACTIVE_LINK = {
  workspacePath: BUG.workspaceRoot,
  workItemId: "fix-checkout",
  title: "Restore selection",
  state: "running",
  branch: "fix/checkout",
  commitHash: "",
};

function seedAtom<A>(atom: Atom.Atom<A>, value: NoInfer<A>) {
  const unmount = appAtomRegistry.mount(atom);
  const node = appAtomRegistry.ensureNode(atom);
  const previous = node.value();
  node.setInitialValue(value);
  return {
    set: (next: A) => node.setInitialValue(next),
    [Symbol.dispose]() {
      node.setInitialValue(previous);
      unmount();
    },
  };
}

function seedThreads(...threads: EnvironmentThreadShell[]) {
  using stack = new DisposableStack();
  stack.use(seedAtom(environmentThreadShells.visibleThreadShellsAtom, threads));
  for (const thread of threads) {
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    stack.use(seedAtom(environmentThreadShells.quietThreadShellAtom(ref), thread));
  }
  return stack.move();
}

async function visitHomeThread(thread: EnvironmentThreadShell) {
  // The default render router has no thread route, so it never supplies the params the tracker reads.
  const root = createRootRoute();
  const route = createRoute({ getParentRoute: () => root, path: "$environmentId/$threadId" });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [`/${thread.environmentId}/${thread.id}`] }),
  });
  async function recordLocation() {
    await router.load();
    const stopTracking = startMainAppLocationTracking(router);
    stopTracking();
  }
  await recordLocation();
  return {
    [Symbol.asyncDispose]() {
      router.history.replace("/");
      return recordLocation();
    },
  };
}

function LocalBugBoard({ canOperate = true }: { canOperate?: boolean }) {
  return (
    <AppAtomRegistryProvider>
      <JtaoBugKanbanBoard focusedBugId={undefined} canOperate={canOperate} />
    </AppAtomRegistryProvider>
  );
}

function readBugDraft(projectId: ProjectId) {
  const drafts = useComposerDraftStore.getState();
  const key = assistantCoordinatorLogicalKey({
    environmentId: LOCAL_PROJECT.environmentId,
    projectId,
  });
  const id = drafts.logicalProjectDraftThreadKeyByLogicalProjectKey[key];
  const draftId = id && DraftId.make(id);
  const draft = draftId && drafts.getDraftSession(draftId);
  if (!draftId || !draft) throw new Error(`No draft for project ${projectId}`);
  return {
    ...draft,
    draftId,
    prompt: drafts.getComposerDraft(draftId)?.prompt,
    [Symbol.dispose]: () => drafts.clearDraftThread(draftId),
  };
}

const LARK_HEALTH: BugBridgeHealth["lark"] = {
  mode: "lark_cli",
  connected: true,
  ready: true,
  error: "",
  appId: "",
  hasCredentials: false,
};

function bugSnapshot(
  cards: readonly BugCard[],
  lark = LARK_HEALTH,
  polling: Pick<BugBridgeHealth["meegle"], "pollIntervalMinutes" | "nextPollAt"> = {},
): BugOverviewSnapshot {
  return {
    generatedAt: BUG.updatedAt,
    cards,
    projects: [],
    counts: {
      total: cards.length,
      triaging: cards.filter((card) => card.columnStatus === "triaging").length,
      fixing: cards.filter((card) => card.columnStatus === "fixing").length,
      needsHuman: cards.filter((card) => card.columnStatus === "needs_human").length,
      outOfScope: cards.filter((card) => card.columnStatus === "out_of_scope").length,
      pendingVerify: cards.filter((card) => card.columnStatus === "pending_verify").length,
      resolved: cards.filter((card) => card.columnStatus === "resolved").length,
    },
    health: {
      ok: true,
      version: "test",
      lark,
      meegle: { authenticated: true, lastSyncAt: "", error: "", ...polling },
      jtao: { available: true, binaryPath: "" },
    },
  };
}

function bugEvents(request: Request, snapshot: BugOverviewSnapshot) {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`),
        );
        request.signal.addEventListener("abort", () => controller.close(), { once: true });
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function stubBugRequests(
  snapshot: () => BugOverviewSnapshot,
  handlers: Partial<Record<string, (request: Request) => Response | Promise<Response>>> = {},
) {
  const nativeFetch = globalThis.fetch;
  return stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    const handle = handlers[path];
    if (handle) return handle(request);
    switch (path) {
      case "/api/jtao/status":
        return Response.json({ available: true, running: false });
      case "/api/jtao/events":
        return new Response(new ReadableStream(), {
          headers: { "Content-Type": "text/event-stream" },
        });
      case "/api/jtao-bridge/bugs/events":
        return bugEvents(request, snapshot());
      case "/api/jtao-bridge/bugs/overview":
        return Response.json(snapshot());
      case "/api/jtao-bridge/bugs/threads/link":
        return Response.json(snapshot().cards[0]);
      case "/api/jtao-bridge/bugs/resolve-fields":
        return Response.json({
          ok: true,
          bugId: new URL(request.url).searchParams.get("bugId"),
          fields: [],
        });
      default:
        return nativeFetch(input, init);
    }
  });
}

it.each([
  {
    meegleWorkItemId: "42",
    meegleUrl: "https://project.feishu.cn/commerce/bug/detail/42",
    heading: `Investigate bug: #42 ${BUG.title}`,
  },
  { meegleWorkItemId: "", meegleUrl: "", heading: `Investigate bug: ${BUG.title}` },
])(
  "opens and links a compact single-repo draft for $heading when the story has no workspace",
  async ({ meegleWorkItemId, meegleUrl, heading }) => {
    let card: BugCard = { ...BUG, meegleWorkItemId, meegleUrl };
    const { environmentId, id: projectId } = LOCAL_PROJECT;
    using _primary = seedAtom(primaryEnvironmentIdAtom, environmentId);
    using _projects = seedAtom(environmentProjects.projectsAtom, [LOCAL_PROJECT]);
    const link = vi.fn(async (request: Request) => {
      const payload: Omit<BugThreadLink, "createdAt" | "updatedAt"> = await request.clone().json();
      card = {
        ...card,
        linkedThreads: [{ ...payload, createdAt: BUG.createdAt, updatedAt: BUG.updatedAt }],
      };
      return Response.json(card);
    });
    using _fetch = stubBugRequests(() => ({ ...bugSnapshot([card]), projects: [STORY] }), {
      "/api/jtao-bridge/bugs/threads/link": link,
    });
    await using screen = await render(<LocalBugBoard />);

    await screen.getByRole("button", { name: "Intervene in a T3 thread" }).click();

    using draft = readBugDraft(projectId);
    const linkedDraft = screen.getByRole("button", { name: heading, exact: true });
    await expect.element(linkedDraft).toBeVisible();
    expect(link).toHaveBeenCalledTimes(1);
    const request = link.mock.calls[0]![0];
    expect(request.method).toBe("POST");
    expect(await request.json()).toEqual({
      bugId: card.id,
      environmentId,
      threadId: draft.threadId,
      projectId,
      title: card.title,
    });
    expect(draft.threadId).toMatch(/^thread:assistant:/);
    expect(draft.envMode).toBe("local");
    expect(draft.prompt).not.toContain(card.description);
    expect(draft.prompt?.split("\n")).toEqual([
      heading,
      ...(meegleUrl ? [`Feishu issue: ${meegleUrl}`] : []),
      `Local card: ${card.id} — run \`jtao-bridge bug show ${card.id}\` for full description, triage evidence, repo/branch mapping, and linked work items (add \`--live\` for latest Meegle status and comments).`,
    ]);
    const router = screen.router!;
    expect(router.state.location.pathname).toBe("/assistant");
    expect(router.state.location.search).toEqual({ project: "local:commerce" });
    await act(() => router.navigate({ to: "/jtao", search: { mode: "bugs" } }));
    await linkedDraft.click();
    expect(router.state.location).toMatchObject({
      pathname: "/assistant",
      search: { project: "local:commerce" },
    });
  },
);

it("appends bug context once to the existing coordinator without losing unsent text", async () => {
  const { environmentId, id: projectId } = LOCAL_PROJECT;
  const threadId = ThreadId.make("thread:assistant:commerce");
  const ref = { environmentId, threadId };
  const projectRef = { environmentId, projectId };
  using _primary = seedAtom(primaryEnvironmentIdAtom, environmentId);
  using _projects = seedAtom(environmentProjects.projectsAtom, [LOCAL_PROJECT]);
  using _threads = seedAtom(environmentThreadShells.threadShellsForProjectRefsAtom([projectRef]), [
    makeThreadFixture({ environmentId, projectId, id: threadId }),
  ]);
  const link = vi.fn((_request: Request) => Response.json(BUG));
  using _fetch = stubBugRequests(() => bugSnapshot([BUG]), {
    "/api/jtao-bridge/bugs/threads/link": link,
  });
  const store = useComposerDraftStore.getState();
  store.setPrompt(ref, "Unsent notes  ");
  using _cleanup = { [Symbol.dispose]: () => store.setPrompt(ref, "") };
  await using screen = await render(<LocalBugBoard />);
  const intervene = screen.getByRole("button", { name: "Intervene in a T3 thread" });
  await intervene.click();
  const prompt = store.getComposerDraft(ref)?.prompt;
  expect(prompt).toMatch(/^Unsent notes  \n\nInvestigate bug:/);
  await intervene.click();
  expect(store.getComposerDraft(ref)?.prompt).toBe(prompt);
  expect(store.getComposerDraft(ref)?.associations).toMatchObject([{ kind: "bug", bugId: BUG.id }]);
  expect(screen.router!.state.location).toMatchObject({
    pathname: "/assistant",
    search: { project: "local:commerce" },
  });
  expect(await link.mock.calls[0]![0].json()).toMatchObject({ environmentId, projectId, threadId });
});

it("creates a local story project with each bound checkout once and opens its draft", async () => {
  const { environmentId } = LOCAL_PROJECT;
  const storyWorkspaceRoot = "/stories/checkout";
  const story = {
    ...STORY,
    workspaceRoot: "/repos/shared",
    storyWorkspaceRoot,
    meegleStoryId: "123",
    meegleStoryName: " Improve checkout ",
  };
  const project = {
    ...LOCAL_PROJECT,
    workspaceRoot: storyWorkspaceRoot,
    title: STORY.meegleStoryName,
  };
  using _primary = seedAtom(primaryEnvironmentIdAtom, environmentId);
  using projects = seedAtom(environmentProjects.projectsAtom, [
    LOCAL_PROJECT,
    { ...project, id: ProjectId.make("old"), archivedAt: BUG.updatedAt },
    { ...project, environmentId: EnvironmentId.make("remote") },
  ]);
  using create = vi
    .spyOn(projectEnvironment.create, "run")
    .mockImplementation((_, { input }) =>
      Effect.succeed({ ...project, id: input.projectId, deletedAt: null }),
    );
  using _fetch = stubBugRequests(() => ({
    ...bugSnapshot([{ ...BUG, projectId: story.id }]),
    projects: [{ ...PROJECT, id: "other", meegleStoryId: "124" }, story],
  }));
  await using screen = await render(<LocalBugBoard />);
  await screen.getByRole("button", { name: "Intervene in a T3 thread" }).click();

  expect(create).toHaveBeenCalledTimes(1);
  const { projectId } = create.mock.calls[0]![1].input;
  expect(create.mock.calls[0]![1]).toEqual({
    environmentId,
    input: {
      projectId,
      title: "Improve checkout",
      workspaceRoot: storyWorkspaceRoot,
      createWorkspaceRootIfMissing: true,
      defaultModelSelection: null,
      trackedFolders: [
        { path: BUG.workspaceRoot, name: "checkout-web" },
        { path: "/repos/api", name: "checkout-api" },
        { path: "/repos/shared", name: "shared" },
      ],
    },
  });
  const ref = { environmentId, projectId };
  expect(
    useComposerDraftStore.getState().logicalProjectDraftThreadKeyByLogicalProjectKey[
      assistantCoordinatorLogicalKey(ref)
    ],
  ).toBeUndefined();
  const created = { ...project, id: projectId };
  projects.set([LOCAL_PROJECT, created]);
  using _created = seedAtom(environmentProjects.projectAtom(ref), created);
  await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/assistant"));
  using draft = readBugDraft(projectId);
  expect(draft.envMode).toBe("local");
  expect(draft.prompt?.split("\n").at(-1)).toBe(
    `Story repos & branches: see \`STORY_REPOS.md\` or run \`jtao-bridge bug show ${BUG.id}\`.`,
  );
});

it("reuses the story project and adds only missing repos without replacing manual folders", async () => {
  const { environmentId } = LOCAL_PROJECT;
  const story = { ...STORY, storyWorkspaceRoot: "/stories/checkout" };
  const project = {
    ...LOCAL_PROJECT,
    id: ProjectId.make("story"),
    title: story.meegleStoryName,
    workspaceRoot: `${story.storyWorkspaceRoot}/`,
    trackedFolders: [
      { path: `${BUG.workspaceRoot}/`, name: "Custom web name" },
      { path: "/repos/manual", name: "Manual" },
    ],
  };
  using _primary = seedAtom(primaryEnvironmentIdAtom, environmentId);
  using _projects = seedAtom(environmentProjects.projectsAtom, [LOCAL_PROJECT, project]);
  using update = vi
    .spyOn(projectEnvironment.update, "run")
    .mockReturnValue(Effect.succeed({ ...project, deletedAt: null }));
  using _fetch = stubBugRequests(() => ({ ...bugSnapshot([BUG]), projects: [story] }));
  await using screen = await render(<LocalBugBoard />);
  await screen.getByRole("button", { name: "Intervene in a T3 thread" }).click();

  expect(update).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0]![1]).toEqual({
    environmentId,
    input: {
      projectId: project.id,
      trackFolders: [{ path: "/repos/api", name: "checkout-api" }],
    },
  });
  using draft = readBugDraft(project.id);
  expect(draft.envMode).toBe("local");
});

function linkedWorkItem(link: typeof ACTIVE_LINK) {
  return {
    id: link.workItemId,
    title: link.title,
    state: link.state,
    projectPath: link.workspacePath,
    workspacePath: link.workspacePath,
    primaryBranch: link.branch,
  };
}

it("keeps active worktree and branch context in Assistant even when linking fails", async () => {
  const { environmentId, id: projectId } = LOCAL_PROJECT;
  const worktreePath = "/worktrees/fix-checkout";
  using _primary = seedAtom(primaryEnvironmentIdAtom, environmentId);
  using _projects = seedAtom(environmentProjects.projectsAtom, [LOCAL_PROJECT]);
  const existing = ensureAssistantCoordinatorDraft({ environmentId, projectId });
  useComposerDraftStore.getState().setPrompt(existing.draftId, "Unsent worktree notes");
  const link = Promise.withResolvers<Response>();
  using _fetch = stubBugRequests(
    () => ({
      ...bugSnapshot([{ ...BUG, linkedWorkItems: [ACTIVE_LINK] }]),
      projects: [{ ...STORY, storyWorkspaceRoot: "/stories/checkout" }],
    }),
    {
      "/api/jtao/overview": () =>
        Response.json({
          workspaces: [],
          items: [{ ...linkedWorkItem(ACTIVE_LINK), worktreePath }],
        }),
      "/api/jtao-bridge/bugs/threads/link": () => link.promise,
    },
  );
  await refreshJtaoOverview();
  await using screen = await render(
    <ToastProvider>
      <LocalBugBoard />
    </ToastProvider>,
  );
  await screen.getByRole("button", { name: "Intervene in a T3 thread" }).click();

  using draft = readBugDraft(projectId);
  expect(draft).toMatchObject(existing);
  expect(draft.prompt).toMatch(/^Unsent worktree notes\n\nInvestigate bug:/);
  expect(draft.envMode).toBe("local");
  expect(draft.prompt).toContain(
    `Active worktree: ${worktreePath} (branch: ${ACTIVE_LINK.branch})`,
  );
  expect(draft.prompt).not.toContain("STORY_REPOS.md");
  expect(screen.router!.state.location.pathname).toBe("/assistant");
  link.resolve(Response.json({ error: "Bridge offline" }, { status: 503 }));
  await expect.element(page.getByText("Bridge offline")).toBeVisible();
  expect(screen.router!.state.location.pathname).toBe("/assistant");
});

it("links, opens and unlinks threads and work items by environment and workspace", async () => {
  await page.viewport(1440, 960);
  const { environmentId, id: projectId } = LOCAL_PROJECT;
  const threadId = ThreadId.make("checkout");
  const remote = EnvironmentId.make("remote");
  const current = makeThreadFixture({
    environmentId,
    projectId,
    id: threadId,
    title: "Fix address changes",
    updatedAt: BUG.updatedAt,
  });
  const live = { ...current, environmentId: remote, title: "Checkout investigation" };
  const recent = { ...current, id: ThreadId.make("recent"), title: "Review regression" };
  const thread = {
    bugId: BUG.id,
    environmentId: remote,
    threadId,
    projectId,
    title: "Old title",
    createdAt: BUG.createdAt,
    updatedAt: BUG.updatedAt,
  };
  const addedThread = { ...thread, environmentId, title: current.title };
  const item = { ...ACTIVE_LINK, workspacePath: "/repos/api", title: "Check API response" };
  let card: BugCard = { ...BUG, linkedThreads: [thread], linkedWorkItems: [ACTIVE_LINK] };
  await using _target = await visitHomeThread(current);
  using _projects = seedAtom(environmentProjects.projectsAtom, [LOCAL_PROJECT]);
  using _shells = seedThreads(recent, current, live, {
    ...recent,
    id: ThreadId.make("archived"),
    title: "Archived",
    archivedAt: BUG.updatedAt,
  });
  const posts: unknown[] = [];
  async function save(request: Request, links: Partial<BugCard>) {
    posts.push([request.method, await request.json()]);
    card = { ...card, ...links };
    return Response.json(card);
  }
  using _fetch = stubBugRequests(() => bugSnapshot([card]), {
    "/api/jtao/overview": () =>
      Response.json({ workspaces: [], items: [ACTIVE_LINK, item].map(linkedWorkItem) }),
    "/api/jtao-bridge/bugs/detail": () =>
      Response.json({ ok: true, card, detail: { workItemId: "42" } }),
    "/api/jtao-bridge/bugs/threads/link": (request) =>
      save(request, { linkedThreads: [thread, addedThread] }),
    "/api/jtao-bridge/bugs/workitems/link": (request) =>
      save(request, { linkedWorkItems: [ACTIVE_LINK, item] }),
    "/api/jtao-bridge/bugs/threads/unlink": (request) => save(request, { linkedThreads: [thread] }),
    "/api/jtao-bridge/bugs/workitems/unlink": (request) =>
      save(request, { linkedWorkItems: [ACTIVE_LINK] }),
  });
  await refreshJtaoOverview();
  await using screen = await render(<LocalBugBoard canOperate={false} />, {
    router: "/jtao?mode=bugs",
  });
  const article = screen.getByRole("article", { name: BUG.title });
  await expect.element(article.getByText(live.title)).toBeVisible();
  await expect.element(article.getByRole("button", { name: /Unlink/ })).not.toBeInTheDocument();
  await article.getByRole("button", { name: BUG.title }).click();
  const dialog = page.getByRole("dialog", { name: BUG.title });
  await expect.element(dialog.getByText("No comments")).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: /Link existing|Unlink|Re-triage/ }))
    .not.toBeInTheDocument();
  await screen.rerender(<LocalBugBoard />);
  await dialog.getByRole("button", { name: "Link existing thread" }).click();
  const menu = page.getByRole("menu");
  await expect.element(menu.getByText(recent.title)).toBeVisible();
  await expect.element(menu.getByText(live.title)).not.toBeInTheDocument();
  await expect.element(menu.getByText("Archived")).not.toBeInTheDocument();
  await menu.getByRole("menuitem", { name: /Fix address changes.*Current thread/ }).click();
  await expect.element(dialog.getByText(current.title)).toBeVisible();
  await dialog.getByRole("button", { name: "Link existing work item" }).click();
  await expect.element(menu.getByText(ACTIVE_LINK.title)).not.toBeInTheDocument();
  await menu.getByText(item.title).click();
  await expect.element(dialog.getByText(item.title)).toBeVisible();
  async function expectLinks(view: typeof dialog) {
    await expect.element(view.getByText("Linked threads")).toBeVisible();
    await expect.element(view.getByText("Linked work items")).toBeVisible();
    for (const name of [live.title, current.title]) {
      await expect.element(view.getByRole("button", { name, exact: true })).toBeVisible();
    }
    for (const name of [ACTIVE_LINK.title, item.title]) {
      await expect.element(view.getByRole("link", { name })).toBeVisible();
    }
  }
  await expectLinks(dialog);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expectLinks(article);
  await expect.element(article.getByRole("button", { name: /Unlink/ })).not.toBeInTheDocument();
  await article.getByRole("button", { name: current.title, exact: true }).click();
  expect(screen.router!.state.location).toMatchObject({
    pathname: "/assistant",
    search: { project: "local:commerce", env: environmentId, thread: threadId },
  });
  await article.getByRole("button", { name: live.title, exact: true }).click();
  expect(screen.router!.state.location.pathname).toBe("/remote/checkout");
  await article.getByRole("link", { name: item.title }).click();
  expect(screen.router!.state.location.search).toEqual({
    workspace: item.workspacePath,
    workItem: item.workItemId,
  });
  await article.getByRole("button", { name: BUG.title }).click();
  const unlinkThread = dialog.getByRole("button", { name: `Unlink thread ${current.title}` });
  const unlinkItem = dialog.getByRole("button", { name: `Unlink work item ${item.title}` });
  await expect.element(unlinkThread).toHaveTextContent("Unlink");
  await expect.element(unlinkItem).toHaveTextContent("Unlink");
  await unlinkThread.click();
  await expect.element(dialog.getByText(current.title)).not.toBeInTheDocument();
  await unlinkItem.click();
  await expect.element(dialog.getByText(item.title)).not.toBeInTheDocument();
  await expect.element(dialog.getByText(ACTIVE_LINK.title)).toBeVisible();
  await expect.element(dialog.getByText(live.title)).toBeVisible();
  expect(posts).toEqual([
    ["POST", { bugId: BUG.id, environmentId, threadId, projectId, title: current.title }],
    ["POST", { bugId: BUG.id, ...item }],
    ["POST", { bugId: BUG.id, environmentId, threadId }],
    ["POST", { bugId: BUG.id, workspacePath: item.workspacePath, workItemId: item.workItemId }],
  ]);
});

it("keeps missing and archived threads removable without leaving the bug board", async () => {
  const link = {
    bugId: BUG.id,
    environmentId: LOCAL_PROJECT.environmentId,
    projectId: LOCAL_PROJECT.id,
    threadId: ThreadId.make("missing"),
    title: "Previous investigation",
    createdAt: BUG.createdAt,
    updatedAt: BUG.updatedAt,
  };
  const archived = { ...link, threadId: ThreadId.make("archived"), title: "Archived discussion" };
  using _shell = seedThreads(
    makeThreadFixture({
      environmentId: archived.environmentId,
      id: archived.threadId,
      projectId: archived.projectId,
      title: archived.title,
      archivedAt: BUG.updatedAt,
    }),
  );
  let card: BugCard = { ...BUG, linkedThreads: [link, archived] };
  using _fetch = stubBugRequests(() => bugSnapshot([card]), {
    "/api/jtao-bridge/bugs/detail": () => Response.json({ ok: true, card }),
    "/api/jtao-bridge/bugs/threads/unlink": async (request) => {
      const { threadId } = await request.json();
      card = {
        ...card,
        linkedThreads: card.linkedThreads?.filter((row) => row.threadId !== threadId) ?? [],
      };
      return Response.json(card);
    },
  });
  await using screen = await render(
    <ToastProvider>
      <LocalBugBoard />
    </ToastProvider>,
    { router: "/jtao?mode=bugs" },
  );
  for (const { title } of [link, archived]) {
    const button = screen.getByRole("button", { name: title, exact: true });
    await button.click();
    await expect.element(page.getByText("Thread not found or archived").first()).toBeVisible();
    expect(screen.router!.state.location.href).toBe("/jtao?mode=bugs");
  }
  await screen.getByRole("button", { name: BUG.title }).click();
  const dialog = page.getByRole("dialog", { name: BUG.title });
  for (const { title } of [link, archived]) {
    await dialog.getByRole("button", { name: `Unlink thread ${title}` }).click();
    await expect.element(dialog.getByText(title)).not.toBeInTheDocument();
  }
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(screen.getByText("Linked threads")).not.toBeInTheDocument();
});

it("shows a proxied screenshot inline and reuses it in the lightbox until the bug closes", async () => {
  await page.viewport(1280, 900);
  const original = "https://project.feishu.cn/commerce/checkout.png";
  const image = Promise.withResolvers<Response>();
  const load = vi.fn((_request: Request) => image.promise);
  using _fetch = stubBugRequests(() => bugSnapshot([BUG]), {
    "/api/jtao-bridge/bugs/detail": () =>
      Response.json({
        ok: true,
        card: BUG,
        detail: { workItemId: "42", imageUrls: [original] },
      } satisfies BugDetailResponse),
    "/api/jtao-bridge/bugs/image": load,
  });
  await using screen = await render(
    <JtaoBugKanbanBoard focusedBugId={undefined} canOperate={false} />,
  );
  using revoke = vi.spyOn(URL, "revokeObjectURL");
  await screen.getByRole("button", { name: BUG.title }).click();
  const dialog = page.getByRole("dialog", { name: BUG.title });
  await expect.element(dialog.getByText("Loading image…")).toBeVisible();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  const request = load.mock.calls[0]![0];
  expect(request.method).toBe("GET");
  const params = new URL(request.url).searchParams;
  expect(params.get("bugId")).toBe(BUG.id);
  expect(params.get("index")).toBe("0");
  expect(params.get("version")).toBeTruthy();

  const canvas = new OffscreenCanvas(960, 540);
  canvas.getContext("2d")!.fillRect(0, 0, 960, 540);
  image.resolve(new Response(await canvas.convertToBlob()));
  const inline = dialog.getByRole("img", { name: "Preview image 1" });
  await expect.element(inline).toBeVisible();
  const screenshot = inline.element() as HTMLImageElement;
  await screenshot.decode();
  const { src } = screenshot;
  expect(src).toMatch(/^blob:/);
  await inline.click();

  const preview = page.getByRole("dialog", { name: "Expanded image preview" });
  await expect.element(preview).toBeVisible();
  await expect.element(preview.getByRole("img")).toHaveAttribute("src", src);
  await expect
    .element(preview.getByRole("link", { name: "Open original" }))
    .toHaveAttribute("href", original);
  await preview.getByRole("button", { name: "Close image preview" }).click();
  await expect.element(inline).toBeVisible();
  expect(load).toHaveBeenCalledTimes(1);
  expect(revoke).not.toHaveBeenCalledWith(src);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(revoke).toHaveBeenCalledWith(src);
});

it("shows cached details during refresh, preserves them on failure and revalidates on reopen", async () => {
  await page.viewport(1280, 900);
  const live = Promise.withResolvers<Response>();
  const reply = (cleanDescription: string, cached: boolean) =>
    Response.json({
      ok: true,
      card: BUG,
      cached,
      detail: { workItemId: "42", cleanDescription },
    });
  const requests: string[] = [];
  using _fetch = stubBugRequests(() => bugSnapshot([BUG]), {
    "/api/jtao-bridge/bugs/detail": (request) => {
      requests.push(new URL(request.url).search);
      switch (requests.length) {
        case 1:
          return reply("SQLite description", true);
        case 2:
          return live.promise;
        case 3:
          return reply("Updated description", false);
        default:
          return Response.json({ error: "Still offline" }, { status: 502 });
      }
    },
  });
  await using screen = await render(
    <JtaoBugKanbanBoard focusedBugId={undefined} canOperate={false} />,
  );
  const open = screen.getByRole("button", { name: BUG.title });
  await open.click();
  const dialog = page.getByRole("dialog", { name: BUG.title });
  await expect.element(dialog.getByText("SQLite description")).toBeVisible();
  await expect.element(dialog.getByText("Refreshing…")).toBeVisible();
  live.resolve(Response.json({ error: "Bridge offline" }, { status: 502 }));
  await expect.element(dialog.getByText(/Bridge offline/)).toBeVisible();
  await expect.element(dialog.getByText("SQLite description")).toBeVisible();
  await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.element(dialog.getByText("Updated description")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await open.click();
  await expect.element(dialog.getByText(/Still offline/)).toBeVisible();
  await expect.element(dialog.getByText("Updated description")).toBeVisible();
  const query = `?bugId=${BUG.id}`;
  const refresh = query + "&refresh=1";
  expect(requests).toEqual([query, refresh, refresh, refresh]);
});

it("tries the original after a corrupt proxy image and invalidates replaced screenshots", async () => {
  await page.viewport(1280, 900);
  const original = new URL("/favicon-32x32.png", location.href).href;
  const replacement = original + "?replacement";
  const versions: Array<string | null> = [];
  using _fetch = stubBugRequests(() => bugSnapshot([BUG]), {
    "/api/jtao-bridge/bugs/detail": (request) =>
      Response.json({
        ok: true,
        card: BUG,
        detail: {
          workItemId: "42",
          imageUrls: [new URL(request.url).searchParams.has("refresh") ? replacement : original],
        },
      }),
    "/api/jtao-bridge/bugs/image": (request) => {
      versions.push(new URL(request.url).searchParams.get("version"));
      return new Response("corrupt", { headers: { "Content-Type": "image/png" } });
    },
  });
  await using screen = await render(
    <JtaoBugKanbanBoard focusedBugId={undefined} canOperate={false} />,
  );
  await screen.getByRole("button", { name: BUG.title }).click();
  const dialog = page.getByRole("dialog", { name: BUG.title });
  const image = dialog.getByRole("img", { name: "Preview image 1" });
  await expect.element(image).toHaveAttribute("src", original);
  await (image.element() as HTMLImageElement).decode();
  await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.element(image).toHaveAttribute("src", replacement);
  await (image.element() as HTMLImageElement).decode();
  expect(versions).toHaveLength(2);
  expect(versions[1]).not.toBe(versions[0]);
});

it("uses a browser image with lightbox for unsupported attachments without repeating the live read", async () => {
  await page.viewport(1280, 900);
  const original = new URL("/favicon-32x32.png", location.href).href;
  const detail = vi.fn(() =>
    Response.json({
      ok: true,
      cached: false,
      card: BUG,
      detail: { workItemId: "42", imageUrls: [original] },
    }),
  );
  const proxy = vi.fn(() => Response.json({ code: "unsupported_resource_type" }, { status: 422 }));
  using _fetch = stubBugRequests(() => bugSnapshot([BUG]), {
    "/api/jtao-bridge/bugs/detail": detail,
    "/api/jtao-bridge/bugs/image": proxy,
  });
  await using screen = await render(
    <JtaoBugKanbanBoard focusedBugId={undefined} canOperate={false} />,
  );
  const open = screen.getByRole("button", { name: BUG.title });
  await open.click();
  const dialog = page.getByRole("dialog", { name: BUG.title });
  const image = dialog.getByRole("img", { name: "Preview image 1" });
  await expect.element(image).toHaveAttribute("src", original);
  await (image.element() as HTMLImageElement).decode();
  await image.click();
  const preview = page.getByRole("dialog", { name: "Expanded image preview" });
  await expect.element(preview.getByRole("img")).toHaveAttribute("src", original);
  expect(detail).toHaveBeenCalledTimes(1);
  await preview.getByRole("button", { name: "Close image preview" }).click();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await open.click();
  await expect.element(image).toHaveAttribute("src", original);
  expect(proxy).toHaveBeenCalledTimes(1);
  image.element().dispatchEvent(new Event("error"));
  await expect
    .element(dialog.getByRole("link", { name: "Preview image 1" }))
    .toHaveAttribute("href", original);
});

it("opens an outside-ownership bug with live Feishu fields, ordered comments, and local actions", async () => {
  await page.viewport(1440, 960);
  const card: BugCard = {
    ...BUG,
    columnStatus: "out_of_scope",
    description: "Local summary ![screen](https://example.com/a.png)<!-- secret -->",
    boundaryVerdict: "out_of_scope_backend",
    boundaryReason: "The API dropped the selected variant.",
    meegleStoryId: "123",
    meegleUrl: "https://project.feishu.cn/commerce/issue/detail/42",
    linkedWorkItems: [ACTIVE_LINK],
  };
  const storyUrl = "https://project.feishu.cn/commerce/story/detail/123";
  const imageUrl = new URL("/manifest.webmanifest", location.href).href;
  const snapshot = {
    ...bugSnapshot([card]),
    projects: [
      { ...PROJECT, id: "other", meegleStoryId: "124", targetBranch: "feature/other" },
      {
        ...PROJECT,
        meegleStoryId: "123",
        meegleStoryUrl: storyUrl,
        boundRepos: [{ name: "checkout-web", branch: "feature/checkout" }],
      },
    ],
  };
  const read = Promise.withResolvers<Response>();
  const detail = vi.fn((_request: Request) => read.promise);
  const image = vi.fn((_request: Request) =>
    Response.json({ error: "Meegle offline" }, { status: 502 }),
  );
  using _fetch = stubBugRequests(() => snapshot, {
    "/api/jtao-bridge/bugs/detail": detail,
    "/api/jtao-bridge/bugs/image": image,
  });
  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />);
  const article = screen.getByRole("article", { name: card.title });
  await expect.element(article.getByRole("link", { name: "#42" })).toBeVisible();
  await expect.element(article.getByText(card.triageSummary)).not.toBeInTheDocument();
  await expect.element(article.getByText(card.boundaryReason)).not.toBeInTheDocument();
  await article.getByRole("button", { name: card.title }).click();
  const dialog = page.getByRole("dialog", { name: card.title });
  await expect.element(dialog.getByRole("status")).toHaveTextContent("Loading Feishu details…");
  await expect.element(dialog.getByText("Local summary", { exact: true })).toBeVisible();
  const request = detail.mock.calls[0]![0];
  expect(request.method).toBe("GET");
  expect(new URL(request.url).searchParams.get("bugId")).toBe(card.id);
  read.resolve(
    Response.json({
      ok: true,
      card,
      detail: {
        workItemId: "42",
        statusName: "Investigating",
        reporter: { userKey: "qa", name: "Sam Lee" },
        currentOperators: [{ userKey: "dev", name: "Taylor Jones" }],
        operators: ["Rosa"],
        linkedStoryId: "123",
        linkedStoryName: "Improve checkout",
        displayFields: [
          { fieldKey: "priority", fieldName: "Priority", valueText: "P1" },
          { fieldKey: "bug_type", fieldName: "Bug type", valueText: "Regression" },
          { fieldKey: "platform", fieldName: "Affected platform", valueText: "Mobile web" },
        ],
        cleanDescription: "Changing an address clears the selected size.",
        imageUrls: ["data:text/plain,ignore", imageUrl, imageUrl],
        comments: [
          {
            id: "2",
            authorName: "Taylor",
            createdAt: "2026-12-10T11:30:00Z",
            content: "Fix ready for review.",
          },
          {
            id: "1",
            authorName: "Sam",
            createdAt: String(Date.parse("2026-12-10T10:00:00Z")),
            content: "Reproduced on staging.",
          },
        ],
      },
    } satisfies BugDetailResponse),
  );
  await expect
    .element(dialog.getByText("Changing an address clears the selected size."))
    .toBeVisible();
  await expect.element(dialog.getByText(card.description)).not.toBeInTheDocument();
  await expect.element(dialog.getByText("P1")).toBeVisible();
  await expect.element(dialog.getByText("Regression")).toBeVisible();
  await expect.element(dialog.getByText("Sam Lee")).toBeVisible();
  await expect.element(dialog.getByText("Taylor Jones")).toBeVisible();
  await expect.element(dialog.getByText("Rosa")).toBeVisible();
  await expect.element(dialog.getByText("Affected platform")).toBeVisible();
  await expect.element(dialog.getByText("Mobile web")).toBeVisible();
  await expect.element(dialog.getByText("feature/checkout")).toBeVisible();
  await expect
    .element(dialog.getByRole("link", { name: "#42" }))
    .toHaveAttribute("href", card.meegleUrl);
  await expect
    .element(dialog.getByRole("link", { name: "Improve checkout" }))
    .toHaveAttribute("href", storyUrl);
  const fallback = dialog.getByRole("link", { name: "Preview image 1" });
  await expect.element(fallback).toHaveAttribute("href", imageUrl);
  await expect
    .element(fallback)
    .toHaveAttribute("title", "Sign in to Feishu Project in your browser to view this attachment.");
  await expect.element(fallback).toHaveAttribute("target", "_blank");
  expect(image).toHaveBeenCalledTimes(1);
  expect(new URL(image.mock.calls[0]![0].url).searchParams.get("index")).toBe("1");
  await expect
    .element(dialog.getByRole("link", { name: "Restore selection" }))
    .toHaveAttribute("href", "/jtao?workspace=%2Frepos%2Fcommerce&workItem=fix-checkout");
  expect(dialog.element().textContent).toMatch(/Reproduced on staging.*Fix ready for review/);
  await expect.element(dialog.getByText(card.triageSummary)).toBeVisible();
  await expect.element(dialog.getByText(card.boundaryReason)).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Intervene in a T3 thread" }))
    .toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Close" })).toBeVisible();
  await dialog.getByRole("button", { name: "Resolve" }).click();
  await expect.element(page.getByRole("dialog", { name: "Resolve Feishu bug" })).toBeVisible();
  await expect.element(dialog).not.toBeInTheDocument();
});

it("shows only the bug's matched repositories until the full story is expanded", async () => {
  await page.viewport(1280, 900);
  const matchedRepos = [
    {
      name: "checkout-api",
      repoRole: "backend",
      branch: "fix/variants",
      reason: "Owns the address endpoint.",
    },
    { name: "shared-types" },
  ];
  const boundRepos = [
    { name: "checkout-web", workspaceRoot: BUG.workspaceRoot },
    ...matchedRepos.map(({ name }) => ({ name })),
    ...Array.from({ length: 9 }, (_, index) => ({ name: `service-${index}` })),
  ];
  const snapshot = {
    ...bugSnapshot([{ ...BUG, matchedRepos: [] }]),
    projects: [{ ...STORY, boundRepos }],
  };
  using _fetch = stubBugRequests(() => snapshot, {
    "/api/jtao-bridge/bugs/detail": () =>
      Response.json({ ok: true, card: { ...BUG, matchedRepos }, detail: { workItemId: "42" } }),
  });
  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />);
  await screen.getByRole("button", { name: BUG.title }).click();
  const dialog = page.getByRole("dialog", { name: BUG.title });
  await expect.element(dialog.getByText("Owns the address endpoint.")).toBeVisible();
  await expect.element(dialog.getByText("checkout-api")).toBeVisible();
  await expect.element(dialog.getByText("backend")).toBeVisible();
  await expect.element(dialog.getByText("fix/variants")).toBeVisible();
  await expect.element(dialog.getByText("shared-types")).toBeVisible();
  expect(dialog.getByRole("listitem").all()).toHaveLength(2);
  const all = dialog.getByRole("button", { name: "All story repositories (12)" });
  await expect.element(all).toHaveAttribute("aria-expanded", "false");
  await expect.element(dialog.getByText("checkout-web")).not.toBeInTheDocument();
  await all.click();
  await expect.element(dialog.getByText("checkout-web")).toBeVisible();
  await expect.element(dialog.getByText("service-8")).toBeVisible();
  await all.click();
  await expect.element(dialog.getByText("service-8")).not.toBeInTheDocument();
});

it("re-triages the open bug and refreshes its workspace matches, column and live details", async () => {
  await page.viewport(1280, 900);
  let card: BugCard = {
    ...BUG,
    triageSummary: "",
    workspaceRoot: "/worktrees/fix-checkout",
    matchedRepos: [],
    linkedWorkItems: [
      ACTIVE_LINK,
      { ...ACTIVE_LINK, workspacePath: "/repos/api/", title: "Check API" },
    ],
  };
  const finish = Promise.withResolvers<Response>();
  const triage = vi.fn((_request: Request) => finish.promise);
  const detail = vi.fn(() =>
    Response.json({ ok: true, card, detail: { workItemId: "42", statusName: card.columnStatus } }),
  );
  using _fetch = stubBugRequests(() => ({ ...bugSnapshot([card]), projects: [STORY] }), {
    "/api/jtao-bridge/bugs/detail": detail,
    "/api/jtao-bridge/bugs/triage": triage,
  });
  await using screen = await render(
    <ToastProvider>
      <JtaoBugKanbanBoard focusedBugId={undefined} canOperate />
    </ToastProvider>,
  );
  await screen.getByRole("button", { name: BUG.title }).click();
  const dialog = page.getByRole("dialog", { name: BUG.title });
  await expect.element(dialog.getByText("pending_verify")).toBeVisible();
  await expect.element(dialog.getByText("checkout-web")).toBeVisible();
  await expect.element(dialog.getByText("checkout-api")).toBeVisible();
  await expect.element(dialog.getByText("web alias")).not.toBeInTheDocument();
  const button = dialog.getByRole("button", { name: "Re-triage" });
  await button.click();
  await expect.element(button).toBeDisabled();
  await expect.element(button).toHaveAttribute("aria-busy", "true");
  expect(triage).toHaveBeenCalledTimes(1);
  const request = triage.mock.calls[0]![0];
  expect(request.method).toBe("POST");
  expect(await request.json()).toEqual({ bugId: BUG.id });
  card = {
    ...card,
    columnStatus: "needs_human",
    matchedRepos: [{ name: "checkout-api" }],
    updatedAt: "2026-12-10T12:01:00Z",
  };
  finish.resolve(Response.json(card));
  await expect.element(page.getByText("Bug re-triaged")).toBeVisible();
  await expect.element(dialog.getByText("Needs my input")).toBeVisible();
  await expect.element(dialog.getByText("needs_human")).toBeVisible();
  await expect.element(dialog.getByText("checkout-web")).not.toBeInTheDocument();
  await expect.element(button).toBeEnabled();
  expect(detail).toHaveBeenCalledTimes(2);

  triage.mockResolvedValueOnce(Response.json({ error: "Analysis unavailable" }, { status: 502 }));
  await button.click();
  await expect.element(page.getByText("Could not re-triage bug")).toBeVisible();
  await expect.element(page.getByText("Analysis unavailable")).toBeVisible();
  await expect.element(button).toBeEnabled();
  expect(detail).toHaveBeenCalledTimes(2);
});

it("loads missing Feishu fields once per project without reusing another bug's values", async () => {
  await page.viewport(1280, 900);
  const fields = Promise.withResolvers<Response>();
  const load = vi.fn((_request: Request) => fields.promise);
  const other = { ...BUG, id: "bug-cart", title: "Cart totals", meegleWorkItemId: "43" };
  using _fetch = stubBugRequests(() => bugSnapshot([BUG, other]), {
    "/api/jtao-bridge/bugs/resolve-fields": load,
  });
  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />);
  await screen
    .getByRole("article", { name: BUG.title })
    .getByRole("button", { name: "Resolve" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Resolve Feishu bug" });
  const submit = dialog.getByRole("button", { name: "Confirm resolution" });
  await expect.element(dialog.getByText("Loading Feishu fields…")).toBeVisible();
  await expect.element(submit).toBeDisabled();
  const request = load.mock.calls[0]![0];
  expect(request.method).toBe("GET");
  expect(new URL(request.url).search).toBe(`?bugId=${BUG.id}`);
  fields.resolve(
    Response.json({
      ok: true,
      bugId: BUG.id,
      fields: [
        {
          fieldKey: "platform",
          fieldName: "Platform",
          fieldType: "radio",
          currentValue: "web",
          required: true,
          options: [{ id: "web", label: "Web" }],
        },
      ],
    } satisfies BugResolveFieldsResponse),
  );
  const platform = dialog.getByRole("combobox", { name: "Platform" });
  await expect.element(platform).toHaveTextContent("Web");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await screen
    .getByRole("article", { name: other.title })
    .getByRole("button", { name: "Resolve" })
    .click();
  await expect.element(platform).toHaveTextContent("Select an option");
  await expect.element(dialog.getByRole("status")).not.toBeInTheDocument();
  expect(load).toHaveBeenCalledTimes(1);
});

const CAUSE_FIELD = {
  fieldKey: "cause",
  fieldName: "Root cause",
  fieldType: "tree-select",
  required: true,
  options: [
    {
      id: "parent",
      label: "Frontend",
      children: [
        { id: "leaf-1", label: "State management" },
        { id: "leaf-2", label: "Layout" },
      ],
    },
  ],
};

it("opens cached project fields without fetching and submits one reason and a cascaded leaf", async () => {
  await page.viewport(1280, 900);
  const snapshot: BugOverviewSnapshot = {
    ...bugSnapshot([BUG]),
    resolveFieldsByProject: {
      [BUG.meegleProjectKey]: [
        CAUSE_FIELD,
        { fieldKey: "extra", fieldName: "Optional notes", fieldType: "text", required: false },
        { fieldKey: "notes", fieldName: "Fix notes", fieldType: "multi-text", required: true },
      ],
    },
  };
  const load = vi.fn(() => Response.json({ ok: false }));
  const resolve = vi.fn((request: Request) => request.json());
  using _fetch = stubBugRequests(() => snapshot, {
    "/api/jtao-bridge/bugs/resolve-fields": load,
    "/api/jtao-bridge/bugs/resolve": async (request) => {
      await resolve(request);
      return Response.json({ ...BUG, columnStatus: "resolved", externalSyncStatus: "synced" });
    },
  });
  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />);
  await screen.getByRole("button", { name: "Resolve" }).click();
  const dialog = page.getByRole("dialog", { name: "Resolve Feishu bug" });
  const submit = dialog.getByRole("button", { name: "Confirm resolution" });
  const cause = dialog.getByRole("button", { name: "Root cause" });
  const reason = dialog.getByRole("textbox", { name: "Resolution reason" });
  await expect.element(cause).toHaveTextContent("Select an option");
  await expect.element(dialog.getByRole("status")).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("textbox")).toHaveLength(1);
  await expect.element(dialog.getByText("Also fills Fix notes")).toBeVisible();
  await expect.element(cause).not.toHaveAttribute("aria-invalid", "true");
  await expect.element(dialog.getByText("Select an option to continue.")).not.toBeInTheDocument();
  expect(load).not.toHaveBeenCalled();
  await reason.fill("  Retested on mobile.  ");
  await submit.click();
  await expect.element(dialog.getByText("Select an option to continue.")).toBeVisible();
  expect(resolve).not.toHaveBeenCalled();
  await cause.click();
  await page.getByRole("menuitem", { name: "Frontend" }).hover();
  const leaf = page.getByRole("menuitem", { name: "State management" });
  await expect.element(leaf).toBeVisible();
  await leaf.click();
  await expect.element(cause).toHaveTextContent("Frontend / State management");
  await expect.element(dialog.getByText("Select an option to continue.")).not.toBeInTheDocument();
  expect(load).not.toHaveBeenCalled();
  await submit.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(resolve.mock.calls[0]![0].method).toBe("POST");
  await expect(resolve.mock.results[0]?.value).resolves.toEqual({
    bugId: BUG.id,
    resolutionReason: "Retested on mobile.",
    replyInChat: false,
    fields: [
      { fieldKey: "cause", fieldValue: "leaf-1" },
      { fieldKey: "notes", fieldValue: "Retested on mobile." },
    ],
  });
});

it("refreshes cached fields on demand and searches nested choices across branches", async () => {
  await page.viewport(1280, 900);
  const snapshot = {
    ...bugSnapshot([BUG]),
    resolveFieldsByProject: { [BUG.meegleProjectKey]: [] },
  };
  const load = vi.fn((_request: Request) =>
    Response.json({
      ok: true,
      bugId: BUG.id,
      cached: false,
      fields: [
        { fieldKey: "fix", fieldName: "Solution", fieldType: "text", required: true },
        { fieldKey: "test", fieldName: "Test steps", fieldType: "multi-text", required: true },
        { ...CAUSE_FIELD, fieldType: "select" },
      ],
    } satisfies BugResolveFieldsResponse),
  );
  using _fetch = stubBugRequests(() => snapshot, { "/api/jtao-bridge/bugs/resolve-fields": load });
  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />);
  const open = screen.getByRole("button", { name: "Resolve" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Resolve Feishu bug" });
  const reason = dialog.getByRole("textbox", { name: "Resolution reason" });
  await reason.fill("Fixed in checkout.");
  expect(load).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Refresh Feishu fields" }).click();
  const steps = dialog.getByRole("textbox", { name: "Test steps" });
  await expect.element(steps).toHaveValue("");
  await expect.element(reason).toHaveValue("Fixed in checkout.");
  await expect.element(dialog.getByText("Also fills Solution")).toBeVisible();
  const request = load.mock.calls[0]![0];
  expect(request.method).toBe("GET");
  expect(new URL(request.url).search).toBe(`?bugId=${BUG.id}&refresh=1`);
  await steps.click();
  const cause = dialog.getByRole("button", { name: "Root cause" });
  await cause.click();
  await page.getByPlaceholder("Search options").fill("LAY");
  await expect.element(page.getByRole("menuitem")).toHaveLength(1);
  await page.getByRole("menuitem", { name: "Frontend / Layout" }).click();
  await expect.element(cause).toHaveTextContent("Frontend / Layout");
  await expect.element(steps).toHaveAttribute("aria-invalid", "true");
  await steps.fill("Change the shipping address.");
  await expect.element(steps).not.toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await open.click();
  await expect.element(steps).toHaveValue("");
  expect(load).toHaveBeenCalledTimes(1);
});

it("falls back to local details and retries failed Feishu sync from the resolved column", async () => {
  await page.viewport(1440, 800);
  let card: BugCard = {
    ...BUG,
    columnStatus: "resolved",
    externalSyncStatus: "sync_failed",
    externalSyncError: "Missing transition data",
    resolutionReasonFinal: "Verified on the release branch.",
  };
  const load = vi.fn(() => Response.json({ error: "Fields unavailable" }, { status: 502 }));
  const resolve = vi.fn((request: Request) => request.json());
  using _fetch = stubBugRequests(() => bugSnapshot([card]), {
    "/api/jtao-bridge/bugs/detail": () =>
      Response.json({ ok: true, card, detailError: "Meegle offline" }),
    "/api/jtao-bridge/bugs/resolve-fields": load,
    "/api/jtao-bridge/bugs/resolve": async (request) => {
      await resolve(request);
      card = { ...card, externalSyncStatus: "synced", externalSyncError: "" };
      return Response.json(card);
    },
  });
  await using screen = await render(
    <JtaoBugKanbanBoard focusedBugId={undefined} canOperate={false} />,
  );
  const resolved = screen.getByRole("region", { name: "Resolved" });
  const retry = resolved.getByRole("button", { name: "Retry Feishu sync" });
  await expect.element(retry).not.toBeInTheDocument();
  await expect.element(resolved.getByText("Feishu sync failed")).toBeVisible();
  await expect.element(resolved.getByText(card.externalSyncError)).not.toBeInTheDocument();
  await resolved.getByRole("button", { name: card.title }).click();
  const detail = page.getByRole("dialog", { name: card.title });
  await expect.element(detail.getByRole("alert").getByText("Meegle offline")).toBeVisible();
  await expect.element(detail.getByText("commerce", { exact: true })).toBeVisible();
  await expect.element(detail.getByText(card.description)).toBeVisible();
  await expect.element(detail.getByText(card.externalSyncError)).toBeVisible();
  await expect
    .element(detail.getByRole("button", { name: "Retry Feishu sync" }))
    .not.toBeInTheDocument();
  await screen.rerender(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />);
  await expect.element(detail.getByRole("button", { name: "Retry Feishu sync" })).toBeVisible();
  await expect.element(detail.getByRole("button", { name: "Re-triage" })).not.toBeInTheDocument();
  await detail.getByRole("button", { name: "Close" }).click();
  await expect.element(resolved.getByRole("button", { name: "Move bug" })).not.toBeInTheDocument();
  await retry.click();
  const dialog = page.getByRole("dialog", { name: "Retry Feishu sync" });
  await expect.element(dialog.getByText("Fields unavailable")).toBeVisible();
  expect(load).toHaveBeenCalledTimes(1);
  await expect
    .element(dialog.getByRole("textbox", { name: "Resolution reason" }))
    .toHaveValue(card.resolutionReasonFinal);
  await dialog.getByRole("button", { name: "Retry Feishu sync" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(retry).not.toBeInTheDocument();
  await expect.element(resolved.getByText(card.title)).toBeVisible();
  await expect(resolve.mock.results[0]?.value).resolves.toEqual({
    bugId: BUG.id,
    resolutionReason: card.resolutionReasonFinal,
    replyInChat: false,
  });
});

it("resolves directly from auto-fixing on drop and resets the chat reply opt-in after cancellation", async () => {
  await page.viewport(1440, 800);
  let card: BugCard = { ...BUG, columnStatus: "fixing" };
  const resolve = vi.fn((req: Request) => req.json());
  using _fetch = stubBugRequests(() => bugSnapshot([card]), {
    "/api/jtao-bridge/bugs/resolve": async (request) => {
      await resolve(request);
      card = { ...card, columnStatus: "resolved", externalSyncStatus: "synced" };
      return Response.json(card);
    },
  });
  const container = document.createElement("div");
  container.className = "flex h-dvh flex-col";
  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />, {
    container,
  });
  const fixing = screen.getByRole("region", { name: "Auto-fixing" });
  const resolved = screen.getByRole("region", { name: "Resolved" });
  const dialog = page.getByRole("dialog", { name: "Resolve Feishu bug" });
  const reply = dialog.getByRole("switch", { name: "Reply in the Feishu group" });
  const reason = dialog.getByRole("textbox", { name: "Resolution reason" });

  await fixing.getByRole("button", { name: "Resolve" }).click();
  await expect.element(reason).toHaveValue(BUG.resolutionReasonDraft);
  await expect.element(reply).not.toBeChecked();
  const advanced = dialog.getByRole("button", { name: "Advanced options" });
  await expect.element(advanced).toHaveAttribute("aria-expanded", "false");
  await advanced.click();
  await expect
    .element(dialog.getByRole("textbox", { name: "Feishu transition ID (optional)" }))
    .toHaveValue("");
  await dialog.getByRole("textbox", { name: "Feishu transition ID (optional)" }).fill("123");
  await reply.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(resolve).not.toHaveBeenCalled();
  await expect.element(fixing.getByText(BUG.title)).toBeVisible();

  await fixing.getByRole("button", { name: "Move bug" }).hover();
  await commands.pointerDown();
  await fixing.getByRole("heading", { name: "Auto-fixing" }).hover();
  await resolved.hover();
  await commands.pointerUp();
  await expect.element(dialog.getByText("Auto-fixing")).toBeVisible();
  await expect.element(advanced).toHaveAttribute("aria-expanded", "false");
  await expect.element(reply).not.toBeChecked();
  await reason.fill("Retested checkout. The address edit keeps the selected variant.");
  await dialog.getByRole("button", { name: "Confirm resolution" }).click();
  await expect.element(resolved.getByText(BUG.title)).toBeVisible();
  await expect.element(resolved.getByRole("button", { name: "Resolve" })).not.toBeInTheDocument();
  await expect.element(resolved.getByRole("button", { name: "Move bug" })).not.toBeInTheDocument();
  expect(resolve).toHaveBeenCalledExactlyOnceWith(expect.any(Request));
  await expect(resolve.mock.results[0]?.value).resolves.toEqual({
    bugId: BUG.id,
    resolutionReason: "Retested checkout. The address edit keeps the selected variant.",
    replyInChat: false,
  });
});

it("blocks duplicate resolutions and only offers group replies for linked chat messages", async () => {
  await page.viewport(1440, 800);
  const cards: BugCard[] = [
    { ...BUG, columnStatus: "triaging", sourceType: "meegle" },
    { ...BUG, id: "no-message", columnStatus: "needs_human", sourceMessageId: "" },
    { ...BUG, id: "syncing", externalSyncStatus: "syncing" },
  ];
  using _fetch = stubBugRequests(() => bugSnapshot(cards));
  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />);
  const syncing = screen.getByRole("region", { name: "Awaiting my retest" });
  await expect.element(syncing.getByRole("button", { name: "Resolve" })).toBeDisabled();
  await expect.element(syncing.getByRole("button", { name: "Move bug" })).not.toBeInTheDocument();

  const dialog = page.getByRole("dialog", { name: "Resolve Feishu bug" });
  for (const name of ["New / Triaging", "Needs my input"]) {
    await screen.getByRole("region", { name }).getByRole("button", { name: "Resolve" }).click();
    await expect.element(dialog.getByText(name)).toBeVisible();
    await expect
      .element(dialog.getByRole("switch", { name: "Reply in the Feishu group" }))
      .not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Cancel" }).click();
  }
});

it("updates the next sync time after manual sync and reports counts and partial failures", async () => {
  await page.viewport(960, 800);
  let snapshot = bugSnapshot([], LARK_HEALTH, {
    pollIntervalMinutes: 20,
    nextPollAt: new Date(2026, 11, 10, 9, 5).toISOString(),
  });
  let errors: BugSyncResult["summary"]["errors"] = [];
  const finishSync = Promise.withResolvers<void>();
  const sync = vi.fn(async (request: Request) => {
    expect(request.method).toBe("POST");
    expect(await request.json()).toEqual({});
    await finishSync.promise;
    snapshot = bugSnapshot([BUG], LARK_HEALTH, {
      pollIntervalMinutes: 20,
      nextPollAt: new Date(2026, 11, 10, 9, 18).toISOString(),
    });
    return Response.json({
      summary: { projects: 1, created: 1, updated: 0, unchanged: 2, errors },
      snapshot,
    } satisfies BugSyncResult);
  });
  using _fetch = stubBugRequests(() => snapshot, { "/api/jtao-bridge/bugs/sync": sync });
  await using screen = await render(
    <ToastProvider>
      <JtaoBugKanbanBoard focusedBugId={undefined} canOperate={false} />
    </ToastProvider>,
  );
  const syncButton = screen.getByRole("button", { name: "Sync bugs" });
  await expect.element(syncButton).not.toBeInTheDocument();
  await screen.rerender(
    <ToastProvider>
      <JtaoBugKanbanBoard focusedBugId={undefined} canOperate />
    </ToastProvider>,
  );

  await expect.element(screen.getByText("Next sync 09:05")).toBeVisible();
  await syncButton.click();
  await expect.element(syncButton).toBeDisabled();
  await expect.element(syncButton).toHaveAttribute("aria-busy", "true");
  await act(() => finishSync.resolve());
  await expect.element(screen.getByText("Next sync 09:18")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: BUG.title })).toBeVisible();
  await expect.element(page.getByText("Created 1 · Updated 0 · Unchanged 2")).toBeVisible();
  await expect.element(syncButton).toBeEnabled();

  errors = [{ projectId: "checkout", error: "The Feishu project is unavailable" }];
  await syncButton.click();
  await expect.element(page.getByText("Bug sync completed with errors")).toBeVisible();
  await expect.element(page.getByText(errors[0]!.error)).toBeVisible();
  expect(sync).toHaveBeenCalledTimes(2);

  snapshot = bugSnapshot([BUG], LARK_HEALTH, { pollIntervalMinutes: 0 });
  await screen.getByRole("button", { name: "Refresh bug board" }).click();
  await expect.element(screen.getByText("Auto-sync off")).toBeVisible();
});

it("binds a story and group, refreshes the mapping, and saves edits with the binding intact", async () => {
  await page.viewport(960, 900);
  const { environmentId } = LOCAL_PROJECT;
  using _primary = seedAtom(primaryEnvironmentIdAtom, environmentId);
  using _projects = seedAtom(environmentProjects.projectsAtom, [LOCAL_PROJECT]);
  const storyUrl = "https://project.feishu.cn/commerce/story/detail/123";
  const chatId = "oc_checkout";
  const bound: BugProjectConfig = {
    ...PROJECT,
    workspaceRoot: "/repos/shared",
    storyWorkspaceRoot: "/stories/checkout",
    meegleStoryId: "123",
    meegleStoryName: "Improve checkout",
    meegleStoryUrl: storyUrl,
    targetBranch: "feature/checkout",
    feishuChatIds: [chatId],
    boundRepos: [
      {
        name: "checkout-web",
        workspaceRoot: "/repos/commerce",
        branch: "feature/checkout",
        repoRole: "frontend",
      },
      { name: "checkout-api", branch: "feature/payments", repoRole: "backend" },
    ],
  };
  let config: BugBridgeConfig = {
    ownerOpenId: "",
    allowedChatIds: [],
    channelMode: "lark_cli",
    botEnabled: true,
    autoDispatchFix: false,
    projects: [PROJECT],
  };
  const readConfig = vi.fn(() => Response.json(config));
  const saveConfig = vi.fn((request: Request) => request.json());
  const readOverview = vi.fn(() => Response.json(bugSnapshot([BUG])));
  const bind = vi.fn(async (request: Request) => {
    expect(request.method).toBe("POST");
    expect(await request.json()).toEqual({ storyUrl, chatId, syncAfterBind: true });
    config = { ...config, projects: [bound] };
    return Response.json({ project: bound });
  });
  bind.mockImplementationOnce(async (request) => {
    expect(await request.json()).toEqual({ storyUrl, syncAfterBind: true });
    return Response.json({ error: "Unable to load the Feishu story" }, { status: 502 });
  });
  using _fetch = stubBugRequests(() => bugSnapshot([]), {
    "/api/jtao-bridge/bugs/config": async (request) => {
      if (request.method === "GET") return readConfig();
      config = { ...config, ...(await saveConfig(request)) };
      return Response.json(config);
    },
    "/api/jtao-bridge/bugs/projects/bind": bind,
    "/api/jtao-bridge/bugs/overview": readOverview,
  });
  await using screen = await render(<LocalBugBoard canOperate={false} />);
  const finishCreate = Promise.withResolvers<void>();
  using create = vi.spyOn(projectEnvironment.create, "run").mockImplementation((_, { input }) =>
    Effect.promise(async () => {
      await finishCreate.promise;
      return {
        ...LOCAL_PROJECT,
        id: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        deletedAt: null,
      };
    }),
  );
  await screen.getByRole("button", { name: "Bug settings" }).click();
  const drawer = page.getByRole("dialog", { name: "Bug governance settings" });
  const form = drawer.getByRole("form", { name: "Quick bind story / group" });
  const story = form.getByRole("textbox", { name: "Story URL" });
  const bindButton = form.getByRole("button", { name: "Bind & sync" });
  const name = drawer.getByRole("textbox", { name: "Mapping name" });
  const targetBranch = drawer.getByRole("textbox", { name: "Target branch" });
  const interval = drawer.getByRole("spinbutton", { name: "Meegle auto-sync interval (minutes)" });
  const assigned = drawer.getByRole("switch", { name: "Only sync bugs assigned to me" });
  const mute = drawer.getByRole("switch", { name: "Mute group chats" });
  const autoDispatch = drawer.getByRole("switch", { name: "Auto-dispatch Solo fixes" });
  await expect.element(name).toBeDisabled();
  await expect.element(interval).toBeDisabled();
  await expect.element(assigned).toBeDisabled();
  await expect.element(mute).toBeDisabled();
  await expect.element(autoDispatch).toBeDisabled();
  await expect.element(form).not.toBeInTheDocument();
  await screen.rerender(<LocalBugBoard />);

  const save = drawer.getByRole("button", { name: "Save settings" });
  await expect.element(save).toBeDisabled();
  await expect.element(interval).toHaveValue(20);
  await expect.element(assigned).toBeChecked();
  await expect.element(mute).toBeChecked();
  await expect.element(autoDispatch).not.toBeChecked();
  await interval.fill("0");
  await expect.element(save).toBeEnabled();
  await assigned.click();
  await mute.click();
  await autoDispatch.click();
  await name.fill("Checkout QA");
  await story.fill(storyUrl);
  await bindButton.click();
  await expect
    .element(form.getByRole("alert").getByText("Unable to load the Feishu story"))
    .toBeVisible();
  expect(create).not.toHaveBeenCalled();
  await expect.element(story).toHaveValue(storyUrl);
  await form.getByRole("textbox", { name: "Feishu group chat ID (optional)" }).fill(chatId);
  await bindButton.click();

  await expect
    .element(drawer.getByRole("link", { name: "Improve checkout" }))
    .toHaveAttribute("href", storyUrl);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]![1]).toEqual({
    environmentId,
    input: {
      projectId: expect.any(String),
      title: "Improve checkout",
      workspaceRoot: "/stories/checkout",
      trackedFolders: [
        { path: "/repos/commerce", name: "checkout-web" },
        { path: "/repos/shared", name: "shared" },
      ],
      createWorkspaceRootIfMissing: true,
      defaultModelSelection: null,
    },
  });
  expect(readConfig).toHaveBeenCalledTimes(1);
  expect(readOverview).not.toHaveBeenCalled();
  await act(() => finishCreate.resolve());
  await expect.element(drawer.getByText("#123")).toBeVisible();
  await expect.element(drawer.getByText("checkout-web")).toBeVisible();
  await expect.element(drawer.getByText("Local match", { exact: true })).toBeVisible();
  await expect.element(drawer.getByText("checkout-api")).toBeVisible();
  await expect.element(drawer.getByText("feature/payments")).toBeVisible();
  await expect.element(drawer.getByText("No local match")).toBeVisible();
  await expect.element(targetBranch).toHaveValue("feature/checkout");
  await expect.element(name).toHaveValue("Checkout QA");
  await expect.element(story).toHaveValue("");
  expect(bind).toHaveBeenCalledTimes(2);
  expect(readConfig).toHaveBeenCalledTimes(2);
  expect(readOverview).toHaveBeenCalledTimes(1);
  expect(saveConfig).not.toHaveBeenCalled();

  await targetBranch.fill("release/checkout");
  await drawer.getByRole("button", { name: "Add mapping" }).click();
  await expect
    .element(drawer.getByRole("combobox", { name: "Delivery mode" }).nth(1))
    .toHaveTextContent("Merge and push");
  await name.nth(1).fill("Payments");
  await save.click();
  await expect.element(drawer).not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: BUG.title })).toBeVisible();
  await expect(saveConfig.mock.results[0]?.value).resolves.toEqual({
    meeglePollIntervalMinutes: 0,
    onlyAssignedToMe: false,
    groupChatMuted: false,
    autoDispatchFix: true,
    projects: [
      { ...bound, name: "Checkout QA", targetBranch: "release/checkout" },
      expect.objectContaining({ name: "Payments", deliveryMode: "merge_and_push" }),
    ],
  });

  await screen.getByRole("button", { name: "Bug settings" }).click();
  await expect.element(interval).toHaveValue(0);
  await expect.element(assigned).not.toBeChecked();
  await expect.element(mute).not.toBeChecked();
  await expect.element(autoDispatch).toBeChecked();
  await mute.click();
  await save.click();
  await expect.element(drawer).not.toBeInTheDocument();
  await expect(saveConfig.mock.results[1]?.value).resolves.toEqual({ groupChatMuted: true });
});

function BugNavigationView() {
  const { pathname, search } = useLocation();
  const { mode, bug } = parseJtaoRouteSearch(search);
  return (
    <AppSidebarLayout>
      <SidebarInset>
        {pathname === "/jtao" && mode === "bugs" && (
          <JtaoBugKanbanBoard focusedBugId={bug} canOperate />
        )}
      </SidebarInset>
    </AppSidebarLayout>
  );
}

it("keeps bug navigation and selection separate from work items", async () => {
  await page.viewport(1600, 900);
  rememberBugsHref("/jtao?mode=bugs");
  rememberJtaoHref("/jtao");
  const needsInput = {
    ...BUG,
    id: "bug-profile",
    title: "Profile name is clipped",
    columnStatus: "needs_human",
    triageSummary: "",
    decisionQuestions: ["Should the full name wrap?"],
  } satisfies BugCard;
  const snapshot = bugSnapshot([BUG, needsInput]);
  const assist = { ...BUG, id: "assist", title: "Order history", assistOnly: true };
  using _fetch = stubBugRequests(
    () => ({
      ...snapshot,
      cards: [...snapshot.cards, assist],
      counts: { ...snapshot.counts, total: 3, assistOnly: 1 },
    }),
    {
      "/api/jtao-bridge/bugs/detail": () => Response.json({ ok: true, card: needsInput }),
    },
  );
  await using screen = await render(
    <SharedTooltipProvider>
      <BugNavigationView />
    </SharedTooltipProvider>,
    { router: "/" },
  );
  const router = screen.router!;
  using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
  const home = screen.getByTestId("nav-rail-home");
  const workItems = screen.getByTestId("nav-rail-jtao");
  const bugs = screen.getByTestId("nav-rail-bugs");
  const bugHeading = screen.getByRole("heading", { name: BUG.title });

  await expect.element(home).toHaveAttribute("aria-pressed", "true");
  await bugs.hover();
  await expect
    .element(
      page.getByText("Feishu Bug Governance · Total 2 · Needs my input 1 · Awaiting my retest 1"),
    )
    .toBeVisible();
  await bugs.click();
  await expect.element(bugs).toHaveAttribute("aria-pressed", "true");
  expect(router.state.location.href).toBe("/jtao?mode=bugs");

  const sidebar = screen.getByTestId("jtao-bug-story-sidebar");
  await expect.element(sidebar).toBeVisible();
  await expect.element(sidebar.getByRole("button", { name: "Bind story" })).not.toBeInTheDocument();
  const article = screen.getByRole("article", { name: needsInput.title });
  await expect.element(article.getByText(needsInput.description)).not.toBeInTheDocument();
  const question = needsInput.decisionQuestions[0]!;
  await expect.element(article.getByText(question)).not.toBeInTheDocument();
  await article.getByRole("button", { name: needsInput.title }).click();
  const detail = page.getByRole("dialog", { name: needsInput.title });
  await expect.element(detail.getByRole("heading", { name: "Local triage" })).toBeVisible();
  await expect.element(detail.getByRole("heading", { name: "Decision questions" })).toBeVisible();
  await expect.element(detail.getByText(question)).toBeVisible();
  await detail.getByRole("button", { name: "Close" }).click();

  await act(() => router.navigate({ to: "/jtao", search: { mode: "bugs", bug: BUG.id } }));
  await expect.element(bugHeading).toHaveFocus();
  expect(router.state.location.search).toEqual({ mode: "bugs", bug: BUG.id });

  await act(() => router.navigate({ to: "/settings" }));
  await expect.element(bugs).toHaveAttribute("aria-pressed", "true");
  await workItems.click();
  await expect.element(workItems).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByTestId("jtao-sidebar")).toBeVisible();
  await expect.element(sidebar).not.toBeInTheDocument();
  expect(router.state.location.href).toBe("/jtao");

  await home.click();
  await expect.element(home).toHaveAttribute("aria-pressed", "true");
  await bugs.click();
  await expect.element(screen.getByTestId("jtao-sidebar")).not.toBeInTheDocument();
  await expect.element(bugHeading).toHaveFocus();
  expect(router.state.location.search).toEqual({ mode: "bugs", bug: BUG.id });
  await bugs.click();
  expect(router.state.location.href).toBe("/jtao?mode=bugs");
  await expect.element(screen.locator.getByRole("region")).toHaveLength(7);
});

it("intersects the active status with the session, story or single repository across work item views", async () => {
  await page.viewport(1440, 900);
  const story = {
    ...LOCAL_PROJECT,
    id: ProjectId.make("story"),
    title: STORY.meegleStoryName,
    workspaceRoot: "/stories/checkout",
    trackedFolders: [
      { name: "Web", path: BUG.workspaceRoot },
      { name: "API", path: "/repos/api" },
    ],
  };
  using _projects = seedAtom(environmentProjects.projectsAtom, [story, LOCAL_PROJECT]);
  const current = makeThreadFixture({
    environmentId: LOCAL_PROJECT.environmentId,
    projectId: LOCAL_PROJECT.id,
  });
  using _session = seedThreads(current);
  await using _target = await visitHomeThread(current);
  function workItem(id: string, repo: string, state: WorkItemProgress["state"]): WorkItemProgress {
    return {
      id,
      title: id,
      workspacePath: `/repos/${repo}`,
      projectPath: `/repos/${repo}`,
      projectLabel: repo,
      isGitRepo: true,
      canPush: state === "done",
      workItemStatus: "executing",
      state,
      liveProcess: false,
      doneNodes: 0,
      totalNodes: 1,
      totalElapsedMs: 0,
      statusLine: state,
      updatedAt: BUG.updatedAt,
      nodes: [],
    };
  }
  const web = workItem("Restore selection", "commerce", "running");
  const unrelated = workItem("Sync accounts", "accounts", "running");
  const blocked = workItem("Fix checkout", "api", "blocked");
  const api = {
    ...workItem("Check response", "api", "running"),
    dependsOn: [web, unrelated, blocked].map((item) => ({
      ...item,
      workItemId: item.id,
      status: item.state,
      require: "done",
      satisfied: false,
      failed: false,
      pushed: false,
    })),
  };
  let items = [
    web,
    api,
    unrelated,
    blocked,
    { ...workItem("Old run", "api", "done"), archived: true },
  ];
  const workspaces = ["commerce", "api", "accounts"].map((label) => ({
    path: `/repos/${label}`,
    label,
    workItemCount: items.filter((item) => item.projectLabel === label).length,
  }));
  using _fetch = stubBugRequests(() => bugSnapshot([]), {
    "/api/jtao/overview": () => Response.json({ workspaces, items }),
  });
  await refreshJtaoOverview();
  const Board = JtaoRoute.options.component!;
  await Board.preload?.();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <AppSidebarLayout>
        <Board />
      </AppSidebarLayout>
    </AppAtomRegistryProvider>,
    { router: "/jtao" },
  );
  const sidebar = screen.getByTestId("jtao-sidebar");
  const row = (name: RegExp) => sidebar.getByRole("button", { name });
  const board = screen.getByRole("main");
  const router = screen.router!;
  await expect.element(row(/^Commerce/)).toHaveAttribute("aria-pressed", "true");
  await expect.element(board.getByText(web.title)).toBeVisible();
  await expect.element(board.getByText(api.title)).not.toBeInTheDocument();
  await expect.element(row(/^All active/).getByText("4")).toBeVisible();
  await expect.element(row(/^Running/).getByText("3")).toBeVisible();
  await expect.element(row(/^Archived/).getByText("1")).toBeVisible();
  await row(/^Improve checkout/).click();
  await expect.element(board.getByText(api.title)).toBeVisible();
  await expect.element(board.getByText(blocked.title)).toBeVisible();
  await expect.element(board.getByText(unrelated.title)).not.toBeInTheDocument();
  await row(/^Running/).click();
  const selection = { project: "t3:local:story", filter: "running" };
  expect(router.state.location.search).toEqual(selection);
  await expect.element(row(/^Improve checkout/).getByText("2")).toBeVisible();
  await expect.element(board.getByText(blocked.title)).not.toBeInTheDocument();
  await expect.element(board.getByText(unrelated.title)).not.toBeInTheDocument();
  await expect.element(board.getByText(web.title)).toBeVisible();
  await board.getByText(api.title).click();
  const dialog = page.getByRole("dialog", { name: api.title });
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(router.state.location.search).toEqual(selection);

  await board.getByTestId("jtao-view-graph").click();
  await expect.element(board.getByText(api.title)).toBeVisible();
  await expect.element(board.getByText(web.title)).toBeVisible();
  await expect.element(board.getByText(unrelated.title)).not.toBeInTheDocument();
  await expect.element(board.getByText(blocked.title)).not.toBeInTheDocument();
  await board.getByTestId("jtao-view-list").click();
  await row(/^api/).click();
  expect(router.state.location.search).toEqual({
    project: "/repos/api",
    view: "list",
    filter: "running",
  });
  await expect.element(board.getByText(api.title)).toBeVisible();
  await expect.element(board.getByText(web.title)).not.toBeInTheDocument();
  await row(/^All repositories/).click();
  expect(router.state.location.search).toEqual({ scope: "all", view: "list", filter: "running" });
  await expect.element(board.getByText(unrelated.title)).toBeVisible();
  await board.getByRole("searchbox").fill("response");
  await board.getByRole("button", { name: "Reset filters" }).click();
  expect(router.state.location.search).toEqual({ scope: "all", view: "list" });
  await expect.element(board.getByRole("searchbox")).toHaveValue("");
  await expect.element(board.getByText(blocked.title)).toBeVisible();

  items = items.map((item) => (item === web ? workItem(web.id, "commerce", "done") : item));
  await act(refreshJtaoOverview);
  await expect.element(row(/^Running/).getByText("2")).toBeVisible();
  await expect.element(row(/^Awaiting push/).getByText("1")).toBeVisible();
  await row(/^Awaiting push/).click();
  await expect.element(board.getByText(web.title)).toBeVisible();
  await expect.element(board.getByText(api.title)).not.toBeInTheDocument();
  await row(/^Archived/).click();
  await expect.element(board.getByText("Old run")).toBeVisible();
});

it("isolates story boards in a shared repo and keeps archived bugs accessible", async () => {
  await page.viewport(1440, 900);
  using _primary = seedAtom(primaryEnvironmentIdAtom, LOCAL_PROJECT.environmentId);
  using _session = seedAtom(
    environmentSession.sessionStateAtom(LOCAL_PROJECT.environmentId),
    AsyncResult.success({
      authenticated: true,
      scopes: [AuthOrchestrationOperateScope],
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["browser-session-cookie"],
        sessionCookieName: "t3_session",
      },
    }),
  );
  const checkout = {
    ...PROJECT,
    meegleStoryId: "123",
    meegleStoryName: "Improve checkout",
    feishuChatIds: [BUG.sourceChatId],
  };
  let orders = {
    ...PROJECT,
    id: "orders",
    meegleStoryId: "124",
    meegleStoryName: "Track orders",
    feishuChatIds: [BUG.sourceChatId, "orders-chat"],
    archived: false,
  };
  const cards: BugCard[] = [
    { ...BUG, projectId: checkout.id },
    {
      ...BUG,
      id: "tracking",
      title: "Tracking link is missing",
      meegleStoryId: "124",
      updatedAt: "2026-12-11T12:00:00Z",
      columnStatus: "needs_human",
    },
    {
      ...BUG,
      id: "resolved",
      title: "Wrong carrier",
      sourceChatId: "orders-chat",
      columnStatus: "resolved",
    },
    {
      ...BUG,
      id: "other",
      title: "Account is locked",
      meegleProjectKey: "users",
      meegleStoryId: "124",
      meegleStoryName: "Manage accounts",
    },
    { ...BUG, id: "unknown", title: "Unknown issue" },
  ];
  const archive = vi.fn(async (request: Request) => {
    const { archived } = await request.clone().json();
    orders = { ...orders, archived };
    return Response.json(orders);
  });
  using _fetch = stubBugRequests(() => ({ ...bugSnapshot(cards), projects: [checkout, orders] }), {
    "/api/jtao-bridge/bugs/projects/archive": archive,
    "/api/jtao-bridge/bugs/config": () =>
      Response.json({
        ownerOpenId: "",
        allowedChatIds: [],
        channelMode: "lark_cli",
        botEnabled: false,
        autoDispatchFix: false,
        projects: [checkout, orders],
      } satisfies BugBridgeConfig),
  });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <BugNavigationView />
    </AppAtomRegistryProvider>,
    { router: "/jtao?mode=bugs" },
  );
  const router = screen.router!;
  const sidebar = screen.getByTestId("jtao-bug-story-sidebar");
  const select = (name: string) => sidebar.getByRole("button", { name: new RegExp(`^${name}`) });
  const board = screen.getByRole("main");
  const articles = board.getByRole("article");
  await expect.element(select("Track orders")).toHaveAttribute("aria-pressed", "true");
  expect(select("Track orders").element().textContent).toContain("Unresolved bugs 1");
  await expect
    .element(select("Track orders").getByRole("img", { name: "Needs my input" }))
    .toBeVisible();
  await expect.element(articles).toHaveLength(2);
  await expect.element(board.getByRole("region")).toHaveLength(7);
  expect(router.state.location.search).toEqual({ mode: "bugs", story: "commerce:124" });
  await select("Bind story").click();
  const drawer = page.getByRole("dialog", { name: "Bug governance settings" });
  await expect
    .element(drawer.getByRole("form", { name: "Quick bind story / group" }))
    .toBeVisible();
  await drawer.getByRole("button", { name: "Close" }).click();
  await select("Improve checkout").click();
  await expect.element(articles).toHaveLength(1);
  await expect.element(articles).toHaveAccessibleName(BUG.title);
  await select("Manage accounts").click();
  await expect.element(articles).toHaveAccessibleName("Account is locked");
  expect(router.state.location.search).toEqual({ mode: "bugs", story: "users:124" });

  const bucket = sidebar.getByRole("button", { name: "Unassigned bugs", exact: true });
  await bucket.click();
  await select("Unknown issue").click();
  await expect.element(board.getByRole("heading", { name: "Unknown issue" })).toHaveFocus();
  await bucket.click();
  await expect.element(select("Unknown issue")).not.toBeInTheDocument();
  await select("Track orders").click();
  await select("Archive story Track orders").click();
  await expect.element(select("Improve checkout")).toHaveAttribute("aria-pressed", "true");
  expect(archive.mock.calls[0]![0].method).toBe("POST");
  expect(await archive.mock.calls[0]![0].json()).toEqual({ projectId: orders.id, archived: true });
  await select("All active stories").click();
  await expect.element(articles).toHaveLength(2);
  await expect.element(board.getByText("Tracking link is missing")).not.toBeInTheDocument();
  await expect.element(select("Track orders")).not.toBeInTheDocument();
  await select("Archived stories").click();
  await select("Track orders").click();
  await expect.element(board.getByText("Archived", { exact: true })).toBeVisible();
  await expect.element(articles).toHaveLength(2);
  await select("Restore story Track orders").click();
  await expect.element(select("Archived stories")).not.toBeInTheDocument();
  expect(await archive.mock.calls[1]![0].json()).toEqual({ projectId: orders.id, archived: false });

  await act(() => router.navigate({ to: "/jtao", search: { mode: "bugs", bug: BUG.id } }));
  await expect.element(board.getByRole("heading", { name: BUG.title })).toHaveFocus();
  await expect.element(select("Improve checkout")).toHaveAttribute("aria-pressed", "true");
  await page.viewport(375, 800);
  await screen.getByRole("button", { name: "Toggle main sidebar" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: /^Track orders/ }).click();
  await expect.element(sheet).not.toBeInTheDocument();
  await expect.element(articles).toHaveLength(2);
});

it("polls Feishu registration through completion and refreshes settings without losing the draft", async () => {
  await page.viewport(960, 800);
  const qrUrl = "https://accounts.feishu.cn/authorize?code=test";
  const appId = "cli_bug_bot";
  let registration: BotRegistrationStatus = { status: "starting" };
  const config: BugBridgeConfig = {
    ownerOpenId: "",
    allowedChatIds: [],
    channelMode: "lark_cli",
    botEnabled: false,
    autoDispatchFix: false,
    projects: [],
  };
  const fetchConfig = vi.fn(() =>
    Response.json(
      registration.status === "completed"
        ? {
            ...config,
            botEnabled: true,
            channelMode: "sdk_ws",
            ownerOpenId: registration.ownerOpenId,
          }
        : config,
    ),
  );
  const fetchOverview = vi.fn(() =>
    Response.json(
      bugSnapshot([BUG], { ...LARK_HEALTH, mode: "sdk_ws", appId, hasCredentials: true }),
    ),
  );
  const start = vi.fn(() => Response.json(registration, { status: 202 }));
  const poll = vi.fn(() => Response.json(registration));
  const nativeFetch = globalThis.fetch;
  using _fetch = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    switch (new URL(request.url).pathname) {
      case "/api/jtao-bridge/bugs/events":
        return bugEvents(request, bugSnapshot([BUG]));
      case "/api/jtao-bridge/bugs/overview":
        return fetchOverview();
      case "/api/jtao-bridge/bugs/config":
        return fetchConfig();
      case "/api/jtao-bridge/bot/register/start":
        expect(request.method).toBe("POST");
        return start();
      case "/api/jtao-bridge/bot/register/status":
        expect(request.method).toBe("GET");
        return poll();
      default:
        return nativeFetch(input, init);
    }
  });
  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />);
  await screen.getByRole("button", { name: "Bug settings" }).click();
  const drawer = page.getByRole("dialog", { name: "Bug governance settings" });
  const panel = drawer.getByRole("region", {
    name: "Create a dedicated Feishu bug bot with a QR code",
  });
  const chats = drawer.getByRole("textbox", { name: "Allowed Feishu chats" });
  await expect.element(drawer.getByText("Bot disabled")).toBeVisible();
  await chats.fill("oc_unsaved");

  using _timers = fakeTimers();
  const create = panel.getByRole("button", { name: "Create bot" });
  await act(() => (create.element() as HTMLButtonElement).click());
  await expect.element(create).toBeDisabled();
  await expect.element(panel.getByText("Preparing Feishu authorization…")).toBeVisible();
  expect(start).toHaveBeenCalledTimes(1);

  registration = { status: "pending", qrUrl, expiresIn: 600 };
  await act(() => vi.advanceTimersByTimeAsync(1_999));
  expect(poll).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  const authorizationLink = panel.getByRole("link", { name: "Open Feishu authorization" });
  await expect.element(authorizationLink).toHaveAttribute("href", qrUrl);
  await expect.element(panel.getByText("Waiting for Feishu authorization…")).toBeVisible();

  registration = { status: "completed", appId, ownerOpenId: "ou_owner", tenantBrand: "feishu" };
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  await expect.element(panel.getByText("Feishu bot created")).toBeVisible();
  await expect.element(drawer.getByText("Bot ready")).toBeVisible();
  await expect.element(drawer.getByText(appId)).toBeVisible();
  await expect.element(chats).toHaveValue("oc_unsaved");
  await expect.element(authorizationLink).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(poll).toHaveBeenCalledTimes(2);

  registration = { status: "pending", qrUrl, expiresIn: 600 };
  await act(() => (create.element() as HTMLButtonElement).click());
  await expect.element(authorizationLink).toBeVisible();
  const error = "Bot registration was denied";
  registration = { status: "failed", error };
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  await expect.element(panel.getByRole("alert")).toHaveTextContent(error);
  await expect.element(create).toBeEnabled();
  await expect.element(authorizationLink).not.toBeInTheDocument();

  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(start).toHaveBeenCalledTimes(2);
  expect(poll).toHaveBeenCalledTimes(3);
  expect(fetchConfig).toHaveBeenCalledTimes(2);
  expect(fetchOverview).toHaveBeenCalledTimes(1);
});

it("dispatches a Solo fix for verified frontend bugs from the card and detail dialog", async () => {
  await page.viewport(1280, 900);
  const readyCard: BugCard = {
    ...BUG,
    id: "bug_ready",
    title: "Hide batch actions on All tab",
    columnStatus: "triaging",
    boundaryVerdict: "frontend_local",
    evidenceRefs: ["file:src/AllProducts.tsx:48"],
    workspaceRoot: "/repos/commerce",
    linkedWorkItems: [],
  };
  const needsHumanCard: BugCard = {
    ...BUG,
    id: "bug_human",
    title: "Payment page fails",
    columnStatus: "needs_human",
    boundaryVerdict: "needs_human",
    evidenceRefs: [],
    linkedWorkItems: [],
  };
  let cards: readonly BugCard[] = [readyCard, needsHumanCard];
  const dispatch = vi.fn(async (request: Request) => {
    expect(request.method).toBe("POST");
    const body = (await request.json()) as { bugId: string };
    expect(body).toEqual({ bugId: readyCard.id });
    const updated: BugCard = {
      ...readyCard,
      columnStatus: "fixing",
      linkedWorkItems: [
        {
          workspacePath: "/repos/commerce",
          workItemId: "fix-ready-1",
          title: readyCard.title,
          state: "running",
          branch: "",
          commitHash: "",
        },
      ],
      updatedAt: "2026-12-14T15:00:00Z",
    };
    cards = [updated, needsHumanCard];
    return Response.json(updated);
  });
  using _fetch = stubBugRequests(() => bugSnapshot(cards), {
    "/api/jtao-bridge/bugs/dispatch-fix": dispatch,
    "/api/jtao-bridge/bugs/detail": () => Response.json({ ok: true, card: cards[0] }),
    "/api/jtao-bridge/bugs/overview": () => Response.json(bugSnapshot(cards)),
  });

  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />);
  const readyArticle = screen.getByRole("article", { name: readyCard.title });
  const humanArticle = screen.getByRole("article", { name: needsHumanCard.title });
  await expect.element(readyArticle.getByRole("button", { name: "Dispatch Solo" })).toBeVisible();
  await expect
    .element(humanArticle.getByRole("button", { name: "Dispatch Solo" }))
    .not.toBeInTheDocument();

  await readyArticle.getByRole("button", { name: readyCard.title }).click();
  const dialog = page.getByRole("dialog", { name: readyCard.title });
  await dialog.getByRole("button", { name: "Dispatch Solo" }).click();

  await expect
    .element(dialog.getByRole("button", { name: "Dispatch Solo" }))
    .not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Close" }).click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  await expect
    .element(
      screen
        .getByRole("region", { name: /Auto-fixing/ })
        .getByRole("article", { name: readyCard.title }),
    )
    .toBeVisible();
});

it("keeps assistance read-only until reassignment and opens only an analysis draft", async () => {
  const { environmentId, id: projectId } = LOCAL_PROJECT;
  using _primary = seedAtom(primaryEnvironmentIdAtom, environmentId);
  using _projects = seedAtom(environmentProjects.projectsAtom, [LOCAL_PROJECT]);
  let card: BugCard = {
    ...BUG,
    columnStatus: "needs_human",
    assistOnly: true,
    currentOperatorNames: ["Alex", "Lee"],
  };
  const link = vi.fn(() => Response.json(card));
  using _fetch = stubBugRequests(() => bugSnapshot([card]), {
    "/api/jtao-bridge/bugs/threads/link": link,
    "/api/jtao-bridge/bugs/detail": () =>
      Response.json({
        ok: true,
        cached: true,
        card,
        detail: { workItemId: "42", cleanDescription: "Cached issue" },
      }),
  });
  function Counts() {
    const { selected } = useBugStories();
    return <output>{JSON.stringify([selected.unresolved, selected.needsHuman])}</output>;
  }
  await using screen = await render(
    <>
      <Counts />
      <LocalBugBoard />
    </>,
  );
  const column = screen.getByRole("region", { name: "Can assist" });
  await expect.element(column.getByText(/Alex, Lee/)).toBeVisible();
  await expect.element(screen.getByText("[0,false]")).toBeInTheDocument();
  const writes = /Move bug|Resolve|Dispatch Solo|Re-triage|Intervene|Link thread|Link work item/i;
  await expect.element(column.getByRole("button", { name: writes })).not.toBeInTheDocument();
  await column.getByRole("button", { name: BUG.title }).click();
  const dialog = page.getByRole("dialog", { name: BUG.title });
  await expect.element(dialog.getByText("Cached issue")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: writes })).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("tab", { name: "Conversation" })).toBeVisible();
  expect(screen.router!.state.location.pathname).not.toBe("/assistant");
  await dialog.getByRole("button", { name: "Help analyze" }).click();
  using draft = readBugDraft(projectId);
  expect(draft.prompt).toContain("Read-only analysis");
  expect(draft.prompt).toContain("Alex, Lee");
  expect(draft.prompt).toContain("Do not modify files");
  expect(
    useComposerDraftStore.getState().getComposerDraft(draft.draftId)?.associations,
  ).toMatchObject([{ kind: "bug", bugId: BUG.id }]);
  expect(screen.router!.state.location.pathname).toBe("/assistant");
  expect(link).not.toHaveBeenCalled();
  card = BUG;
  await act(async () => {
    await refreshBugOverview();
  });
  await expect.element(screen.getByText("[1,false]")).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: BUG.title })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Resolve" })).toBeVisible();
  await expect.element(column.getByText(BUG.title)).not.toBeInTheDocument();
});
