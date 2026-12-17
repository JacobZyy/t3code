import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  OrchestratorMcpFailure,
  RuntimeRequestId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { SEND_TO_USER_MAX_LENGTH, SEND_TO_USER_TOOL_NAME } from "@t3tools/shared/toolOutput";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// Claude 5.1+ returns text written before a tool call only as a short summary; tool input arrives intact.
// It affects only the caller's thread, so read-only sandboxes and plan mode may use it.
const SendToUserTool = Tool.make(SEND_TO_USER_TOOL_NAME, {
  description:
    "Show the user a Markdown message in this thread, exactly as written, before your turn ends. Use it for content the user must read in full mid-turn, such as a draft, a code block, or what a question you are about to ask refers to. Don't repeat it in your reply.",
  parameters: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(SEND_TO_USER_MAX_LENGTH),
    ).annotate({ description: "Markdown, shown verbatim." }),
  }),
  success: Schema.Struct({
    sentMessage: Schema.String,
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Send a message to the user")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
  // Claude Code defers MCP tools behind ToolSearch; Anthropic says to declare this from the first request.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const ConfirmActionTool = Tool.make("t3_confirm_action", {
  description:
    "Use when pausing for confirmation or ending any turn with concrete follow-up choices, including after an L1 investigation summary. Put the recommended option first. Returns immediately. End your turn and wait for the answer as a new message.",
  parameters: Schema.Struct({
    header: TrimmedNonEmptyString.check(Schema.isMaxLength(48)).annotate({
      description: "Short heading in the user’s language.",
    }),
    prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
    options: Schema.Array(
      Schema.Struct({
        label: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
        description: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(240))),
      }),
    ).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(4),
      Schema.makeFilter((options) => {
        const labels = options.map(({ label }) => label.trim().normalize("NFKC").toLowerCase());
        return new Set(labels).size === labels.length || "Use distinct option labels.";
      }),
    ),
  }),
  success: Schema.Struct({ requestId: RuntimeRequestId }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Ask for confirmation")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

export const MessageToolkit = Toolkit.make(SendToUserTool, ConfirmActionTool);
