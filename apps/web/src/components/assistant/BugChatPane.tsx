import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useEnvironmentScope } from "~/state/session";
import { usePrimaryEnvironmentId } from "~/state/environments";
import ChatView from "../ChatView";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { BugDetailDialog } from "../jtao/BugDetailDialog";
import { BugResolveDialog } from "../jtao/BugResolveDialog";
import { BugIssueLink } from "../jtao/BugLinks";
import { useBugOverview } from "../jtao/bugStore";
import { refreshBugBoard } from "../jtao/useT3JtaoBridge";
import { bugColumnLabel, isResolvable } from "../jtao/bugColumns";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export function BugChatPane({ thread }: { thread: ScopedThreadRef }) {
  useOpenThreadFamily(thread, true);
  const { snapshot } = useBugOverview();
  const card = snapshot?.cards.find((c) =>
    c.linkedThreads?.some(
      (l) => l.environmentId === thread.environmentId && l.threadId === thread.threadId,
    ),
  );
  const [dialog, setDialog] = useState<"detail" | "resolve" | null>(null);
  const canOperate = useEnvironmentScope(usePrimaryEnvironmentId(), AuthOrchestrationOperateScope);
  const gt = useGT();
  const m = useMessages();
  const label = card && m(bugColumnLabel(card));
  const close = () => setDialog(null);
  return (
    <>
      {card && snapshot && label && (
        <>
          <div className="flex items-center gap-2 border-b px-3 py-1.5">
            <BugIssueLink card={card} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{card.title}</span>
            <Badge size="sm" variant="secondary">
              {label}
            </Badge>
            <Button
              size="xs-multiline"
              variant="outline"
              onClick={() => setDialog("detail")}
            >{gt`Bug details`}</Button>
          </div>
          {dialog === "detail" && (
            <BugDetailDialog
              card={card}
              projects={snapshot.projects}
              sourceColumnLabel={label}
              canOperate={canOperate && !card.assistOnly}
              canResolve={canOperate && isResolvable(card)}
              onClose={close}
              onResolve={() => setDialog("resolve")}
              onStartThread={close}
            />
          )}
          {dialog === "resolve" && !card.assistOnly && (
            <BugResolveDialog
              card={card}
              cachedFields={snapshot.resolveFieldsByProject?.[card.meegleProjectKey]}
              sourceColumnLabel={label}
              canResolve={canOperate && isResolvable(card)}
              onClose={close}
              onResolved={() => {
                close();
                void refreshBugBoard();
              }}
            />
          )}
        </>
      )}
      <ChatView {...thread} routeKind="server" />
    </>
  );
}
