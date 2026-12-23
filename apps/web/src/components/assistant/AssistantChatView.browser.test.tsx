import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  RelatedContextSlice,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  TurnItemId,
  OrchestrationV2ThreadLaunchError,
  ProjectId,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { EMPTY_OVERVIEW_COUNTS } from "~/components/jtao/format";
import { refreshJtaoOverview } from "~/components/jtao/jtaoStore";
import { readLastHomeHref, rememberHomeHref } from "~/components/jtao/routeState";
import type { WorkItemProgress } from "~/components/jtao/types";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { refreshArchivedThreadsForEnvironment } from "~/lib/archivedThreadsState";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render, stubGlobal } from "../../../test/render";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Only replace the socket driver so AppRoot receives real shell and thread subscriptions from the in-process environment.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const encodeSlice = Schema.encodeSync(RelatedContextSlice);
const projectRef = { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID };
const project = scopedProjectKey(projectRef);
const frontend = { id: ProjectId.make("second"), title: "Frontend" };
const frontendKey = scopedProjectKey({ environmentId: ENVIRONMENT_ID, projectId: frontend.id });

async function assistantRouter(
  initialEntry = "/assistant",
  chatBubbleSkin = DEFAULT_CLIENT_SETTINGS.chatBubbleSkin,
) {
  localStorage.removeItem("t3code:assistant:expanded-completed-projects");
  await page.viewport(1400, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    chatBubbleSkin,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [initialEntry] }));
  await router.load();
  return router;
}

function expectCoordinatorPrompt(id: string) {
  return vi.waitFor(() => {
    const prompt = document.querySelector(
      `[data-message-id="${id}-user-0"] [data-user-message-body]`,
    );
    expect(prompt?.textContent).toContain(`${id}: question 0`);
    expect(prompt).toBeVisible();
  });
}

function expectProjectCard(row: Element, projectName: string, title: string) {
  expect(row.getAttribute("data-testid")).toBe("sidebar-row-card");
  const lines = row.firstElementChild!.children;
  expect(lines).toHaveLength(2);
  expect(row.textContent).not.toContain(title);
  expect(row.getAttribute("aria-label")).toMatch(/^render(,|$)/);
  expect(row.getAttribute("aria-label")).not.toContain(title);
  expect(lines[0]!.querySelector("[title=render]")?.classList.contains("text-[15px]")).toBe(true);
  expect(lines[0]!.textContent).toContain(projectName);
  expect(lines[1]!.textContent).toContain("Render scenarios");
  expect(lines[1]!.querySelectorAll("svg")).toHaveLength(2);
}

it.each([
  ["bug", false],
  ["workItem", false],
  ["workItem", true],
] as const)(
  "opens %s history without governance controls when topicCapsules is absent (excluded %s)",
  async (route, excluded) => {
    const coordinator = threadWithHistory("thread:assistant:legacy-" + route, 1);
    using _environment = installFakeEnvironment([coordinator], { acceptCommands: true });
    const fetch = globalThis.fetch;
    const runId = coordinator.runs[0]!.id;
    const { runs, turnItems, anchors, totalRunCount } = encodeSlice({
      runs: coordinator.runs,
      turnItems: coordinator.items,
      anchors: [{ entryId: coordinator.id + "-user-0", runId }],
      totalRunCount: 1,
      contextBoundaryOrdinal: 0,
      eligibleRunIds: [runId],
      currentContextActiveCount: 1,
      currentContextExcludedCount: 0,
      clearedHistoryRunCount: 0,
      hasMoreEarlier: false,
      bodyTruncated: false,
      hasMissingReferences: false,
    });
    using _requests = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(new Request(input, init).url).pathname.endsWith("/related-context"))
        return Response.json({
          runs,
          turnItems,
          anchors,
          totalRunCount,
          ...(excluded && {
            eligibleRunIds: [runId],
            currentContextExcludedCount: 1,
            currentContextActiveCount: 0,
          }),
        });
      return fetch(input, init);
    });
    const router = await assistantRouter(
      "/assistant?project=" + encodeURIComponent(project) + "&" + route + "=legacy",
    );
    await using screen = await render(<AppRoot router={router} />, {
      router: false,
      locale: false,
    });
    await expect
      .element(screen.getByRole("button", { name: "Continue in main chat" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Locate in main chat" }).first())
      .toBeVisible();
    await expect
      .element(screen.getByText(/In context:|Exclude chain|Restore chain/))
      .not.toBeInTheDocument();
    if (route === "bug") {
      await page.viewport(540, 900);
      await screen.getByRole("button", { name: "Reply to this message" }).last().click();
      await expect
        .element(screen.getByRole("button", { name: "Continue in main chat" }))
        .not.toBeInTheDocument();
      await expect.element(screen.getByTestId("composer-editor")).toHaveFocus();
      await expect.element(screen.getByText("Replying to a user message")).toBeVisible();
    }
    if (excluded) {
      await screen.getByRole("button", { name: "Continue in main chat" }).click();
      await expect.element(screen.getByTestId("composer-editor")).toHaveFocus();
      await userEvent.keyboard("Follow up{Enter}");
      await vi.waitFor(() =>
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            text: "Follow up",
            context: expect.objectContaining({
              records: [expect.objectContaining({ kind: "work-item" })],
            }),
          }),
        ),
      );
    }
  },
);

it("ignores reply links and skips topic requests on a legacy server", async () => {
  const coordinator = threadWithHistory("thread:assistant:legacy", 1);
  using _environment = installFakeEnvironment([coordinator]);
  const fetch = globalThis.fetch;
  const requests: string[] = [];
  using _requests = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new Request(input, init).url;
    if (new URL(url).pathname.endsWith("/related-context")) requests.push(url);
    return fetch(input, init);
  });
  const router = await assistantRouter(
    "/assistant?project=" + encodeURIComponent(project) + "&run=" + coordinator.runs[0]!.id,
  );
  await using screen = await render(<AppRoot router={router} />, { router: false, locale: false });
  const prompt = screen.getByRole("paragraph").filter({ hasText: `${coordinator.id}: question 0` });
  await expect.element(prompt).toBeVisible();
  expect(prompt.element().closest("[data-message-id]")).toHaveAttribute(
    "data-message-id",
    `${coordinator.id}-user-0`,
  );
  await expect.element(screen.getByText("Reply chain")).not.toBeInTheDocument();
  expect(requests).toEqual([]);
});

it("replaces cold entry with Assistant and returns there in one Back from a Home draft", async () => {
  const coordinator = threadWithHistory("thread:assistant:landing", 1);
  using _environment = installFakeEnvironment([coordinator]);
  const router = await assistantRouter("/");
  const previousHome = readLastHomeHref();
  using _home = { [Symbol.dispose]: () => rememberHomeHref(previousHome) };
  rememberHomeHref("/home");
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot owns the router and translation provider.
    router: false,
    locale: false,
  });
  await expectCoordinatorPrompt(coordinator.id);
  expect(router.state.location.pathname).toBe("/assistant");
  expect(router.history.canGoBack()).toBe(false);

  const paths: string[] = [];
  const unsubscribe = router.history.subscribe(({ location }) => paths.push(location.pathname));
  using _subscription = { [Symbol.dispose]: unsubscribe };
  await screen.getByTestId("nav-rail-home").click();
  await vi.waitFor(() => expect(router.state.location.pathname).toMatch(/^\/draft\//));
  await expect.element(screen.getByTestId("nav-rail-home")).toHaveAttribute("aria-pressed", "true");
  expect(paths[0]).toBe("/home");
  const store = useComposerDraftStore.getState();
  const draft = store.getDraftSessionByProjectRef(projectRef)!;
  using _draft = { [Symbol.dispose]: () => store.clearDraftThread(draft.draftId) };
  expect(router.state.location.pathname).toBe(`/draft/${draft.draftId}`);

  router.history.back();
  await expectCoordinatorPrompt(coordinator.id);
  expect(router.state.location.pathname).toBe("/assistant");
  expect(router.history.canGoBack()).toBe(false);
});

it("hydrates even an unselected coordinator's outline by default and keeps the parent behind its drawer", async () => {
  const coordinator = threadWithHistory("thread:assistant:family", 1);
  const agent = threadWithHistory("audit", 1);
  const side = threadWithHistory("design", 1);
  using _environment = installFakeEnvironment(
    [
      coordinator,
      { ...agent, providerSubagentOf: coordinator.id, olderSettled: true },
      { ...side, sideChatOf: coordinator.id, olderSettled: true },
    ],
    { extraProjects: [frontend], acceptCommands: true },
  );
  const router = await assistantRouter(`/assistant?project=${encodeURIComponent(frontendKey)}`);
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot owns the router and translation provider.
    router: false,
    locale: false,
  });
  const sidebar = screen.getByRole("navigation", { name: "Assistant" });
  const parent = sidebar.getByRole("button", { name: "render", exact: true });
  const toggle = sidebar.getByRole("button", { name: "Sessions and work items in render" });
  const agentRow = sidebar.getByRole("button", { name: /Thread audit/ });
  const sideRow = sidebar.getByRole("button", { name: /Thread design/ });
  const completed = sidebar.getByRole("button", { name: "Completed 2", exact: true });
  await expect.element(completed).toHaveAttribute("aria-expanded", "false");
  await expect.element(agentRow).not.toBeInTheDocument();
  await expect.element(sideRow).not.toBeInTheDocument();
  completed.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(completed).toHaveAttribute("aria-expanded", "true");
  await expect.element(agentRow).toBeVisible();
  await expect.element(sideRow).toBeVisible();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  expectProjectCard(parent.element(), "render", coordinator.title);
  expect(sidebar.getByTestId("sidebar-row-outline").elements()).toHaveLength(2);
  await expect.element(sidebar.getByRole("link", { name: "JTao Code home" })).toBeVisible();
  await expect.element(sidebar.getByRole("button", { name: "Resize Sidebar" })).toBeVisible();
  expect(
    sidebar.element().closest("[data-slot=sidebar]")?.getAttribute("data-collapsible-mode"),
  ).toBe("icon");
  const settings = screen.getByTestId("nav-rail-settings");
  await expect.element(settings).toBeVisible();
  expect(settings.element().closest("[data-slot=app-navigation-rail]")).not.toBeNull();
  expect(sidebar.element().querySelector("[data-slot=sidebar-footer]")).not.toBeVisible();
  await expect
    .element(sidebar.getByText(/^(Settled|Archived|Active Projects|Global Inbox)/))
    .not.toBeInTheDocument();
  expect(
    sidebar.element().querySelector("[data-slot=sidebar-content] [data-slot=badge]"),
  ).toBeNull();
  await toggle.click();
  await expect.element(agentRow).not.toBeInTheDocument();
  await expect.element(sideRow).not.toBeInTheDocument();
  expect(router.state.location.search).toEqual({ project: frontendKey });
  const sidebarToggle = screen.getByRole("button", { name: "Toggle main sidebar" });
  const brand = sidebar.getByRole("link", { name: "JTao Code home" }).element();
  await sidebarToggle.click();
  await expect.element(settings).toBeVisible();
  expect(brand).not.toBeVisible();
  await screen.getByTestId("nav-rail-jtao").click();
  await expect.element(screen.getByTestId("jtao-sidebar")).toBeVisible();
  await screen.getByTestId("nav-rail-assistant").click();
  await expect.element(sidebarToggle).toHaveAttribute("aria-pressed", "false");
  await sidebarToggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect.element(agentRow).toBeVisible();
  await parent.click();
  await expectCoordinatorPrompt(coordinator.id);
  await expect.element(parent).toHaveAttribute("aria-current", "page");
  await agentRow.click();
  const drawer = screen.getByRole("complementary");
  await expect.element(drawer.getByText("audit: question 0")).toBeVisible();
  await expect.element(drawer.getByText("Answer 0 for audit.")).toBeVisible();
  expect(drawer.element().querySelector("[data-assistant-message-bubble]")).toBeNull();
  await expect.element(agentRow).toHaveAttribute("aria-current", "page");
  await expect.element(parent).toHaveAttribute("aria-current", "page");
  await completed.click();
  await expect.element(completed).toHaveAttribute("aria-expanded", "false");
  await expect.element(agentRow).toHaveAttribute("aria-current", "page");
  expect(agentRow.element().getAttribute("data-sidebar-parent")).toBe(
    completed.element().getAttribute("data-sidebar-row"),
  );
  await expect.element(sideRow).not.toBeInTheDocument();
  await toggle.click();
  await expect.element(agentRow).not.toBeInTheDocument();
  await expect.element(drawer.getByText("audit: question 0")).toBeVisible();
  await expectCoordinatorPrompt(coordinator.id);
  expect(router.state.location.search).toEqual({ project, env: ENVIRONMENT_ID, thread: agent.id });
  await toggle.click();
  await completed.click();
  await sideRow.click();
  await expect.element(drawer.getByText("design: question 0")).toBeVisible();
  await expect.element(sideRow).toHaveAttribute("aria-current", "page");
  await expect.element(agentRow).not.toHaveAttribute("aria-current");
  await completed.click();
  await expect.element(sideRow).toBeVisible();
  await expect.element(agentRow).not.toBeInTheDocument();
  await expectCoordinatorPrompt(coordinator.id);
  expect(router.state.location.search).toEqual({ project, env: ENVIRONMENT_ID, thread: side.id });
  await parent.click();
  await expect.element(drawer).not.toBeInTheDocument();
  await expect.element(sideRow).not.toBeInTheDocument();
  await expectCoordinatorPrompt(coordinator.id);
  expect(router.state.location.search).toEqual({ project });
  await settings.click();
  await vi.waitFor(() => expect(router.state.location.href).toBe("/settings/general"));
});

it("filters project children, reveals matching other sessions and opens linked work in a split view and replies to the coordinator", async () => {
  const coordinator = threadWithHistory("thread:assistant:board", 1);
  const standalone = threadWithHistory("notes", 1);
  using _environment = installFakeEnvironment(
    [
      coordinator,
      { ...threadWithHistory("review", 1), providerSubagentOf: coordinator.id },
      standalone,
    ],
    { extraProjects: [frontend], acceptCommands: true },
  );
  const item: WorkItemProgress = {
    id: "WI-42",
    title: "Publish documentation",
    originSessionId: coordinator.id,
    workspacePath: "/workspace/render",
    projectPath: "/workspace/render",
    projectLabel: "render",
    isGitRepo: true,
    canPush: false,
    workItemStatus: "executing",
    state: "running",
    liveProcess: true,
    doneNodes: 0,
    totalNodes: 1,
    totalElapsedMs: 0,
    statusLine: "Running",
    updatedAt: "2026-03-17T19:12:28.000Z",
    nodes: [],
  };
  const fetch = globalThis.fetch;
  using _jtao = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(new Request(input, init).url).pathname;
    if (path.endsWith("/related-context"))
      return Response.json(
        encodeSlice({
          runs: coordinator.runs,
          turnItems: coordinator.items,
          totalRunCount: 1,
          contextBoundaryOrdinal: 0,
          eligibleRunIds: [coordinator.runs[0]!.id],
          currentContextActiveCount: 1,
          currentContextExcludedCount: 0,
          clearedHistoryRunCount: 0,
          hasMoreEarlier: false,
          bodyTruncated: false,
          hasMissingReferences: false,
          anchors: [{ entryId: coordinator.id + "-user-0", runId: coordinator.runs[0]!.id }],
        }),
      );
    if (path === "/api/jtao/overview") {
      return Response.json({
        items: [item],
        workspaces: [{ path: item.workspacePath, label: item.projectLabel, workItemCount: 1 }],
        counts: { ...EMPTY_OVERVIEW_COUNTS, total: 1, running: 1 },
        generatedAt: item.updatedAt,
      });
    }
    if (path === "/api/jtao/events") return new Response(new ReadableStream());
    return fetch(input, init);
  });
  await refreshJtaoOverview();
  const router = await assistantRouter();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot owns the router and translation provider.
    router: false,
    locale: false,
  });
  const sidebar = screen.getByRole("navigation", { name: "Assistant" });
  const button = (name: string | RegExp) => sidebar.getByRole("button", { name });
  const filter = sidebar.getByRole("combobox", { name: "Search threads" });
  const toggle = button("Sessions and work items in render");
  const workItem = button(/Publish documentation/);
  await expect.element(workItem.getByText("Running")).toBeVisible();
  const review = button(/Thread review/);
  const completed = sidebar.getByTestId("assistant-completed-toggle");
  await completed.click();
  await expect.element(review).toBeVisible();
  completed.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(review).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(completed).toHaveFocus();
  expect(review.element().getAttribute("data-sidebar-parent")).toBe(
    completed.element().getAttribute("data-sidebar-row"),
  );
  expect(review.element().previousElementSibling?.childElementCount).toBe(1);
  expect(workItem.element().previousElementSibling?.childElementCount).toBe(2);
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(completed).toHaveAttribute("aria-expanded", "false");
  await expect.element(review).not.toBeInTheDocument();
  await filter.fill("review");
  await expect.element(completed).toHaveAttribute("aria-expanded", "true");
  await expect.element(review).toBeVisible();
  await expect.element(workItem).not.toBeInTheDocument();
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await button("Clear thread search").click();
  await expect.element(completed).toHaveAttribute("aria-expanded", "false");
  await expect.element(review).not.toBeInTheDocument();
  await expect.element(workItem).toBeVisible();
  await toggle.click();
  await expect.element(workItem).not.toBeInTheDocument();
  await expect.element(review).not.toBeInTheDocument();
  await expect.element(button(/Thread notes/)).not.toBeInTheDocument();
  await filter.fill("review");
  await expect.element(button(/Thread review/)).toBeVisible();
  await expect.element(workItem).not.toBeInTheDocument();
  await filter.fill("NOTES");
  await expect.element(button(/Thread review/)).not.toBeInTheDocument();
  await expect.element(workItem).not.toBeInTheDocument();
  await expect.element(button("Frontend")).not.toBeInTheDocument();
  await button(/Thread notes/).click();
  await expect
    .element(screen.getByRole("complementary").getByText("notes: question 0"))
    .toBeVisible();
  await expectCoordinatorPrompt(coordinator.id);
  expect(router.state.location.search).toEqual({
    project,
    env: ENVIRONMENT_ID,
    thread: standalone.id,
  });
  await button("Clear thread search").click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(sidebar.getByText("Frontend")).not.toBeInTheDocument();
  await button("Recent searches").click();
  await page.getByRole("menuitem", { name: "NOTES" }).click();
  await expect.element(filter).toHaveValue("NOTES");
  await expect.element(button(/Thread notes/)).toBeVisible();
  await filter.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await filter.fill("wi-42");
  await expect.element(button(/Thread review/)).not.toBeInTheDocument();
  await workItem.click();
  const reply = page.getByRole("button", { name: "Continue in main chat" });
  await expect.element(reply).toBeVisible();
  expect(router.state.location.pathname).toBe("/assistant");
  expect(router.state.location.search).toEqual({
    workspace: item.workspacePath,
    workItem: item.id,
    project,
  });
  await reply.click();
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  await userEvent.keyboard("Update the docs{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        threadId: coordinator.id,
        context: expect.objectContaining({
          records: [
            expect.objectContaining({ kind: "work-item", workItemId: item.id }),
            expect.objectContaining({ kind: "response", itemId: coordinator.items[1]!.id }),
          ],
        }),
      }),
    ),
  );
  await expect
    .element(page.getByRole("button", { name: "Remove context" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Locate in main chat" }).first().click();
  await vi.waitFor(() =>
    expect(
      document
        .querySelector(".messages-timeline-row-frame.ring-2 [data-message-id]")
        ?.getAttribute("data-message-id"),
    ).toBe(coordinator.id + "-user-0"),
  );
  await page.viewport(540, 900);
  await page.getByRole("button", { name: "Locate in main chat" }).last().click();
  await expect.element(reply).not.toBeInTheDocument();
  expect(router.state.location.search).toEqual({
    project,
    focus: coordinator.id + "-assistant-0",
    focusRun: coordinator.runs[0]!.id,
  });
});

it("switches assistant drafts from both project pickers, promotes once and resumes the coordinator", async () => {
  const archived = {
    id: ProjectId.make("old"),
    title: "Legacy",
    archivedAt: "2026-01-01T00:00:00Z",
  };
  const options = {
    extraProjects: [archived, frontend],
    acceptCommands: true,
  };
  const original = threadWithHistory("original", 1);
  using _environment = installFakeEnvironment([original], options);
  const store = useComposerDraftStore.getState();
  const ordinary = DraftId.make("ordinary");
  store.setProjectDraftThreadId(projectRef, ordinary);
  store.setPrompt(ordinary, "Regular chat draft");
  const launches: OrchestrationV2ThreadLaunchInput[] = [];
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: OrchestrationV2ThreadLaunchInput) => {
      launches.push(input);
      if (launches.length === 1) {
        return Effect.fail(
          new OrchestrationV2ThreadLaunchError({
            commandId: input.commandId,
            projectId: input.projectId,
            message: "Thread id taken",
            threadIdTaken: true,
          }),
        );
      }
      return Effect.succeed({ threadId: input.threadId });
    },
  );
  const router = await assistantRouter();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot owns the router and translation provider.
    router: false,
    locale: false,
  });

  const button = (name: string | RegExp) => screen.getByRole("button", { name, exact: true });
  const editor = screen.getByTestId("composer-editor");
  const sidebar = screen.getByRole("navigation", { name: "Assistant" });
  const breadcrumb = screen.getByRole("navigation", { name: "Thread breadcrumb" });
  const headline = screen.getByRole("heading", { name: /What should we build in/ });
  const headerPicker = (name: string) => breadcrumb.getByRole("combobox", { name });
  await expect.element(headerPicker("render")).toBeEnabled();
  await expect.element(headline.getByRole("combobox", { name: "render" })).toBeEnabled();
  const cards = sidebar.getByTestId("sidebar-row-card");
  await expect.element(cards).toHaveAttribute("aria-current", "page");
  expectProjectCard(cards.element(), "render", "New thread");
  await expect
    .element(sidebar.getByText(/Legacy|Archived|Settled|Frontend/))
    .not.toBeInTheDocument();
  await editor.click();
  await cdp().send("Input.insertText", { text: "Check the sidebar" });
  await expect.element(editor).toHaveTextContent("Check the sidebar");
  await headline.getByRole("combobox", { name: "render" }).click();
  await expect.element(page.getByRole("option", { name: "Legacy" })).not.toBeInTheDocument();
  await page.getByRole("option", { name: "Frontend" }).click();
  await expect.element(headerPicker("Frontend")).toBeEnabled();
  expect(router.state.location.pathname).toBe("/assistant");
  expect(router.state.location.search).toEqual({ project: frontendKey });
  await expect.element(sidebar.getByText("render")).toBeVisible();
  await expect.element(sidebar.getByText("Frontend")).toBeVisible();
  await expect.element(editor).toBeVisible();
  expect(editor.element().textContent).toBe("");
  expect(
    store.getDraftSessionByProjectRef({
      environmentId: ENVIRONMENT_ID,
      projectId: ProjectId.make("second"),
    }),
  ).toBeNull();
  await headerPicker("Frontend").click();
  await page.getByRole("option", { name: "render" }).click();
  await expect.element(editor).toHaveTextContent("Check the sidebar");
  await expect.element(sidebar.getByText("Frontend")).not.toBeInTheDocument();
  expect(router.state.location.search).toEqual({ project });
  expect(store.getDraftSessionByProjectRef(projectRef)?.draftId).toBe(ordinary);
  expect(store.getDraftSessionByLogicalProjectKey(project)?.draftId).toBe(ordinary);

  const filter = sidebar.getByRole("combobox", { name: "Search threads" });
  await expect.element(button(/Thread original/)).toBeVisible();
  await filter.fill("original");
  await button(/Thread original/).click();
  const drawer = screen.getByRole("complementary");
  await expect.element(drawer.getByText("original: question 0")).toBeVisible();
  expect(router.state.location.search).toEqual({
    project,
    env: ENVIRONMENT_ID,
    thread: "original",
  });
  await button("Open full screen").click();
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/original`),
  );
  const rows = screen.getByTestId("sidebar-draft-row");
  await expect.element(rows.getByText("Regular chat draft")).toBeVisible();
  expect(rows.elements()).toHaveLength(1);
  await screen.getByTestId("nav-rail-assistant").click();
  await expect.element(drawer.getByTestId("composer-editor")).toBeVisible();
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(drawer).not.toBeInTheDocument();
  expect(router.state.location.search).toEqual({ project });

  await expect.element(editor).toHaveTextContent("Check the sidebar");
  await editor.click();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launches).toHaveLength(1));
  await expect.element(editor).toHaveTextContent("Check the sidebar");
  await editor.click();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launches).toHaveLength(2));
  for (const request of launches) {
    expect(request).toMatchObject({
      projectId: PROJECT_ID,
      threadId: expect.stringMatching(/^thread:assistant:/),
      initialMessage: { text: "Check the sidebar" },
    });
  }
  const id = launches[1]!.threadId!;
  expect(id).not.toBe(launches[0]!.threadId);

  const child = { ...threadWithHistory("investigation", 1), providerSubagentOf: id };
  const coordinator = threadWithHistory(id, 1);
  const link = formatThreadLink({ environmentId: ENVIRONMENT_ID, threadId: child.id });
  using _snapshot = installFakeEnvironment(
    [
      original,
      child,
      {
        ...coordinator,
        title: "My coordinator",
        items: coordinator.items.map((item) =>
          item.type === "assistant_message" ? { ...item, text: `Investigating in ${link}` } : item,
        ),
      },
    ],
    options,
  );
  await expectCoordinatorPrompt(id);
  await sidebar.getByTestId("assistant-completed-toggle").click();
  await expect.element(sidebar.getByRole("button", { name: /Thread investigation/ })).toBeVisible();
  const coordinatorCard = sidebar.getByRole("button", { name: /^render(,|$)/ });
  await expect.element(coordinatorCard).toHaveAttribute("aria-current", "page");
  expectProjectCard(coordinatorCard.element(), "render", "My coordinator");
  expect(cards.elements()).toHaveLength(1);
  await expect.element(breadcrumb.getByText("My coordinator")).not.toBeInTheDocument();
  await expect
    .element(breadcrumb.getByRole("button", { name: "Thread actions for render" }))
    .toBeVisible();

  await sidebar.getByRole("button", { name: "New thread", exact: true }).click();
  await expect.element(headerPicker("Frontend")).toBeEnabled();
  await expect.element(sidebar.getByText("Frontend")).toBeVisible();
  expect(router.state.location.search).toEqual({ project: frontendKey });
  await coordinatorCard.click();
  await expect.element(headerPicker("render")).toBeEnabled();
  await expectCoordinatorPrompt(id);
  await editor.click();
  await cdp().send("Input.insertText", { text: "Check dark mode too" });
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        threadId: id,
        text: "Check dark mode too",
      }),
    ),
  );
  expect(launches).toHaveLength(2);
  await screen.getByTestId("nav-rail-home").click();
  await expect.element(rows.getByText("Regular chat draft")).toBeVisible();
  await expect.element(screen.getByText("My coordinator")).not.toBeInTheDocument();
  await screen.getByTestId("nav-rail-assistant").click();
  await expectCoordinatorPrompt(id);
  expect(router.state.location.search).toEqual({ project });

  const childLink = screen.getByRole("link", { name: "Thread, Thread investigation" });
  const pane = screen.getByTestId("side-thread-pane");
  await childLink.click();
  await expect.element(pane.getByText("investigation: question 0")).toBeVisible();
  await expectCoordinatorPrompt(id);
  expect(router.state.location.pathname).toBe("/assistant");
  await sidebar.getByRole("button", { name: /Thread investigation/ }).click();
  await expect.element(drawer.getByText("investigation: question 0")).toBeVisible();
  await expect.element(pane).not.toBeInTheDocument();
  await childLink.click();
  await expect.element(pane.getByText("investigation: question 0")).toBeVisible();
  await expect.element(button("Open full screen")).not.toBeInTheDocument();
  expect(router.state.location.search).toEqual({ project });
});

it("keeps ordinary chat replies outside assistant bubbles", async () => {
  const thread = threadWithHistory("regular", 1);
  using _environment = installFakeEnvironment([thread]);
  const router = await assistantRouter(`/${ENVIRONMENT_ID}/${thread.id}`);
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot owns the router and translation provider.
    router: false,
    locale: false,
  });
  await expect.element(screen.getByText("Answer 0 for regular.")).toBeVisible();
  expect(screen.container.querySelector("[data-assistant-message-bubble]")).toBeNull();
});

it("jumps to the referenced prompt and cites just the selected reply text", async () => {
  const coordinator = threadWithHistory("thread:assistant:jump", 6);
  using _environment = installFakeEnvironment([coordinator]);
  const router = await assistantRouter(`/assistant?project=${encodeURIComponent(project)}`, {
    ...DEFAULT_CLIENT_SETTINGS.chatBubbleSkin,
    preset: "chalkboard-pup",
  });
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot owns the router and translation provider.
    router: false,
    locale: false,
  });
  const header = screen.getByRole("button", {
    name: `Jump to message: ${coordinator.id}: question 3`,
  });
  await expect.element(header).toBeVisible();
  const bubble = header.element().closest("[data-assistant-message-bubble]")!;
  expect(bubble.getAttribute("data-chat-bubble-skin")).toBe("chalkboard-pup");
  const source = bubble.querySelector("[data-assistant-citation-source]")!;
  expect(source.getAttribute("data-assistant-citation-source")).toBe(
    `${coordinator.id}-assistant-3`,
  );
  expect(source.contains(header.element())).toBe(false);
  const viewport = bubble.closest("[data-assistant-citation-viewport]")!;
  const prompt = viewport.querySelector(`[data-message-id="${coordinator.id}-user-3"]`)!;
  header.element().scrollIntoView({ block: "start" });
  await vi.waitFor(() =>
    expect(prompt.getBoundingClientRect().top).toBeLessThan(viewport.getBoundingClientRect().top),
  );
  await header.click();
  await vi.waitFor(() => {
    expect(prompt.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      viewport.getBoundingClientRect().top,
    );
  });
  await page.elementLocator(source.querySelector("p")!).dblClick({ position: { x: 10, y: 10 } });
  const cite = page.getByRole("button", { name: "Cite selection in composer" });
  expect(window.getSelection()?.toString().trim()).toBe("Answer");
  await cite.click();
  await vi.waitFor(() =>
    expect(
      screen.container.querySelector("[data-composer-citation-chip]")?.textContent?.trim(),
    ).toBe("Answer"),
  );
});

it("opens the child thread from a delegated wake reply", async () => {
  const coordinator = threadWithHistory("thread:assistant:delegate", 1);
  const child = threadWithHistory("reviewer", 1);
  const [question, answer] = coordinator.items;
  if (answer?.type !== "assistant_message") throw new Error("Expected a coordinator reply");
  using _environment = installFakeEnvironment([
    {
      ...coordinator,
      items: [
        question!,
        {
          ...answer,
          id: TurnItemId.make("notice"),
          type: "notification",
          source: {
            kind: "delegated_task",
            taskIds: [NodeId.make("review")],
            childThreadId: child.id,
          },
          outcome: "completed",
          summary: "Review finished",
        },
        { ...answer, ordinal: 2 },
      ],
    },
    { ...child, providerSubagentOf: coordinator.id },
  ]);
  const router = await assistantRouter(`/assistant?project=${encodeURIComponent(project)}`);
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot owns the router and translation provider.
    router: false,
    locale: false,
  });
  await screen.getByRole("button", { name: "Open Review finished" }).click();
  await expect
    .element(screen.getByTestId("side-thread-pane").getByText("reviewer: question 0"))
    .toBeVisible();
  expect(router.state.location.pathname).toBe("/assistant");
});

it("previews bubble skins for both roles in Appearance and resets them", async () => {
  using _environment = installFakeEnvironment([]);
  const router = await assistantRouter("/settings/appearance");
  await using _screen = await render(<AppRoot router={router} />, {
    // AppRoot owns the router and translation provider.
    router: false,
    locale: false,
  });
  await page.getByRole("button", { name: "Chalkboard pup" }).click();
  const preview = document.querySelector("[data-bubble-preview]")!;
  const user = page.getByRole("group", { name: "User", exact: true });
  const assistant = page.getByRole("group", { name: "Assistant", exact: true });
  const avatars = () => preview.querySelectorAll("[data-chat-avatar]");
  expect(avatars()).toHaveLength(2);
  const mascot = () => preview.querySelector("[data-chat-avatar=assistant] img");
  await assistant.getByRole("button", { name: "Provider", exact: true }).click();
  await vi.waitFor(() => expect(mascot()).toBeNull());
  await assistant.getByRole("button", { name: "Model Chibi" }).click();
  await vi.waitFor(() => expect(mascot()).not.toBeNull());
  await user.getByRole("textbox", { name: "Emoji or initials" }).fill("👩‍💻");
  await assistant.getByRole("button", { name: "Hide" }).click();
  await vi.waitFor(() => {
    expect(avatars()).toHaveLength(1);
    expect(preview.querySelector("[data-chat-avatar=user]")?.textContent).toBe("👩‍💻");
  });
  const skins = () =>
    Array.from(preview.querySelectorAll("[data-chat-bubble-skin]"), (el) =>
      el.getAttribute("data-chat-bubble-skin"),
    );
  await vi.waitFor(() => expect(skins()).toEqual(["chalkboard-pup", "chalkboard-pup"]));
  await page.getByRole("switch", { name: "Customize user and assistant separately" }).click();
  await page.getByRole("button", { name: "User", exact: true }).click();
  await page.getByRole("button", { name: "Classic QQ" }).click();
  await vi.waitFor(() => expect(skins()).toEqual(["classic-qq", "chalkboard-pup"]));
  expect(preview.querySelector("code")?.textContent).toBe("vp test");
  expect(preview.textContent).toContain("How do I run the tests?");
  await page.getByText("Customize bubbles").click();
  await page.getByRole("combobox", { name: "Corner sticker" }).click();
  await page.getByRole("option", { name: "Custom emoji" }).click();
  await page.getByRole("textbox", { name: "Custom emoji" }).fill("🌸");
  await vi.waitFor(() =>
    expect(preview.querySelector("[data-chat-bubble-skin=classic-qq]")?.textContent).toContain(
      "🌸",
    ),
  );
  const standard = page.getByRole("switch", { name: "Enable assistant bubbles in standard chats" });
  await standard.click();
  await expect.element(standard).toBeChecked();
  await page.getByRole("button", { name: "Reset to default", exact: true }).first().click();
  await vi.waitFor(() => expect(skins()).toEqual(["default", "default"]));
  await expect.element(standard).not.toBeChecked();
  expect(avatars()).toHaveLength(2);
  expect(preview.textContent).not.toContain("👩‍💻");
});

it("opens a bug from Assistant search in place of the coordinator", async () => {
  const bug = threadWithHistory("thread:bug:42", 1);
  const coordinator = threadWithHistory("thread:assistant:triage", 1);
  const resolved = threadWithHistory("thread:bug:43", 1);
  const archived = { ...threadWithHistory("thread:bug:44", 1), archived: true };
  using _environment = installFakeEnvironment([bug, resolved, archived, coordinator], {
    acceptCommands: true,
  });
  const card = {
    id: "bug42",
    title: "Checkout failure",
    meegleWorkItemId: "42",
    meegleStoryName: "Storefront",
    meegleUrl: "https://project.feishu.cn/bugs/42",
    columnStatus: "triaging",
    linkedThreads: [{ environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID, threadId: bug.id }],
  };
  const link = { ...card.linkedThreads[0]!, threadId: resolved.id };
  const cards = [
    card,
    {
      ...card,
      id: "bug43",
      title: "Old issue",
      columnStatus: "resolved",
      linkedThreads: [link, link],
    },
    {
      ...card,
      id: "bug44",
      title: "Archived issue",
      linkedThreads: [{ ...link, threadId: archived.id }],
    },
  ];
  const fetch = globalThis.fetch;
  using _bugs = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname !== "/api/jtao-bridge/bugs/events") return fetch(input, init);
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              "event: snapshot\ndata: " + JSON.stringify({ projects: [], cards }) + "\n\n",
            ),
          );
          request.signal.addEventListener("abort", () => controller.close(), { once: true });
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
  const router = await assistantRouter();
  await using screen = await render(<AppRoot router={router} />, { router: false, locale: false });
  const sidebar = screen.getByRole("navigation", { name: "Assistant" });
  await expectCoordinatorPrompt(coordinator.id);
  refreshArchivedThreadsForEnvironment(ENVIRONMENT_ID);
  const nested = sidebar.getByRole("button", { name: /#42 Checkout failure/ });
  const toggle = sidebar.getByRole("button", { name: "Sessions and work items in render" });
  await expect.element(nested).toBeVisible();
  await expect.element(sidebar.getByRole("heading", { name: "Bug triage" })).toBeVisible();
  const triage = sidebar.getByRole("button", { name: "Completed triage 2" });
  await expect.element(triage).toHaveAttribute("aria-expanded", "false");
  await triage.click();
  await expect.element(sidebar.getByRole("button", { name: /Old issue/ })).toBeVisible();
  await triage.click();
  expect(nested.element().getAttribute("data-sidebar-parent")).toBe(
    toggle.element().closest("[data-sidebar-row]")?.getAttribute("data-sidebar-row"),
  );
  await toggle.click();
  await expect.element(nested).not.toBeInTheDocument();
  await toggle.click();
  await expect.element(nested).toBeVisible();
  await sidebar.getByRole("combobox", { name: "Search threads" }).fill("Storefront");
  await expect.element(triage).toHaveAttribute("aria-expanded", "true");
  await sidebar.getByRole("button", { name: /Done\s*2/ }).click();
  await sidebar.getByRole("button", { name: /Old issue/ }).click();
  await expectCoordinatorPrompt(resolved.id);
  await sidebar.getByRole("button", { name: /Storefront.*Archived issue/ }).click();
  await expectCoordinatorPrompt(archived.id);
  const filter = sidebar.getByRole("combobox", { name: "Search threads" });
  await filter.fill("");
  await sidebar.getByRole("button", { name: "In progress" }).click();
  await expect.element(triage).toHaveAttribute("aria-expanded", "true");
  const archivedRow = sidebar.getByRole("button", { name: /Archived issue/ });
  await archivedRow.hover();
  await archivedRow.getByRole("button", { name: "Restore" }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.unarchive", threadId: archived.id }),
    ),
  );
  await sidebar.getByRole("button", { name: /Checkout failure/ }).click();
  await expectCoordinatorPrompt(bug.id);
  expect(router.state.location.pathname).toBe("/assistant");
  await expect
    .element(sidebar.getByRole("button", { name: "Bug investigations" }))
    .not.toBeInTheDocument();
  expect(router.state.location.search).toEqual({ env: ENVIRONMENT_ID, thread: bug.id });
  await expect.element(screen.getByRole("button", { name: "Bug details" })).toBeVisible();
  expect(document.querySelector('[data-message-id="thread:assistant:triage-user-0"]')).toBeNull();
  await nested.hover();
  await expect.element(nested.getByRole("button", { name: "Delete" })).toBeVisible();
  await nested.getByRole("button", { name: "Done" }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.archive", threadId: bug.id }),
    ),
  );
});

it("reads an archived coordinator from Done before restoring its project", async () => {
  const mutate = vi.fn(() => Effect.succeed(frontend));
  using _mutate = answerRpc(WS_METHODS.projectsMutate, mutate);
  const archived = { ...frontend, archivedAt: "2026-01-01T00:00:00Z" };
  const history = { ...threadWithHistory("thread:assistant:history", 1), projectId: frontend.id };
  using _environment = installFakeEnvironment(
    [history, threadWithHistory("thread:assistant:active", 1)],
    { extraProjects: [archived], acceptCommands: true },
  );
  const router = await assistantRouter();
  await using screen = await render(<AppRoot router={router} />, { router: false, locale: false });
  const sidebar = screen.getByRole("navigation", { name: "Assistant" });
  refreshArchivedThreadsForEnvironment(ENVIRONMENT_ID);
  await sidebar.getByRole("button", { name: /Done\s*1/ }).click();
  await sidebar.getByRole("button", { name: "Frontend" }).click();
  await expectCoordinatorPrompt(history.id);
  expect(mutate).not.toHaveBeenCalled();
  await sidebar.getByRole("button", { name: "Restore" }).click();
  await vi.waitFor(() =>
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ type: "project.update", projectId: frontend.id, archived: false }),
    ),
  );
});

it("opens a thread from the archive snapshot in the main pane and restores it", async () => {
  const history = { ...threadWithHistory("Archived notes", 1), archived: true };
  using _environment = installFakeEnvironment(
    [history, threadWithHistory("thread:assistant:current", 1)],
    { acceptCommands: true },
  );
  const router = await assistantRouter();
  await using screen = await render(<AppRoot router={router} />, { router: false, locale: false });
  await expectCoordinatorPrompt("thread:assistant:current");
  refreshArchivedThreadsForEnvironment(ENVIRONMENT_ID);
  const sidebar = screen.getByRole("navigation", { name: "Assistant" });
  await sidebar.getByRole("button", { name: /Done\s*1/ }).click();
  await sidebar.getByRole("button", { name: history.title }).click();
  await expectCoordinatorPrompt(history.id);
  await sidebar.getByRole("button", { name: "Restore" }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.unarchive", threadId: history.id }),
    ),
  );
  await vi.waitFor(() =>
    expect(router.state.location.search).toEqual({
      project,
      env: ENVIRONMENT_ID,
      thread: history.id,
    }),
  );
});
