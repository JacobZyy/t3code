import { it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  RunId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import {
  fromRunner,
  decodeJsonReply,
  type Runner,
} from "@t3tools/provider-core/server/textGenerationOperations";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { assert } from "vite-plus/test";
import { matchCandidates } from "./ContextTopicMatcher.ts";
import type { ProjectRow } from "./ProjectStore.ts";

const id = (ordinal: number) => RunId.make("run-" + ordinal);
const projection = {
  thread: { projectId: ProjectId.make("project"), contextClearedAfterRunOrdinal: 1 },
  runs: [1, 2, 3, 4, 5, 6].map((ordinal) => ({
    id: id(ordinal),
    ordinal,
    userMessageId: "message-" + ordinal,
    status: ordinal === 2 ? "rolled_back" : "completed",
    excludedFromContext: ordinal === 3,
    manualContinuationOfRunId: ordinal === 5 ? id(4) : undefined,
  })),
  turnItems: [1, 2, 3, 4, 5, 6].map((n) => ({
    id: "item-" + n,
    type: n === 4 ? "assistant_message" : "user_message",
    runId: id(n),
    text: n === 5 ? "continue" : n === 6 ? "unrelated" : "修复登录故障  Cache " + "x".repeat(300),
  })),
  messages: [],
} as unknown as OrchestrationV2ThreadProjection;
function generator(run: Runner) {
  return {
    settings: Effect.succeed({
      ...DEFAULT_SERVER_SETTINGS,
      threadTitleModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
    }),
    getProject: () => Effect.succeedSome({ workspaceRoot: "/project" } as ProjectRow),
    textGeneration: fromRunner("test", run),
  };
}

it.effect("validates model matches against eligible runs and expands continuations", () =>
  Effect.gen(function* () {
    const result = yield* matchCandidates(
      projection,
      "authentication",
      generator((request) => {
        assert.equal(request.operation, "matchContextTopic");
        assert.isFalse(request.prompt.includes("run-3"));
        assert.isFalse(request.prompt.includes("x".repeat(261)));
        return decodeJsonReply(
          request,
          "test",
          JSON.stringify({
            matches: [
              { runId: id(4), reason: "login" },
              { runId: id(3), reason: "excluded" },
            ],
          }),
        );
      }),
    );
    assert.equal(result.source, "llm");
    assert.deepEqual(
      result.candidates.map((c) => c.runId),
      [id(4), id(5), id(6)],
    );
    assert.equal(result.candidates[0]?.reason, "login");
    assert.equal(result.candidates[0]?.chainSize, 2);
    assert.isDefined(result.candidates[0]?.chainId);
    assert.equal(result.candidates[1]?.chainId, result.candidates[0]?.chainId);
    assert.isUndefined(result.candidates[2]?.chainId);
    assert.equal(result.candidates[2]?.chainSize, 1);
    assert.sameMembers(
      [...(result.chains[result.candidates[0]!.chainId!] ?? [])],
      [...result.runIds],
    );
    assert.sameMembers([...result.runIds], [id(4), id(5)]);
  }),
);
it.effect("falls back after 12 seconds, invalid output or absent generation", () =>
  Effect.gen(function* () {
    const topic = "登录 cache";
    const fiber = yield* Effect.forkChild(
      matchCandidates(
        projection,
        topic,
        generator(() => Effect.never),
      ),
    );
    yield* TestClock.adjust("12 seconds");
    const expected = yield* matchCandidates(projection, topic);
    assert.equal(expected.source, "keyword_fallback");
    assert.equal(expected.candidates[0]?.reason, "登录, cache");
    assert.sameMembers([...expected.runIds], [id(4), id(5)]);
    assert.deepEqual(yield* Fiber.join(fiber), expected);
    assert.deepEqual(
      yield* matchCandidates(
        projection,
        topic,
        generator((request) => decodeJsonReply(request, "test", "{}")),
      ),
      expected,
    );
  }),
);

it.effect("matches single-character CJK and mixed Latin+CJK queries in keyword fallback", () =>
  Effect.gen(function* () {
    const cjkProjection = {
      thread: { projectId: ProjectId.make("project") },
      runs: [1, 2, 3].map((ordinal) => ({
        id: id(ordinal),
        ordinal,
        userMessageId: "message-" + ordinal,
        status: "completed",
        excludedFromContext: false,
      })),
      turnItems: [
        { id: "item-1", type: "user_message", runId: id(1), text: "我喜欢猫" },
        { id: "item-2", type: "user_message", runId: id(2), text: "修复登录故障 Cache" },
        { id: "item-3", type: "user_message", runId: id(3), text: "unrelated Cache" },
      ],
      messages: [],
    } as unknown as OrchestrationV2ThreadProjection;

    const singleCjk = yield* matchCandidates(cjkProjection, "猫");
    assert.equal(singleCjk.source, "keyword_fallback");
    assert.deepEqual(singleCjk.runIds, [id(1)]);
    assert.equal(singleCjk.candidates[0]?.reason, "猫");

    const mixed = yield* matchCandidates(cjkProjection, "登 cache");
    assert.equal(mixed.source, "keyword_fallback");
    assert.deepEqual(mixed.runIds, [id(2)]);
    assert.equal(mixed.candidates[0]?.reason, "登, cache");
  }),
);

it.effect("limits the model to the newest 80 eligible runs and respects an empty match list", () =>
  Effect.gen(function* () {
    const runs = Array.from({ length: 85 }, (_, index) => ({
      ...projection.runs[3]!,
      ordinal: index + 4,
      id: id(index + 4),
    }));
    const turnItems = [
      { id: "item-recent-9", type: "user_message" as const, runId: id(9), text: "修复登录故障" },
    ];
    const result = yield* matchCandidates(
      { ...projection, runs, turnItems } as unknown as OrchestrationV2ThreadProjection,
      "登录",
      generator((request) => {
        assert.isFalse(request.prompt.includes('"run-8"'));
        assert.isTrue(request.prompt.includes('"run-9"'));
        return decodeJsonReply(request, "test", '{"matches":[]}');
      }),
    );
    assert.equal(result.source, "llm");
    assert.lengthOf(result.candidates, 80);
    assert.deepEqual(result.runIds, []);
  }),
);

it.effect(
  "finds isolated older matching turns beyond the 80-run cutoff in both llm and keyword fallback modes while bounding response size",
  () =>
    Effect.gen(function* () {
      // 85 runs: newest 80 are ordinals 6..85; turn #1 is isolated and beyond the 80-run LLM window.
      const runs = Array.from({ length: 85 }, (_, index) => ({
        id: id(index + 1),
        ordinal: index + 1,
        userMessageId: "message-" + (index + 1),
        status: "completed" as const,
        excludedFromContext: false,
      }));
      const turnItems = runs.map((run) => ({
        id: "item-" + run.ordinal,
        type: "user_message" as const,
        runId: run.id,
        text: run.ordinal === 1 ? "legacy oauth token migration" : "routine status update",
      }));
      const longProjection = {
        thread: { projectId: ProjectId.make("project") },
        runs,
        turnItems,
        messages: [],
      } as unknown as OrchestrationV2ThreadProjection;

      const llmResult = yield* matchCandidates(
        longProjection,
        "oauth migration",
        generator((request) => {
          // LLM prompt stays strictly bounded to the newest 80 runs (ordinals 6..85).
          assert.isFalse(request.prompt.includes('"run-1"'));
          assert.isFalse(request.prompt.includes('"run-5"'));
          assert.isTrue(request.prompt.includes('"run-6"'));
          return decodeJsonReply(request, "test", '{"matches":[]}');
        }),
      );
      assert.equal(llmResult.source, "llm");
      assert.deepEqual(llmResult.runIds, [id(1)]);
      assert.equal(llmResult.candidates[0]?.runId, id(1));
      assert.isTrue(llmResult.candidates[0]?.matched);
      assert.lengthOf(llmResult.candidates, 81);

      const fallbackResult = yield* matchCandidates(longProjection, "oauth migration");
      assert.equal(fallbackResult.source, "keyword_fallback");
      assert.deepEqual(fallbackResult.runIds, [id(1)]);
      assert.equal(fallbackResult.candidates[0]?.runId, id(1));
      assert.isTrue(fallbackResult.candidates[0]?.matched);
      assert.lengthOf(fallbackResult.candidates, 81);

      // Cap older keyword matches (top 20) even when many older turns match so payload stays bounded.
      const manyRuns = Array.from({ length: 120 }, (_, index) => ({
        id: id(index + 1),
        ordinal: index + 1,
        userMessageId: "message-" + (index + 1),
        status: "completed" as const,
        excludedFromContext: false,
      }));
      const manyTurnItems = manyRuns.map((run) => ({
        id: "item-" + run.ordinal,
        type: "user_message" as const,
        runId: run.id,
        text: run.ordinal <= 40 ? `oauth migration batch ${run.ordinal}` : "unrelated update",
      }));
      const cappedResult = yield* matchCandidates(
        {
          thread: { projectId: ProjectId.make("project") },
          runs: manyRuns,
          turnItems: manyTurnItems,
          messages: [],
        } as unknown as OrchestrationV2ThreadProjection,
        "oauth migration",
      );
      assert.equal(cappedResult.source, "keyword_fallback");
      assert.lengthOf(cappedResult.runIds, 20);
      assert.lengthOf(cappedResult.candidates, 100);
      assert.isTrue(cappedResult.runIds.includes(id(40)));
      assert.isFalse(cappedResult.runIds.includes(id(1)));
      assert.isBelow(JSON.stringify(cappedResult).length, 30_000);
    }),
);

it.effect(
  "includes older matched chain members beyond the 80-run cutoff with deduplicated chains",
  () =>
    Effect.gen(function* () {
      // 90 runs: newest 80 are ordinals 11..90; ordinals 2 and 5 are linked into a chain with ordinal 20.
      const runs = Array.from({ length: 90 }, (_, index) => {
        const ordinal = index + 1;
        return {
          id: id(ordinal),
          ordinal,
          userMessageId: "message-" + ordinal,
          status: "completed" as const,
          excludedFromContext: false,
          manualContinuationOfRunId: ordinal === 5 ? id(2) : ordinal === 20 ? id(5) : undefined,
        };
      });
      const turnItems = runs.map((run) => ({
        id: "item-" + run.ordinal,
        type: "user_message" as const,
        runId: run.id,
        text:
          run.ordinal === 2
            ? "older root prompt"
            : run.ordinal === 5
              ? "older follow-up"
              : run.ordinal === 20
                ? "recent match"
                : "noise",
      }));
      const largeProjection = {
        thread: { projectId: ProjectId.make("project") },
        runs,
        turnItems,
        messages: [],
      } as unknown as OrchestrationV2ThreadProjection;

      const result = yield* matchCandidates(
        largeProjection,
        "recent",
        generator((request) => {
          // Model prompt stays bounded to the newest 80 runs (ordinals 11..90).
          assert.isFalse(request.prompt.includes('"run-2"'));
          assert.isFalse(request.prompt.includes('"run-5"'));
          assert.isTrue(request.prompt.includes('"run-20"'));
          return decodeJsonReply(
            request,
            "test",
            JSON.stringify({ matches: [{ runId: id(20), reason: "matched" }] }),
          );
        }),
      );

      assert.sameMembers([...result.runIds], [id(2), id(5), id(20)]);
      const candidateIds = new Set(result.candidates.map((c) => c.runId));
      assert.isTrue(candidateIds.has(id(2)));
      assert.isTrue(candidateIds.has(id(5)));
      assert.isTrue(candidateIds.has(id(20)));
      assert.equal(result.candidates.find((c) => c.runId === id(2))?.user, "older root prompt");
      assert.equal(Object.keys(result.chains).length, 1);
      const chainId = result.candidates.find((c) => c.runId === id(20))?.chainId;
      assert.isDefined(chainId);
      assert.sameMembers([...(result.chains[chainId!] ?? [])], [id(2), id(5), id(20)]);
    }),
);

it.effect("deduplicates chain membership so large chains stay bounded in response size", () =>
  Effect.gen(function* () {
    const count = 85;
    const runs = Array.from({ length: count }, (_, index) => {
      const ordinal = index + 1;
      return {
        id: id(ordinal),
        ordinal,
        userMessageId: "message-" + ordinal,
        status: "completed" as const,
        excludedFromContext: false,
        manualContinuationOfRunId: ordinal > 1 ? id(ordinal - 1) : undefined,
      };
    });
    const turnItems = runs.map((run) => ({
      id: "item-" + run.ordinal,
      type: "user_message" as const,
      runId: run.id,
      text: run.ordinal === count ? "needle" : "step",
    }));
    const result = yield* matchCandidates(
      {
        thread: { projectId: ProjectId.make("project") },
        runs,
        turnItems,
        messages: [],
      } as unknown as OrchestrationV2ThreadProjection,
      "needle",
    );

    assert.lengthOf(result.runIds, count);
    assert.lengthOf(result.candidates, count);
    assert.equal(Object.keys(result.chains).length, 1);
    const [chainId, chainMembers] = Object.entries(result.chains)[0]!;
    assert.lengthOf(chainMembers, count);
    assert.isTrue(result.candidates.every((c) => c.chainId === chainId && c.chainSize === count));
    // Serialized payload stays linear in candidate count rather than quadratic (85 * 85).
    const serialized = JSON.stringify(result);
    assert.isBelow(serialized.length, 30_000);
  }),
);

it.effect(
  "uses the default model when the title model is unset and skips unconfigured generation",
  () =>
    Effect.gen(function* () {
      const model = DEFAULT_SERVER_SETTINGS.textGenerationModelSelection;
      const provider = generator((request) => {
        assert.deepEqual(request.modelSelection, model);
        return decodeJsonReply(request, "test", '{"matches":[]}');
      });
      for (const defaultModelSelection of [null, model]) {
        const result = yield* matchCandidates(projection, "登录", {
          ...provider,
          settings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, defaultModelSelection }),
        });
        assert.equal(result.source, defaultModelSelection ? "llm" : "keyword_fallback");
        assert.equal(
          result.candidates.some((candidate) => candidate.matched),
          !defaultModelSelection,
        );
      }
    }),
);

it.effect(
  "connects active runs across an already-excluded intermediate run without re-selecting it",
  () =>
    Effect.gen(function* () {
      const partialProjection = {
        thread: { projectId: ProjectId.make("project") },
        runs: [
          {
            id: id(1),
            ordinal: 1,
            userMessageId: "message-1",
            status: "completed" as const,
            excludedFromContext: false,
          },
          {
            id: id(2),
            ordinal: 2,
            userMessageId: "message-2",
            status: "completed" as const,
            excludedFromContext: true,
            manualContinuationOfRunId: id(1),
          },
          {
            id: id(3),
            ordinal: 3,
            userMessageId: "message-3",
            status: "completed" as const,
            excludedFromContext: false,
            manualContinuationOfRunId: id(2),
          },
          {
            id: id(4),
            ordinal: 4,
            userMessageId: "message-4",
            status: "completed" as const,
            excludedFromContext: false,
          },
        ],
        turnItems: [
          { id: "item-1", type: "user_message" as const, runId: id(1), text: "billing migration" },
          { id: "item-2", type: "user_message" as const, runId: id(2), text: "middle bridge" },
          { id: "item-3", type: "user_message" as const, runId: id(3), text: "follow up" },
          { id: "item-4", type: "user_message" as const, runId: id(4), text: "unrelated" },
        ],
        messages: [],
      } as unknown as OrchestrationV2ThreadProjection;

      const result = yield* matchCandidates(partialProjection, "billing migration");
      assert.sameMembers([...result.runIds], [id(1), id(3)]);
      assert.deepEqual(
        result.candidates.map((candidate) => candidate.runId),
        [id(1), id(3), id(4)],
      );
      const first = result.candidates.find((candidate) => candidate.runId === id(1));
      const third = result.candidates.find((candidate) => candidate.runId === id(3));
      assert.isDefined(first?.chainId);
      assert.equal(third?.chainId, first?.chainId);
      assert.equal(first?.chainSize, 2);
      assert.equal(third?.chainSize, 2);
      assert.sameMembers([...(result.chains[first!.chainId!] ?? [])], [id(1), id(3)]);
    }),
);

it.effect(
  "limits previews, chain members and selected IDs to the same 100 runs and reports 50 omitted on a 150-run chain",
  () =>
    Effect.gen(function* () {
      const count = 150;
      const runs = Array.from({ length: count }, (_, index) => {
        const ordinal = index + 1;
        return {
          id: id(ordinal),
          ordinal,
          userMessageId: "message-" + ordinal,
          status: "completed" as const,
          excludedFromContext: false,
          manualContinuationOfRunId: ordinal > 1 ? id(ordinal - 1) : undefined,
        };
      });
      const longUserBody = "u".repeat(300);
      const longAssistantBody = "a".repeat(300);
      const turnItems = runs.flatMap((run) => [
        {
          id: "user-" + run.ordinal,
          type: "user_message" as const,
          runId: run.id,
          text: (run.ordinal === count ? "needle-topic " : "chain-step ") + longUserBody,
        },
        {
          id: "assistant-" + run.ordinal,
          type: "assistant_message" as const,
          runId: run.id,
          text: `reply-${run.ordinal} ${longAssistantBody}`,
        },
      ]);
      const result = yield* matchCandidates(
        {
          thread: { projectId: ProjectId.make("project") },
          runs,
          turnItems,
          messages: [],
        } as unknown as OrchestrationV2ThreadProjection,
        "needle-topic",
      );

      const previewIds = result.candidates.map((candidate) => candidate.runId);
      assert.sameMembers([...result.runIds], previewIds);
      assert.lengthOf(result.candidates, 100);
      assert.equal(result.omittedPreviewCount, count - 100);
      // Matched run is prioritized first, followed by the newest chain members.
      assert.equal(result.candidates[0]?.runId, id(count));
      assert.isTrue(result.candidates[0]?.matched);
      assert.equal(Object.keys(result.chains).length, 1);
      const [chainId, chainMembers] = Object.entries(result.chains)[0]!;
      assert.sameMembers([...chainMembers], previewIds);
      assert.isTrue(result.candidates.every((c) => c.chainId === chainId && c.chainSize === 100));
      // Strictly bounded WS response size even with full 260-char user + assistant snippets.
      assert.isBelow(Buffer.byteLength(JSON.stringify(result), "utf8"), 80_000);
    }),
);
