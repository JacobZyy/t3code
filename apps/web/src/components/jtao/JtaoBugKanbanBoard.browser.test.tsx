import { useLocation } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { AppSidebarLayout } from "../AppSidebarLayout";
import { startMainAppLocationTracking } from "../sidebar/mainAppLocation";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { JtaoBugKanbanBoard } from "./JtaoBugKanbanBoard";
import type {
  BotRegistrationStatus,
  BugBridgeConfig,
  BugBridgeHealth,
  BugCard,
  BugOverviewSnapshot,
} from "./bugTypes";
import { parseJtaoRouteSearch } from "./routeState";

vi.mock("../Sidebar", () => ({ default: () => null }));
vi.mock("./useT3JtaoBridge", () => ({
  useActiveSessionRepoContext: () => ({
    project: null,
    projectKey: null,
    matchedWorkspacePaths: [],
  }),
  useStartBugThread: () => async () => {},
  useStartWorkItemThread: () => async () => {},
}));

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

const LARK_HEALTH: BugBridgeHealth["lark"] = {
  mode: "lark_cli",
  connected: true,
  ready: true,
  error: "",
  appId: "",
  hasCredentials: false,
};

function bugSnapshot(cards: readonly BugCard[], lark = LARK_HEALTH): BugOverviewSnapshot {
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
      meegle: { authenticated: true, lastSyncAt: "", error: "" },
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
  onResolve?: (request: Request) => Promise<Response>,
) {
  const nativeFetch = globalThis.fetch;
  return stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    switch (new URL(request.url).pathname) {
      case "/api/jtao-bridge/bugs/events":
        return bugEvents(request, snapshot());
      case "/api/jtao-bridge/bugs/overview":
        return Response.json(snapshot());
      case "/api/jtao-bridge/bugs/resolve":
        return onResolve?.(request) ?? nativeFetch(input, init);
      default:
        return nativeFetch(input, init);
    }
  });
}

it("opens confirmation on drop and resets the chat reply opt-in after cancellation", async () => {
  await page.viewport(1440, 800);
  let card = BUG;
  const resolve = vi.fn((req: Request) => req.json());
  using _fetch = stubBugRequests(
    () => bugSnapshot([card]),
    async (request) => {
      await resolve(request);
      card = { ...card, columnStatus: "resolved", externalSyncStatus: "synced" };
      return Response.json(card);
    },
  );
  const container = document.createElement("div");
  container.className = "flex h-dvh flex-col";
  await using screen = await render(<JtaoBugKanbanBoard focusedBugId={undefined} canOperate />, {
    container,
  });
  const pending = screen.getByRole("region", { name: "Awaiting my retest" });
  const resolved = screen.getByRole("region", { name: "Resolved (synced to Feishu)" });
  const dialog = page.getByRole("dialog", { name: "Resolve Feishu bug" });
  const reply = dialog.getByRole("switch", { name: "Reply in the Feishu group" });
  const reason = dialog.getByRole("textbox", { name: "Resolution reason" });

  await pending.getByRole("button", { name: "Move bug" }).hover();
  await commands.pointerDown();
  await pending.getByRole("heading", { name: "Awaiting my retest" }).hover();
  await resolved.hover();
  await commands.pointerUp();
  await expect.element(dialog).toBeVisible();
  await expect.element(reason).toHaveValue(BUG.resolutionReasonDraft);
  await expect.element(reply).not.toBeChecked();
  await reply.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(resolve).not.toHaveBeenCalled();
  await expect.element(pending.getByText(BUG.title)).toBeVisible();

  await pending.getByRole("button", { name: "Resolve" }).click();
  await expect.element(reply).not.toBeChecked();
  await reason.fill("Retested checkout. The address edit keeps the selected variant.");
  await dialog.getByRole("button", { name: "Confirm resolution" }).click();
  await expect.element(resolved.getByText(BUG.title)).toBeVisible();
  expect(resolve).toHaveBeenCalledExactlyOnceWith(expect.any(Request));
  await expect(resolve.mock.results[0]?.value).resolves.toEqual({
    bugId: BUG.id,
    resolutionReason: "Retested checkout. The address edit keeps the selected variant.",
    replyInChat: false,
  });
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
  const needsInput = {
    ...BUG,
    id: "bug-profile",
    title: "Profile name is clipped",
    columnStatus: "needs_human",
  } satisfies BugCard;
  using _fetch = stubBugRequests(() => bugSnapshot([BUG, needsInput]));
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
  const sidebar = screen.getByRole("navigation", { name: "Feishu Bug Governance" });
  const bugRow = sidebar.getByRole("button", { name: BUG.title });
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

  const retest = sidebar.getByRole("button", { name: "Awaiting my retest 1" });
  await retest.click();
  await expect
    .element(sidebar.getByRole("button", { name: needsInput.title }))
    .not.toBeInTheDocument();
  const search = sidebar.getByRole("searchbox", { name: "Search bugs" });
  await search.fill("profile");
  await expect.element(sidebar.getByText("No matching bugs")).toBeVisible();
  await search.fill(BUG.id);
  await bugRow.click();
  await expect.element(bugRow).toHaveAttribute("aria-current", "location");
  await expect.element(bugHeading).toHaveFocus();
  expect(router.state.location.search).toEqual({ mode: "bugs", bug: BUG.id });

  await act(() => router.navigate({ to: "/settings" }));
  await expect.element(bugs).toHaveAttribute("aria-pressed", "true");
  await workItems.click();
  await expect.element(workItems).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByTestId("jtao-sidebar")).toBeVisible();
  expect(router.state.location.href).toBe("/jtao");

  await home.click();
  await expect.element(home).toHaveAttribute("aria-pressed", "true");
  await bugs.click();
  await expect.element(bugRow).toHaveAttribute("aria-current", "location");
  expect(router.state.location.search).toEqual({ mode: "bugs", bug: BUG.id });
  await sidebar.getByRole("button", { name: "Bug board" }).click();
  await expect.element(bugRow).not.toHaveAttribute("aria-current");
  expect(router.state.location.href).toBe("/jtao?mode=bugs");
  await expect.element(screen.locator.getByRole("region")).toHaveLength(6);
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
