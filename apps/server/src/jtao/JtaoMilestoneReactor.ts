import {
  canonicalJsonDigest,
  CommandId,
  isAssistantCoordinatorThreadId,
  isBugInvestigationThreadId,
  MessageId,
  type OrchestrationV2ServerCommand,
  ThreadId,
  TopicId,
} from "@t3tools/contracts";
import { reportLabel } from "@t3tools/provider-core/server/notification";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Predicate from "effect/Predicate";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { jtaoState } from "../orchestration-v2/assistantCoordinator.ts";
import { topicRetirements } from "../orchestration-v2/topicCapsules.ts";
import type { OrchestratorV2Error } from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as JtaoOverviewService from "./JtaoOverviewService.ts";

type WorkItem = JtaoOverviewService.OverviewSnapshot["items"][number];
type Dispatch = (
  command:
    | Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>
    | ReturnType<typeof topicRetirements>[number],
) => Effect.Effect<unknown, OrchestratorV2Error>;

const milestones = {
  to_push: { label: "is ready to push", outcome: "completed" },
  done: { label: "finished", outcome: "completed" },
  merge_pending: { label: "is awaiting merge", outcome: "updated" },
  failed: { label: "failed", outcome: "failed" },
  blocked: { label: "is blocked", outcome: "updated" },
} as const;
type Milestone = keyof typeof milestones;

interface Observation {
  readonly milestone: Milestone | null;
  readonly attempt: string;
  readonly retryEpoch: number;
}

function milestoneOrigin(item: WorkItem) {
  const id = item.originSessionId?.trim();
  return id && (isAssistantCoordinatorThreadId(id) || isBugInvestigationThreadId(id))
    ? ThreadId.make(id)
    : undefined;
}

function milestoneFor(item: WorkItem, nodes: ReadonlyArray<unknown>): Milestone | null {
  const state = jtaoState(item);
  if (state === "pushed") return "done";
  if (state === "done" || state === "to_push" || state === "merge_pending") return state;
  if (state === "cancelled") return null;
  if (
    state === "failed" ||
    item.runStatus === "failed" ||
    item.workItemStatus === "failed" ||
    nodes.some((node) => Predicate.isObject(node) && node.status === "failed")
  ) {
    return "failed";
  }
  return state === "blocked" ? state : null;
}

function observe(item: WorkItem, previous: Observation | undefined): Observation {
  const nodes = Arr.isArray(item.nodes) ? item.nodes : [];
  const milestone = milestoneFor(item, nodes);
  if (milestone === "done" || milestone === "to_push") {
    return { milestone, attempt: "", retryEpoch: 0 };
  }
  if (milestone === null) {
    return { milestone, attempt: previous?.attempt ?? "", retryEpoch: previous?.retryEpoch ?? 0 };
  }

  // A retry can finish between frames. Prefer the run's own attempt identifiers over timestamps.
  const retries = nodes.flatMap((node) =>
    Predicate.isObject(node) && typeof node.retryCount === "number" && node.retryCount > 0
      ? [[node.id, node.retryCount]]
      : [],
  );
  const markers = [item.runId, item.retryEpoch, item.currentIteration, ...retries];
  const attempt = markers.some((value) => value != null) ? JSON.stringify(markers) : "unknown";

  // With no attempt metadata, use the transition time so a restart mid-retry gets the same key.
  // A return to running still separates retries when timestamps are missing or identical.
  const transitionTime = attempt === "unknown" ? Date.parse(item.updatedAt ?? "") || 0 : 0;
  const retryEpoch =
    previous?.attempt === attempt
      ? Math.max(transitionTime, previous.retryEpoch + Number(previous.milestone === null))
      : transitionTime;
  return { milestone, attempt, retryEpoch };
}

export class JtaoMilestoneReactor extends Context.Service<
  JtaoMilestoneReactor,
  {
    readonly start: (dispatch: Dispatch) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/jtao/JtaoMilestoneReactor") {}

const decodeTopicId = Schema.decodeUnknownOption(TopicId);

const make = Effect.gen(function* () {
  const overview = yield* JtaoOverviewService.JtaoOverviewService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const start = Effect.fn("JtaoMilestoneReactor.start")(function* (dispatch: Dispatch) {
    const startedAtMs = yield* Clock.currentTimeMillis;
    const reactions = yield* KeyedLock.makeRunner<ThreadId>();
    const observed = new Map<string, Observation>();
    let baseline = true;

    const wake = Effect.fn("JtaoMilestoneReactor.wake")(
      function* (threadId: ThreadId, item: WorkItem, milestone: Milestone, key: string) {
        const thread = yield* projections.getThreadShell(threadId);
        if (thread === null || thread.archivedAt !== null || thread.deletedAt !== null) return;

        const { label, outcome } = milestones[milestone];
        const originTopicId = Option.getOrUndefined(decodeTopicId(item.originTopicId));
        const summary = `Jtao task "${reportLabel(item.title) ?? item.id}" ${label}`;
        const status = reportLabel(item.statusLine);
        yield* dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`server:jtao-milestone:${key}`),
          threadId,
          messageId: MessageId.make(`message:jtao-milestone:${key}`),
          text: `${summary}.${status ? ` ${status}` : ""}\n[${milestone}] work_item_id=${item.id} workspace_root=${item.workspacePath}`,
          notification: {
            source: {
              kind: "background_task",
              workItemId: item.id,
              ...(originTopicId && { originTopicId }),
              workspacePath: item.workspacePath,
            },
            outcome,
            summary,
          },
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        });
      },
      (effect, threadId, item, milestone) =>
        effect.pipe(
          Effect.catchCause(() =>
            Effect.logWarning("Could not deliver a Jtao milestone", {
              threadId,
              workItemId: item.id,
              milestone,
            }),
          ),
        ),
    );

    const retire = Effect.fn("JtaoMilestoneReactor.retire")(function* (
      threadId: ThreadId,
      snapshot: JtaoOverviewService.OverviewSnapshot,
    ) {
      if (!isAssistantCoordinatorThreadId(threadId)) return;
      const thread = yield* projections.findThread(threadId);
      if (!thread || thread.archivedAt !== null || thread.deletedAt !== null) return;
      const topics = yield* projections.listThreadTopics(threadId);
      const commands = topicRetirements(
        topics,
        thread.activeTopicId,
        snapshot,
        yield* Clock.currentTimeMillis,
      );
      for (const command of commands) yield* dispatch(command).pipe(Effect.ignore);
    });

    // Only the snapshot consumer advances the baseline. SSE reconnects can omit items temporarily.
    const handle = Effect.fnUntraced(function* (snapshot: JtaoOverviewService.OverviewSnapshot) {
      const terminal = new Set<ThreadId>();
      for (const item of snapshot.items) {
        const origin = milestoneOrigin(item);
        if (!origin) continue;
        const identity = `${origin}\0${item.workspacePath}\0${item.id}`;
        if (item.archived) {
          observed.delete(identity);
          continue;
        }
        const previous = observed.get(identity);
        const next = observe(item, previous);
        const { milestone, attempt, retryEpoch } = next;
        if (previous?.milestone === milestone && previous.attempt === attempt) continue;
        observed.set(identity, next);
        if (baseline || milestone === null) continue;
        if (milestone === "done") terminal.add(origin);
        if (item.state === "pushed") continue;
        if (previous === undefined && !(Date.parse(item.updatedAt ?? "") >= startedAtMs - 5_000)) {
          continue;
        }
        if (previous?.milestone === "to_push" && milestone === "done") continue;

        const key = canonicalJsonDigest([identity, milestone, attempt, retryEpoch]);
        yield* reactions.run(origin, wake(origin, item, milestone, key));
      }
      for (const threadId of terminal) {
        yield* reactions.run(threadId, retire(threadId, snapshot).pipe(Effect.ignore));
      }
      baseline = false;
    });

    yield* forkParked(Stream.runForEach(overview.snapshots, handle));
  });

  return JtaoMilestoneReactor.of({ start });
});

export const layer = Layer.effect(JtaoMilestoneReactor, make);
