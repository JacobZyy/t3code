import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  deriveThreadTitleSeed,
  type StartThreadTurnInput,
} from "@t3tools/client-runtime/operations";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  resolveProjectProviderInstanceEnabled,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { newMessageId, newThreadId } from "~/lib/utils";
import {
  resolveDefaultProviderModelSelection,
  resolveProjectDefaultProviderModelSelection,
} from "~/providerInstances";
import { readProject, readThreadShell, useServerConfigs } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE } from "~/types";
import {
  acknowledgeAssistantThread,
  appendAssistantMessage,
  appendUserMessage,
  getAssistantScope,
} from "./assistantStore";
import { ASSISTANT_INBOX_SCOPE, type AssistantScopeKey } from "./assistantTypes";

export interface SendAssistantMessageInput {
  readonly scopeKey: AssistantScopeKey;
  readonly projectRef: ScopedProjectRef | null;
  readonly text: string;
  readonly targetThreadRef?: ScopedThreadRef | null;
}

export function useSendAssistantMessage() {
  const providersByEnvironment = useEnvironmentProviders();
  const configs = useServerConfigs();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  return async ({
    scopeKey,
    projectRef,
    text: value,
    targetThreadRef,
  }: SendAssistantMessageInput) => {
    const text = value.trim();
    if (!text) return;
    const user = appendUserMessage(scopeKey, text);
    const cleared = () =>
      !getAssistantScope(scopeKey).messages.some((message) => message.id === user.id);
    const failed = (error: unknown) => {
      if (!cleared()) {
        appendAssistantMessage(
          scopeKey,
          thrownErrorMessage(error, m) || m(msg("Failed to send message.")),
        );
      }
    };
    try {
      const project = projectRef && readProject(projectRef);
      if (
        !projectRef ||
        !project ||
        project.archivedAt != null ||
        (scopeKey !== ASSISTANT_INBOX_SCOPE && scopeKey !== scopedProjectKey(projectRef))
      ) {
        appendAssistantMessage(scopeKey, m(msg("Choose a project first")));
        return;
      }
      const { environmentId, projectId } = projectRef;
      const target = targetThreadRef && readThreadShell(targetThreadRef);
      if (
        targetThreadRef &&
        (!target ||
          target.environmentId !== environmentId ||
          target.projectId !== projectId ||
          target.archivedAt !== null ||
          target.deletedAt !== null)
      ) {
        appendAssistantMessage(scopeKey, m(msg("This thread is no longer available")));
        return;
      }

      const settings = configs.get(environmentId)?.settings;
      const defaults = settings && resolveProjectSettings(settings, projectId, project).settings;
      const providers = (providersByEnvironment.get(environmentId) ?? []).filter(
        (provider) =>
          provider.enabled &&
          provider.installed &&
          provider.status !== "error" &&
          provider.status !== "disabled" &&
          provider.availability !== "unavailable" &&
          (!settings ||
            resolveProjectProviderInstanceEnabled(settings, projectId, provider.instanceId)),
      );
      const preferred =
        target?.modelSelection ??
        (defaults ? defaults.defaultModelSelection : project.defaultModelSelection);
      const modelSelection = resolveDefaultProviderModelSelection(
        providers,
        preferred ??
          (settings && resolveProjectDefaultProviderModelSelection(providers, settings, projectId)),
      );
      if (
        !modelSelection?.model ||
        (target && target.providerInstanceId !== modelSelection.instanceId)
      ) {
        appendAssistantMessage(scopeKey, m(msg("Enable a provider in Settings to send a message")));
        return;
      }

      const threadId = target?.id ?? newThreadId();
      const runtimeMode =
        target?.runtimeMode ?? defaults?.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE;
      const interactionMode = target?.interactionMode ?? DEFAULT_INTERACTION_MODE;
      const titleSeed = target?.title ?? deriveThreadTitleSeed({ text, attachments: [] }, m);
      const createdAt = user.createdAt;
      const isRunning = threadRuntimeIsActive(target?.runtime);
      const input: StartThreadTurnInput = {
        threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode,
        interactionMode,
        createdAt,
        ...(target
          ? { dispatchMode: isRunning ? "steer" : "auto" }
          : {
              modelSelection,
              titleSeed,
              bootstrap: {
                createThread: {
                  projectId,
                  title: titleSeed,
                  modelSelection,
                  runtimeMode,
                  interactionMode,
                  branch: null,
                  worktreePath: null,
                  createdAt,
                },
              },
            }),
      };
      const currentEntry = () =>
        getAssistantScope(scopeKey).radar.find(
          (entry) => entry.environmentId === environmentId && entry.threadId === threadId,
        );
      const before = currentEntry();
      const result = await startTurn({ environmentId, input });
      if (result._tag === "Failure") {
        failed(squashAtomCommandFailure(result));
        return;
      }
      if (cleared()) return;
      const current = currentEntry();
      const newer = current !== before ? current : undefined;
      acknowledgeAssistantThread(
        scopeKey,
        user.id,
        target ? m(msg("Sent")) : m(msg("Thread created")),
        {
          environmentId,
          threadId,
          projectId,
          title: newer?.title ?? titleSeed,
          status: newer?.status ?? (isRunning ? "running" : "launching"),
          updatedAt: newer?.updatedAt ?? createdAt,
        },
      );
    } catch (error) {
      failed(error);
    }
  };
}
