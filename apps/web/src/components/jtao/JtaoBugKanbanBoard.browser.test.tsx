import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { JtaoBugKanbanBoard } from "./JtaoBugKanbanBoard";
import type { BugCard, BugOverviewSnapshot } from "./bugTypes";

vi.mock("./useT3JtaoBridge", () => ({ useStartBugThread: () => async () => {} }));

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

it("opens confirmation on drop and resets the chat reply opt-in after cancellation", async () => {
  await page.viewport(1440, 800);
  let card = BUG;
  const snapshot = (): BugOverviewSnapshot => ({
    generatedAt: card.updatedAt,
    cards: [card],
    projects: [],
    counts: {
      total: 1,
      triaging: 0,
      fixing: 0,
      needsHuman: 0,
      outOfScope: 0,
      pendingVerify: Number(card.columnStatus === "pending_verify"),
      resolved: Number(card.columnStatus === "resolved"),
    },
    health: {
      ok: true,
      version: "test",
      lark: { mode: "lark_cli", connected: true, ready: true, error: "" },
      meegle: { authenticated: true, lastSyncAt: "", error: "" },
      jtao: { available: true, binaryPath: "" },
    },
  });
  const resolve = vi.fn((req: Request) => req.json());
  const nativeFetch = globalThis.fetch;
  using _fetch = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    switch (new URL(request.url).pathname) {
      case "/api/jtao-bridge/bugs/events":
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  `event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`,
                ),
              );
              request.signal.addEventListener("abort", () => controller.close(), { once: true });
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      case "/api/jtao-bridge/bugs/overview":
        return Response.json(snapshot());
      case "/api/jtao-bridge/bugs/resolve":
        await resolve(request);
        card = { ...card, columnStatus: "resolved", externalSyncStatus: "synced" };
        return Response.json(card);
      default:
        return nativeFetch(input, init);
    }
  });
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
