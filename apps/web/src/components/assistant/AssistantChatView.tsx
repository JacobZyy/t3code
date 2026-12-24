import { useComposerHandleContext } from "~/composerHandleContext";
import { useBugOverview } from "../jtao/bugStore";
import { useJtaoOverview } from "../jtao/jtaoStore";
import * as Schema from "effect/Schema";
import { projectEnvironment } from "~/state/projects";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { revealAssistantItem } from "./assistantSidebarActions";
import { BugChatPane } from "./BugChatPane";
import { useAtomValue } from "@effect/atom-react";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  RunId,
  TopicId,
  AuthOrchestrationOperateScope,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useLocation, Navigate, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useRef, useState, useEffect } from "react";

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
import { Button } from "../ui/button";
import type { AssistantRouteSearch } from "./routeState";
import { useServerConfigs } from "~/state/entities";
import { ActiveTopicStrip, useThreadTopics } from "./ActiveTopicStrip";
import { Conversation } from "./RelatedConversationPanel";
import {
  associationSearch,
  chainSearch,
  runTarget,
  topicContext,
  bugContext,
  workItemContext,
} from "./relatedConversation";
import { AssistantThreadDrawer, useDrawerClose } from "./AssistantThreadDrawer";
import {
  assistantCoordinatorLogicalKey,
  ensureAssistantCoordinatorDraft,
} from "./assistantCoordinatorDraft";
import {
  resolveAssistantCoordinatorThread,
  resolveDefaultAssistantProject,
} from "./assistantSidebarModel";

const isTopicId = Schema.is(TopicId);

function useCoordinator(project: EnvironmentProject | undefined) {
  const environmentId = project?.environmentId ?? null;
  const writable = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperate = writable && project?.archivedAt == null;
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
  const threadId = serverId ?? (project?.archivedAt == null ? draft?.threadId : undefined);
  const threadRef = environmentId && threadId ? scopeThreadRef(environmentId, threadId) : null;
  const hidden = threadRef !== null && hiddenKeys.has(threadKey(threadRef));
  // Keep the active family available even when sidebar search hides its project.
  useOpenThreadFamily(serverId && !hidden ? threadRef : null, true);
  return {
    threadRef: hidden ? null : threadRef,
    draftId: draft?.threadId === threadId ? draftId : null,
    writable,
    unavailable: hidden || (ready && !canOperate),
  };
}

export function AssistantChatView({
  bugThread,
  ...props
}: Parameters<typeof CoordinatorChatView>[0] & { bugThread?: ScopedThreadRef | null }) {
  const history = !props.projectKey && !props.inboxProject ? props.drawerRef : null;
  useOpenThreadFamily(history, true);
  if (history)
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden">
        <ChatView key={threadKey(history)} {...history} routeKind="server" />
      </SidebarInset>
    );
  return bugThread ? (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <BugChatPane key={threadKey(bugThread)} thread={bugThread} />
    </SidebarInset>
  ) : (
    <CoordinatorChatView {...props} />
  );
}
function CoordinatorChatView({
  projectKey,
  inboxProject,
  drawerRef,
  search = {},
}: {
  search?: AssistantRouteSearch;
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

  const { threadRef, draftId, unavailable, writable } = useCoordinator(project);
  const update = useOrchestrationCommand(projectEnvironment.update);
  async function restoreProject(parent: EnvironmentProject) {
    const result = await update({
      environmentId: parent.environmentId,
      input: { projectId: parent.id, archived: false },
    });
    if (result._tag === "Success") revealAssistantItem(parent, null);
  }
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  const live = !poppedOut && !draftId ? threadRef : null;
  const configs = useServerConfigs();
  const supportsTopics =
    !!live && configs.get(live.environmentId)?.environment.capabilities.topicCapsules === true;
  const topics = useThreadTopics(supportsTopics ? live : null);
  const topic = topics.find((t) => t.id === search.topic);
  const openTopic = (t: (typeof topics)[number]) =>
    void navigate({ to: "/assistant", search: { project: selectedKey!, topic: t.id } });
  const composer = useComposerHandleContext();

  const work = useJtaoOverview({ eager: false }).snapshot?.items.find(
    (i) => i.id === search.workItem && (!search.workspace || i.workspacePath === search.workspace),
  );
  const bug = useBugOverview(!!search.bug).snapshot?.cards.find((c) => c.id === search.bug);
  const association = !live
    ? null
    : supportsTopics && isTopicId(search.topic)
      ? topicContext(search.topic, topic?.title ?? gt`Topic`)
      : supportsTopics && search.run
        ? runTarget(RunId.make(search.run), gt`Reply chain`)
        : search.workItem
          ? workItemContext(search.workItem, search.workspace, work?.title ?? gt`Work item`)
          : search.bug
            ? bugContext(search.bug, bug?.title ?? gt`Bug`)
            : null;
  const close = useDrawerClose(association ? live : null);
  const hasDrawer = !!(drawerRef || association);
  const main = useRef<HTMLDivElement>(null);
  const focusAfterClose = useRef<string | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Navigation can resolve while the narrow layout still hides the editor.
  useEffect(() => {
    const target = focusAfterClose.current;
    focusAfterClose.current = undefined;
    if (target && target === selectedKey && !hasDrawer) {
      main.current?.ownerDocument.defaultView?.requestAnimationFrame(() =>
        composer?.current?.focusAfterHandoff(),
      );
    }
  }, [hasDrawer, selectedKey, composer]);
  const locationKey = useLocation({ select: (l) => l.state.__TSR_key });
  const [repeat, bump] = useState(0);
  const focus = search.focus
    ? {
        id: search.focus,
        key: JSON.stringify([locationKey, search.focus, search.focusRun, repeat]),
        ...(search.focusRun && { runId: RunId.make(search.focusRun) }),
      }
    : undefined;
  const locate = (id: string, runId?: RunId) => {
    const narrow = main.current?.getClientRects().length === 0;
    if (!narrow && search.focus === id && search.focusRun === runId) {
      bump((n) => n + 1);
      return;
    }
    void navigate({
      to: "/assistant",
      search: {
        ...associationSearch(association, narrow),
        ...(selectedKey && { project: selectedKey }),
        focus: id,
        ...(runId && { focusRun: runId }),
      },
      replace: true,
    });
  };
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
          ref={main}
          {...workspaceAreaProps("assistant", 1)}
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            // Keep ChatView's fixed title bar controls inside its own column beside the drawer.
            hasDrawer && "contain-layout @max-[46rem]/assistant:hidden",
          )}
        >
          {threadRef && !poppedOut ? (
            <ChatView
              key={selectedKey}
              {...threadRef}
              {...(draftId ? { routeKind: "draft", draftId } : { routeKind: "server" })}
              onSelectProject={selectProject}
              topics={supportsTopics ? topics : undefined}
              entryFocus={focus}
              onViewReplyChain={
                supportsTopics
                  ? (run, topicId, messageId) =>
                      void navigate({
                        to: "/assistant",
                        search: { project: selectedKey!, ...chainSearch(run, topicId, messageId) },
                      })
                  : undefined
              }
              headerSubBar={
                topics.length > 0 ? (
                  <ActiveTopicStrip
                    activeTopicId={search.topic}
                    topics={topics}
                    onOpen={openTopic}
                  />
                ) : null
              }
              topicMenu={
                supportsTopics
                  ? {
                      label: gt({ context: "thread menu" })`Topics`,
                      entries: topics.map((t) => ({
                        id: t.id,
                        label: t.title,
                        open: () => openTopic(t),
                      })),
                    }
                  : undefined
              }
              reserveTitleBarControlInset={!hasDrawer}
              forceExpandedMobileComposer={draftId !== null}
            />
          ) : (
            <>
              <WorkspacePageHeader
                electron={isElectron}
                reserveNativeControls={isElectron && !hasDrawer}
              >
                <h1 className="truncate text-sm font-semibold">
                  {project?.title ?? gt`Project unavailable`}
                </h1>
              </WorkspacePageHeader>
              {threadRef ? (
                <PoppedOutThreadState threadRef={threadRef} />
              ) : project?.archivedAt != null && writable ? (
                <div className="m-auto flex flex-col items-center gap-3">
                  <p
                    role="status"
                    className="text-sm text-muted-foreground"
                  >{gt`Project archived`}</p>
                  <Button onClick={() => void restoreProject(project)}>{gt`Restore`}</Button>
                </div>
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
        {association && live && (
          <aside
            {...workspaceAreaProps("assistant-thread", 2)}
            className="flex min-h-0 w-[52%] min-w-0 flex-col border-l @max-[46rem]/assistant:w-full"
          >
            <Conversation
              key={threadKey(live) + association.contextId}
              association={association}
              threadRef={live}
              topic={topic}
              anchorMessageId={search.topicMessage}
              anchorRunId={search.topicRun ? RunId.make(search.topicRun) : undefined}
              split
              locate={locate}
              onClose={() => close(false)}
              onContinue={(record, response) => {
                const handle = composer?.current;
                if (
                  !handle ||
                  (record && !handle.attachAssociation(record)) ||
                  (record?.kind !== "topic" && response && !handle.replyToResponse(response))
                )
                  return false;
                if (main.current?.getClientRects().length === 0) {
                  focusAfterClose.current = selectedKey;
                  close(true);
                }
                return true;
              }}
              onLink={(link) =>
                void navigate({
                  to: "/assistant",
                  search: {
                    project: selectedKey!,
                    ...link,
                    ...("thread" in link && { env: live.environmentId }),
                  },
                })
              }
            />
          </aside>
        )}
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
