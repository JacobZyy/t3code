import { CommandId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { OrchestrationEventStore } from "../persistence/OrchestrationEventStore.ts";
import type { ProjectService } from "../project/ProjectService.ts";

export const restoredProjects = Effect.gen(function* () {
  const store = yield* OrchestrationEventStore;
  return Stream.unwrap(
    store.latestApplicationSequence.pipe(
      Effect.map((afterSequence) => store.streamApplicationEvents({ afterSequence })),
    ),
  ).pipe(
    Stream.filterMap((event) =>
      !("event" in event) &&
      event.type === "project.meta-updated" &&
      event.payload.archivedAt === null
        ? Result.succeed(event.payload.projectId)
        : Result.failVoid,
    ),
  );
});

export function needsReactivation(event: OrchestrationV2DomainEvent) {
  return (
    event.type === "thread.unarchived" ||
    (event.type === "message.updated" &&
      event.payload.role === "user" &&
      event.payload.createdBy === "user" &&
      event.payload.scheduledTaskId === undefined)
  );
}

export const makeReactivation = Effect.fn("ProjectReactivation.make")(function* (
  projects: Pick<ProjectService["Service"], "getById" | "update">,
  projections: ProjectionStoreV2["Service"],
) {
  const uuid = (yield* SecureRandom.SecureRandom).uuidV4();
  return Effect.fn("ProjectReactivation.handle")(function* (event: OrchestrationV2DomainEvent) {
    const thread =
      event.type === "thread.unarchived"
        ? event.payload
        : yield* projections.getThreadShell(event.threadId);
    if (!thread || thread.deletedAt !== null || thread.archivedAt !== null) return;
    const parent = yield* projects.getById(thread.projectId);
    if (
      Option.isSome(parent) &&
      parent.value.archivedAt != null &&
      parent.value.deletedAt === null
    ) {
      yield* projects.update({
        projectId: thread.projectId,
        commandId: CommandId.make(yield* uuid),
        archived: false,
      });
    }
    return event.type === "message.updated" ? thread.id : undefined;
  });
});
