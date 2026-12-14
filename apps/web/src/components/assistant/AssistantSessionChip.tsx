import { useNavigate } from "@tanstack/react-router";
import { msg, T, useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { Button } from "../ui/button";
import type { AssistantThreadLink } from "./assistantTypes";

const states = {
  launching: { dot: "bg-info/60", label: msg("Starting") },
  running: { dot: "bg-info", label: msg("Running") },
  waiting_user: { dot: "bg-warning", label: msg("Needs my input") },
  done: { dot: "bg-success", label: msg("Done") },
  error: { dot: "bg-destructive", label: msg("Failed") },
};

export function AssistantSessionChip({
  link,
  followUp,
}: {
  link: AssistantThreadLink;
  followUp: (link: AssistantThreadLink) => void;
}) {
  const m = useMessages();
  const navigate = useNavigate({ from: "/assistant" });
  const state = states[link.status];
  function open() {
    void navigate({
      to: "/assistant",
      search: (current) => ({ ...current, env: link.environmentId, thread: link.threadId }),
    });
    requestWorkspaceFocus({ area: "assistant-thread", selector: '[contenteditable="true"]' });
  }

  return (
    <div
      role="group"
      aria-label={link.title}
      className="grid grid-cols-[minmax(0,max-content)_auto] items-center justify-start gap-1"
    >
      <Button size="xs-pill" variant="ghost-muted" onClick={open}>
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", state.dot)} />
        <span className="truncate">{link.title}</span>
        <span aria-hidden>·</span>
        {m(state.label)}
        <ArrowUpRightIcon aria-hidden />
      </Button>
      <Button size="xs" variant="ghost-muted" onClick={() => followUp(link)}>
        <T>Follow up</T>
      </Button>
    </div>
  );
}
