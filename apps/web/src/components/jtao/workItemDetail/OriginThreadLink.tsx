import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";

import { DraftId, useComposerDraftStore } from "../../../composerDraftStore";
import { environmentThreadShells } from "../../../state/threads";
import { ThreadLinkButton, useDraftTitle } from "../ThreadLinkButton";
import type { WorkItemProgress } from "../types";

const emptyShells = Atom.make<readonly EnvironmentThreadShell[]>([]);

function useOriginThreadShell(threadId: string | undefined) {
  const threads = useAtomValue(
    threadId ? environmentThreadShells.visibleThreadShellsAtom : emptyShells,
  );
  let archived: EnvironmentThreadShell | null = null;
  for (const thread of threads) {
    if (thread.id !== threadId || thread.deletedAt) continue;
    if (!thread.archivedAt) return thread;
    archived = thread;
  }
  return archived;
}

export function OriginThreadLink({
  item,
  showLabel = false,
}: {
  readonly item: WorkItemProgress;
  readonly showLabel?: boolean;
}) {
  const gt = useGT();
  const threadId = item.originSessionId?.trim();
  const shell = useOriginThreadShell(threadId);
  const live = shell && !shell.archivedAt;
  const draftId = useComposerDraftStore((state) => {
    if (!threadId || live) return null;
    for (const [id, draft] of Object.entries(state.draftThreadsByThreadKey)) {
      if (draft.threadId === threadId && !draft.promotedTo) return DraftId.make(id);
    }
    return null;
  });
  const draftTitle = useDraftTitle(draftId);
  if (!threadId || (!live && !draftId && item.originClient !== "t3code")) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {showLabel && (
        <span className="text-xs font-medium text-muted-foreground">{gt`Source thread`}</span>
      )}
      <span className="grid min-w-0 max-w-full">
        <ThreadLinkButton
          related={{ workItem: item.id, workspace: item.workspacePath }}
          title={draftTitle || shell?.title.trim() || threadId.slice(0, 8)}
          projectRef={live ? scopeProjectRef(shell.environmentId, shell.projectId) : null}
          threadRef={live ? scopeThreadRef(shell.environmentId, shell.id) : null}
          draftId={draftId}
        />
      </span>
    </div>
  );
}
