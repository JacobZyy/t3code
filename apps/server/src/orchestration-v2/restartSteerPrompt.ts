import { contextPreview } from "./contextPreview.ts";
import {
  type ComposerContextRecord,
  type MessageId,
  type ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2RunAttempt,
  withMessageSenderNote,
} from "@t3tools/contracts";
import { contextBoundaryOrdinal, isActiveContextRun } from "./contextBoundary.ts";
import {
  type ReplyTopicProjection,
  projectComposerContextForProvider,
} from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";

import { isSlashCommandMessage } from "./ContextHandoffDelivery.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { isProviderCommand } from "./runOutput.ts";

export const readReplyTopics = Effect.fn("readReplyTopics")(function* (
  store: Pick<
    ProjectionStore.ProjectionStoreV2Shape,
    "getThreadRecords" | "getTurnItem" | "getTopicById"
  >,
  threadId: ThreadId,
  records: readonly ComposerContextRecord[],
  promptIds: readonly MessageId[],
) {
  const targets = records.filter(
    (r) =>
      (r.kind === "response" && "citation" in r && r.citation.threadId === threadId) ||
      (r.kind === "topic" && "topicId" in r),
  );
  const result = new Map<string, ReplyTopicProjection>();
  if (!targets.length) return result;
  const { thread, runs } = yield* store.getThreadRecords(threadId, ["runs"]);
  const fresh = runs.filter((r) => r.freshContext);
  const boundary = contextBoundaryOrdinal({
    thread,
    runs,
    turnItems: fresh.length
      ? (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemRunIds: fresh.map((r) => r.id),
          turnItemTypes: ["user_message"],
        })).turnItems
      : [],
  });
  const eligible = runs.filter((r) => isActiveContextRun(r, boundary));
  const cache = new Map<string, ReplyTopicProjection>();
  for (const record of targets) {
    const id = record.kind === "response" && "itemId" in record ? record.itemId : undefined;
    const topicId = record.kind === "topic" && "topicId" in record ? record.topicId : undefined;
    const source = id ? yield* store.getTurnItem({ threadId, itemId: id }) : undefined;
    const run = eligible.find((r) => (topicId ? r.topicId === topicId : r.id === source?.runId));
    if (!run) continue;
    const capsule = run.topicId ? yield* store.getTopicById(threadId, run.topicId) : undefined;
    if (!capsule || capsule.status === "excluded" || capsule.pendingStatus?.status === "excluded")
      continue;
    let projection = cache.get(capsule.id);
    if (!projection) {
      const members = eligible
        .filter((r) => r.topicId === capsule.id || r.id === run.id)
        .toSorted((a, b) => b.ordinal - a.ordinal)
        .slice(0, 6);
      const ordinals = new Map(members.map((r) => [r.id, r.ordinal]));
      const { turnItems } = yield* store.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunIds: members.map((r) => r.id),
        turnItemTypes: ["user_message", "assistant_message"],
      });
      const chainItems = turnItems
        .flatMap((item) => {
          const ordinal = item.runId && ordinals.get(item.runId);
          if (
            !ordinal ||
            (item.type !== "user_message" && item.type !== "assistant_message") ||
            (item.type === "user_message" && promptIds.includes(item.messageId)) ||
            !item.text.trim()
          )
            return [];
          return [
            {
              ordinal,
              itemId: item.id,
              role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
              preview: contextPreview(item.text),
            },
          ];
        })
        .sort((a, b) => a.ordinal - b.ordinal)
        .slice(-6);
      projection = { capsule, chainItems };
      cache.set(capsule.id, projection);
    }
    result.set(id ?? "topic:" + topicId, projection);
  }
  return result;
});

export const restartSteerPrompt = Effect.fn("ProviderTurnStartService.restartSteerPrompt")(
  function* (input: {
    readonly attempt: OrchestrationV2RunAttempt;
    readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
    readonly providerMessage: OrchestrationV2ConversationMessage;
    readonly manualResume: boolean;
    readonly supportsReceipts: boolean;
  }) {
    const { attempt, providerMessage } = input;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    // Read after the interrupt settles so late receipts from the previous turn are visible.
    const carriedSteers =
      attempt.reason === "steering_restart" &&
      input.supportsReceipts &&
      !input.manualResume &&
      !isSlashCommandMessage(providerMessage) &&
      !isProviderCommand(providerMessage) &&
      input.attempts.some(
        (previous) =>
          previous.runId === attempt.runId &&
          previous.attemptOrdinal === attempt.attemptOrdinal - 1 &&
          previous.providerInstanceId === attempt.providerInstanceId &&
          previous.providerThreadId === attempt.providerThreadId,
      )
        ? (yield* store.getThreadRecords(providerMessage.threadId, ["turnItems"], {
            turnItemTypes: ["user_message"],
            turnItemStatuses: ["pending"],
            turnItemRunIds: [attempt.runId],
          })).turnItems
            .flatMap((item) =>
              item.type === "user_message" &&
              item.providerThreadId === attempt.providerThreadId &&
              item.messageId !== providerMessage.id &&
              !item.textOmitted &&
              !isSlashCommandMessage({ role: "user", text: item.text }) &&
              (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
                ? [item]
                : [],
            )
            .toSorted((a, b) => a.ordinal - b.ordinal)
        : [];
    const promptMessages = [...carriedSteers, providerMessage];
    const replyTopics = yield* readReplyTopics(
      store,
      providerMessage.threadId,
      promptMessages.flatMap((p) => p.context?.records ?? []),
      [...carriedSteers.map((s) => s.messageId), providerMessage.id],
    );
    const promptText = promptMessages
      .map((part, index) => {
        const text = withMessageSenderNote(
          part,
          projectComposerContextForProvider({
            replyTopics,
            text: part.text,
            records: part.context?.records ?? [],
          }),
        );
        return part.createdBy === "user" && promptMessages[index - 1]?.createdBy === "agent"
          ? `User message:\n${text}`
          : text;
      })
      .join("\n\n");
    const promptAttachments = promptMessages.flatMap((part) => part.attachments);
    return {
      promptText,
      promptAttachments,
      carriedSteerMessageIds: carriedSteers.map((steer) => steer.messageId),
    };
  },
);
