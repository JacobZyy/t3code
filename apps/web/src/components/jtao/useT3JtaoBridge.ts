import {
  parseScopedProjectKey,
  scopedProjectKey,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readLastUsedProjectKey, useNewThreadHandler } from "../../hooks/useHandleNewThread";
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
import {
  buildWorkItemSessionPrompt,
  findMatchingT3Project,
  matchJtaoWorkspacesForProject,
  normalizeRepoPath,
} from "./t3Context";
import type { NodeProgress, WorkItemProgress, WorkspaceSummary } from "./types";

export interface ActiveSessionRepoContext {
  readonly project: EnvironmentProject | null;
  readonly projectKey: string | null;
  readonly worktreePath: string | null;
  readonly matchedWorkspaces: readonly WorkspaceSummary[];
  readonly matchedWorkspacePaths: readonly string[];
  readonly source: "session" | "last-project" | null;
}

const EMPTY_SUBSCRIPTION_SNAPSHOT = () => null;

export function useActiveSessionRepoContext(
  workspaces: readonly WorkspaceSummary[],
): ActiveSessionRepoContext {
  const lastHomeTarget = useSyncExternalStore(
    subscribeLastHomeThreadTarget,
    getLastHomeThreadTarget,
    EMPTY_SUBSCRIPTION_SNAPSHOT,
  );
  const projects = useProjects();
  const serverShell = useQuietThreadShell(
    lastHomeTarget?.kind === "server" ? lastHomeTarget.threadRef : null,
  );
  const draftThread = useComposerDraftStore((state) =>
    lastHomeTarget?.kind === "draft"
      ? (state.draftThreadsByThreadKey[lastHomeTarget.draftId] ?? null)
      : null,
  );

  let projectRef: ScopedProjectRef | null = null;
  let worktreePath: string | null = null;
  let source: "session" | "last-project" | null = null;

  if (serverShell) {
    projectRef = scopeProjectRef(serverShell.environmentId, serverShell.projectId);
    worktreePath = serverShell.worktreePath;
    source = "session";
  } else if (draftThread) {
    projectRef = scopeProjectRef(draftThread.environmentId, draftThread.projectId);
    worktreePath = draftThread.worktreePath;
    source = "session";
  } else {
    const parsedLast = parseScopedProjectKey(readLastUsedProjectKey() ?? "");
    if (parsedLast) {
      projectRef = parsedLast;
      source = "last-project";
    }
  }

  const project = projectRef
    ? (projects.find(
        (candidate) =>
          candidate.environmentId === projectRef.environmentId &&
          candidate.id === projectRef.projectId &&
          candidate.archivedAt == null,
      ) ?? null)
    : null;

  const matchedWorkspaces = project
    ? matchJtaoWorkspacesForProject(project, worktreePath, workspaces)
    : [];

  return {
    project,
    projectKey: project
      ? scopedProjectKey(scopeProjectRef(project.environmentId, project.id))
      : null,
    worktreePath,
    matchedWorkspaces,
    matchedWorkspacePaths: matchedWorkspaces.map((ws) => ws.path),
    source: project ? source : null,
  };
}

export function useStartWorkItemThread() {
  const handleNewThread = useNewThreadHandler();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const createProject = useAtomCommand(projectEnvironment.create, {
    reportFailure: false,
  });

  return async (item: WorkItemProgress, focusNode?: NodeProgress | null): Promise<void> => {
    const currentProjects = readProjects();
    const matchedProject = findMatchingT3Project(item, currentProjects);
    let projectRef: ScopedProjectRef | null = matchedProject
      ? scopeProjectRef(matchedProject.environmentId, matchedProject.id)
      : null;

    const repoPath = item.projectPath || item.workspacePath;
    if (!projectRef && primaryEnvironmentId && repoPath) {
      const projectId = newProjectId();
      const createResult = await createProject({
        environmentId: primaryEnvironmentId,
        input: {
          projectId,
          title: item.projectLabel || inferProjectTitleFromPath(repoPath),
          workspaceRoot: repoPath,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
        },
      });
      if (createResult._tag === "Success") {
        const candidateRef = scopeProjectRef(primaryEnvironmentId, projectId);
        await waitForProject(candidateRef, 3_000).catch(() => null);
        projectRef = candidateRef;
      }
    }

    if (!projectRef) {
      toastManager.add({
        type: "error",
        title: "未找到对应项目",
        description: "请先在 T3 Code 中添加该工单所在仓库后再发起会话。",
      });
      return;
    }

    const prompt = buildWorkItemSessionPrompt(item, focusNode);
    const projectRoot = matchedProject?.workspaceRoot ?? repoPath;
    const useWorktree =
      Boolean(item.worktreePath) &&
      normalizeRepoPath(item.worktreePath!) !== normalizeRepoPath(projectRoot);

    const workspaceOptions = useWorktree
      ? {
          prompt,
          envMode: "worktree" as const,
          worktreePath: item.worktreePath!,
          branch: item.commit?.branch ?? item.primaryBranch ?? null,
        }
      : {
          prompt,
          envMode: "local" as const,
        };

    const opened = await handleNewThread(projectRef, workspaceOptions);
    if (opened) {
      toastManager.add({
        type: "info",
        title: "已用工单上下文发起会话草稿",
        description: item.title,
      });
    }
  };
}
