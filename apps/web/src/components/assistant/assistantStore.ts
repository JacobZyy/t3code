import { threadKey } from "@t3tools/client-runtime/state/entities";
import { truncate } from "@t3tools/shared/String";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import { randomUUID } from "~/lib/utils";
import {
  AssistantScopeState,
  type AssistantRadarEntry,
  type AssistantScopeKey,
  type AssistantShellMessage,
  type AssistantThreadLink,
} from "./assistantTypes";

export const ASSISTANT_STORAGE_KEY = "t3code:assistant-shell:v1";
export const MAX_ASSISTANT_MESSAGES = 200;
const EMPTY_SCOPE: AssistantScopeState = { messages: [], radar: [] };
const isScope = Schema.is(AssistantScopeState);
const listeners = new Set<() => void>();
let scopes: Map<AssistantScopeKey, AssistantScopeState> | undefined;

function limitHistory(scope: AssistantScopeState): AssistantScopeState {
  if (scope.messages.length <= MAX_ASSISTANT_MESSAGES) return scope;
  const messages = scope.messages.slice(-MAX_ASSISTANT_MESSAGES);
  const linked = new Set(
    messages.flatMap((message) => message.linkedThreads?.map(threadKey) ?? []),
  );
  const radar = scope.radar.filter(
    (entry) =>
      (entry.status !== "done" && entry.status !== "error") || linked.has(threadKey(entry)),
  );
  return { messages, radar };
}

export function parseAssistantStore(raw: string | null) {
  const result = new Map<AssistantScopeKey, AssistantScopeState>();
  if (!raw) return result;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (isScope(value)) result.set(key, limitHistory(value));
      }
    }
  } catch {
    // The next write replaces a corrupt cache.
  }
  return result;
}

function readScopes() {
  if (!scopes) {
    try {
      scopes = parseAssistantStore(localStorage.getItem(ASSISTANT_STORAGE_KEY));
    } catch {
      scopes = new Map();
    }
  }
  return scopes;
}

export function getAssistantScope(scopeKey: AssistantScopeKey): AssistantScopeState {
  return readScopes().get(scopeKey) ?? EMPTY_SCOPE;
}

function publish(scopeKey: AssistantScopeKey, next: AssistantScopeState) {
  if (next === getAssistantScope(scopeKey)) return;
  const current = readScopes();
  if (next === EMPTY_SCOPE) current.delete(scopeKey);
  else current.set(scopeKey, limitHistory(next));
  try {
    localStorage.setItem(ASSISTANT_STORAGE_KEY, JSON.stringify(Object.fromEntries(current)));
  } catch {
    // Keep the current session usable when storage is disabled or full.
  }
  for (const listener of listeners) listener();
}

export function subscribeAssistantStore(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAssistantScope(scopeKey: AssistantScopeKey): AssistantScopeState {
  return useSyncExternalStore(
    subscribeAssistantStore,
    () => getAssistantScope(scopeKey),
    () => EMPTY_SCOPE,
  );
}

function createMessage(
  role: AssistantShellMessage["role"],
  text: string,
  linkedThreads?: readonly AssistantThreadLink[],
): AssistantShellMessage {
  return {
    id: randomUUID(),
    role,
    text,
    createdAt: new Date().toISOString(),
    ...(linkedThreads ? { linkedThreads } : {}),
  };
}

function appendMessage(
  scopeKey: AssistantScopeKey,
  scope: AssistantScopeState,
  message: AssistantShellMessage,
) {
  publish(scopeKey, { ...scope, messages: [...scope.messages, message] });
  return message;
}

export function appendUserMessage(scopeKey: AssistantScopeKey, text: string) {
  return appendMessage(scopeKey, getAssistantScope(scopeKey), createMessage("user", text));
}

export function appendAssistantMessage(
  scopeKey: AssistantScopeKey,
  text: string,
  linkedThreads?: readonly AssistantThreadLink[],
) {
  return appendMessage(
    scopeKey,
    getAssistantScope(scopeKey),
    createMessage("assistant", text, linkedThreads),
  );
}

function sameThread(a: AssistantThreadLink, b: AssistantThreadLink) {
  return (
    a.environmentId === b.environmentId && a.threadId === b.threadId && a.projectId === b.projectId
  );
}

export function attachThreadToMessage(
  scopeKey: AssistantScopeKey,
  messageId: string,
  link: AssistantThreadLink,
) {
  const scope = getAssistantScope(scopeKey);
  const message = scope.messages.find((candidate) => candidate.id === messageId);
  if (!message || message.linkedThreads?.some((old) => sameThread(old, link))) return;
  const messages = scope.messages.map((item) =>
    item === message ? { ...item, linkedThreads: [...(item.linkedThreads ?? []), link] } : item,
  );
  publish(scopeKey, { ...scope, messages });
}

function withRadarEntry(scope: AssistantScopeState, entry: AssistantRadarEntry, replyId?: string) {
  const { spawnedByMessageId: _, latestSummary, ...fields } = entry;
  const link = latestSummary ? { ...fields, latestSummary } : fields;
  const index = scope.radar.findIndex((item) => sameThread(item, link));
  const radar = index < 0 ? [...scope.radar, entry] : scope.radar.with(index, entry);
  const messages = scope.messages.map((message) => {
    if (!message.linkedThreads?.some((item) => sameThread(item, link))) return message;
    return {
      ...message,
      text: message.id === replyId ? entry.latestSummary : message.text,
      linkedThreads: message.linkedThreads.map((item) => (sameThread(item, link) ? link : item)),
    };
  });
  return { messages, radar };
}

export function upsertRadarEntry(scopeKey: AssistantScopeKey, entry: AssistantRadarEntry) {
  publish(scopeKey, withRadarEntry(getAssistantScope(scopeKey), entry));
}

export function acknowledgeAssistantThread(
  scopeKey: AssistantScopeKey,
  userId: string,
  text: string,
  link: AssistantThreadLink,
) {
  const scope = getAssistantScope(scopeKey);
  const previous = scope.radar.find((item) => sameThread(item, link));
  const updated = withRadarEntry(scope, {
    ...link,
    latestSummary: previous?.latestSummary ?? "",
    spawnedByMessageId: previous?.spawnedByMessageId ?? userId,
  });
  appendMessage(scopeKey, updated, createMessage("assistant", text, [link]));
}

function applyThreadMilestone(
  scope: AssistantScopeState,
  link: AssistantThreadLink,
  eventId?: string,
): AssistantScopeState {
  const previous = scope.radar.find((entry) => sameThread(entry, link));
  if (!previous) return scope;
  const milestone =
    link.status === "done" || link.status === "error" || link.status === "waiting_user";
  const summary = milestone ? truncate(link.latestSummary?.replace(/\s+/gu, " ") ?? "", 160) : "";
  // A native run or request can finish while the scope is closed. Its stable ID also
  // lets a late final answer replace the fallback reply, even after a reload.
  const replyId = summary
    ? JSON.stringify([link.environmentId, link.threadId, link.status, eventId ?? link.updatedAt])
    : undefined;
  const existing =
    replyId !== undefined && scope.messages.some((message) => message.id === replyId);
  // Dispatch can be acknowledged before the old run leaves the shell.
  if (previous.status === "launching" && existing) return scope;
  const changed =
    previous.status !== link.status || (summary !== "" && previous.latestSummary !== summary);
  const newRun = eventId !== undefined && (link.status === "done" || link.status === "error");
  const append = replyId !== undefined && !existing && (changed || newRun);
  if (!changed && !append && previous.title === link.title) return scope;

  const updated = { ...link, latestSummary: summary || previous.latestSummary };
  const { messages, radar } = withRadarEntry(scope, { ...previous, ...updated }, replyId);
  if (append) {
    messages.push({
      id: replyId,
      role: "assistant",
      text: summary,
      createdAt: link.updatedAt,
      linkedThreads: [updated],
    });
  }
  return limitHistory({ messages, radar });
}

export function syncThreadMilestone(
  scopeKey: AssistantScopeKey,
  link: AssistantThreadLink,
  eventId?: string,
) {
  publish(scopeKey, applyThreadMilestone(getAssistantScope(scopeKey), link, eventId));
}

export function clearScope(scopeKey: AssistantScopeKey) {
  publish(scopeKey, EMPTY_SCOPE);
}

export function resetAssistantStoreForTests() {
  scopes = undefined;
  listeners.clear();
}
