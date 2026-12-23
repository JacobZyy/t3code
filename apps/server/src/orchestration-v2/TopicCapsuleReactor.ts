import { contextPreview } from "./contextPreview.ts";
import * as Clock from "effect/Clock";
import { JtaoOverviewService } from "../jtao/JtaoOverviewService.ts";
import { topicText, topicTitlePrompt, topicRetirements } from "./topicCapsules.ts";
import {
  CommandId,
  canonicalJsonDigest,
  isAssistantCoordinatorThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2TopicCapsule,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { forkParked } from "../serverActivation.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { ProjectStoreV2 } from "./ProjectStore.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";

export function topicSyncCommand(
  run: OrchestrationV2Run,
  topic: OrchestrationV2TopicCapsule,
  revision: number,
  distilled: boolean,
) {
  return {
    type: "thread.topic.upsert" as const,
    threadId: run.threadId,
    topic,
    syncRunId: run.id,
    syncMessageId: run.userMessageId,
    distilled,
    revision,
    commandId: CommandId.make(
      "topic-sync:" + canonicalJsonDigest([run.id, run.userMessageId, run.status, distilled]),
    ),
  };
}

export const startTopicCapsuleReactor = Effect.fn("TopicCapsuleReactor.start")(function* () {
  const overview = yield* JtaoOverviewService;
  const engine = yield* OrchestratorV2;
  const projects = yield* ProjectStoreV2;
  const settingsService = yield* ServerSettingsService;
  const generator = yield* TextGeneration;
  const handle = Effect.fn("TopicCapsuleReactor.handle")(function* (eventRun: OrchestrationV2Run) {
    const threadId = eventRun.threadId;
    const { thread, runs, turnItems } = yield* engine.getThreadRecords(
      threadId,
      ["runs", "turnItems"],
      {
        turnItemRunId: eventRun.id,
        turnItemTypes: ["user_message", "assistant_message"],
      },
    );
    const run = runs.find((r) => r.id === eventRun.id);
    if (!run || run.userMessageId !== eventRun.userMessageId) return;
    const topics = yield* engine.listThreadTopics(threadId);
    const source = topics.find((t) => t.id === run.topicId);
    const sync = (topic: OrchestrationV2TopicCapsule, distilled: boolean) =>
      engine.dispatch(topicSyncCommand(run, topic, thread.contextRevision ?? 0, distilled));
    const synced =
      source && source.status !== "excluded" && !run.excludedFromContext
        ? yield* sync(source, false)
        : undefined;
    if (run.status === "completed") {
      const commands = topicRetirements(
        yield* engine.listThreadTopics(threadId),
        thread.activeTopicId,
        yield* overview.latest,
        yield* Clock.currentTimeMillis,
      );
      for (const command of commands) yield* engine.dispatch(command).pipe(Effect.ignore);
    }
    if (!source || !synced || synced.replayed || !synced.storedEvents.length) return;
    const updated = synced.storedEvents.find(
      ({ event }) => event.type === "topic.upserted" && event.payload.id === source.id,
    )?.event;
    if (updated?.type !== "topic.upserted") return;
    const message = topicTitlePrompt(updated.payload, run, runs, turnItems);
    if (!message) return;
    const result = yield* Effect.gen(function* () {
      const projectId = thread.projectId;
      const { settings } = resolveProjectSettings(yield* settingsService.getSettings, projectId);
      const modelSelection = settings.threadTitleModelSelection ?? settings.defaultModelSelection;
      const project = yield* projects.get(projectId);
      if (!modelSelection || Option.isNone(project)) return;
      const base = { projectId, modelSelection, cwd: project.value.workspaceRoot };
      const { title } = yield* generator.generateThreadTitle({ ...base, message });
      const refined = contextPreview(topicText(title), 120);
      if (!refined)
        return yield* Effect.logWarning("Empty topic title", { threadId, topicId: source.id }).pipe(
          Effect.as(undefined),
        );
      return { ...source, title: refined };
    }).pipe(
      Effect.timeout("25 seconds"),
      Effect.catchCause((cause) =>
        Effect.logWarning("Topic title generation failed", {
          threadId,
          topicId: source.id,
          cause,
        }).pipe(Effect.as(undefined)),
      ),
    );
    if (result) yield* sync(result, true);
  });
  yield* forkParked(
    engine.streamDomainEvents.pipe(
      Stream.runForEach((event) =>
        event.type === "run.updated" &&
        isAssistantCoordinatorThreadId(event.threadId) &&
        (event.payload.status === "completed" || event.payload.status === "interrupted")
          ? handle(event.payload).pipe(
              Effect.catchCause((cause) => Effect.logWarning("Topic sync failed", { cause })),
              Effect.forkChild,
              Effect.asVoid,
            )
          : Effect.void,
      ),
      Effect.ignoreCause,
    ),
  );
});
