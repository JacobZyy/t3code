import "~/index.css";
import {
  EnvironmentId,
  MessageId,
  TurnItemId,
  RunId,
  TopicId,
  ThreadId,
  type OrchestrationV2TopicCapsule,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useForgetTopicState, type ForgetTopicCommands } from "../chat/ForgetTopicConfirmBanner";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ActiveTopicStrip, TopicCapsuleHeader } from "./ActiveTopicStrip";
import { runTarget } from "./relatedConversation";
import { canReplyToConversation, ConversationToolbar } from "./RelatedConversationPanel";

const threadId = ThreadId.make("thread-test");
const runId = RunId.make("current");
it("hides inactive topics and opens overflow topics including excluded ones", async () => {
  const onOpen = vi.fn();
  function topic(
    title: string,
    status: OrchestrationV2TopicCapsule["status"],
  ): OrchestrationV2TopicCapsule {
    return {
      id: TopicId.make("topic:" + title),
      threadId,
      title,
      status,
      latestRunOrdinal: 1,
      updatedAtMs: 1,
      workItemIds: [],
      bugIds: [],
      childThreadIds: [],
      anchorItemIds: [],
      evidenceRefs: [],
    };
  }
  const hidden = topic("Hidden", "excluded");
  const show = (topics: OrchestrationV2TopicCapsule[]) => (
    <div style={{ width: 220 }}>
      <ActiveTopicStrip topics={topics} onOpen={onOpen} />
    </div>
  );
  await using screen = await render(show([hidden]));
  await screen.getByRole("button", { name: "+1" }).click();
  await page.getByText("Hidden").click();
  expect(onOpen).toHaveBeenCalledWith(hidden);
  const active = topic("ActiveTopicTitle", "active");
  await screen.rerender(show([hidden, topic("DeferredTopicTitle", "deferred"), active]));
  await screen.getByRole("button", { name: active.title }).click();
  expect(onOpen).toHaveBeenCalledWith(active);
  await screen.getByRole("button", { name: "+2" }).click();
  await page.getByText("Hidden").click();
  expect(onOpen).toHaveBeenLastCalledWith(hidden);
  const onChange = vi.fn();
  const onLink = vi.fn();
  await screen.rerender(
    <TopicCapsuleHeader
      topic={{ ...hidden, summary: hidden.title, decisions: ["Decision"], workItemIds: ["W1"] }}
      onLink={onLink}
      onChange={onChange}
      busy={false}
    />,
  );
  await expect.element(screen.getByText("Decision")).toBeVisible();
  await screen.getByRole("button", { name: "Work item W1" }).click();
  expect(onLink).toHaveBeenCalledWith({ workItem: "W1" });
  await screen.getByRole("button", { name: "Change status" }).click();
  await page.getByRole("menuitem", { name: "Active" }).click();
  expect(onChange).toHaveBeenCalledWith("active");
});

function conversationSlice(excluded: boolean) {
  return {
    hasMissingReferences: false,
    truncated: true,
    turnItems: [],
    runs: [],
    latestReplyTarget: {
      id: TurnItemId.make("old"),
      messageId: MessageId.make("old"),
      runId,
      type: "assistant_message" as const,
      text: "old quote",
    },
    anchors: [{ entryId: "e", runId }],
    totalRunCount: 2,
    eligibleRunIds: [runId],
    currentContextExcludedCount: Number(excluded),
    currentContextActiveCount: Number(!excluded),
    clearedHistoryRunCount: 1,
    contextBoundaryOrdinal: 2,
    bodyTruncated: true,
    hasMoreEarlier: true,
    nextBeforeRunOrdinal: 2,
  };
}
it("blocks automatic quotes through exclusion and the subsequent reload", () => {
  const target = runTarget(runId, "task");
  const stale = conversationSlice(false);
  const ready = { canSend: true, failed: false, saving: false, loading: false };
  expect(canReplyToConversation(target, stale, { ...ready, saving: true })).toBe(false);
  expect(canReplyToConversation(target, stale, { ...ready, loading: true })).toBe(false);
  expect(canReplyToConversation(target, stale, ready)).toBe(true);
  expect(canReplyToConversation(target, conversationSlice(true), ready)).toBe(false);
});

it("pages an omitted body and changes only eligible turns with exact undo", async () => {
  const dispatch = vi
    .fn<ForgetTopicCommands["setRuns"]>()
    .mockResolvedValue(AsyncResult.success({ sequence: 2, changedRunIds: [runId] }));
  const toast = vi.fn<ForgetTopicCommands["addToast"]>();
  const locate = vi.fn();
  const loadEarlier = vi.fn();
  function Harness({ excluded }: { excluded: boolean }) {
    const { setExcluded } = useForgetTopicState(
      { threadId, environmentId: EnvironmentId.make("local") },
      "test",
      { setRuns: dispatch, match: vi.fn(), addToast: toast },
    );
    const latest = conversationSlice(excluded);
    return (
      <ConversationToolbar
        slice={latest}
        anchor={latest.anchors[0]}
        split
        locate={locate}
        busy={false}
        loading={false}
        loadEarlier={() => loadEarlier(latest.nextBeforeRunOrdinal)}
        change={(ids, value, expandReplyChain) =>
          void setExcluded(ids, value, { expandReplyChain })
        }
      />
    );
  }
  await using screen = await render(<Harness excluded={false} />);
  await screen.getByRole("button", { name: "Locate in main chat" }).click();
  expect(locate).toHaveBeenCalledWith("e", runId);
  await screen.getByRole("button", { name: "Load earlier messages" }).click();
  expect(loadEarlier).toHaveBeenCalledWith(2);
  await screen.getByRole("button", { name: "Exclude chain (1)" }).click();
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      input: { threadId, runIds: [runId], excluded: true, expandReplyChain: true },
    }),
  );
  await screen.rerender(<Harness excluded />);
  await screen.getByRole("button", { name: "Restore chain (1)" }).click();
  expect(dispatch).toHaveBeenLastCalledWith(
    expect.objectContaining({
      input: { threadId, runIds: [runId], excluded: false, expandReplyChain: true },
    }),
  );
  toast.mock.calls.at(-1)![0].actionProps.onClick();
  expect(dispatch).toHaveBeenLastCalledWith(
    expect.objectContaining({
      input: { threadId, runIds: [runId], excluded: false, expandReplyChain: false },
    }),
  );
});
