import { useNavigate } from "@tanstack/react-router";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { bugThreadRoute } from "../assistant/routeState";
import ChatView from "../ChatView";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isBugInvestigationThreadId, isAssistantCoordinatorThreadId } from "@t3tools/contracts";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { RelatedConversationPanel } from "../assistant/RelatedConversationPanel";
import { bugContext, workItemContext } from "../assistant/relatedConversation";
import type { BugCard, BugProjectConfig } from "./bugTypes";
import {
  findMatchingT3Project,
  resolveBugStoryProjectPlan,
  resolveBugProjectMapping,
} from "./t3Context";
import type { WorkItemProgress } from "./types";

export function DetailConversation(
  props: { item: WorkItemProgress } | { card: BugCard; projects: readonly BugProjectConfig[] },
) {
  const primary = usePrimaryEnvironmentId();
  const projects = useProjects().filter((p) => p.archivedAt == null);
  const bug = "card" in props ? props : null;
  const navigate = useNavigate();
  const investigation = bug?.card.linkedThreads?.find((l) =>
    isBugInvestigationThreadId(l.threadId),
  );
  const ref = investigation
    ? { environmentId: investigation.environmentId, threadId: investigation.threadId }
    : null;
  useOpenThreadFamily(ref, true);
  if (ref) {
    const openFull = () => {
      void navigate(bugThreadRoute(ref));
    };
    return (
      <div className="flex h-[55dvh] min-h-0 flex-col contain-layout">
        <ChatView
          {...ref}
          routeKind="server"
          embedded={{ hostRef: ref, openToolDiff: openFull, runShellCommand: openFull }}
        />
      </div>
    );
  }
  const link =
    bug?.card.linkedThreads?.find((l) => isAssistantCoordinatorThreadId(l.threadId)) ??
    bug?.card.linkedThreads?.[0];
  const linked =
    link && projects.find((p) => p.environmentId === link.environmentId && p.id === link.projectId);
  const path =
    bug &&
    (resolveBugStoryProjectPlan(bug.card, bug.projects)?.workspaceRoot ||
      bug.card.workspaceRoot ||
      bug.card.linkedWorkItems[0]?.workspacePath ||
      resolveBugProjectMapping(bug.card, bug.projects)?.workspaceRoot);
  const project =
    "item" in props
      ? findMatchingT3Project(props.item, projects)
      : linked ||
        (path &&
          findMatchingT3Project(
            { projectPath: path, workspacePath: path },
            projects.filter((p) => p.environmentId === primary),
          ));
  const association =
    "item" in props
      ? workItemContext(props.item.id, props.item.workspacePath, props.item.title)
      : bugContext(props.card.id, props.card.title);
  return (
    <div className="flex h-[55dvh] min-h-0 flex-col">
      <RelatedConversationPanel
        project={project ? scopeProjectRef(project.environmentId, project.id) : null}
        association={association}
      />
    </div>
  );
}
