import {
  CommandId,
  isAssistantCoordinatorThreadId,
  isBugInvestigationThreadId,
  type OrchestrationV2DomainEvent,
  TurnItemId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { truncate } from "@t3tools/shared/String";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import { EventSinkV2 } from "./EventSink.ts";
import type { OrchestratorV2 } from "./Orchestrator.ts";
import { ProjectionStoreV2, TAKEOVER_RECAP_PREFIX } from "./ProjectionStore.ts";

export class AssistantTakeoverRecapReactor extends Context.Service<
  AssistantTakeoverRecapReactor,
  {
    readonly start: (engine: OrchestratorV2["Service"]) => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/AssistantTakeoverRecapReactor") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2;
  const sink = yield* EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;

  const handle = Effect.fn("AssistantTakeoverRecapReactor.handle")(
    function* (event: OrchestrationV2DomainEvent) {
      if (event.type !== "thread.archived" || event.payload.deletedAt !== null) return;
      const source = event.payload;
      const bug = isBugInvestigationThreadId(source.id);
      const threadId = bug
        ? yield* projections.findLiveAssistantCoordinator(source.projectId)
        : source.lineage.relationshipToParent === "subagent"
          ? source.lineage.parentThreadId
          : null;
      if (!threadId || !isAssistantCoordinatorThreadId(threadId)) return;

      const itemId = TurnItemId.make(`${TAKEOVER_RECAP_PREFIX}${event.id}`);
      if (yield* projections.getTurnItem({ threadId, itemId })) return;
      const { messages, runs } = yield* projections.getThreadRecords(source.id, [
        "messages",
        "runs",
      ]);
      const excluded = runs.filter(
        (run) => run.status === "rolled_back" || (!bug && run.delegatedTaskId != null),
      );
      const excludedRuns = new Set(excluded.map((run) => run.id));
      const excludedInputs = new Set(excluded.map((run) => run.userMessageId));
      let takenOver = bug;
      let conclusion = "";
      for (const message of messages) {
        if (
          message.runId === null ? excludedInputs.has(message.id) : excludedRuns.has(message.runId)
        )
          continue;
        const manual = message.role === "user" && message.createdBy === "user";
        if (manual) takenOver = true;
        if (takenOver && (manual || message.role === "assistant") && message.text.trim()) {
          conclusion = message.text;
        }
      }
      if (!conclusion) return;
      const coordinator = yield* projections.getThreadRecords(threadId, ["runs"]);
      if (coordinator.thread.archivedAt !== null || coordinator.thread.deletedAt !== null) return;
      const latestRun = coordinator.runs.findLast((run) => run.status !== "rolled_back");
      const commandId = CommandId.make(`command:${itemId}`);
      const now = event.occurredAt;
      const title = truncate(source.title.replaceAll(/\s+/gu, " "), 37);
      yield* sink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId, commandId }),
            type: "turn-item.updated",
            threadId,
            ...(latestRun ? { runId: latestRun.id } : {}),
            occurredAt: now,
            payload: {
              id: itemId,
              threadId,
              runId: latestRun?.id ?? null,
              nodeId: latestRun?.rootNodeId ?? null,
              providerThreadId: latestRun?.providerThreadId ?? null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "completed",
              title: bug ? "Bug investigation" : "Manual takeover",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              level: "info",
              message: truncate(`${title}: ${conclusion.trim().replaceAll(/\s+/gu, " ")}`, 157),
            },
          },
        ],
      });
    },
    (effect) =>
      effect.pipe(
        Effect.catchCause((cause) => Effect.logWarning("Writing takeover recap failed", { cause })),
      ),
  );

  const start = Effect.fn("AssistantTakeoverRecapReactor.start")(function* (
    engine: OrchestratorV2["Service"],
  ) {
    yield* forkParked(
      engine.streamDomainEvents.pipe(
        Stream.filter((event) => event.type === "thread.archived"),
        Stream.runForEach(handle),
        Effect.catchCause((cause) =>
          Effect.logWarning("Takeover recap event stream failed", { cause }),
        ),
      ),
    );
  });
  return AssistantTakeoverRecapReactor.of({ start, handle });
});

export const layer = Layer.effect(AssistantTakeoverRecapReactor, make);
