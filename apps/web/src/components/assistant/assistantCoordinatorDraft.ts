import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { seedDraftModelSelection } from "~/lib/seedDraftModelSelection";
import { newAssistantCoordinatorThreadId, newDraftId } from "~/lib/utils";
import { readProject } from "~/state/entities";
import { readEnvironment } from "~/state/environments";

export function assistantCoordinatorLogicalKey(projectRef: ScopedProjectRef) {
  return `assistant:${scopedProjectKey(projectRef)}`;
}

export function ensureAssistantCoordinatorDraft(projectRef: ScopedProjectRef) {
  const key = assistantCoordinatorLogicalKey(projectRef);
  const store = useComposerDraftStore.getState();
  const existing = store.logicalProjectDraftThreadKeyByLogicalProjectKey[key];
  if (existing) {
    const draftId = DraftId.make(existing);
    const draft = store.getDraftSession(draftId);
    if (draft) return { draftId, threadId: draft.threadId };
  }

  const settings =
    readEnvironment(projectRef.environmentId)?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
  const draftId = newDraftId();
  const threadId = newAssistantCoordinatorThreadId();
  store.setLogicalProjectDraftThreadId(key, projectRef, draftId, {
    threadId,
    runtimeMode: resolveProjectSettings(settings, projectRef.projectId, readProject(projectRef))
      .settings.defaultRuntimeMode,
    environmentSelection: "manual",
  });
  seedDraftModelSelection(draftId, projectRef);
  return { draftId, threadId };
}
