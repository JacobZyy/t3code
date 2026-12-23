import * as Schema from "effect/Schema";

import { readDesktopPrimaryBearerToken } from "../../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";
import { WorktreePruneResult } from "./types";
import type {
  DeployJob,
  DeployTargetConfig,
  JtaoBackendStatus,
  OverviewSnapshot,
  WorktreeHealth,
  JtaoForceRemoveRequest,
  JtaoForceRemoveResult,
  PushWorktreeResult,
  ScanResponse,
  SyncFromT3Response,
  WorkItemActionKind,
  WorkItemLogResponse,
  WorkItemProgress,
  WorkspacePolicy,
} from "./types";

const API_PREFIX = "/api/jtao";

function isSameOriginBrowserPrimary(): boolean {
  if (
    typeof window === "undefined" ||
    window.desktopBridge !== undefined ||
    !window.location.origin.startsWith("http")
  ) {
    return false;
  }
  return new URL(resolvePrimaryEnvironmentHttpUrl("/")).origin === window.location.origin;
}

async function buildAuthRequestInit(init?: RequestInit): Promise<{
  readonly credentials: RequestCredentials;
  readonly headers: Headers;
}> {
  const headers = new Headers(init?.headers);
  if (isSameOriginBrowserPrimary()) {
    return { credentials: "include", headers };
  }
  const bearerToken = await readDesktopPrimaryBearerToken();
  if (bearerToken) {
    headers.set("Authorization", `Bearer ${bearerToken}`);
  }
  return { credentials: "omit", headers };
}

const JtaoBackendStatusSchema = Schema.Struct({
  available: Schema.Boolean,
  running: Schema.Boolean,
  mode: Schema.Literals(["managed", "external", "unavailable"]),
  binaryPath: Schema.NullOr(Schema.String),
  backendUrl: Schema.NullOr(Schema.String),
  reason: Schema.optional(
    Schema.Literals([
      "binary_missing",
      "ui_subcommand_unsupported",
      "invalid_external_url",
      "start_failed",
    ]),
  ),
  error: Schema.optional(Schema.String),
  hint: Schema.optional(Schema.String),
});

export class JtaoApiError extends Schema.TaggedError<JtaoApiError>()("JtaoApiError", {
  code: Schema.optional(Schema.String),
  detail: Schema.String,
  output: Schema.optional(Schema.String),
  status: Schema.Number,
  backendStatus: Schema.optional(JtaoBackendStatusSchema),
}) {
  get error(): string {
    return this.detail;
  }

  override get message(): string {
    return this.detail;
  }
}

export const isJtaoApiError = Schema.is(JtaoApiError);

export async function fetchJtaoEndpoint(
  path: string,
  init?: RequestInit,
  searchParams?: Record<string, string>,
): Promise<Response> {
  const url = resolvePrimaryEnvironmentHttpUrl(path, searchParams);
  const { credentials, headers } = await buildAuthRequestInit(init);
  return fetch(url, {
    ...init,
    credentials,
    headers,
  });
}

async function requestJson<T>(
  path: string,
  init?: RequestInit,
  searchParams?: Record<string, string>,
): Promise<T> {
  const response = await fetchJtaoEndpoint(`${API_PREFIX}${path}`, init, searchParams);
  return readJsonResponse<T>(response);
}

async function readJsonResponse<T>(response: Response): Promise<T> {
  return parseJsonResponse<T>(response, await response.json().catch(() => null));
}

function parseJsonResponse<T>(response: Response, payload: unknown): T {
  if (!response.ok) {
    const obj =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
    const message =
      obj && typeof obj.error === "string" && obj.error.trim().length > 0
        ? obj.error
        : `请求失败 (${response.status})`;
    const backendStatus =
      obj && obj.status && typeof obj.status === "object"
        ? (obj.status as JtaoBackendStatus)
        : undefined;
    throw new JtaoApiError({
      detail: message,
      ...(typeof obj?.code === "string" ? { code: obj.code } : {}),
      ...(typeof obj?.output === "string" ? { output: obj.output } : {}),
      status: response.status,
      ...(backendStatus !== undefined ? { backendStatus } : {}),
    });
  }
  return payload as T;
}

function jsonPost(body: object): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

function post<T = unknown>(path: string, body: object) {
  return requestJson<T>(path, jsonPost(body));
}

export function fetchJtaoStatus(options?: {
  readonly start?: boolean;
}): Promise<JtaoBackendStatus> {
  return requestJson<JtaoBackendStatus>(
    "/status",
    undefined,
    options?.start ? { start: "1" } : undefined,
  );
}

export function restartJtaoBackend(): Promise<JtaoBackendStatus> {
  return requestJson<JtaoBackendStatus>("/restart", { method: "POST" });
}

export async function restartJtaoBridge() {
  const response = await fetchJtaoEndpoint("/api/jtao-bridge/restart", { method: "POST" });
  return readJsonResponse<{ readonly ok: boolean; readonly backendUrl: string }>(response);
}

interface DeployConfig {
  readonly deployTargets: readonly DeployTargetConfig[];
}

export function fetchDeployConfig(signal?: AbortSignal) {
  return requestJson<DeployConfig>("/deploy/config", { signal: signal ?? null });
}

export function saveDeployConfig(deployTargets: readonly DeployTargetConfig[]) {
  return post<DeployConfig>("/deploy/config", { deployTargets });
}

export function triggerDeployInstall(targetId: string) {
  return post<DeployJob>("/deploy/install", { targetId });
}

export function triggerDeployRestart(targetId: string) {
  return post<DeployJob>("/deploy/restart", { targetId });
}

export function fetchWorkspacePolicy(workspacePath: string, signal: AbortSignal) {
  return requestJson<WorkspacePolicy>(
    "/config/workspace-policy",
    { signal },
    { workspace: workspacePath },
  );
}

export function saveWorkspacePolicy(
  workspacePath: string,
  policy: Pick<WorkspacePolicy, "deliveryMode" | "finishActions">,
) {
  return post<WorkspacePolicy>("/config/workspace-policy", { workspacePath, ...policy });
}

export function pushWorkspace(workspacePath: string) {
  return post("/workspaces/push", { workspacePath });
}

export async function runFinishAction(
  workspacePath: string,
  actionId: string,
  mode?: "preview" | "run",
) {
  try {
    return await post<{ actionId: string; mode: "preview" | "run"; ok: boolean; output: string }>(
      "/workspaces/finish-action",
      { workspacePath, actionId, mode },
    );
  } catch (cause) {
    if (isJtaoApiError(cause) && cause.status === 409 && cause.output !== undefined) {
      return { actionId, mode: mode ?? "run", ok: false, output: cause.output || cause.detail };
    }
    throw cause;
  }
}

export function fetchJtaoOverview(): Promise<OverviewSnapshot> {
  return requestJson<OverviewSnapshot>("/overview");
}

export function fetchWorkItemLog(
  workspacePath: string,
  workItemId: string,
  tailBytes = 32_768,
): Promise<WorkItemLogResponse> {
  return requestJson<WorkItemLogResponse>("/workitems/log", undefined, {
    workspace: workspacePath,
    workItemId,
    tailBytes: String(tailBytes),
  });
}

export function scanJtaoWorkspaces(rootDir: string, maxDepth?: number): Promise<ScanResponse> {
  return requestJson<ScanResponse>("/workspaces/scan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      rootDir,
      ...(maxDepth !== undefined ? { maxDepth } : {}),
    }),
  });
}

export function syncJtaoWorkspacesFromT3(): Promise<SyncFromT3Response> {
  return requestJson<SyncFromT3Response>("/workspaces/sync-from-t3", {
    method: "POST",
  });
}

export function performWorkItemAction(
  item: WorkItemProgress,
  action: WorkItemActionKind,
): Promise<unknown> {
  switch (action) {
    case "pause":
      return post("/workitems/stop", {
        workspacePath: item.workspacePath,
        workItemId: item.id,
        runId: item.runId,
        reason: "ui-pause",
        immediate: true,
      });
    case "start":
      return post("/workitems/start", {
        workspacePath: item.workspacePath,
        workItemId: item.id,
      });
    case "start_now":
      if (item.runId) {
        return post("/workitems/resume", {
          workspacePath: item.workspacePath,
          workItemId: item.id,
          runId: item.runId,
          ignoreDependencies: true,
        });
      }
      return post("/workitems/start", {
        workspacePath: item.workspacePath,
        workItemId: item.id,
        ignoreDependencies: true,
      });
    case "cancel":
      return post("/workitems/cancel", {
        workspacePath: item.workspacePath,
        workItemId: item.id,
        runId: item.runId,
        reason: "ui-cancelled",
      });
    case "push":
      return post<PushWorktreeResult>("/workitems/push", {
        workspacePath: item.workspacePath,
        workItemId: item.id,
      });
    case "archive":
    case "unarchive":
      return post("/workitems/archive", {
        workspacePath: item.workspacePath,
        workItemId: item.id,
        archived: action === "archive",
      });
    case "resume":
    case "retry":
      return post("/workitems/resume", {
        workspacePath: item.workspacePath,
        workItemId: item.id,
        runId: item.runId,
        force: action === "retry",
      });
  }
}

export interface StreamOverviewCallbacks {
  readonly signal: AbortSignal;
  readonly onOpen: () => void;
  readonly onSnapshot: (snapshot: OverviewSnapshot) => void;
}

/**
 * Connects to `/api/jtao/events` via `fetch` instead of `EventSource` so Electron
 * renderer requests carry the desktop Bearer token cleanly.
 */
export async function streamJtaoOverview(callbacks: StreamOverviewCallbacks): Promise<void> {
  const response = await fetchJtaoEndpoint(`${API_PREFIX}/events`, {
    headers: { Accept: "text/event-stream" },
    signal: callbacks.signal,
  });

  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const obj =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
    const message =
      obj && typeof obj.error === "string" && obj.error.trim().length > 0
        ? obj.error
        : `SSE 连接失败 (${response.status})`;
    const backendStatus =
      obj && obj.status && typeof obj.status === "object"
        ? (obj.status as JtaoBackendStatus)
        : undefined;
    throw new JtaoApiError({
      detail: message,
      status: response.status,
      ...(backendStatus !== undefined ? { backendStatus } : {}),
    });
  }

  if (!response.body) {
    throw new Error("SSE response body is missing");
  }

  callbacks.onOpen();
  await readJtaoEventStream(response.body, (eventName, data) => {
    if (eventName !== "overview" && eventName !== "message") return;
    try {
      const parsed = JSON.parse(data) as OverviewSnapshot;
      if (parsed && Array.isArray(parsed.items)) {
        callbacks.onSnapshot(parsed);
      }
    } catch {
      // Ignore malformed chunk and wait for the next digest snapshot.
    }
  });
}

export async function readJtaoEventStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (eventName: string, data: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const flushEventBlock = (block: string) => {
    const lines = block.split("\n");
    let eventName = "message";
    const dataLines: string[] = [];
    for (const rawLine of lines) {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.length === 0 || line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        const value = line.slice("data:".length);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    }
    if (dataLines.length > 0) onEvent(eventName, dataLines.join("\n"));
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const normalized = buffer.replace(/\r\n/g, "\n");
      let boundary = normalized.indexOf("\n\n");
      let consumed = 0;
      while (boundary !== -1) {
        const block = normalized.slice(consumed, boundary);
        if (block.trim().length > 0) flushEventBlock(block);
        consumed = boundary + 2;
        boundary = normalized.indexOf("\n\n", consumed);
      }
      buffer = normalized.slice(consumed);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function fetchWorktreeHealth(signal: AbortSignal) {
  return requestJson<WorktreeHealth>("/worktrees/health", { signal });
}

const isPruneResult = Schema.is(WorktreePruneResult);
const decodePruneResult = Schema.decodeUnknownSync(WorktreePruneResult);

export async function pruneWorktrees(stripStale: boolean) {
  const response = await fetchJtaoEndpoint(
    `${API_PREFIX}/worktrees/prune`,
    jsonPost({ allWorkspaces: true, stripStale }),
  );
  const payload: unknown = await response.json().catch(() => null);
  if (response.status === 500 && isPruneResult(payload) && payload.errors?.length) {
    return payload;
  }
  return decodePruneResult(parseJsonResponse(response, payload));
}

export function forceRemoveJtaoWorktree(request: JtaoForceRemoveRequest) {
  return post<JtaoForceRemoveResult>("/worktrees/force-remove", request);
}
