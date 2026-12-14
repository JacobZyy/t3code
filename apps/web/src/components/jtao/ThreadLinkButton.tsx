import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { MessageSquareIcon } from "lucide-react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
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
  threadRef,
  draftId,
}: {
  readonly title: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly draftId: DraftId | null;
}) {
  const gt = useGT();
  const router = useRouter();

  function openThread() {
    if (threadRef) {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
    } else if (draftId) {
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
