import { useAtomValue } from "@effect/atom-react";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  useAllEnvironmentShellsBootstrapped,
  useHiddenThreadKeys,
  useProjects,
} from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { useEnvironmentShellStatus } from "~/state/shell";
import { environmentThreadShells } from "~/state/threads";
import { useThreadPopout } from "~/threadPopoutStore";
import { isThreadRouteSnapshotAuthoritative } from "~/threadRoutes";
import ChatView from "../ChatView";
import { NoProjectsHero } from "../NoProjectsHero";
import { SidebarInset } from "../ui/sidebar";
import { PoppedOutThreadState } from "../ThreadPopoutHost";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { AssistantThreadDrawer } from "./AssistantThreadDrawer";
import {
  assistantCoordinatorLogicalKey,
  ensureAssistantCoordinatorDraft,
} from "./assistantCoordinatorDraft";
import {
  resolveAssistantCoordinatorThread,
  resolveDefaultAssistantProject,
} from "./assistantSidebarModel";

function useCoordinator(project: EnvironmentProject | undefined) {
  const environmentId = project?.environmentId ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const ready = isThreadRouteSnapshotAuthoritative(useEnvironmentShellStatus(environmentId));
  const projectRef = project ? scopeProjectRef(project.environmentId, project.id) : null;
  // A hidden coordinator still owns this project. Never replace it with a new draft.
  const serverId = useAtomValue(
    environmentThreadShells.threadShellsForProjectRefsAtom(projectRef ? [projectRef] : []),
    (shells) => resolveAssistantCoordinatorThread(shells)?.id ?? null,
  );
  const hiddenKeys = useHiddenThreadKeys();
  const key = projectRef && assistantCoordinatorLogicalKey(projectRef);
  const draftKey = useComposerDraftStore((store) =>
    key ? store.logicalProjectDraftThreadKeyByLogicalProjectKey[key] : null,
  );
  const draftId = draftKey ? DraftId.make(draftKey) : null;
  const draft = useComposerDraftStore((store) => draftId && store.getDraftSession(draftId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reserve a native draft in the composer store only after the live shell confirms no coordinator exists.
  useEffect(() => {
    if (!ready || !canOperate || serverId || draft || !projectRef) return;
    ensureAssistantCoordinatorDraft(projectRef);
  }, [ready, canOperate, serverId, draft, projectRef]);

  // Keep the draft target until native promotion moves the composer to the server.
  const threadId = serverId ?? draft?.threadId;
  const threadRef = environmentId && threadId ? scopeThreadRef(environmentId, threadId) : null;
  const hidden = threadRef !== null && hiddenKeys.has(threadKey(threadRef));
  // Keep the active family available even when sidebar search hides its project.
  useOpenThreadFamily(serverId && !hidden ? threadRef : null, true);
  return {
    threadRef: hidden ? null : threadRef,
    draftId: draft?.threadId === threadId ? draftId : null,
    unavailable: hidden || (ready && !canOperate),
  };
}

export function AssistantChatView({
  projectKey,
  inboxProject,
  drawerRef,
}: {
  projectKey: string | undefined;
  inboxProject: string | undefined;
  drawerRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const navigate = useNavigate({ from: "/assistant" });
  const projects = useProjects();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const selected = projects.find(
    (project) =>
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)) ===
      (projectKey ?? inboxProject),
  );
  const project = useAtomValue(environmentThreadShells.quietThreadShellsAtom, (shells) =>
    projectKey || (selected && selected.archivedAt == null)
      ? selected
      : resolveDefaultAssistantProject(projects, shells),
  );
  const selectedKey =
    project && scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
  function selectProject(projectRef: ScopedProjectRef) {
    void navigate({ to: "/assistant", search: { project: scopedProjectKey(projectRef) } });
  }

  const { threadRef, draftId, unavailable } = useCoordinator(
    project?.archivedAt == null ? project : undefined,
  );
  const poppedOut = useThreadPopout(threadRef) !== undefined;

  if (!projectKey && !project) return bootstrapped ? <NoProjectsHero /> : null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <div className="@container/assistant flex min-h-0 flex-1">
        {/* Pin the Inbox choice so activity in another project cannot switch the open composer. */}
        {bootstrapped && !projectKey && selectedKey && selectedKey !== inboxProject && (
          <Navigate
            from="/assistant"
            to="/assistant"
            search={(prev) => ({ ...prev, inboxProject: selectedKey })}
            replace
          />
        )}
        <div
          {...workspaceAreaProps("assistant", 1)}
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            // Keep ChatView's fixed title bar controls inside its own column beside the drawer.
            drawerRef && "contain-layout @max-[46rem]/assistant:hidden",
          )}
        >
          {threadRef && !poppedOut ? (
            <ChatView
              key={selectedKey}
              {...threadRef}
              {...(draftId ? { routeKind: "draft", draftId } : { routeKind: "server" })}
              onSelectProject={selectProject}
              reserveTitleBarControlInset={!drawerRef}
              forceExpandedMobileComposer={draftId !== null}
            />
          ) : (
            <>
              <WorkspacePageHeader
                electron={isElectron}
                reserveNativeControls={isElectron && !drawerRef}
              >
                <h1 className="truncate text-sm font-semibold">
                  {project?.title ?? gt`Project unavailable`}
                </h1>
              </WorkspacePageHeader>
              {threadRef ? (
                <PoppedOutThreadState threadRef={threadRef} />
              ) : (
                <p role="status" className="m-auto text-sm text-muted-foreground">
                  {!project
                    ? gt`Project unavailable`
                    : project.archivedAt != null
                      ? gt`Project archived`
                      : unavailable
                        ? gt`Thread unavailable`
                        : gt`Loading the thread…`}
                </p>
              )}
            </>
          )}
        </div>
        {drawerRef && (
          <AssistantThreadDrawer
            threadRef={drawerRef}
            coordinatorRef={poppedOut ? null : threadRef}
          />
        )}
      </div>
    </SidebarInset>
  );
}
