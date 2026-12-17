import { bugThreadRoute } from "../assistant/routeState";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  isAssistantCoordinatorThreadId,
  isBugInvestigationThreadId,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { MessageSquareIcon } from "lucide-react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { readProjects } from "../../state/entities";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

export function useDraftTitle(draftId: DraftId | null) {
  return useComposerDraftStore((state) =>
    draftId
      ? state.getComposerDraft(draftId)?.prompt.trim().split("\n", 1)[0]?.slice(0, 100)
      : null,
  );
}

export function ThreadLinkButton({
  title,
  projectRef,
  threadRef,
  draftId,
  related,
}: {
  related?: { workItem: string; workspace: string } | { bug: string };
  readonly title: string;
  readonly projectRef: ScopedProjectRef | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly draftId: DraftId | null;
}) {
  const gt = useGT();
  const router = useRouter();

  function openThread() {
    if (threadRef) {
      if (isBugInvestigationThreadId(threadRef.threadId)) {
        void router.navigate(bugThreadRoute(threadRef));
        return;
      }
      if (
        projectRef &&
        readProjects().some(
          (project) =>
            project.environmentId === projectRef.environmentId &&
            project.id === projectRef.projectId &&
            project.archivedAt == null,
        )
      ) {
        const project = scopedProjectKey(projectRef);
        void router.navigate({
          to: "/assistant",
          search: isAssistantCoordinatorThreadId(threadRef.threadId)
            ? { project, ...related }
            : { project, env: threadRef.environmentId, thread: threadRef.threadId },
        });
        return;
      }
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
    } else if (draftId) {
      const draft = useComposerDraftStore.getState().getDraftSession(draftId);
      if (draft && isAssistantCoordinatorThreadId(draft.threadId)) {
        void router.navigate({
          to: "/assistant",
          search: { project: scopedProjectKey(draft), ...related },
        });
        return;
      }
      void router.navigate({ to: "/draft/$draftId", params: buildDraftThreadRouteParams(draftId) });
    } else {
      toastManager.add({ type: "warning", title: gt`Thread not found or archived` });
    }
  }

  return (
    <Button variant="outline" size="xs-multiline" onClick={openThread} title={title}>
      <MessageSquareIcon aria-hidden />
      <span className="line-clamp-2 min-w-0 flex-1 text-start wrap-anywhere">{title}</span>
    </Button>
  );
}
