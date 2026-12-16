import { OrchestratorMcpFailure, RuntimeRequestId } from "@t3tools/contracts";
import { readCaller, newCommandId, dispatchFailure } from "../../threadAccess.ts";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../McpToolAccess.ts";
import { MessageToolkit } from "./tools.ts";

const handlers = {
  t3_confirm_action: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads, caller } = yield* readCaller();
      if (
        !scope.thread ||
        !caller?.activeRunId ||
        caller.providerInstanceId !== scope.thread.providerInstanceId
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "Confirmation requires an active run in the calling thread.",
        });
      }
      const commandId = yield* newCommandId();
      const requestId = RuntimeRequestId.make("confirm:" + commandId);
      yield* threads
        .dispatch({
          type: "user_input_request.create",
          commandId,
          requestId,
          threadId: scope.thread.threadId,
          runId: caller.activeRunId,
          questions: [
            {
              id: "choice",
              header: input.header,
              question: input.prompt,
              options: input.options.map(({ label, description }) => ({
                label,
                description: description ?? label,
              })),
            },
          ],
        })
        .pipe(Effect.mapError(dispatchFailure));
      return { requestId };
    }),
  ),
  send_to_user: McpToolAccess.actsAsCaller((input) =>
    Effect.succeed({
      sentMessage: input.message,
      message: "Shown to the user. Don't repeat it.",
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MessageToolkit.tools>;

export const layer = McpToolAccess.toLayer(MessageToolkit, handlers);
