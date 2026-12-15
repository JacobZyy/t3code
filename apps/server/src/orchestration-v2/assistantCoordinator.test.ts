import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";

import {
  ASSISTANT_COORDINATOR_INSTRUCTIONS,
  applyAssistantCoordinatorPrompt,
} from "./assistantCoordinator.ts";

const turn = {
  providerMessage: {
    threadId: ThreadId.make("thread:assistant:project-1"),
    text: "Check the logs.",
    attachments: [],
  },
  promptText: "Only check today's logs.\n\nCheck the logs.",
  slashCommand: false,
  goalCommand: false,
} as const;

it("adds coordinator instructions to the assembled prompt and leaves the stored text intact", () => {
  const prompt = applyAssistantCoordinatorPrompt(turn);
  assert.equal(prompt, `${ASSISTANT_COORDINATOR_INSTRUCTIONS}\n\n${turn.promptText}`);
  assert.include(prompt, "<t3_assistant_coordinator>");
  assert.include(prompt, "delegate_task");
  assert.include(prompt, 'mode: "async"');
  assert.equal(turn.providerMessage.text, "Check the logs.");
});

it("leaves ordinary threads alone even when their IDs resemble the assistant prefix", () => {
  const providerMessage = {
    ...turn.providerMessage,
    threadId: ThreadId.make("thread:assistant-notes"),
  };
  assert.equal(applyAssistantCoordinatorPrompt({ ...turn, providerMessage }), turn.promptText);
});

it.each(["slashCommand", "goalCommand"] as const)("skips turns marked as %s", (flag) => {
  assert.equal(applyAssistantCoordinatorPrompt({ ...turn, [flag]: true }), turn.promptText);
});

it("preserves provider commands even when neither command flag is set", () => {
  const providerMessage = { ...turn.providerMessage, text: "/logout" };
  const promptText = providerMessage.text;
  assert.equal(
    applyAssistantCoordinatorPrompt({ ...turn, providerMessage, promptText }),
    promptText,
  );
});

it.each(["", "  \n "])("preserves blank prompt %j", (promptText) => {
  assert.equal(applyAssistantCoordinatorPrompt({ ...turn, promptText }), promptText);
});
