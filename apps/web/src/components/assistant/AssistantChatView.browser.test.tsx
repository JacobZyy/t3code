import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2ThreadLaunchError,
  ProjectId,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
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
import { render } from "../../../test/render";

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

it("promotes one coordinator per project, resumes it from the Inbox and opens child links in place", async () => {
  await page.viewport(1400, 900);
  const archived = {
    id: ProjectId.make("old"),
    title: "Legacy",
    archivedAt: "2026-01-01T00:00:00Z",
  };
  const options = {
    extraProjects: [archived, { id: ProjectId.make("second"), title: "Frontend" }],
    acceptCommands: true,
  };
  const original = threadWithHistory("original", 1);
  using _environment = installFakeEnvironment([original], options);
  const projectRef = { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID };
  const project = scopedProjectKey(projectRef);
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
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/assistant"] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot owns the router and translation provider.
    router: false,
    locale: false,
  });

  const button = (name: string | RegExp) => screen.getByRole("button", { name, exact: true });
  const editor = screen.getByTestId("composer-editor");
  const picker = screen.getByRole("combobox", { name: "Choose a project" });
  await expect.element(screen.getByRole("heading", { name: "Global Inbox" })).toBeVisible();
  await expect.element(picker).toBeEnabled();
  await expect.element(button("Legacy")).not.toBeInTheDocument();
  await button(/Archived/).click();
  await expect.element(button("Legacy")).toBeVisible();
  await picker.click();
  await expect.element(page.getByRole("option", { name: "Legacy" })).not.toBeInTheDocument();
  await page.getByRole("option", { name: "render" }).click();
  await editor.click();
  await cdp().send("Input.insertText", { text: "Check the sidebar" });
  await expect.element(editor).toHaveTextContent("Check the sidebar");
  await button("Frontend").click();
  await expect.element(screen.getByRole("heading", { name: "Frontend" })).toBeVisible();
  await expect.element(editor).toBeVisible();
  expect(editor.element().textContent).toBe("");
  expect(
    store.getDraftSessionByProjectRef({
      environmentId: ENVIRONMENT_ID,
      projectId: ProjectId.make("second"),
    }),
  ).toBeNull();
  await button("render").click();
  await expect.element(editor).toHaveTextContent("Check the sidebar");
  expect(store.getDraftSessionByProjectRef(projectRef)?.draftId).toBe(ordinary);
  expect(store.getDraftSessionByLogicalProjectKey(project)?.draftId).toBe(ordinary);

  const disclosure = button("Local sessions in render");
  await expect.element(disclosure).toHaveTextContent("1");
  await expect.element(button(/Thread original/)).not.toBeInTheDocument();
  await disclosure.click();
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
  await expect.element(screen.getByText(`${id}: question 0`)).toBeVisible();
  await expect.element(disclosure).toHaveTextContent("2");
  await disclosure.click();
  await expect.element(button(/Thread investigation/)).toBeVisible();
  await expect.element(button(/My coordinator/)).not.toBeInTheDocument();

  await button("Global Inbox").click();
  await picker.click();
  await page.getByRole("option", { name: "render" }).click();
  await expect.element(screen.getByText(`${id}: question 0`)).toBeVisible();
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
  await expect.element(screen.getByText(`${id}: question 0`)).toBeVisible();
  expect(router.state.location.search).toEqual({ inboxProject: project });

  const childLink = screen.getByRole("link", { name: "Thread, Thread investigation" });
  const pane = screen.getByTestId("side-thread-pane");
  await childLink.click();
  await expect.element(pane.getByText("investigation: question 0")).toBeVisible();
  await expect.element(screen.getByText(`${id}: question 0`)).toBeVisible();
  expect(router.state.location.pathname).toBe("/assistant");
  await disclosure.click();
  await button(/Thread investigation/)
    .first()
    .click();
  await expect.element(drawer.getByText("investigation: question 0")).toBeVisible();
  await expect.element(pane).not.toBeInTheDocument();
  await childLink.click();
  await expect.element(pane.getByText("investigation: question 0")).toBeVisible();
  await expect.element(button("Open full screen")).not.toBeInTheDocument();
  expect(router.state.location.search).toEqual({ project });
});
