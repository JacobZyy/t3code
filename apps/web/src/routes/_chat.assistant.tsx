import { isAssistantCoordinatorThreadId, isBugInvestigationThreadId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { AssistantChatView } from "../components/assistant/AssistantChatView";
import { parseAssistantRouteSearch } from "../components/assistant/routeState";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { useEnvironments } from "../state/environments";
import { resolveThreadRouteRef } from "../threadRoutes";

function AssistantPage() {
  const search = Route.useSearch();
  const { project, inboxProject, env, thread } = search;
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  const threadRef =
    thread && isAssistantCoordinatorThreadId(thread)
      ? null
      : resolveThreadRouteRef({ environmentId: env, threadId: thread });

  const bugThread = threadRef && isBugInvestigationThreadId(threadRef.threadId) ? threadRef : null;
  return (
    <AssistantChatView
      search={search}
      projectKey={project}
      inboxProject={inboxProject}
      bugThread={bugThread}
      drawerRef={bugThread ? null : threadRef}
    />
  );
}

export const Route = createFileRoute("/_chat/assistant")({
  validateSearch: parseAssistantRouteSearch,
  component: AssistantPage,
});
