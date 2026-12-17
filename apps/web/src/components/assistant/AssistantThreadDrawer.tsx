import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { Maximize2Icon, XIcon } from "lucide-react";
import { useLayoutEffect } from "react";

import { ComposerHandleContext } from "~/composerHandleContext";
import { isElectron } from "~/env";
import { useStableCallback } from "~/hooks/useStableCallback";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useHiddenThreadKeys, useQuietThreadShell } from "~/state/entities";
import { environmentUnreachableAtom } from "~/state/presentation";
import { useEnvironmentShellStatus } from "~/state/shell";
import { useEnvironmentThread } from "~/state/threads";
import { useThreadPopout } from "~/threadPopoutStore";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
} from "~/threadRoutes";
import ChatView from "../ChatView";
import { PoppedOutThreadState } from "../ThreadPopoutHost";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function AssistantThreadDrawer({
  threadRef,
  coordinatorRef,
}: {
  threadRef: ScopedThreadRef;
  coordinatorRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, threadId } = threadRef;
  const shell = useQuietThreadShell(threadRef);
  const hidden = useHiddenThreadKeys().has(threadKey(threadRef));
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(
    useEnvironmentShellStatus(environmentId),
  );
  const unlisted = !shell && !hidden;
  useOpenThreadFamily(threadRef, bootstrapComplete && unlisted);
  const detail = useEnvironmentThread(unlisted ? environmentId : null, unlisted ? threadId : null);
  const state = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: shell !== null,
    serverThreadDeleted: shell?.deletedAt != null,
    draftThreadExists: false,
    unlistedThreadDetail: detail,
    environmentUnreachable: useAtomValue(environmentUnreachableAtom(environmentId)),
  });
  const thread = shell ?? Option.getOrNull(detail.data)?.thread;
  const title = hidden ? gt`Thread unavailable` : (thread?.title ?? gt`Local session`);
  const close = useDrawerClose(coordinatorRef);

  const openFull = () =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });

  return (
    <aside
      {...workspaceAreaProps("assistant-thread", 2)}
      aria-label={title}
      className="flex min-h-0 w-[52%] min-w-0 flex-col border-l @max-[46rem]/assistant:w-full"
    >
      <WorkspacePageHeader electron={isElectron} className="gap-1 border-b">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
        <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
          <SharedTooltipTrigger
            label={gt`Open full screen`}
            render={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt`Open full screen`}
                onClick={openFull}
              />
            }
          >
            <Maximize2Icon aria-hidden />
          </SharedTooltipTrigger>
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt`Close`}
            onClick={() => close(false)}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      </WorkspacePageHeader>
      <div data-side-chat-pane className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {hidden || state !== "ready" ? (
          <p role="status" className="m-auto text-sm text-muted-foreground">
            {!hidden && state === "loading" ? gt`Loading the thread…` : gt`Thread unavailable`}
          </p>
        ) : poppedOut ? (
          <PoppedOutThreadState threadRef={threadRef} />
        ) : (
          <BackgroundThreadContext value>
            <ComposerHandleContext value={null}>
              <ChatView
                environmentId={environmentId}
                threadId={threadId}
                routeKind="server"
                embedded={{ hostRef: threadRef, openToolDiff: openFull, runShellCommand: openFull }}
              />
            </ComposerHandleContext>
          </BackgroundThreadContext>
        )}
      </div>
    </aside>
  );
}
export function useDrawerClose(coordinatorRef: ScopedThreadRef | null) {
  const navigate = useNavigate();
  const close = useStableCallback(
    (replace: boolean) =>
      void navigate({
        to: "/assistant",
        search: ({ project, inboxProject }) =>
          project ? { project } : inboxProject ? { inboxProject } : {},
        replace,
      }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The route drawer and native panel share the same space. Opening either leaves the other's tabs intact.
  useLayoutEffect(() => {
    if (!coordinatorRef) return;
    const panels = useRightPanelStore.getState();
    if (selectThreadRightPanelState(panels.byThreadKey, coordinatorRef).isOpen) {
      panels.close(coordinatorRef);
    }
    return useRightPanelStore.subscribe((state, previous) => {
      if (
        selectThreadRightPanelState(state.byThreadKey, coordinatorRef).isOpen &&
        !selectThreadRightPanelState(previous.byThreadKey, coordinatorRef).isOpen
      )
        close(true);
    });
  }, [coordinatorRef, close]);
  return close;
}
