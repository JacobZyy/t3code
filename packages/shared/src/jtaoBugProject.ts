import { PROJECT_TRACKED_FOLDERS_MAX, type ProjectTrackedFolder } from "@t3tools/contracts";
import { fileBasename } from "./path.ts";

interface BugCard {
  readonly projectId?: string | undefined;
  readonly meegleStoryId?: string | undefined;
  readonly meegleProjectKey?: string | undefined;
  readonly sourceChatId?: string | undefined;
  readonly workspaceRoot: string;
}
export interface BugProjectConfig {
  readonly id: string;
  readonly name: string;
  readonly workspaceRoot: string;
  readonly enabled: boolean;
  readonly archived?: boolean | undefined;
  readonly updatedAt?: string | undefined;
  readonly meegleProjectKey: string;
  readonly feishuChatIds: readonly string[];
  readonly meegleStoryId?: string | undefined;
  readonly meegleStoryName?: string | undefined;
  readonly storyWorkspaceRoot?: string | undefined;
  readonly boundRepos?:
    | readonly { readonly workspaceRoot?: string | undefined; readonly name: string }[]
    | undefined;
}
export function normalizeRepoPath(raw: string): string {
  const replaced = raw.trim().replaceAll("\\", "/");
  if (replaced.length <= 1) return replaced;
  return replaced.replace(/\/+$/, "") || "/";
}

export function resolveBugProjectMapping<T extends BugProjectConfig>(
  card: BugCard,
  projects: readonly T[],
) {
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
      (project) => project.meegleStoryId && project.feishuChatIds.includes(card.sourceChatId ?? ""),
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
    : repos.filter((project) => project.feishuChatIds.includes(card.sourceChatId ?? ""));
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
    if (key === normalizeRepoPath(workspaceRoot)) return;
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
