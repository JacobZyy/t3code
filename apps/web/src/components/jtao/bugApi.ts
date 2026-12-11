import { fetchJtaoEndpoint, JtaoApiError, readJtaoEventStream } from "./api";
import type {
  BotRegistrationStatus,
  BugBridgeConfig,
  BugCard,
  BugOverviewSnapshot,
  BugResolveRequest,
} from "./bugTypes";

const API_PREFIX = "/api/jtao-bridge";

async function requestBugEndpoint(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetchJtaoEndpoint(`${API_PREFIX}${path}`, init);
  if (response.ok) return response;

  const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
  throw new JtaoApiError({
    detail: typeof payload?.error === "string" ? payload.error : `HTTP ${response.status}`,
    status: response.status,
  });
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await requestBugEndpoint(path, init);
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

export function fetchBugConfig(): Promise<BugBridgeConfig> {
  return requestJson("/bugs/config");
}

export function updateBugConfig(patch: Partial<BugBridgeConfig>): Promise<BugBridgeConfig> {
  return postJson("/bugs/config", patch);
}

export function startBotRegistration(signal?: AbortSignal): Promise<BotRegistrationStatus> {
  return postJson("/bot/register/start", {}, signal);
}

export function fetchBotRegistrationStatus(signal?: AbortSignal): Promise<BotRegistrationStatus> {
  return requestJson("/bot/register/status", { signal: signal ?? null });
}

export function resolveBug(request: BugResolveRequest): Promise<BugCard> {
  return postJson("/bugs/resolve", request);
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
