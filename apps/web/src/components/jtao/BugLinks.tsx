import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { ArrowUpRightIcon, Link2Icon } from "lucide-react";

import { Button } from "../ui/button";
import type { BugCard } from "./bugTypes";
import { workItemKey } from "./format";

export function isBugLink(url: string) {
  return /^https?:\/\//i.test(url) && URL.canParse(url);
}

export function BugIssueLink({ card }: { readonly card: BugCard }) {
  const id = card.meegleWorkItemId;
  if (!isBugLink(card.meegleUrl)) return id ? <span>#{id}</span> : null;
  return (
    <Button
      variant="ghost-muted"
      size="micro"
      render={<a href={card.meegleUrl} target="_blank" rel="noreferrer" />}
    >
      {id ? `#${id}` : <T>Feishu issue</T>}
      <ArrowUpRightIcon aria-hidden />
    </Button>
  );
}

export function BugWorkItemLinks({ card }: { readonly card: BugCard }) {
  if (!card.linkedWorkItems.length) return null;
  return (
    <div className="space-y-1.5 border-t border-border pt-2">
      <p className="text-xs font-medium text-muted-foreground">
        <T>Linked work items</T>
      </p>
      {card.linkedWorkItems.map((link) => (
        <div key={workItemKey(link.workspacePath, link.workItemId)} className="grid">
          <Button
            variant="outline"
            size="xs-multiline"
            render={
              <Link
                to="/jtao"
                search={{ workspace: link.workspacePath, workItem: link.workItemId }}
              />
            }
          >
            <Link2Icon aria-hidden />
            <span className="min-w-0 wrap-anywhere">{link.title || link.workItemId}</span>
          </Button>
        </div>
      ))}
    </div>
  );
}
