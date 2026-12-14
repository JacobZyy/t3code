import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  threadFollowsConnection,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { THREAD_STATUS_TEXT } from "@t3tools/client-runtime/state/thread-activity-announcement";
import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import { msg } from "gt-react";
import { useContext, useEffect } from "react";

import { m } from "~/i18n/messages";
import { useQuietThreadShells } from "~/state/entities";
import { liveShellEnvironmentIdsAtom } from "~/state/shell";
import { environmentThreadShells } from "~/state/threads";
import {
  resolveBackgroundThreadRequest,
  resolveBackgroundThreadRunStatus,
} from "../backgroundThreadAnnouncement";
import { syncThreadMilestone, useAssistantScope } from "./assistantStore";
import type { AssistantScopeKey, AssistantThreadLink } from "./assistantTypes";

function latestAnswer(shell: EnvironmentThreadShell) {
  const message = shell.source.latestVisibleMessage;
  return message?.role === "assistant" ? assistantCitationsToPlainText(message.text).trim() : "";
}

export function assistantThreadMilestone(shell: EnvironmentThreadShell): {
  link: AssistantThreadLink;
  eventId?: string | undefined;
} {
  const link = {
    environmentId: shell.environmentId,
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    updatedAt: shell.updatedAt,
  };
  const { request, requestId } = resolveBackgroundThreadRequest(shell);
  if (request) {
    const question =
      request === "input" && shell.runtime?.status === "waiting" && latestAnswer(shell);
    return {
      link: {
        ...link,
        status: "waiting_user",
        latestSummary: question || m(THREAD_STATUS_TEXT[request]),
      },
      eventId: requestId ?? shell.pendingUserInputAt ?? shell.latestRun?.runId,
    };
  }
  if (threadFollowsConnection(shell) || shell.remoteWorking) {
    return { link: { ...link, status: "running" } };
  }
  if (shell.latestRun === null) return { link: { ...link, status: "launching" } };

  const eventId = shell.latestRun.runId;
  const status = resolveBackgroundThreadRunStatus(shell);
  if (status === "failed") {
    const latestSummary = shell.runtime?.lastError?.trim() || m(msg("Thread failed"));
    return { link: { ...link, status: "error", latestSummary }, eventId };
  }
  if (
    status === "cancelled" ||
    status === "interrupted" ||
    status === "rolled_back" ||
    (status === null && shell.source.latestRunStopRequested)
  ) {
    return {
      link: { ...link, status: "error", latestSummary: m(THREAD_STATUS_TEXT.stopped) },
      eventId,
    };
  }
  if (status !== "completed") return { link: { ...link, status: "running" } };

  return {
    link: {
      ...link,
      status: "done",
      latestSummary: latestAnswer(shell) || m(msg("Thread completed")),
    },
    eventId,
  };
}

export function useAssistantThreadSync(scopeKey: AssistantScopeKey) {
  const { radar } = useAssistantScope(scopeKey);
  const shells = useQuietThreadShells();
  const live = useAtomValue(liveShellEnvironmentIdsAtom);
  const registry = useContext(RegistryContext);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirror native shell milestones into the persistent assistant store
  useEffect(() => {
    if (!radar.length) return;
    const pending = new Map(
      radar
        .filter((entry) => live.has(entry.environmentId))
        .map((entry) => [threadKey(entry), entry]),
    );
    const sync = (shell: EnvironmentThreadShell | null) => {
      if (!shell || shell.deletedAt !== null) return;
      const { link, eventId } = assistantThreadMilestone(shell);
      syncThreadMilestone(scopeKey, link, eventId);
    };
    // Quiet shells already carry settled replies. Only active or unlisted links need
    // individual live subscriptions, never a full transcript.
    for (const shell of shells) {
      if (pending.size === 0) break;
      const key = threadKey({ environmentId: shell.environmentId, threadId: shell.id });
      if (!pending.has(key) || threadFollowsConnection(shell)) continue;
      pending.delete(key);
      sync(shell);
    }
    const unsubscribe = Array.from(pending.values(), (entry) =>
      registry.subscribe(environmentThreadShells.threadShellAtom(entry), sync, { immediate: true }),
    );
    return () => {
      for (const stop of unsubscribe) stop();
    };
  }, [live, radar, registry, scopeKey, shells]);
}
