import { useAtomValue } from "@effect/atom-react";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  threadFollowsConnection,
  type EnvironmentProject,
} from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  isAssistantCoordinatorThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { useEffect } from "react";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { seedDraftModelSelection } from "~/lib/seedDraftModelSelection";
import { cn, newAssistantCoordinatorThreadId, newDraftId } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useHiddenThreadKeys, useProjects, useQuietThreadShells } from "~/state/entities";
import { readEnvironment } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { useEnvironmentShellStatus } from "~/state/shell";
import { environmentThreadShells } from "~/state/threads";
import { useThreadPopout } from "~/threadPopoutStore";
import { isThreadRouteSnapshotAuthoritative } from "~/threadRoutes";
import ChatView from "../ChatView";
import { PoppedOutThreadState } from "../ThreadPopoutHost";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Empty, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { AssistantThreadDrawer } from "./AssistantThreadDrawer";

function useCoordinator(project: EnvironmentProject | undefined) {
  const environmentId = project?.environmentId ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const ready = isThreadRouteSnapshotAuthoritative(useEnvironmentShellStatus(environmentId));
  const projectRef = project ? scopeProjectRef(project.environmentId, project.id) : null;
  // A hidden coordinator still owns this project. Never replace it with a new draft.
  const serverId = useAtomValue(
    environmentThreadShells.threadShellsForProjectRefsAtom(projectRef ? [projectRef] : []),
    (shells) => {
      let latest = null;
      for (const shell of shells) {
        if (
          isAssistantCoordinatorThreadId(shell.id) &&
          shell.archivedAt === null &&
          shell.deletedAt === null &&
          (!latest || shell.updatedAt > latest.updatedAt)
        )
          latest = shell;
      }
      return latest?.id ?? null;
    },
  );
  const hiddenKeys = useHiddenThreadKeys();
  const key = projectRef && `assistant:${scopedProjectKey(projectRef)}`;
  const draftKey = useComposerDraftStore((store) =>
    key ? store.logicalProjectDraftThreadKeyByLogicalProjectKey[key] : null,
  );
  const draftId = draftKey ? DraftId.make(draftKey) : null;
  const draft = useComposerDraftStore((store) => draftId && store.getDraftSession(draftId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reserve a native draft in the composer store only after the live shell confirms no coordinator exists.
  useEffect(() => {
    if (!ready || !canOperate || serverId || draft || !project || !projectRef || !key) return;
    const store = useComposerDraftStore.getState();
    const existing = store.logicalProjectDraftThreadKeyByLogicalProjectKey[key];
    if (existing && store.getDraftSession(DraftId.make(existing))) return;
    const settings =
      readEnvironment(project.environmentId)?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
    const id = newDraftId();
    store.setLogicalProjectDraftThreadId(key, projectRef, id, {
      threadId: newAssistantCoordinatorThreadId(),
      runtimeMode: resolveProjectSettings(settings, project.id, project).settings
        .defaultRuntimeMode,
      environmentSelection: "manual",
    });
    seedDraftModelSelection(id, projectRef);
  }, [ready, canOperate, serverId, draft, project, key, projectRef]);

  // Keep the draft target until native promotion moves the composer to the server.
  const threadId = serverId ?? draft?.threadId;
  const threadRef = environmentId && threadId ? scopeThreadRef(environmentId, threadId) : null;
  const hidden = threadRef !== null && hiddenKeys.has(threadKey(threadRef));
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
  const shells = useQuietThreadShells();
  const inbox = !projectKey;
  const options = projects.map((project) => ({
    project,
    key: scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
  }));
  const active = options.filter(({ project }) => project.archivedAt == null);
  const selected = inbox
    ? (active.find(({ key }) => key === inboxProject) ??
      (active.length === 1 ? active[0] : undefined))
    : options.find(({ key }) => key === projectKey);
  const project = selected?.project;
  const repos = inbox
    ? active.reduce((total, item) => total + (item.project.trackedFolders?.length ?? 0), 0)
    : (project?.trackedFolders?.length ?? 0);
  let count = 0;
  for (const shell of shells) {
    if (
      shell.archivedAt === null &&
      shell.deletedAt === null &&
      (inbox || scopedProjectKey(shell) === projectKey) &&
      (threadFollowsConnection(shell) || shell.remoteWorking)
    ) {
      count++;
    }
  }

  const { threadRef, draftId, unavailable } = useCoordinator(
    project?.archivedAt == null ? project : undefined,
  );
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  const picker = inbox && active.length > 0 && (
    <Select
      value={selected?.key ?? null}
      onValueChange={(key) => {
        if (key) void navigate({ search: { inboxProject: key }, replace: true });
      }}
    >
      <SelectTrigger
        variant={selected ? "ghost" : "default"}
        size={selected ? "compact" : "default"}
        aria-label={gt`Choose a project`}
      >
        <SelectValue placeholder={gt`Choose a project`}>{project?.title}</SelectValue>
      </SelectTrigger>
      <SelectPopup matchTriggerWidth={false}>
        {active.map(({ project, key }) => (
          <SelectItem key={key} value={key}>
            {project.title}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
  const header = (
    <div className="@container/header flex min-w-0 flex-1 items-center gap-2">
      <h1 className="truncate text-sm font-semibold">
        {inbox ? gt`Global Inbox` : (project?.title ?? gt`Project unavailable`)}
      </h1>
      {picker && selected && (
        <div className="flex min-w-0 max-w-1/2 [-webkit-app-region:no-drag]">{picker}</div>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums @max-[28rem]/header:hidden">
        <span>{gt`${plural({ repos }, { one: part`${{ repos }} repo`, other: part`${{ repos }} repos` })}`}</span>
        <span aria-hidden>·</span>
        <span>{gt`${plural({ count }, { one: part`${{ count }} active session`, other: part`${{ count }} active sessions` })}`}</span>
      </div>
    </div>
  );

  return (
    <>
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
            key={selected?.key}
            {...threadRef}
            {...(draftId ? { routeKind: "draft", draftId } : { routeKind: "server" })}
            assistantHeader={header}
            reserveTitleBarControlInset={!drawerRef}
            forceExpandedMobileComposer
          />
        ) : (
          <>
            <WorkspacePageHeader
              electron={isElectron}
              reserveNativeControls={isElectron && !drawerRef}
            >
              {header}
            </WorkspacePageHeader>
            {threadRef ? (
              <PoppedOutThreadState threadRef={threadRef} />
            ) : picker && !selected ? (
              <Empty size="hero">
                <EmptyTitle>
                  <T>What would you like to work on?</T>
                </EmptyTitle>
                <div className="w-64 max-w-full">{picker}</div>
              </Empty>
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
    </>
  );
}
