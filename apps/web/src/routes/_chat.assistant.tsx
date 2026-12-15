import { isAssistantCoordinatorThreadId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { AssistantChatView } from "../components/assistant/AssistantChatView";
import { parseAssistantRouteSearch } from "../components/assistant/routeState";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteRef } from "../threadRoutes";

function AssistantPage() {
  const { project, inboxProject, env, thread } = Route.useSearch();
  const threadRef =
    thread && isAssistantCoordinatorThreadId(thread)
      ? null
      : resolveThreadRouteRef({ environmentId: env, threadId: thread });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <div className="@container/assistant flex min-h-0 flex-1">
        <AssistantChatView projectKey={project} inboxProject={inboxProject} drawerRef={threadRef} />
      </div>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/assistant")({
  validateSearch: parseAssistantRouteSearch,
  component: AssistantPage,
});
