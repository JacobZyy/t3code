import { assert, it } from "@effect/vitest";
import { EventId, MessageId, NodeId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  makeMessage,
  makePersistenceLayers,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as Reactor from "./AssistantTakeoverRecapReactor.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

const layer = Reactor.layer.pipe(Layer.provideMerge(makePersistenceLayers().layerAll));
const now = DateTime.makeUnsafe("2026-03-24T12:00:00Z");
const parent = makeThread(ThreadId.make("thread:assistant:one"), now);
const child = makeThread(ThreadId.make("thread:child"), now, {
  projectId: parent.projectId,
  lineage: { parentThreadId: parent.id, rootThreadId: parent.id, relationshipToParent: "subagent" },
});

const setup = Effect.fn("RecapTest.setup")(function* (source: typeof child) {
  const store = yield* ProjectionStoreV2;
  const reactor = yield* Reactor.AssistantTakeoverRecapReactor;
  yield* store.apply(threadCreatedEvent("parent", parent));
  yield* store.apply(threadCreatedEvent("source", source));
  const archive = reactor.handle({
    type: "thread.archived",
    id: EventId.make("archive"),
    threadId: source.id,
    occurredAt: now,
    payload: { ...source, archivedAt: now },
  });
  return { store, archive };
});

it.effect("skips delegated work and writes one manual conclusion on the last surviving run", () =>
  Effect.gen(function* () {
    const { store, archive } = yield* setup(child);
    const run = makeRun(parent.id, RunId.make("first"), now);
    yield* store.apply(runEvent("first", "run.created", run));
    yield* store.apply(
      runEvent(
        "undo",
        "run.created",
        makeRun(parent.id, RunId.make("undo"), now, { ordinal: 2, status: "rolled_back" }),
      ),
    );
    const delegated = makeRun(child.id, RunId.make("task"), now, {
      delegatedTaskId: NodeId.make("node"),
    });
    yield* store.apply(runEvent("task", "run.created", delegated));
    yield* store.apply(
      messageUpdatedEvent(
        "task-input",
        makeMessage(child.id, delegated.userMessageId, now, { role: "user", runId: delegated.id }),
      ),
    );
    yield* store.apply(
      messageUpdatedEvent(
        "agent",
        makeMessage(child.id, MessageId.make("a"), now, { role: "user", createdBy: "agent" }),
      ),
    );
    yield* archive;
    assert.deepEqual(yield* store.listRecentTakeoverRecaps(parent.id), []);
    yield* store.apply(
      messageUpdatedEvent(
        "manual",
        makeMessage(child.id, MessageId.make("b"), now, { role: "user" }),
      ),
    );
    yield* store.apply(
      messageUpdatedEvent(
        "answer",
        makeMessage(child.id, MessageId.make("c"), now, { text: "Fixed\n  the race." }),
      ),
    );
    yield* archive;
    yield* archive;
    const records = yield* store.getThreadRecords(parent.id, ["turnItems", "runs"]);
    assert.lengthOf(records.runs, 2);
    assert.lengthOf(records.turnItems, 1);
    assert.include(records.turnItems[0], { type: "system_notice", level: "info", runId: run.id });
    assert.deepEqual(yield* store.listRecentTakeoverRecaps(parent.id), [
      "Thread thread:child: Fixed the race.",
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "routes assistant-only bug findings by project and allows a coordinator without runs",
  () =>
    Effect.gen(function* () {
      const bug = makeThread(ThreadId.make("thread:bug:one"), now, { projectId: parent.projectId });
      const { store, archive } = yield* setup(bug);
      yield* archive;
      assert.deepEqual(yield* store.listRecentTakeoverRecaps(parent.id), []);
      yield* store.apply(
        messageUpdatedEvent(
          "answer",
          makeMessage(bug.id, MessageId.make("result"), now, { text: "x".repeat(500) }),
        ),
      );
      yield* archive;
      const records = yield* store.getThreadRecords(parent.id, ["turnItems", "runs"]);
      assert.isEmpty(records.runs);
      assert.strictEqual(records.turnItems[0]?.runId, null);
      assert.lengthOf((yield* store.listRecentTakeoverRecaps(parent.id))[0]!, 160);
    }).pipe(Effect.provide(layer)),
);

it.effect("ignores archived coordinators and never forwards bug findings to another project", () =>
  Effect.gen(function* () {
    const bug = makeThread(ThreadId.make("thread:bug:two"), now, { projectId: parent.projectId });
    const { store, archive } = yield* setup(bug);
    const other = makeThread(ThreadId.make("thread:assistant:other"), now);
    yield* store.apply(threadCreatedEvent("other", other));
    yield* store.apply({
      ...threadCreatedEvent("closed", { ...parent, archivedAt: now }),
      type: "thread.archived",
    });
    yield* store.apply(
      messageUpdatedEvent(
        "manual",
        makeMessage(bug.id, MessageId.make("manual"), now, { role: "user" }),
      ),
    );
    yield* archive;
    assert.deepEqual(yield* store.listRecentTakeoverRecaps(parent.id), []);
    assert.deepEqual(yield* store.listRecentTakeoverRecaps(other.id), []);
  }).pipe(Effect.provide(layer)),
);
