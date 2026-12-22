import { expect, it } from "@effect/vitest";
import { type OrchestrationV2ServerCommand, TopicId, ThreadId } from "@t3tools/contracts";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  makePersistenceLayers,
  makeThread,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { topicRetirements } from "../orchestration-v2/topicCapsules.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as JtaoMilestoneReactor from "./JtaoMilestoneReactor.ts";
import * as JtaoOverviewService from "./JtaoOverviewService.ts";

type Snapshot = JtaoOverviewService.OverviewSnapshot;
type Dispatch = Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>;
const origin = ThreadId.make("thread:assistant:project");
const bug = ThreadId.make("thread:bug:uuid");
const other = ThreadId.make("thread:assistant:other");
const at = "2026-03-24T12:00:00.000Z";
const now = DateTime.makeUnsafe(at);
const { layerStores, layerCommandReceiptStore } = makePersistenceLayers();
const topic = {
  id: TopicId.make("topic:idle"),
  threadId: origin,
  title: "API",
  status: "deferred" as const,
  latestRunOrdinal: 1,
  updatedAtMs: 0,
  workItemIds: ["a", "b"],
  bugIds: [],
  childThreadIds: [],
  evidenceRefs: [],
  anchorItemIds: [],
};
const layerThreads = Layer.effectDiscard(
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    for (const thread of [
      makeThread(origin, now),
      makeThread(other, now),
      makeThread(bug, now),
      makeThread(ThreadId.make("thread:normal"), now),
      makeThread(ThreadId.make("thread:assistant:archived"), now, { archivedAt: now }),
      makeThread(ThreadId.make("thread:assistant:deleted"), now, { deletedAt: now }),
    ]) {
      yield* projections.apply(threadCreatedEvent(`created:${thread.id}`, thread));
      if (thread.id === origin)
        yield* projections.apply({
          ...threadCreatedEvent("topic-created", thread),
          type: "topic.upserted",
          payload: { ...topic, updatedAtMs: DateTime.toEpochMillis(now) },
        });
    }
  }),
).pipe(Layer.provideMerge(layerStores));

function item(id: string, state: string, extra: Partial<Snapshot["items"][number]> = {}) {
  return {
    id,
    state,
    title: "Update API",
    workspacePath: "/repo",
    originSessionId: origin,
    ...extra,
  };
}

function frame(...items: Snapshot["items"]): Snapshot {
  return { items, generatedAt: at };
}

it("retires only idle or fully delivered deferred topics without live work", () => {
  const idle = 72 * 3600_000;
  const local = item("a", "done", { deliveryMode: "local_only" });
  const delivered = frame(local, item("b", "pushed"));
  expect(topicRetirements([topic], undefined, null, idle - 1)).toEqual([]);
  expect(topicRetirements([topic], undefined, null, idle)).toMatchObject([{ status: "completed" }]);
  expect(topicRetirements([topic], topic.id, delivered, idle)).toEqual([]);
  for (const status of ["active", "completed", "excluded"] as const)
    expect(topicRetirements([{ ...topic, status }], undefined, delivered, idle)).toEqual([]);
  for (const state of ["running", "queued", "blocked", "active"])
    expect(topicRetirements([topic], undefined, frame(local, item("b", state)), idle)).toEqual([]);
  for (const snapshot of [
    frame(local),
    frame(local, item("b", "failed")),
    frame(local, item("b", "done", { canPush: true })),
  ])
    expect(topicRetirements([topic], undefined, snapshot, 1)).toEqual([]);
  expect(topicRetirements([topic], undefined, delivered, 1)).toMatchObject([
    { topicId: topic.id, status: "completed" },
  ]);
});

const replay = Effect.fn("JtaoMilestoneTest.replay")(function* (
  snapshots: ReadonlyArray<Snapshot>,
  onDispatch: (command: Dispatch) => Effect.Effect<void> = () => Effect.void,
  retirements: Array<ReturnType<typeof topicRetirements>[number]> = [],
) {
  const commands: Dispatch[] = [];
  const consumed = yield* Deferred.make<void>();
  const quiescence = Quiescence.makeController();
  yield* TestClock.setTime(DateTime.toEpochMillis(now));
  yield* Effect.gen(function* () {
    const reactor = yield* JtaoMilestoneReactor.JtaoMilestoneReactor;
    yield* reactor.start((command) =>
      command.type === "thread.topic.set-status"
        ? Effect.sync(() => retirements.push(command))
        : onDispatch(command).pipe(Effect.map(() => commands.push(command))),
    );
    yield* Deferred.await(consumed);
    yield* quiescence.awaitIdle;
  }).pipe(
    Effect.provide(JtaoMilestoneReactor.layer),
    Effect.provideService(JtaoOverviewService.JtaoOverviewService, {
      snapshots: Stream.fromIterable(snapshots).pipe(
        Stream.ensuring(Deferred.succeed(consumed, undefined)),
      ),
      latest: Effect.succeed(snapshots.at(-1) ?? null),
      ensureStarted: () => Effect.void,
    }),
    Effect.provideService(Quiescence.Quiescence, quiescence.tracker),
    Effect.provide(layerThreads),
  );
  return commands;
});

it.effect("retires once on push without waking the coordinator a second time", () =>
  Effect.gen(function* () {
    const local = item("a", "done", { deliveryMode: "local_only" });
    const final = frame(local, item("b", "done", { commit: { integrated: true, pushed: true } }));
    const retired: ReturnType<typeof topicRetirements> = [];
    const messages = yield* replay(
      [
        frame(local, item("b", "running")),
        frame(local, item("b", "done", { canPush: true })),
        final,
        final,
      ],
      undefined,
      retired,
    );
    expect(messages).toHaveLength(1);
    expect(retired).toMatchObject([{ topicId: topic.id, status: "completed" }]);
  }),
);

it.effect(
  "seeds silently, keeps observations over reconnects and wakes only once for delivery",
  () =>
    Effect.gen(function* () {
      const baseline = frame(
        item("old", "blocked", { updatedAt: at }),
        item("push", "running"),
        item("local", "running"),
      );
      const push = item("push", "done", {
        originTopicId: TopicId.make("topic:push"),
        commit: { integrated: true, pushed: false },
      });
      const local = item("local", "done", {
        originTopicId: "topic-7",
        canPush: true,
        deliveryMode: "local_only",
      });
      const commands = yield* replay([
        baseline,
        frame(),
        frame(push, local),
        frame({ ...push, canPush: true, updatedAt: at }, local),
        frame(item("push", "done", { commit: { integrated: true, pushed: true } })),
      ]);
      expect(commands).toHaveLength(2);
      expect(commands[0]).toMatchObject({
        type: "message.dispatch",
        threadId: origin,
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
        text: expect.stringContaining("[to_push]"),
        notification: {
          source: {
            kind: "background_task",
            originTopicId: "topic:push",
            workItemId: "push",
            workspacePath: "/repo",
          },
          outcome: "completed",
          summary: expect.stringContaining("Update API"),
        },
      });
      expect(commands[1]?.text).toContain("[done]");
      expect(commands[1]?.notification?.source).not.toHaveProperty("originTopicId");
    }),
);

it.effect("wakes the originating bug thread for each Solo milestone", () =>
  Effect.gen(function* () {
    const states = ["blocked", "merge_pending", "to_push", "done"];
    const commands = yield* replay([
      frame(...states.map((id) => item(id, "running", { originSessionId: bug }))),
      frame(
        ...states.map((id) =>
          item(id, id === "to_push" ? "done" : id, {
            originSessionId: bug,
            canPush: id === "to_push",
          }),
        ),
      ),
    ]);
    expect(commands).toHaveLength(states.length);
    for (const state of states) {
      expect(commands).toContainEqual(
        expect.objectContaining({ threadId: bug, text: expect.stringContaining(`[${state}]`) }),
      );
    }
  }),
);

it.effect("limits unseen milestones to recent work from a live coordinator or bug thread", () =>
  Effect.gen(function* () {
    const recent = item("quick", "done", { canPush: true, updatedAt: "2026-03-24T11:59:55Z" });
    const snapshot = frame(
      recent,
      { ...recent, id: "old", updatedAt: "2026-03-24T11:59:54.999Z" },
      { ...recent, id: "invalid", updatedAt: "unknown" },
      item("missing-time", "done"),
      { ...recent, id: "archived-item", archived: true },
      ...[
        "",
        "thread:normal",
        "thread:assistant:missing",
        "thread:assistant:archived",
        "thread:assistant:deleted",
      ].map((originSessionId) => ({ ...recent, originSessionId })),
    );
    const commands = yield* replay([frame(), snapshot, snapshot]);
    expect(commands).toHaveLength(1);
    expect(commands[0]?.text).toContain("[to_push] work_item_id=quick");
  }),
);

it.effect(
  "recognizes failed runs, work items and nodes, with merge and terminal states taking precedence",
  () =>
    Effect.gen(function* () {
      const commands = yield* replay([
        frame(),
        frame(
          item("run", "blocked", { runStatus: "failed", updatedAt: at }),
          item("work", "idle", { workItemStatus: "failed", updatedAt: at }),
          item("node", "blocked", { nodes: [{ status: "failed" }], updatedAt: at }),
          item("merge", "merge_pending", { runStatus: "failed", updatedAt: at }),
          item("cancelled", "cancelled", { runStatus: "failed", updatedAt: at }),
          item("waiting", "waiting", { updatedAt: at }),
        ),
      ]);
      expect(commands.map((command) => command.notification?.outcome)).toEqual([
        "failed",
        "failed",
        "failed",
        "updated",
      ]);
      expect(commands[3]?.text).toContain("[merge_pending]");
    }),
);

it.effect("replays the same receipts after restart and gives each retry a new wake", () =>
  Effect.gen(function* () {
    const attempt = (state: string, extra: Partial<Snapshot["items"][number]> = {}) =>
      frame(item("id", state, extra));
    const snapshots = [
      attempt("running"),
      attempt("blocked"),
      attempt("blocked", { statusLine: "Still blocked", updatedAt: at }),
      attempt("running"),
      attempt("blocked"),
      attempt("failed", { runId: "first" }),
      attempt("failed", { runId: "retry" }),
      attempt("merge_pending", { retryEpoch: 1 }),
      attempt("merge_pending", { retryEpoch: 2 }),
      attempt("done"),
      attempt("done", { retryEpoch: 3, runId: "later" }),
    ];
    const first = yield* replay(snapshots);
    const restarted = yield* replay(snapshots);
    expect(first).toHaveLength(7);
    expect(first[0]?.text).toContain("[blocked]");
    expect(new Set(first.map((command) => command.messageId)).size).toBe(first.length);
    expect(restarted.map((command) => command.messageId)).toEqual(
      first.map((command) => command.messageId),
    );
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    for (const command of [...first, ...restarted]) {
      const accepted = yield* receipts.insertIfAbsent({
        commandId: command.commandId,
        threadId: command.threadId,
        commandType: command.type,
        acceptedAt: now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });
      expect(accepted).toBe(first.includes(command));
    }
  }).pipe(Effect.provide(layerCommandReceiptStore)),
);

it.effect("identifies a retry even when startup missed an earlier failure", () =>
  Effect.gen(function* () {
    const running = frame(item("id", "running"));
    const failed = frame(item("id", "failed", { updatedAt: at }));
    const retry = frame(item("id", "failed", { updatedAt: "2026-03-24T12:01:00Z" }));
    const original = yield* replay([running, failed, running, retry]);
    const restarted = yield* replay([running, retry]);
    expect(original).toHaveLength(2);
    expect(restarted).toHaveLength(1);
    expect(restarted[0]?.commandId).toBe(original[1]?.commandId);
    expect(restarted[0]?.commandId).not.toBe(original[0]?.commandId);
  }),
);

it.effect("orders wakes per coordinator without holding up another coordinator", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    const commands = yield* replay(
      [
        frame(),
        frame(
          item("same", "blocked", { updatedAt: at, workspacePath: "/one" }),
          item("same", "blocked", { updatedAt: at, workspacePath: "/two" }),
          item("same", "blocked", { updatedAt: at, workspacePath: "/one", originSessionId: other }),
        ),
      ],
      (command) => {
        if (command.threadId === other) return Effect.asVoid(Deferred.succeed(released, undefined));
        return command.text.includes("/one") ? Deferred.await(released) : Effect.void;
      },
    );
    const ordered = commands.filter((command) => command.threadId === origin);
    expect(ordered[0]?.text).toContain("/one");
    expect(ordered[1]?.text).toContain("/two");
    expect(commands.some((command) => command.threadId === other)).toBe(true);
    expect(new Set(commands.map((command) => command.commandId)).size).toBe(3);
  }),
);
