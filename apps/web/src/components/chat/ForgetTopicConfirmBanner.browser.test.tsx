import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useForgetTopicState, type ForgetTopicCommands } from "./ForgetTopicConfirmBanner";

const ref = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};

type HarnessApi = Pick<ReturnType<typeof useForgetTopicState>, "forgetTopic" | "setExcluded">;

function Harness({
  stalenessKey,
  commands,
  onReady,
}: {
  stalenessKey: string;
  commands: ForgetTopicCommands;
  onReady: (api: HarnessApi) => void;
}) {
  const api = useForgetTopicState(ref, stalenessKey, commands);
  onReady({ forgetTopic: api.forgetTopic, setExcluded: api.setExcluded });
  return <div>{api.banner}</div>;
}

describe("useForgetTopicState", () => {
  it("reverts only changedRunIds on Undo after partial concurrent exclusion and skips toast on no-op", async () => {
    const r1 = RunId.make("run-1");
    const r2 = RunId.make("run-2");
    const r3 = RunId.make("run-3");
    const match = vi.fn<ForgetTopicCommands["match"]>().mockResolvedValue(
      AsyncResult.success({
        source: "llm" as const,
        runIds: [r1, r2, r3],
        chains: { "run-1": [r1, r2, r3] },
        candidates: [
          {
            runId: r1,
            ordinal: 1,
            user: "topic one",
            assistant: "reply one",
            matched: true,
            reason: "matched",
            chainId: "run-1",
            chainSize: 3,
          },
          {
            runId: r2,
            ordinal: 2,
            user: "topic two",
            assistant: "reply two",
            matched: false,
            reason: null,
            chainId: "run-1",
            chainSize: 3,
          },
          {
            runId: r3,
            ordinal: 3,
            user: "topic three",
            assistant: "reply three",
            matched: false,
            reason: null,
            chainId: "run-1",
            chainSize: 3,
          },
        ],
      }),
    );
    // Simulate r2 already excluded by another client concurrently: server only changed r1 and r3.
    const setRuns = vi
      .fn<ForgetTopicCommands["setRuns"]>()
      .mockResolvedValueOnce(AsyncResult.success({ sequence: 10, changedRunIds: [r1, r3] }))
      .mockResolvedValueOnce(AsyncResult.success({ sequence: 11, changedRunIds: [r1, r3] }))
      .mockResolvedValueOnce(AsyncResult.success({ sequence: 12, changedRunIds: [] }));
    const addToast = vi.fn<ForgetTopicCommands["addToast"]>();
    const commands: ForgetTopicCommands = { match, setRuns, addToast };

    let latestApi!: HarnessApi;
    await using screen = await render(
      <Harness
        stalenessKey="thread-1:1:0"
        commands={commands}
        onReady={(api) => (latestApi = api)}
      />,
    );

    await latestApi.forgetTopic("topic");
    await expect.element(screen.getByRole("button", { name: "Exclude 3 turns" })).toBeVisible();
    await screen.getByRole("button", { name: "Exclude 3 turns" }).click();

    expect(setRuns).toHaveBeenCalledWith({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runIds: [r1, r2, r3], excluded: true },
    });
    expect(addToast).toHaveBeenCalledTimes(1);
    const toast = addToast.mock.calls[0]![0];
    expect(toast.title).toBe("2 turns excluded from context");
    expect(toast.actionProps.children).toBe("Undo");
    toast.actionProps.onClick();

    // Undo restores ONLY [r1, r3], preserving the concurrent exclusion of r2.
    expect(setRuns).toHaveBeenLastCalledWith({
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        runIds: [r1, r3],
        excluded: false,
        expandReplyChain: false,
      },
    });

    // Direct reply-chain exclusion when everything was already excluded emits no Undo toast.
    await latestApi.setExcluded([r1, r2], true);
    expect(addToast).toHaveBeenCalledTimes(1);
  });

  it("shows an Undo toast on direct chain exclusion reverting only changedRunIds", async () => {
    const r1 = RunId.make("run-1");
    const r2 = RunId.make("run-2");
    const setRuns = vi
      .fn<ForgetTopicCommands["setRuns"]>()
      .mockResolvedValueOnce(AsyncResult.success({ sequence: 20, changedRunIds: [r2] }))
      .mockResolvedValueOnce(AsyncResult.success({ sequence: 21, changedRunIds: [r2] }));
    const addToast = vi.fn<ForgetTopicCommands["addToast"]>();
    const commands: ForgetTopicCommands = {
      match: vi.fn<ForgetTopicCommands["match"]>(),
      setRuns,
      addToast,
    };

    let latestApi!: HarnessApi;
    await using _screen = await render(
      <Harness
        stalenessKey="thread-1:1:0"
        commands={commands}
        onReady={(api) => (latestApi = api)}
      />,
    );

    await latestApi.setExcluded([r1], true, { expandReplyChain: true });
    expect(setRuns).toHaveBeenCalledWith({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runIds: [r1], excluded: true, expandReplyChain: true },
    });
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0]![0].title).toBe("1 turn excluded from context");
    addToast.mock.calls[0]![0].actionProps.onClick();
    expect(setRuns).toHaveBeenLastCalledWith({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runIds: [r2], excluded: false, expandReplyChain: false },
    });
  });

  it("dismisses an open review banner when contextRevision changes", async () => {
    const r1 = RunId.make("run-1");
    const commands: ForgetTopicCommands = {
      match: vi.fn<ForgetTopicCommands["match"]>().mockResolvedValue(
        AsyncResult.success({
          source: "keyword_fallback" as const,
          runIds: [r1],
          chains: {},
          candidates: [
            {
              runId: r1,
              ordinal: 1,
              user: "hello",
              assistant: "world",
              matched: true,
              reason: "hello",
              chainSize: 1,
            },
          ],
        }),
      ),
      setRuns: vi.fn<ForgetTopicCommands["setRuns"]>(),
      addToast: vi.fn<ForgetTopicCommands["addToast"]>(),
    };

    let latestApi!: HarnessApi;
    await using screen = await render(
      <Harness
        stalenessKey="thread-1:1:0"
        commands={commands}
        onReady={(api) => (latestApi = api)}
      />,
    );

    await latestApi.forgetTopic("hello");
    await expect.element(screen.getByRole("button", { name: "Exclude 1 turn" })).toBeVisible();

    await screen.rerender(
      <Harness
        stalenessKey="thread-1:1:1"
        commands={commands}
        onReady={(api) => (latestApi = api)}
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Exclude 1 turn" }))
      .not.toBeInTheDocument();
  });

  it("allows review of all 100 previews and never submits omitted or deselected turns", async () => {
    const total = 150;
    const previewCount = 100;
    const omittedCount = total - previewCount;
    const allRunIds = Array.from({ length: total }, (_, index) => RunId.make(`run-${index + 1}`));
    const previewRunIds = allRunIds.slice(omittedCount);
    const submitted = previewRunIds.slice(0, -1);
    // Older servers may still send IDs beyond the preview limit.
    const match = vi.fn<ForgetTopicCommands["match"]>().mockResolvedValue(
      AsyncResult.success({
        source: "keyword_fallback" as const,
        runIds: allRunIds,
        chains: { "run-1": allRunIds },
        omittedPreviewCount: omittedCount,
        candidates: previewRunIds.map((runId, index) => ({
          runId,
          ordinal: omittedCount + index + 1,
          user: `turn prompt ${omittedCount + index + 1}`,
          assistant: `turn reply ${omittedCount + index + 1}`,
          matched: index === previewCount - 1,
          reason: index === previewCount - 1 ? "topic" : null,
          chainId: "run-1",
          chainSize: total,
        })),
      }),
    );
    const setRuns = vi
      .fn<ForgetTopicCommands["setRuns"]>()
      .mockResolvedValueOnce(AsyncResult.success({ sequence: 30, changedRunIds: submitted }));
    const addToast = vi.fn<ForgetTopicCommands["addToast"]>();
    const commands: ForgetTopicCommands = { match, setRuns, addToast };

    let latestApi!: HarnessApi;
    await using screen = await render(
      <Harness
        stalenessKey="thread-1:1:0"
        commands={commands}
        onReady={(api) => (latestApi = api)}
      />,
    );

    await latestApi.forgetTopic("topic");
    await expect.element(screen.getByRole("button", { name: "Exclude 100 turns" })).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Only the first 100 matching turns are included. Run /forget again to search the remaining turns (50 omitted).",
        ),
      )
      .toBeVisible();

    // Initial checklist DOM is strictly bounded to PAGE_SIZE = 25 checkboxes.
    expect(screen.getByRole("checkbox").all()).toHaveLength(25);
    await screen.getByRole("button", { name: "Show more" }).click();
    expect(screen.getByRole("checkbox").all()).toHaveLength(50);

    await screen.getByRole("button", { name: "Show more" }).click();
    await screen.getByRole("button", { name: "Show more" }).click();
    expect(screen.getByRole("checkbox").all()).toHaveLength(100);
    await screen.getByRole("checkbox").last().click();
    await screen.getByRole("button", { name: "Exclude 99 turns" }).click();
    expect(setRuns).toHaveBeenCalledWith({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runIds: submitted, excluded: true },
    });
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0]![0].title).toBe("99 turns excluded from context");
  });
});
