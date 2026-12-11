import {
  parseScopedProjectKey,
  scopedProjectKey,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readLastUsedProjectKey, useNewThreadHandler } from "../../hooks/useHandleNewThread";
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
import type { BugCard, BugProjectConfig } from "./bugTypes";
import { useJtaoOverview } from "./jtaoStore";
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

type JtaoThreadTarget = Pick<
  WorkItemProgress,
  "projectPath" | "workspacePath" | "projectLabel" | "worktreePath" | "primaryBranch" | "commit"
>;

function useOpenJtaoThread(projectScope: "all" | "primary") {
  const handleNewThread = useNewThreadHandler();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const createProject = useAtomCommand(projectEnvironment.create, {
    reportFailure: false,
  });

  return async (target: JtaoThreadTarget, prompt: string) => {
    const projects = readProjects();
    const currentProjects =
      projectScope === "primary"
        ? projects.filter((project) => project.environmentId === primaryEnvironmentId)
        : projects;
    const matchedProject = findMatchingT3Project(target, currentProjects);
    let projectRef: ScopedProjectRef | null = matchedProject
      ? scopeProjectRef(matchedProject.environmentId, matchedProject.id)
      : null;

    const repoPath = target.projectPath || target.workspacePath;
    if (!projectRef && primaryEnvironmentId && repoPath) {
      const projectId = newProjectId();
      const createResult = await createProject({
        environmentId: primaryEnvironmentId,
        input: {
          projectId,
          title: target.projectLabel || inferProjectTitleFromPath(repoPath),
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
        title: m(msg("No matching project")),
        description: m(msg("Add the corresponding repository in T3 Code to start a thread.")),
      });
      return false;
    }

    const projectRoot = matchedProject?.workspaceRoot ?? repoPath;
    const worktreePath = target.worktreePath;
    if (worktreePath && normalizeRepoPath(worktreePath) !== normalizeRepoPath(projectRoot)) {
      return handleNewThread(projectRef, {
        prompt,
        envMode: "worktree",
        worktreePath,
        branch: target.commit?.branch ?? target.primaryBranch ?? null,
      });
    }

    return handleNewThread(projectRef, { prompt, envMode: "local" });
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

export function useStartBugThread() {
  const openThread = useOpenJtaoThread("primary");
  const { snapshot } = useJtaoOverview();

  return async (card: BugCard, projects: readonly BugProjectConfig[]) => {
    const activeLink = card.linkedWorkItems.find((link) => link.state !== "done");
    const link =
      activeLink ?? (card.linkedWorkItems.length === 1 ? card.linkedWorkItems[0] : undefined);
    const workItem = snapshot?.items.find(
      (item) => item.id === link?.workItemId && item.workspacePath === link.workspacePath,
    );
    const mappings = projects.filter((project) => {
      if (!project.enabled) return false;
      return card.meegleProjectKey
        ? project.meegleProjectKey === card.meegleProjectKey
        : project.feishuChatIds.includes(card.sourceChatId);
    });
    const mapping = mappings.length === 1 ? mappings[0] : undefined;
    const workspacePath = card.workspaceRoot || link?.workspacePath || mapping?.workspaceRoot || "";
    if (!workspacePath && !workItem) {
      toastManager.add({ type: "error", title: m(msg("Map this bug to a repository first")) });
      return;
    }

    const prompt = [
      `Please help investigate this Feishu bug: ${card.title} (${card.id}).`,
      card.meegleUrl,
      card.description,
      card.triageSummary && `Triage: ${card.triageSummary}`,
      card.boundaryReason && `Ownership: ${card.boundaryReason}`,
      card.decisionQuestions.join("\n"),
      card.handoffDraft,
      card.verifyGuide && `Retest: ${card.verifyGuide}`,
      ...card.evidenceRefs,
      ...card.linkedWorkItems.map((item) =>
        `WorkItem: ${item.workItemId} ${item.title} ${item.branch} ${item.commitHash}`.trim(),
      ),
    ]
      .filter(Boolean)
      .join("\n\n");

    await openThread(
      workItem ?? {
        workspacePath,
        projectPath: "",
        projectLabel: mapping?.name ?? "",
      },
      prompt,
    );
  };
}
