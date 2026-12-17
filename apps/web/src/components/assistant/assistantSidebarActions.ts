import { normalizeRepoPath } from "@t3tools/shared/jtaoBugProject";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { BugProjectConfig } from "../jtao/bugTypes";

export async function setAssistantProjectArchived(
  project: EnvironmentProject,
  archived: boolean,
  actions: {
    update: (request: {
      environmentId: EnvironmentProject["environmentId"];
      input: { projectId: EnvironmentProject["id"]; archived: boolean };
    }) => Promise<{ readonly _tag: string }>;
    stories: readonly Pick<BugProjectConfig, "id" | "storyWorkspaceRoot">[] | undefined;
    sync: (request: { projectId: string; archived: boolean }) => Promise<unknown>;
    onSyncFailure: () => void;
  },
) {
  const result = await actions.update({
    environmentId: project.environmentId,
    input: { projectId: project.id, archived },
  });
  if (result._tag !== "Success") return false;
  const root = normalizeRepoPath(project.workspaceRoot);
  const story =
    root &&
    actions.stories?.find(
      (candidate) =>
        candidate.storyWorkspaceRoot && normalizeRepoPath(candidate.storyWorkspaceRoot) === root,
    );
  if (story) void actions.sync({ projectId: story.id, archived }).catch(actions.onSyncFailure);
  return true;
}
