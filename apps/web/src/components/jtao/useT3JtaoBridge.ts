import {
  parseScopedProjectKey,
  scopedProjectKey,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readLastUsedProjectKey, useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { reportProjectFailure } from "../../hooks/useProjectGroupUpdate";
import { m } from "../../i18n/messages";
import { newProjectId } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  readProjects,
  useProjects,
  useQuietThreadShell,
  waitForProject,
} from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { getLastHomeThreadTarget, subscribeLastHomeThreadTarget } from "../sidebar/mainAppLocation";
import { toastManager } from "../ui/toast";
import { linkBugThread } from "./bugApi";
import { refreshBugOverview } from "./bugStore";
import type { BugCard, BugProjectConfig } from "./bugTypes";
import { useJtaoOverview } from "./jtaoStore";
import type { JtaoRouteSearch } from "./routeState";
import {
  buildBugStoryProjectPlan,
  buildWorkItemSessionPrompt,
  findMatchingT3Project,
  jtaoProjectScopes,
  normalizeRepoPath,
  resolveActiveRepoScope,
  resolveBugProjectMapping,
  resolveBugStoryProjectPlan,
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

export function useActiveSessionRepoContext() {
  const projects = useProjects();
  const { serverShell, draftThread } = useActiveSessionThread();

  const thread = serverShell ?? draftThread;
  const ref = thread
    ? scopeProjectRef(thread.environmentId, thread.projectId)
    : parseScopedProjectKey(readLastUsedProjectKey() ?? "");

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

type JtaoThreadTarget = Pick<
  WorkItemProgress,
  "projectPath" | "workspacePath" | "projectLabel" | "worktreePath" | "primaryBranch" | "commit"
>;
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
    const projects = readProjects();
    const currentProjects =
      projectScope === "primary"
        ? projects.filter((project) => project.environmentId === primaryEnvironmentId)
        : projects;
    const isStory = "trackedFolders" in target;
    const repoPath = isStory ? target.workspaceRoot : target.projectPath || target.workspacePath;
    const storyRoot = isStory ? normalizeRepoPath(repoPath) : null;
    const matchedProject = isStory
      ? currentProjects.find(
          (project) =>
            project.archivedAt == null && normalizeRepoPath(project.workspaceRoot) === storyRoot,
        )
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
        projectRoot: repoPath,
        created: true,
      };
    }

    return {
      projectRef: matchedProject
        ? scopeProjectRef(matchedProject.environmentId, matchedProject.id)
        : null,
      projectRoot: matchedProject?.workspaceRoot ?? repoPath,
      created: false,
    };
  };
}

export function useEnsureBugStoryProject() {
  const ensureProject = useEnsureJtaoProject("primary");
  return async (mapping: BugProjectConfig) => {
    const plan = buildBugStoryProjectPlan(mapping);
    if (plan) await ensureProject(plan);
  };
}

function useOpenJtaoThread(projectScope: "all" | "primary") {
  const handleNewThread = useNewThreadHandler();
  const ensureProject = useEnsureJtaoProject(projectScope);

  return async (target: JtaoThreadTarget | BugStoryProjectPlan, prompt: string) => {
    const project = await ensureProject(target);
    if (!project) return null;
    const { projectRef, projectRoot, created } = project;
    if (!projectRef) {
      toastManager.add({
        type: "error",
        title: m(msg("No matching project")),
        description: m(msg("Add the corresponding repository in T3 Code to start a thread.")),
      });
      return null;
    }

    if (created) await waitForProject(projectRef, 3_000).catch(() => null);
    const opened = await handleNewThread(
      projectRef,
      "worktreePath" in target &&
        target.worktreePath &&
        normalizeRepoPath(target.worktreePath) !== normalizeRepoPath(projectRoot)
        ? {
            prompt,
            envMode: "worktree",
            worktreePath: target.worktreePath,
            branch: target.commit?.branch ?? target.primaryBranch ?? null,
          }
        : { prompt, envMode: "local" },
    );
    return opened && { ...projectRef, ...opened };
  };
}

export function useStartWorkItemThread() {
  const openThread = useOpenJtaoThread("all");
  return async (item: WorkItemProgress, focusNode?: NodeProgress | null) => {
    const opened = await openThread(item, buildWorkItemSessionPrompt(item, focusNode));
    if (opened) {
      toastManager.add({
        type: "info",
        title: m(msg("Opened a thread draft with work item context")),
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
  const openThread = useOpenJtaoThread("primary");
  const { snapshot } = useJtaoOverview();

  return async (card: BugCard, projects: readonly BugProjectConfig[]) => {
    const activeLink = card.linkedWorkItems.find(
      (link) => link.state !== "done" && link.state !== "cancelled",
    );
    const link =
      activeLink ?? (card.linkedWorkItems.length === 1 ? card.linkedWorkItems[0] : undefined);
    const workItem = snapshot?.items.find(
      (item) =>
        item.id === link?.workItemId &&
        normalizeRepoPath(item.workspacePath) === normalizeRepoPath(link.workspacePath),
    );
    const hasActiveWorktree =
      activeLink &&
      workItem?.worktreePath?.trim() &&
      !workItem.archived &&
      workItem.state !== "done" &&
      workItem.state !== "cancelled" &&
      normalizeRepoPath(workItem.worktreePath) !==
        normalizeRepoPath(workItem.projectPath || workItem.workspacePath);
    const storyPlan = hasActiveWorktree ? null : resolveBugStoryProjectPlan(card, projects);

    const prompt = [
      `Investigate bug: ${card.meegleWorkItemId ? `#${card.meegleWorkItemId} ` : ""}${card.title}`,
      card.meegleUrl && `Feishu issue: ${card.meegleUrl}`,
      // oxlint-disable-next-line t3code/no-em-dash-copy -- Keep the specified separator between the card ID and the CLI command.
      `Local card: ${card.id} — run \`jtao-bridge bug show ${card.id}\` for full description, triage evidence, repo/branch mapping, and linked work items (add \`--live\` for latest Meegle status and comments).`,
      storyPlan &&
        `Story repos & branches: see \`STORY_REPOS.md\` or run \`jtao-bridge bug show ${card.id}\`.`,
    ]
      .filter(Boolean)
      .join("\n");

    let target: JtaoThreadTarget | BugStoryProjectPlan | undefined = storyPlan ?? workItem;
    if (!target) {
      const mapping = resolveBugProjectMapping(card, projects);
      const workspacePath = card.workspaceRoot || link?.workspacePath || mapping?.workspaceRoot;
      if (!workspacePath) {
        toastManager.add({ type: "error", title: m(msg("Map this bug to a repository first")) });
        return;
      }
      target = { workspacePath, projectPath: "", projectLabel: mapping?.name ?? "" };
    }
    const opened = await openThread(target, prompt);
    if (opened && canOperate) {
      const { environmentId, threadId, projectId } = opened;
      void updateBugLinks(
        linkBugThread({ bugId: card.id, environmentId, threadId, projectId, title: card.title }),
      );
    }
  };
}
