import { PROJECT_TRACKED_FOLDERS_MAX, type ProjectTrackedFolder } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import type { BugCard, BugProjectConfig } from "./bugTypes";
import { effectiveStateLabel, findFocusNode, nodeStatusText } from "./format";
import type { NodeProgress, WorkItemProgress, WorkspaceSummary } from "./types";

export interface RepoScopeProjectLike {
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
  const candidates = projects.filter(
    (project) =>
      project.enabled &&
      (!card.meegleProjectKey || project.meegleProjectKey === card.meegleProjectKey),
  );
  const root = normalizeRepoPath(card.workspaceRoot);
  if (root) {
    const matches = candidates.filter(
      (project) =>
        normalizeRepoPath(project.workspaceRoot) === root ||
        project.boundRepos?.some((repo) => normalizeRepoPath(repo.workspaceRoot ?? "") === root),
    );
    if (matches.length === 1) return matches[0];
  }
  const matches = card.meegleProjectKey
    ? candidates
    : candidates.filter((project) => project.feishuChatIds.includes(card.sourceChatId));
  return matches.length === 1 ? matches[0] : undefined;
}

export function resolveBugStoryProjectPlan(card: BugCard, projects: readonly BugProjectConfig[]) {
  const mapping = resolveBugProjectMapping(card, projects);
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
): string[] {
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
  return Array.from(seen);
}

export function matchJtaoWorkspacesForProject(
  project: Pick<RepoScopeProjectLike, "workspaceRoot" | "trackedFolders">,
  worktreePath: string | null | undefined,
  workspaces: readonly WorkspaceSummary[],
): WorkspaceSummary[] {
  const repoPaths = collectProjectRepoPaths(project, worktreePath);
  if (repoPaths.length === 0) return [];
  return workspaces.filter((ws) => repoPaths.some((candidate) => pathsOverlap(ws.path, candidate)));
}

export function resolveActiveRepoScope(args: {
  readonly manualProject: string | undefined;
  readonly scope: "all" | undefined;
  readonly workspaces: readonly WorkspaceSummary[];
  readonly sessionProjectTitle: string | null;
  readonly sessionWorkspacePaths: readonly string[];
}): ResolvedRepoScope {
  if (args.manualProject) {
    const matched = args.workspaces.find((ws) => ws.path === args.manualProject);
    if (matched) {
      return {
        mode: "manual",
        workspacePaths: [matched.path],
        label: matched.label,
      };
    }
  }

  if (args.scope !== "all" && args.sessionWorkspacePaths.length > 0) {
    return {
      mode: "session",
      workspacePaths: args.sessionWorkspacePaths,
      label: args.sessionProjectTitle,
    };
  }

  return {
    mode: "all",
    workspacePaths: null,
    label: null,
  };
}

export function itemMatchesRepoScope(
  item: Pick<WorkItemProgress, "projectPath" | "workspacePath">,
  workspacePaths: readonly string[] | null,
): boolean {
  if (workspacePaths === null) return true;
  if (workspacePaths.length === 0) return false;
  const projectKey = item.projectPath || item.workspacePath;
  return workspacePaths.includes(projectKey) || workspacePaths.includes(item.workspacePath);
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
