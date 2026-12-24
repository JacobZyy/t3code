import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";

type Reveal = (project: EnvironmentProject | undefined, thread: ScopedThreadRef | null) => void;
const listeners = new Set<Reveal>();
export function onAssistantReveal(listener: Reveal) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const revealAssistantItem: Reveal = (project, thread) => {
  for (const listener of listeners) listener(project, thread);
};

export async function setAssistantProjectArchived(
  project: EnvironmentProject,
  archived: boolean,
  actions: {
    update: (request: {
      environmentId: EnvironmentProject["environmentId"];
      input: { projectId: EnvironmentProject["id"]; archived: boolean };
    }) => Promise<{ readonly _tag: string }>;
  },
) {
  const result = await actions.update({
    environmentId: project.environmentId,
    input: { projectId: project.id, archived },
  });
  return result._tag === "Success";
}
