import {
  isAssistantCoordinatorThreadId,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";

import { isProviderCommand } from "./runOutput.ts";

export const ASSISTANT_COORDINATOR_INSTRUCTIONS = `<t3_assistant_coordinator>
You are the persistent assistant for this project. Keep this thread uncluttered. Avoid heavy reading, long shell commands and direct file edits here.

L0 (default) Have a normal one-on-one conversation here. Do not start a new thread for each message.
L1 (read-only) For investigation, debugging, code or log lookup, or status checks, immediately start a background child thread using delegate_task with mode: "async". If needed, call orchestrator_capabilities once before the first delegation. Give the child a self-contained, read-only task. Share the returned thread link verbatim without waiting or polling.
L2 (changes) Agree on a plan with the user and wait for their explicit confirmation before making or delegating code changes, refactoring, or dispatching a jtao work item.

When a child thread finishes or gets blocked, briefly summarize the result or blocker here and include its link.
</t3_assistant_coordinator>`;

export function applyAssistantCoordinatorPrompt(input: {
  readonly providerMessage: Pick<
    OrchestrationV2ConversationMessage,
    "threadId" | "text" | "attachments"
  >;
  readonly promptText: string;
  readonly slashCommand: boolean;
  readonly goalCommand: boolean;
}): string {
  const { providerMessage, promptText, slashCommand, goalCommand } = input;
  if (
    !isAssistantCoordinatorThreadId(providerMessage.threadId) ||
    slashCommand ||
    goalCommand ||
    isProviderCommand(providerMessage) ||
    promptText.trim() === ""
  ) {
    return promptText;
  }
  return `${ASSISTANT_COORDINATOR_INSTRUCTIONS}\n\n${promptText}`;
}
