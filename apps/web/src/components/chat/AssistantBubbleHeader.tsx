import type { OrchestrationV2RemoteTaskChild, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BellIcon, BotIcon, ClipboardListIcon, ReplyIcon } from "lucide-react";
import { type ComponentProps, use } from "react";
import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { cn } from "~/lib/utils";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { textDirection } from "~/textDirection";
import { ContextChipLabel } from "../ContextChip";
import type { AssistantBubbleReplyReference } from "./MessagesTimeline.logic";
import { userMessagePreview } from "./timelineMinimapItems";
import { TimelineRowCtx } from "./timelineRowContext";

const icons = {
  "user-message": ReplyIcon,
  subagent: BotIcon,
  "work-item": ClipboardListIcon,
  notification: BellIcon,
};

function LinkedSubagentButton({
  parentRef,
  remote,
  ...props
}: ComponentProps<"button"> & {
  parentRef: ScopedThreadRef;
  remote: OrchestrationV2RemoteTaskChild;
}) {
  const opener = useLinkedThreadOpener(parentRef, remote, remote.title ?? null);
  const trigger = useSideThreadTrigger();
  if (!opener) return null;
  return (
    <button
      type="button"
      {...props}
      {...trigger(opener.open, { panel: opener.mode === "linked" })}
    />
  );
}

export function AssistantBubbleHeader({ reference }: { reference: AssistantBubbleReplyReference }) {
  const { onScrollToMessage, onOpenThread, threadRef } = use(TimelineRowCtx);
  const gt = useGT();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const Icon = icons[reference.kind];
  const text =
    reference.kind === "user-message"
      ? (userMessagePreview(reference.text) ?? gt`User message`)
      : reference.text;
  const className =
    "mb-2 flex w-full min-w-0 items-center gap-1.5 rounded-lg bg-muted/70 px-2.5 py-1.5 text-start text-xs text-muted-foreground in-data-[bubble-ink]:bg-current/5 in-data-[bubble-ink]:text-inherit";
  const content = (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0 text-(--context-chip-citation)" />
      <ContextChipLabel className="max-w-[48ch]" dir={textDirection(text)}>
        {text}
      </ContextChipLabel>
    </>
  );

  if (
    reference.kind === "notification" ||
    (reference.kind === "user-message" && !onScrollToMessage)
  ) {
    return (
      <div data-thread-find-ignore className={className}>
        {content}
      </div>
    );
  }

  const buttonProps = {
    "data-thread-find-ignore": true,
    "aria-label":
      reference.kind === "user-message"
        ? gt`Jump to message: ${{ text }}`
        : gt`Open ${{ title: text }}`,
    className: cn(
      className,
      "cursor-pointer hover:bg-muted hover:text-foreground in-data-[bubble-ink]:hover:bg-current/10 focus-visible:outline-2 focus-visible:outline-ring",
    ),
  };
  if (reference.kind === "subagent" && reference.remote && threadRef) {
    return (
      <LinkedSubagentButton parentRef={threadRef} remote={reference.remote} {...buttonProps}>
        {content}
      </LinkedSubagentButton>
    );
  }
  const action =
    reference.kind === "subagent"
      ? trigger((intent) =>
          onOpenThread(reference.childThreadId, reference.remote?.environmentId, intent),
        )
      : reference.kind === "work-item"
        ? {
            onClick: () =>
              void navigate({
                to: "/jtao",
                search: { workspace: reference.workspacePath, workItem: reference.workItemId },
              }),
          }
        : { onClick: () => onScrollToMessage?.(reference.messageId) };
  return (
    <button type="button" {...buttonProps} {...action}>
      {content}
    </button>
  );
}
