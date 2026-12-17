import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { CommandId, type ScopedThreadRef } from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "../i18n/messages";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { releaseComposerDraftUploads } from "../lib/composerDraftUploads";
import { randomUUID } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { readArchivedThreadShell } from "../lib/archivedThreadsState";
import { readThreadShell } from "../state/entities";
import { orchestrationEnvironment } from "../state/orchestration";
import { useOrchestrationCommand } from "../state/use-orchestration-command";

export function useClearThread() {
  const clearThread = useOrchestrationCommand(orchestrationEnvironment.clearThread);
  return async (target: ScopedThreadRef | DraftId) => {
    const api = readLocalApi();
    if (!api) return;
    const confirmed = await api.dialogs.confirm(
      m(
        msg(
          "Unlike Clear context, this permanently deletes all messages and the draft and resets the session. Child threads and JTAO work item links are preserved. This cannot be undone.",
        ),
      ),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    if (typeof target !== "string") {
      const shell = readThreadShell(target) ?? readArchivedThreadShell(target);
      if (!shell || !threadRuntimeCanArchive(shell.runtime)) return;
      const result = await clearThread({
        environmentId: target.environmentId,
        input: { threadId: target.threadId, commandId: CommandId.make(randomUUID()) },
      });
      if (result._tag !== "Success") return;
      releaseComposerDraftUploads(target);
      useComposerDraftStore.getState().clearDraftThread(target);
    } else {
      releaseComposerDraftUploads(target);
      useComposerDraftStore.getState().clearComposerContent(target);
    }
  };
}
