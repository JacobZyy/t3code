import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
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

it("launches independent tasks and opens their native chats from the assistant", async () => {
  await page.viewport(1400, 900);
  const archived = {
    id: ProjectId.make("old"),
    title: "Legacy",
    archivedAt: "2026-01-01T00:00:00Z",
  };
  const threads = [threadWithHistory("original", 1)];
  using _environment = installFakeEnvironment(threads, {
    extraProjects: [archived, { id: ProjectId.make("second"), title: "Frontend" }],
    acceptCommands: true,
  });
  const launches: OrchestrationV2ThreadLaunchInput[] = [];
  const gate = Promise.withResolvers<void>();
  using _launch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: OrchestrationV2ThreadLaunchInput) => {
      launches.push(input);
      // The server can serve the thread's detail before the shell lists it.
      threads.push({
        ...threadWithHistory(input.threadId!, 1),
        title: input.title,
        olderSettled: true,
      });
      return Effect.promise(() => gate.promise).pipe(Effect.as({ threadId: input.threadId }));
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
  await expect.element(screen.getByRole("heading", { name: "Global Inbox" })).toBeVisible();
  await expect.element(button("Legacy")).not.toBeInTheDocument();
  await button(/Archived/).click();
  await expect.element(button("Legacy")).toBeVisible();
  const disclosure = button("Local sessions in render");
  await expect.element(disclosure).toHaveTextContent("1");
  await expect.element(button(/Thread original/)).not.toBeInTheDocument();
  await disclosure.click();
  await button(/Thread original/).click();
  const project = scopedProjectKey({ environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID });
  const drawer = screen.getByRole("complementary");
  await expect.element(drawer.getByText("original: question 0")).toBeVisible();
  expect(router.state.location.search).toMatchObject({
    project,
    env: ENVIRONMENT_ID,
    thread: "original",
  });
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(drawer).not.toBeInTheDocument();
  expect(router.state.location.search).toEqual({ project });
  await disclosure.click();
  await button("Global Inbox").click();
  await button("render").click();
  const input = screen.getByRole("textbox", { name: "Message Assistant" });
  await input.fill("Check the sidebar");
  await userEvent.keyboard("{Enter}");
  await expect.element(input).toHaveValue("");
  await input.fill("Review");
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}navigation{Enter}");
  await vi.waitFor(() => expect(launches).toHaveLength(2));
  expect(launches.map((request) => [request.projectId, request.initialMessage?.text])).toEqual([
    [PROJECT_ID, "Check the sidebar"],
    [PROJECT_ID, "Review\nnavigation"],
  ]);
  const first = launches[0]!.threadId!;
  expect(first).toBeTruthy();
  expect(launches[1]!.threadId).not.toBe(first);
  gate.resolve();
  const log = screen.getByRole("log");
  await log.getByRole("button", { name: /Check the sidebar/ }).click();
  await expect.element(drawer.getByTestId("composer-editor")).toBeVisible();
  await expect.element(drawer.getByText(`${first}: question 0`)).toBeVisible();
  await expect.element(input).toBeVisible();
  await expect.element(log.getByText("Thread completed").first()).toBeVisible();
  const followUp = log
    .getByRole("group", { name: "Check the sidebar" })
    .first()
    .getByRole("button", { name: "Follow up" });
  await followUp.click();
  await button("Start a new task").click();
  await expect.element(button("Start a new task")).not.toBeInTheDocument();
  await followUp.click();
  await expect.element(button("Start a new task")).toBeVisible();
  await input.fill("Check dark mode too");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        threadId: first,
        text: "Check dark mode too",
      }),
    ),
  );
  await button("Open full screen").click();
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first}`),
  );
  await screen.getByTestId("nav-rail-assistant").click();
  await expect.element(drawer.getByTestId("composer-editor")).toBeVisible();
  expect(router.state.location.search).toEqual({ project, env: ENVIRONMENT_ID, thread: first });

  await button("Global Inbox").click();
  await expect.element(drawer).not.toBeInTheDocument();
  await input.fill("Check routing");
  await expect.element(button("Send message")).toBeDisabled();
  await screen.getByRole("combobox", { name: "Choose a project" }).click();
  await expect.element(page.getByRole("option", { name: "Legacy" })).not.toBeInTheDocument();
  await page.getByRole("option", { name: "Frontend" }).click();
  await button("Send message").click();
  await vi.waitFor(() =>
    expect(launches.at(-1)).toMatchObject({
      projectId: "second",
      initialMessage: { text: "Check routing" },
    }),
  );
  await expect.element(log.getByRole("button", { name: /Check routing/ })).toBeVisible();
  await expect
    .element(log.getByRole("button", { name: /Check the sidebar/ }))
    .not.toBeInTheDocument();
});
