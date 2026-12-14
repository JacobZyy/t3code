import { EnvironmentId, ProjectId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const ASSISTANT_INBOX_SCOPE = "inbox";
export type AssistantScopeKey = typeof ASSISTANT_INBOX_SCOPE | string;

export const AssistantThreadLink = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  status: Schema.Literals(["launching", "running", "waiting_user", "done", "error"]),
  latestSummary: Schema.optionalKey(Schema.String),
  updatedAt: TrimmedNonEmptyString,
});
export type AssistantThreadLink = typeof AssistantThreadLink.Type;

export const AssistantShellMessage = Schema.Struct({
  id: TrimmedNonEmptyString,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  createdAt: TrimmedNonEmptyString,
  linkedThreads: Schema.optionalKey(Schema.Array(AssistantThreadLink)),
});
export type AssistantShellMessage = typeof AssistantShellMessage.Type;

export const AssistantRadarEntry = Schema.Struct({
  ...AssistantThreadLink.fields,
  latestSummary: Schema.String,
  spawnedByMessageId: TrimmedNonEmptyString,
});
export type AssistantRadarEntry = typeof AssistantRadarEntry.Type;

export const AssistantScopeState = Schema.Struct({
  messages: Schema.Array(AssistantShellMessage),
  radar: Schema.Array(AssistantRadarEntry),
});
export type AssistantScopeState = typeof AssistantScopeState.Type;
