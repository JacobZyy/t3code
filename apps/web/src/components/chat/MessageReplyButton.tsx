import type { MessageId, RunId, TurnItemId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { use } from "react";
import { CrosshairIcon, ReplyIcon } from "lucide-react";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { readResponseSubagents } from "../../state/entities";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowCtx } from "./timelineRowContext";

export function MessageReplyButton({
  authorRole,
  itemId,
  messageId,
  runId,
  text,
}: {
  authorRole: "user" | "assistant";
  itemId: TurnItemId | undefined;
  messageId: MessageId;
  runId: RunId | null;
  text: string;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || ctx.readOnly || !itemId) return null;

  const label = authorRole === "user" ? gt`Reply to this message` : gt`Reply to this response`;
  const reply = (event: React.MouseEvent<HTMLButtonElement>) => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source =
      authorRole === "user"
        ? null
        : [
            ...event.currentTarget.ownerDocument.querySelectorAll<HTMLElement>(
              "[data-assistant-citation-source]",
            ),
          ].find(
            (element) =>
              element.dataset.assistantCitationSource === messageId &&
              element.dataset.assistantCitationThread === threadRef.threadId &&
              element.dataset.assistantCitationEnvironment === threadRef.environmentId,
          );
    const opening = captureAssistantMessageOpening(source ?? null, text.trim() || gt`Attachment`);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId, ...opening },
        itemId,
        authorRole,
        ...(runId && { targetRunId: runId }),
        subagents: authorRole === "assistant" ? readResponseSubagents(threadRef, itemId) : [],
      }),
    );
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button type="button" size="xs" variant="ghost-muted" onClick={reply} aria-label={label} />
      }
      label={label}
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

export function MessageLocateButton({
  id,
  runId,
}: {
  id: string;
  runId: RunId | null | undefined;
}) {
  const { onLocateEntry } = use(TimelineRowCtx);
  const gt = useGT();
  if (!onLocateEntry) return null;
  const label = gt`Locate in main chat`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          size="xs"
          variant="ghost-muted"
          aria-label={label}
          onClick={() => onLocateEntry(id, runId ?? undefined)}
        />
      }
    >
      <CrosshairIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
