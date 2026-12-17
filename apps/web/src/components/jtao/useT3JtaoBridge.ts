import {
  parseScopedProjectKey,
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, isBugInvestigationThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { primaryServerProvidersAtom } from "../../state/server";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readLastUsedProjectKey } from "../../hooks/useHandleNewThread";
import { reportProjectFailure } from "../../hooks/useProjectGroupUpdate";
import { m } from "../../i18n/messages";
import { newProjectId, newThreadId, newMessageId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  readThreadShell,
  readProjects,
  useProjects,
  useQuietThreadShell,
  waitForProject,
} from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { type Association, workItemContext } from "../assistant/relatedConversation";
import { ensureAssistantCoordinatorDraft } from "../assistant/assistantCoordinatorDraft";
import { resolveAssistantCoordinatorThread } from "../assistant/assistantSidebarModel";
import { bugThreadRoute, readLastAssistantHref } from "../assistant/routeState";
import { getLastHomeThreadTarget, subscribeLastHomeThreadTarget } from "../sidebar/mainAppLocation";
import { toastManager } from "../ui/toast";
import { investigateBug } from "./bugApi";
import { refreshBugOverview } from "./bugStore";
import type { BugCard, BugProjectConfig } from "./bugTypes";

import type { JtaoRouteSearch } from "./routeState";
import {
  buildBugStoryProjectPlan,
  buildWorkItemSessionPrompt,
  findMatchingT3Project,
  jtaoProjectScopes,
  normalizeRepoPath,
  resolveActiveRepoScope,
} from "./t3Context";
import type { NodeProgress, WorkItemProgress, WorkspaceSummary } from "./types";

const EMPTY_SUBSCRIPTION_SNAPSHOT = () => null;

export function useActiveSessionThread() {
  const lastHomeTarget = useSyncExternalStore(
    subscribeLastHomeThreadTarget,
    getLastHomeThreadTarget,
    EMPTY_SUBSCRIPTION_SNAPSHOT,
  );
  const draftId = lastHomeTarget?.kind === "draft" ? lastHomeTarget.draftId : null;
  const draftThread = useComposerDraftStore((state) =>
    draftId ? state.getDraftSession(draftId) : null,
  );
  const serverShell = useQuietThreadShell(
    lastHomeTarget?.kind === "server"
      ? lastHomeTarget.threadRef
      : (draftThread?.promotedTo ?? null),
  );
  return { serverShell, draftThread, draftId };
}

function lastAssistantProject() {
  const search = new URLSearchParams(readLastAssistantHref().split("?", 2)[1]?.split("#", 1)[0]);
  return parseScopedProjectKey(search.get("project") || search.get("inboxProject") || "");
}

export function useActiveSessionRepoContext() {
  const projects = useProjects();
  const { serverShell, draftThread } = useActiveSessionThread();

  const thread = serverShell ?? draftThread;
  const ref = thread
    ? scopeProjectRef(thread.environmentId, thread.projectId)
    : (lastAssistantProject() ?? parseScopedProjectKey(readLastUsedProjectKey() ?? ""));

  return {
    projects,
    projectKey:
      ref &&
      projects.some(
        (project) =>
          project.environmentId === ref.environmentId &&
          project.id === ref.projectId &&
          project.archivedAt == null,
      )
        ? scopedProjectKey(ref)
        : null,
    worktreePath: thread?.worktreePath ?? null,
  };
}

export function useJtaoBoardScope(
  workspaces: readonly WorkspaceSummary[],
  search: JtaoRouteSearch,
) {
  const session = useActiveSessionRepoContext();
  const projects = jtaoProjectScopes(
    session.projects,
    session.projectKey,
    session.worktreePath,
    workspaces,
    search.project,
  );
  const repoScope = resolveActiveRepoScope({
    manualProject: search.project,
    scope: search.scope,
    workspaces,
    projects,
  });
  return { projects, repoScope };
}

type JtaoThreadTarget = Pick<WorkItemProgress, "projectPath" | "workspacePath" | "projectLabel">;
type BugStoryProjectPlan = NonNullable<ReturnType<typeof buildBugStoryProjectPlan>>;

function buildBugStoryProjectUpdate(project: EnvironmentProject, plan: BugStoryProjectPlan) {
  const tracked = new Set(project.trackedFolders?.map((folder) => normalizeRepoPath(folder.path)));
  const missingFolders = plan.trackedFolders.filter(
    (folder) => !tracked.has(normalizeRepoPath(folder.path)),
  );
  const titleChanged = project.title !== plan.title;
  if (!titleChanged && missingFolders.length === 0) return null;

  return {
    projectId: project.id,
    ...(titleChanged ? { title: plan.title } : {}),
    ...(missingFolders.length > 0 ? { trackFolders: missingFolders } : {}),
  };
}

function useEnsureJtaoProject(projectScope: "all" | "primary") {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const createProject = useAtomCommand(projectEnvironment.create, {
    reportFailure: false,
  });
  const updateProject = useAtomCommand(projectEnvironment.update, { reportFailure: false });

  return async (target: JtaoThreadTarget | BugStoryProjectPlan) => {
    const projects = readProjects().filter((project) => project.archivedAt == null);
    const currentProjects =
      projectScope === "primary"
        ? projects.filter((project) => project.environmentId === primaryEnvironmentId)
        : projects;
    const isStory = "trackedFolders" in target;
    const repoPath = isStory ? target.workspaceRoot : target.projectPath || target.workspacePath;
    const storyRoot = isStory ? normalizeRepoPath(repoPath) : null;
    const matchedProject = isStory
      ? currentProjects.find((project) => normalizeRepoPath(project.workspaceRoot) === storyRoot)
      : findMatchingT3Project(target, currentProjects);

    if (isStory && matchedProject) {
      const input = buildBugStoryProjectUpdate(matchedProject, target);
      if (input) {
        const result = await updateProject({ environmentId: matchedProject.environmentId, input });
        if (result._tag === "Failure") {
          reportProjectFailure(
            input.trackFolders
              ? m(msg("Failed to add folder"))
              : m(msg("Failed to rename project")),
            result,
          );
          return null;
        }
      }
    }

    if (!matchedProject && primaryEnvironmentId && repoPath) {
      const projectId = newProjectId();
      const createResult = await createProject({
        environmentId: primaryEnvironmentId,
        input: {
          projectId,
          ...(isStory
            ? target
            : {
                title: target.projectLabel || inferProjectTitleFromPath(repoPath),
                workspaceRoot: repoPath,
              }),
          createWorkspaceRootIfMissing: isStory,
          defaultModelSelection: null,
        },
      });
      if (createResult._tag === "Failure") {
        reportProjectFailure(m(msg("Failed to add project")), createResult);
        return null;
      }
      return {
        projectRef: scopeProjectRef(primaryEnvironmentId, projectId),
        created: true,
      };
    }

    return {
      projectRef: matchedProject
        ? scopeProjectRef(matchedProject.environmentId, matchedProject.id)
        : null,
      created: false,
    };
  };
}

export function useStartDeliveryThread() {
  const ensure = useEnsureJtaoProject("primary");
  const navigate = useNavigate();
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  return async (workspace: WorkspaceSummary, name: string, prompt: string, title: string) => {
    const providers = appAtomRegistry.get(primaryServerProvidersAtom).filter((p) => p.enabled);
    const provider =
      providers.find((p) => p.instanceId === name) ?? providers.find((p) => p.driver === name);
    const model = provider?.models.find((candidate) => candidate.isDefault) ?? provider?.models[0];
    if (!provider || !model) throw new Error(m(msg`No available model for ${{ name }}.`));
    const project = await ensure({
      workspacePath: workspace.path,
      projectPath: workspace.path,
      projectLabel: workspace.label,
    });
    if (!project?.projectRef) throw new Error(m(msg("No matching project")));
    const { environmentId, projectId } = project.projectRef;
    const modelSelection = { instanceId: provider.instanceId, model: model.slug };
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    const result = await start({
      environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text: prompt, attachments: [] },
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt,
        bootstrap: {
          createThread: {
            projectId,
            title,
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
      },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };
}

export function useEnsureBugStoryProject() {
  const ensureProject = useEnsureJtaoProject("primary");
  return async (mapping: BugProjectConfig) => {
    const plan = buildBugStoryProjectPlan(mapping);
    if (plan) await ensureProject(plan);
  };
}

function useOpenAssistantCoordinator(projectScope: "all" | "primary", primaryCanOperate?: boolean) {
  const navigate = useNavigate();
  const ensureProject = useEnsureJtaoProject(projectScope);

  return async (
    target: JtaoThreadTarget | BugStoryProjectPlan,
    prompt: string,
    association: Association,
  ) => {
    const project = await ensureProject(target);
    if (!project) return null;
    const { projectRef } = project;
    if (!projectRef) {
      toastManager.add({
        type: "error",
        title: m(msg("No matching project")),
        description: m(msg("Add the corresponding repository in T3 Code to start a thread.")),
      });
      return null;
    }

    if (project.created) await waitForProject(projectRef, 3_000).catch(() => null);
    const server = resolveAssistantCoordinatorThread(
      appAtomRegistry.get(environmentThreadShells.threadShellsForProjectRefsAtom([projectRef])),
    );
    const canOperate =
      primaryCanOperate ??
      readEnvironmentScope(projectRef.environmentId, AuthOrchestrationOperateScope);
    const draft = !server && canOperate ? ensureAssistantCoordinatorDraft(projectRef) : null;
    const threadId = server?.id ?? draft?.threadId;
    if (threadId && canOperate) {
      const composer = draft?.draftId ?? scopeThreadRef(projectRef.environmentId, threadId);
      const store = useComposerDraftStore.getState();
      const current = store.getComposerDraft(composer)?.prompt ?? "";
      const combined = current ? `${current}\n\n${prompt}` : prompt;
      store.setPrompt(composer, current.includes(prompt) ? current : combined, [association]);
    }
    await navigate({ to: "/assistant", search: { project: scopedProjectKey(projectRef) } });
    return threadId && canOperate ? { ...projectRef, threadId } : null;
  };
}

export function useStartWorkItemThread() {
  const openThread = useOpenAssistantCoordinator("all");
  return async (item: WorkItemProgress, focusNode?: NodeProgress | null) => {
    const opened = await openThread(
      item,
      buildWorkItemSessionPrompt(item, focusNode),
      workItemContext(item.id, item.workspacePath, item.title),
    );
    if (opened) {
      toastManager.add({
        type: "info",
        title: m(msg("Opened Assistant with work item context")),
        description: item.title,
      });
    }
  };
}

export async function refreshBugBoard() {
  try {
    await refreshBugOverview();
  } catch (cause) {
    toastManager.add({
      type: "error",
      title: m(msg("Could not refresh the bug board")),
      description: cause instanceof Error ? cause.message : String(cause),
    });
  }
}

export function updateBugLinks(request: Promise<BugCard>) {
  return request.then(refreshBugBoard, (cause: unknown) => {
    toastManager.add({
      type: "error",
      title: m(msg("Could not update bug links")),
      description: cause instanceof Error ? cause.message : String(cause),
    });
  });
}

export function useStartBugThread(canOperate: boolean) {
  const navigate = useNavigate();
  return async (card: BugCard) => {
    const existing = card.linkedThreads?.find((link) => {
      if (!isBugInvestigationThreadId(link.threadId)) return false;
      const shell = readThreadShell(scopeThreadRef(link.environmentId, link.threadId));
      return shell && !shell.archivedAt && !shell.deletedAt;
    });
    if (!existing && !canOperate) return;
    try {
      const ref = existing ?? (await investigateBug(card.id));
      await navigate(bugThreadRoute(ref));
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not open investigation")),
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
  };
}
