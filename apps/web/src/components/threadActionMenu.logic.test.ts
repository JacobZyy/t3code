import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  isThreadActionAllowedForThread,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

it.each(["thread:assistant:project", "thread:bug:42", "normal"])(
  "guards permanent clear for %s",
  (id) => {
    for (const isRunning of [false, true]) {
      const state = { ...baseState, threadId: ThreadId.make(id), isRunning, confirmsDelete: true };
      for (const items of [buildThreadActionMenuItems(state), buildSidebarThreadMenuItems(state)]) {
        expect(items.find((item) => item.id === "clear-thread")).toMatchObject({
          destructive: true,
          disabled: isRunning,
        });
      }
    }
  },
);
describe("buildThreadActionMenuItems", () => {
  it("keeps coordinator history and locks clear while running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      threadId: ThreadId.make("thread:assistant:project"),
      canClearContext: true,
      isRunning: true,
    });
    expect(items.map((item) => item.id)).not.toContain("delete");
    expect(items.map((item) => item.id)).not.toContain("archive");
    expect(items.find((item) => item.id === "clear-context")?.disabled).toBe(true);
  });
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "clear-thread",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "clear-thread",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("omits archive and delete for assistant coordinator threads via the shared predicate", () => {
    const coordinatorId = ThreadId.make("thread:assistant:project");
    expect(isThreadActionAllowedForThread(coordinatorId, "archive")).toBe(false);
    expect(isThreadActionAllowedForThread(coordinatorId, "delete")).toBe(false);
    expect(isThreadActionAllowedForThread(coordinatorId, "clear-context")).toBe(true);
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      threadId: coordinatorId,
      confirmsDelete: true,
    });
    expect(items.map((item) => item.id)).not.toContain("archive");
    expect(items.map((item) => item.id)).not.toContain("delete");
  });

  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "clear-thread",
      "archive",
      "delete",
    ]);
  });
});
