import * as Clock from "effect/Clock";
import { JtaoOverviewService } from "../jtao/JtaoOverviewService.ts";
import { newTopicId, topicRetirements } from "./topicCapsules.ts";
import {
  CommandId,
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
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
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
    commandId: CommandId.make("topic-sync:" + newTopicId(run) + ":" + run.status + ":" + distilled),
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
    if (source && source.status !== "excluded" && !run.excludedFromContext)
      yield* sync(source, false);
    if (run.status === "completed") {
      const commands = topicRetirements(
        source?.status === "deferred" ? yield* engine.listThreadTopics(threadId) : topics,
        thread.activeTopicId,
        yield* overview.latest,
        yield* Clock.currentTimeMillis,
      );
      for (const command of commands) yield* engine.dispatch(command).pipe(Effect.ignore);
    }
    if (!source || source.status === "excluded" || run.excludedFromContext) return;
    if (
      run.freshContext ||
      run.topicRouting !== "automatic" ||
      source.id !== thread.activeTopicId ||
      run.ordinal !== source.latestRunOrdinal
    )
      return;
    const user = turnItems.find((i) => i.type === "user_message" && i.runId === run.id);
    if (user?.type !== "user_message" || user.text.trim().length < 24) return;
    const answer = turnItems.findLast((i) => i.type === "assistant_message" && i.runId === run.id);
    const result = yield* Effect.gen(function* () {
      const projectId = thread.projectId;
      const { settings } = resolveProjectSettings(yield* settingsService.getSettings, projectId);
      const modelSelection = settings.threadTitleModelSelection ?? settings.defaultModelSelection;
      const project = yield* projects.get(projectId);
      if (!modelSelection || Option.isNone(project)) return;
      const base = { projectId, modelSelection, cwd: project.value.workspaceRoot };
      const freshIds = runs.filter((r) => r.freshContext).map((r) => r.id);
      const prompts = freshIds.length
        ? (yield* engine.getThreadRecords(threadId, ["turnItems"], {
            turnItemRunIds: freshIds,
            turnItemTypes: ["user_message"],
          })).turnItems
        : [];
      const boundary = contextBoundaryOrdinal({ thread, runs, turnItems: prompts });
      const candidates = topics
        .filter((t) => t.latestRunOrdinal >= boundary && t.status !== "excluded" && !t.summaryDirty)
        .slice(0, 12);
      const prompt = user.text.slice(0, 800);
      const match = yield* generator.matchContextTopic({
        ...base,
        topic: prompt,
        candidates: candidates.map((t) => ({
          runId: t.id,
          user: t.title,
          assistant: t.summary ?? "",
        })),
      });
      const target = candidates.find((t) => t.id === match.matches[0]?.runId);
      const message = [
        target?.summary,
        prompt,
        answer?.type === "assistant_message" ? answer.text.slice(0, 800) : "",
      ].join("\n");
      const { title } = yield* generator.generateThreadTitle({ ...base, message });
      if (!title.trim()) return;
      const id = newTopicId(run);
      const topic =
        target ??
        (source.id === id
          ? source
          : {
              ...source,
              id,
              title,
              decisions: [],
              workItemIds: [],
              childThreadIds: [],
              bugIds: [],
              anchorItemIds: [],
              evidenceRefs: [],
            });
      return {
        ...topic,
        summary: title.trim() === topic.title.trim() ? undefined : title,
        updatedAtMs: source.updatedAtMs,
      };
    }).pipe(
      Effect.timeout("8 seconds"),
      Effect.orElseSucceed(() => undefined),
    );
    if (result) yield* sync(result, true);
  });
  yield* forkParked(
    engine.streamDomainEvents.pipe(
      Stream.runForEach((event) =>
        event.type === "run.updated" &&
        isAssistantCoordinatorThreadId(event.threadId) &&
        (event.payload.status === "completed" || event.payload.status === "interrupted")
          ? handle(event.payload).pipe(Effect.ignoreCause, Effect.forkChild, Effect.asVoid)
          : Effect.void,
      ),
      Effect.ignoreCause,
    ),
  );
});
