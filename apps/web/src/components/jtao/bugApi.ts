import type { ScopedThreadRef } from "@t3tools/contracts";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

import { fetchJtaoEndpoint, JtaoApiError, readJtaoEventStream } from "./api";
import type {
  BotRegistrationStatus,
  BugBridgeConfig,
  BugCard,
  BugDetailResponse,
  BugOverviewSnapshot,
  BugProjectBindRequest,
  BugProjectBindResult,
  BugProjectConfig,
  BugProjectUnbindRequest,
  BugResolveFieldsResponse,
  BugResolveRequest,
  BugSyncRequest,
  BugSyncResult,
  BugThreadLink,
} from "./bugTypes";

const API_PREFIX = "/api/jtao-bridge";

async function requestBugEndpoint(
  path: string,
  init?: RequestInit,
  searchParams?: Record<string, string>,
): Promise<Response> {
  const response = await fetchJtaoEndpoint(`${API_PREFIX}${path}`, init, searchParams);
  if (response.ok) return response;

  const payload = (await response.json().catch(() => null)) as {
    error?: unknown;
    code?: unknown;
  } | null;
  throw new JtaoApiError({
    detail: typeof payload?.error === "string" ? payload.error : `HTTP ${response.status}`,
    status: response.status,
    ...(typeof payload?.code === "string" ? { code: payload.code } : {}),
  });
}

async function requestJson<T>(
  path: string,
  init?: RequestInit,
  searchParams?: Record<string, string>,
): Promise<T> {
  const response = await requestBugEndpoint(path, init, searchParams);
  return response.json() as Promise<T>;
}

function postJson<T>(path: string, body: object, signal?: AbortSignal): Promise<T> {
  return requestJson<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ?? null,
  });
}

export function fetchBugOverview(): Promise<BugOverviewSnapshot> {
  return requestJson("/bugs/overview");
}

export function fetchBugDetail(
  bugId: string,
  options?: { refresh?: boolean; signal?: AbortSignal },
): Promise<BugDetailResponse> {
  return requestJson(
    "/bugs/detail",
    { signal: options?.signal ?? null },
    options?.refresh ? { bugId, refresh: "1" } : { bugId },
  );
}

export function fetchBugImage(
  bugId: string,
  index: number,
  url: string,
  signal?: AbortSignal,
): Promise<Blob> {
  // An index can be reused after refresh. Keep signed attachment URLs out of proxy logs.
  const version = bytesToHex(sha256(new TextEncoder().encode(url)));
  return requestBugEndpoint(
    "/bugs/image",
    { signal: signal ?? null },
    { bugId, index: String(index), version },
  ).then((res) => res.blob());
}

export function fetchBugResolveFields(
  bugId: string,
  signal?: AbortSignal,
  options?: { refresh?: boolean },
): Promise<BugResolveFieldsResponse> {
  return requestJson(
    "/bugs/resolve-fields",
    { signal: signal ?? null },
    options?.refresh ? { bugId, refresh: "1" } : { bugId },
  );
}

export function fetchBugConfig(): Promise<BugBridgeConfig> {
  return requestJson("/bugs/config");
}

export function updateBugConfig(patch: Partial<BugBridgeConfig>): Promise<BugBridgeConfig> {
  return postJson("/bugs/config", patch);
}

export function syncBugs(request: BugSyncRequest = {}): Promise<BugSyncResult> {
  return postJson("/bugs/sync", request);
}

export function investigateBug(bugId: string, retriage = false): Promise<ScopedThreadRef> {
  return postJson("/bugs/investigate", { bugId, ...(retriage && { retriage }) });
}

export function bindBugProject(request: BugProjectBindRequest): Promise<BugProjectBindResult> {
  return postJson("/bugs/projects/bind", request);
}

/** @public Bridge API for removing a story or group binding. */
export function unbindBugProject(request: BugProjectUnbindRequest): Promise<unknown> {
  return postJson("/bugs/projects/unbind", request);
}

export function archiveBugProject(request: {
  readonly projectId: string;
  readonly archived: boolean;
}): Promise<BugProjectConfig> {
  return postJson("/bugs/projects/archive", request);
}

export function startBotRegistration(signal?: AbortSignal): Promise<BotRegistrationStatus> {
  return postJson("/bot/register/start", {}, signal);
}

export function fetchBotRegistrationStatus(signal?: AbortSignal): Promise<BotRegistrationStatus> {
  return requestJson("/bot/register/status", { signal: signal ?? null });
}

export function reopenBug(bugId: string): Promise<unknown> {
  return postJson("/bugs/move", { bugId, targetColumn: "triaging" });
}

export function resolveBug(request: BugResolveRequest): Promise<BugCard> {
  return postJson("/bugs/resolve", request);
}

type ThreadLinkKey = Pick<BugThreadLink, "bugId" | "environmentId" | "threadId">;
export function linkBugThread(
  request: Omit<BugThreadLink, "createdAt" | "updatedAt">,
): Promise<BugCard> {
  return postJson("/bugs/threads/link", request);
}

export function unlinkBugThread(request: ThreadLinkKey): Promise<BugCard> {
  return postJson("/bugs/threads/unlink", request);
}

export async function streamBugOverview(callbacks: {
  readonly signal: AbortSignal;
  readonly onSnapshot: (snapshot: BugOverviewSnapshot) => void;
}): Promise<void> {
  const response = await requestBugEndpoint("/bugs/events", {
    headers: { Accept: "text/event-stream" },
    signal: callbacks.signal,
  });
  if (!response.body) throw new Error("Missing jtao-bridge event stream body");

  await readJtaoEventStream(response.body, (eventName, data) => {
    if (eventName === "snapshot") {
      callbacks.onSnapshot(JSON.parse(data) as BugOverviewSnapshot);
    }
  });
}
