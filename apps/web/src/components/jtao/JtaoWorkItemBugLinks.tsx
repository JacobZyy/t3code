import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { BugIcon } from "lucide-react";

import { Button } from "../ui/button";
import { useBugOverview } from "./bugStore";

export function JtaoWorkItemBugLinks({
  workspacePath,
  workItemId,
}: {
  readonly workspacePath: string;
  readonly workItemId: string;
}) {
  const { snapshot } = useBugOverview();
  const bugs = snapshot?.cards.filter((card) =>
    card.linkedWorkItems.some(
      (link) => link.workspacePath === workspacePath && link.workItemId === workItemId,
    ),
  );
  if (!bugs?.length) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-medium text-muted-foreground">
        <T>Linked Feishu bugs</T>
      </span>
      {bugs.map((card) => (
        <span key={card.id} className="grid min-w-0 max-w-full">
          <Button
            size="xs-multiline"
            variant="outline"
            render={<Link to="/jtao" search={{ mode: "bugs", bug: card.id }} />}
          >
            <BugIcon aria-hidden />
            {card.title}
          </Button>
        </span>
      ))}
    </div>
  );
}
