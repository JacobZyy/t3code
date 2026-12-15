import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { PROJECT_TRACKED_FOLDERS_MAX, type ProjectTrackedFolder } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import type { BugCard, BugProjectConfig } from "./bugTypes";
import { effectiveStateLabel, findFocusNode, nodeStatusText } from "./format";
import type { NodeProgress, WorkItemProgress, WorkspaceSummary } from "./types";

interface RepoScopeProjectLike {
  readonly id: string;
  readonly environmentId: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly archivedAt?: string | null | undefined;
  readonly trackedFolders?: ReadonlyArray<{ readonly path: string }> | undefined;
}

export interface ResolvedRepoScope {
  readonly mode: "manual" | "session" | "all";
  readonly workspacePaths: readonly string[] | null;
  readonly label: string | null;
}

export function normalizeRepoPath(raw: string): string {
  const replaced = raw.trim().replaceAll("\\", "/");
  if (replaced.length <= 1) return replaced;
  return replaced.replace(/\/+$/, "") || "/";
}

export function resolveBugProjectMapping(card: BugCard, projects: readonly BugProjectConfig[]) {
  if (card.projectId) {
    const project = projects.find((candidate) => candidate.id === card.projectId);
    if (project) return project;
  }
  if (card.meegleStoryId) {
    const story = projects.filter(
      (project) =>
        project.meegleProjectKey === card.meegleProjectKey &&
        project.meegleStoryId === card.meegleStoryId,
    );
    return story.length === 1 ? story[0] : undefined;
  }
  if (card.projectId) return undefined;

  const candidates = projects.filter(
    (project) =>
      project.enabled &&
      (!card.meegleProjectKey || project.meegleProjectKey === card.meegleProjectKey),
  );
  if (card.sourceChatId) {
    const stories = candidates.filter(
      (project) => project.meegleStoryId && project.feishuChatIds.includes(card.sourceChatId),
    );
    if (stories.length > 0) return stories.length === 1 ? stories[0] : undefined;
  }

  // A repository or Feishu space can identify a legacy repo mapping, never a particular story.
  const repos = candidates.filter((project) => !project.meegleStoryId);
  const root = normalizeRepoPath(card.workspaceRoot);
  if (root) {
    const matches = repos.filter(
      (project) =>
        normalizeRepoPath(project.workspaceRoot) === root ||
        project.boundRepos?.some((repo) => normalizeRepoPath(repo.workspaceRoot ?? "") === root),
    );
    if (matches.length === 1) return matches[0];
  }
  const matches = card.meegleProjectKey
    ? repos
    : repos.filter((project) => project.feishuChatIds.includes(card.sourceChatId));
  return matches.length === 1 ? matches[0] : undefined;
}

export function resolveBugStoryProjectPlan(card: BugCard, projects: readonly BugProjectConfig[]) {
  return buildBugStoryProjectPlan(resolveBugProjectMapping(card, projects));
}

export function buildBugStoryProjectPlan(mapping: BugProjectConfig | undefined) {
  const workspaceRoot = mapping?.storyWorkspaceRoot?.trim();
  if (!mapping || !workspaceRoot) return null;

  const folders = new Map<string, ProjectTrackedFolder>();
  const addRepo = (rawPath?: string, repoName?: string) => {
    const path = rawPath?.trim();
    if (!path || folders.size >= PROJECT_TRACKED_FOLDERS_MAX) return;
    const key = normalizeRepoPath(path);
    if (folders.has(key)) return;
    const name = (repoName?.trim() || fileBasename(path)).slice(0, 128).trimEnd();
    folders.set(key, { path, name });
  };
  for (const repo of mapping.boundRepos ?? []) addRepo(repo.workspaceRoot, repo.name);
  addRepo(mapping.workspaceRoot);

  if (!mapping.meegleStoryName && !mapping.meegleStoryId && folders.size <= 1) return null;
  return {
    title: mapping.meegleStoryName?.trim() || mapping.name,
    workspaceRoot,
    trackedFolders: Array.from(folders.values()),
  };
}

export function pathsOverlap(a: string, b: string): boolean {
  const normA = normalizeRepoPath(a);
  const normB = normalizeRepoPath(b);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  if (normA === "/" || normB === "/") return false;
  return normA.startsWith(`${normB}/`) || normB.startsWith(`${normA}/`);
}

function collectProjectRepoPaths(
  project: Pick<RepoScopeProjectLike, "workspaceRoot" | "trackedFolders">,
  worktreePath?: string | null,
): Set<string> {
  const seen = new Set<string>();
  const add = (raw: string | null | undefined) => {
    if (!raw) return;
    const normalized = normalizeRepoPath(raw);
    if (normalized) seen.add(normalized);
  };
  add(project.workspaceRoot);
  add(worktreePath);
  for (const folder of project.trackedFolders ?? []) {
    add(folder.path);
  }
  return seen;
}

export function matchJtaoWorkspacesForProject(
  project: Pick<RepoScopeProjectLike, "workspaceRoot" | "trackedFolders">,
  worktreePath: string | null | undefined,
  workspaces: readonly WorkspaceSummary[],
): WorkspaceSummary[] {
  const repoPaths = collectProjectRepoPaths(project, worktreePath);
  if (repoPaths.size === 0) return [];

  // Fall back to nested paths only for unregistered roots. A story's parent folder
  // must not pull in siblings of its tracked repositories or separate worktrees.
  const fallback = new Set(repoPaths);
  for (const ws of workspaces) fallback.delete(normalizeRepoPath(ws.path));
  const root = normalizeRepoPath(project.workspaceRoot);
  if (
    project.trackedFolders?.some((folder) => normalizeRepoPath(folder.path).startsWith(`${root}/`))
  ) {
    fallback.delete(root);
  }
  const nested = Array.from(fallback);
  return workspaces.filter(
    (ws) =>
      repoPaths.has(normalizeRepoPath(ws.path)) ||
      nested.some((path) => pathsOverlap(ws.path, path)),
  );
}

export function jtaoProjectScopes(
  projects: readonly EnvironmentProject[],
  sessionKey: string | null,
  worktreePath: string | null,
  workspaces: readonly WorkspaceSummary[],
  selectedProject?: string,
) {
  const scopes = [];
  for (const project of projects) {
    if (project.archivedAt) continue;
    const projectKey = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    const isSession = projectKey === sessionKey;
    const key = `t3:${projectKey}`;
    if (!isSession && !project.trackedFolders?.length && key !== selectedProject) continue;
    const matched = matchJtaoWorkspacesForProject(
      project,
      isSession ? worktreePath : null,
      workspaces,
    );
    const scope = {
      key,
      label: project.title,
      workspacePaths: matched.map((ws) => ws.path),
      isSession,
    };
    if (isSession) scopes.unshift(scope);
    else scopes.push(scope);
  }
  return scopes;
}

export function resolveActiveRepoScope(args: {
  readonly manualProject: string | undefined;
  readonly scope: "all" | undefined;
  readonly workspaces: readonly WorkspaceSummary[];
  readonly projects: ReturnType<typeof jtaoProjectScopes>;
}): ResolvedRepoScope {
  if (args.manualProject) {
    const project = args.projects.find((candidate) => candidate.key === args.manualProject);
    const workspace = args.workspaces.find((ws) => ws.path === args.manualProject);
    // A bookmarked scope can load before its project. Never show unrelated items in the meantime.
    return {
      mode: "manual",
      workspacePaths: project?.workspacePaths ?? (workspace ? [workspace.path] : []),
      label: project?.label ?? workspace?.label ?? null,
    };
  }

  const session = args.projects.find((project) => project.isSession);
  if (args.scope !== "all" && session?.workspacePaths.length) {
    return {
      mode: "session",
      workspacePaths: session.workspacePaths,
      label: session.label,
    };
  }

  return {
    mode: "all",
    workspacePaths: null,
    label: null,
  };
}

export function workspacePathForItem(
  item: Pick<WorkItemProgress, "projectPath" | "workspacePath">,
  registeredPaths: ReadonlySet<string>,
): string {
  // A separately registered worktree owns its items even when the parent repo is registered too.
  return registeredPaths.has(item.workspacePath)
    ? item.workspacePath
    : item.projectPath || item.workspacePath;
}

export function findMatchingT3Project<T extends RepoScopeProjectLike>(
  item: Pick<WorkItemProgress, "projectPath" | "workspacePath">,
  projects: readonly T[],
): T | null {
  const targetPath = normalizeRepoPath(item.projectPath || item.workspacePath);
  if (!targetPath) return null;

  const activeProjects = projects.filter((project) => project.archivedAt == null);
  const candidates = activeProjects.length > 0 ? activeProjects : projects;

  for (const project of candidates) {
    if (normalizeRepoPath(project.workspaceRoot) === targetPath) {
      return project;
    }
  }

  for (const project of candidates) {
    if (project.trackedFolders?.some((folder) => normalizeRepoPath(folder.path) === targetPath)) {
      return project;
    }
  }

  let bestMatch: T | null = null;
  let bestScore = -1;
  for (const project of candidates) {
    const root = normalizeRepoPath(project.workspaceRoot);
    if (pathsOverlap(root, targetPath)) {
      const score = root.length;
      if (score > bestScore) {
        bestScore = score;
        bestMatch = project;
      }
      continue;
    }
    const matchedFolder = project.trackedFolders?.find((folder) =>
      pathsOverlap(folder.path, targetPath),
    );
    if (matchedFolder) {
      const score = normalizeRepoPath(matchedFolder.path).length;
      if (score > bestScore) {
        bestScore = score;
        bestMatch = project;
      }
    }
  }

  return bestMatch;
}

export function buildWorkItemSessionPrompt(
  item: WorkItemProgress,
  focusNode?: NodeProgress | null,
): string {
  const header =
    item.state === "merge_pending" || item.integration
      ? "请协助排查并解决以下 jtao 工单的合入问题："
      : item.state === "blocked" ||
          focusNode?.status === "blocked" ||
          focusNode?.status === "failed"
        ? "请协助排查以下阻塞的 jtao 工单问题并定位根因与修复方案："
        : "请基于以下 jtao 工单继续跟进或协助处理：";

  const repoPath = item.projectPath || item.workspacePath;
  const branch = item.commit?.branch || item.primaryBranch;
  const lines: string[] = [header, `- 工单：${item.title} (${item.id})`, `- 仓库：${repoPath}`];

  if (item.worktreePath && normalizeRepoPath(item.worktreePath) !== normalizeRepoPath(repoPath)) {
    lines.push(`- Worktree：${item.worktreePath}`);
  }

  if (branch || item.commit) {
    const branchParts = [
      branch ? `分支 ${branch}` : null,
      item.commit ? `提交 ${item.commit.shortHash}` : null,
    ].filter(Boolean);
    lines.push(`- Git：${branchParts.join(" · ")}`);
  }

  lines.push(
    `- 当前状态：${effectiveStateLabel(item)}（节点进度 ${item.doneNodes}/${item.totalNodes}）`,
  );

  if (item.integration) {
    lines.push(`- 合入异常：${item.integration.summary}；${item.integration.detail}`);
    const files =
      item.integration.conflictFiles && item.integration.conflictFiles.length > 0
        ? item.integration.conflictFiles
        : item.integration.dirtyFiles;
    if (files && files.length > 0) {
      const preview = files.slice(0, 10).join("、");
      const suffix = files.length > 10 ? ` 等 ${files.length} 个文件` : "";
      lines.push(`- 涉及文件：${preview}${suffix}`);
    }
  }

  const targetNode = focusNode ?? findFocusNode(item);
  if (targetNode) {
    const awaitingIntegration =
      item.state === "merge_pending" && targetNode.id === item.integrationNodeId;
    lines.push(
      `- 关注步骤：${targetNode.id} · ${targetNode.title}（${nodeStatusText(targetNode, awaitingIntegration)}）`,
    );
    const reason = targetNode.retryReason || targetNode.lastFailureLabel;
    if (reason) {
      lines.push(`- 阻塞/失败原因：${reason}`);
    }
    if (targetNode.verifyCommand) {
      lines.push(`- 验收命令：${targetNode.verifyCommand}`);
    }
    if (targetNode.acceptance) {
      lines.push(`- 验收标准：${targetNode.acceptance}`);
    }
  } else if (item.statusLine) {
    lines.push(`- 状态说明：${item.statusLine}`);
  }

  if (item.logPath) {
    lines.push(`- 运行日志：${item.logPath}`);
  }

  lines.push("请先检查相关代码、日志或 Git 状态，确认根因后告诉我处理方案或直接协助修复。");
  return lines.join("\n");
}
