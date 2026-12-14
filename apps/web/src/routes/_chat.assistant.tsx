import { createFileRoute } from "@tanstack/react-router";

import { AssistantChatView } from "../components/assistant/AssistantChatView";
import { AssistantThreadDrawer } from "../components/assistant/AssistantThreadDrawer";
import { ASSISTANT_INBOX_SCOPE } from "../components/assistant/assistantTypes";
import { parseAssistantRouteSearch } from "../components/assistant/routeState";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteRef } from "../threadRoutes";

function AssistantPage() {
  const { project, env, thread } = Route.useSearch();
  const scopeKey = project ?? ASSISTANT_INBOX_SCOPE;
  const threadRef = resolveThreadRouteRef({ environmentId: env, threadId: thread });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <div className="@container/assistant flex min-h-0 flex-1">
        <AssistantChatView key={scopeKey} scopeKey={scopeKey} drawerOpen={threadRef !== null} />
        {threadRef && <AssistantThreadDrawer threadRef={threadRef} />}
      </div>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/assistant")({
  validateSearch: parseAssistantRouteSearch,
  component: AssistantPage,
});
