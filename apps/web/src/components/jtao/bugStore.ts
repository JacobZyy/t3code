import { useEffect, useState, useSyncExternalStore } from "react";

import { isJtaoApiError } from "./api";
import { fetchBugOverview, fetchBugResolveFields, streamBugOverview } from "./bugApi";
import type {
  BugOverviewSnapshot,
  BugResolveFieldsResponse,
  BugResolveFieldSpec,
} from "./bugTypes";

const RECONNECT_MIN_MS = 1_500;
const RECONNECT_MAX_MS = 15_000;

export interface BugStoreState {
  readonly snapshot: BugOverviewSnapshot | null;
  readonly connection: "idle" | "connecting" | "live" | "error";
  readonly error: string | null;
}

const initialState: BugStoreState = { snapshot: null, connection: "idle", error: null };
let state = initialState;
const listeners = new Set<() => void>();
const resolveFieldCache = new Map<string, BugResolveFieldsResponse>();
let streamController: AbortController | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectDelayMs = RECONNECT_MIN_MS;
let refreshId = 0;

function publish(next: Partial<BugStoreState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) {
    listener();
  }
}

async function followStream(controller: AbortController): Promise<void> {
  let failure: unknown = new Error("jtao-bridge event stream closed");
  try {
    await streamBugOverview({
      signal: controller.signal,
      onSnapshot: (snapshot) => {
        if (streamController !== controller) return;
        reconnectDelayMs = RECONNECT_MIN_MS;
        publish({ snapshot, connection: "live", error: null });
      },
    });
  } catch (cause) {
    failure = cause;
  }

  if (streamController !== controller) return;
  streamController = undefined;
  const error = failure instanceof Error ? failure.message : String(failure);
  if (isJtaoApiError(failure) && (failure.status === 401 || failure.status === 403)) {
    refreshId++;
    resolveFieldCache.clear();
    publish({ snapshot: null, connection: "error", error });
    return;
  }

  reconnectTimer = setTimeout(startStream, reconnectDelayMs);
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, RECONNECT_MAX_MS);
  publish({ connection: "error", error });
}

function startStream(): void {
  reconnectTimer = undefined;
  const controller = new AbortController();
  streamController = controller;
  publish({ connection: "connecting" });
  void followStream(controller);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) startStream();

  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;

    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    reconnectDelayMs = RECONNECT_MIN_MS;
    const controller = streamController;
    streamController = undefined;
    controller?.abort();
    refreshId++;
    resolveFieldCache.clear();
    state = initialState;
  };
}

export async function refreshBugOverview(): Promise<BugOverviewSnapshot> {
  const requestId = ++refreshId;
  const previousSnapshot = state.snapshot;
  const snapshot = await fetchBugOverview();
  if (requestId === refreshId && state.snapshot === previousSnapshot) {
    publish({ snapshot });
    if (listeners.size > 0 && !streamController && reconnectTimer === undefined) {
      startStream();
    }
  }
  return snapshot;
}

function getSnapshot(): BugStoreState {
  return state;
}

function getServerSnapshot(): BugStoreState {
  return initialState;
}

const skipSubscription = () => () => {};
export function useBugOverview(enabled = true): BugStoreState {
  return useSyncExternalStore(
    enabled ? subscribe : skipSubscription,
    enabled ? getSnapshot : getServerSnapshot,
    getServerSnapshot,
  );
}

interface ResolveFieldState {
  readonly fields: readonly BugResolveFieldSpec[];
  readonly targetStateName?: string | undefined;
  readonly request?: "load" | "refresh";
  readonly error?: string;
}

export function useBugResolveFields(
  bugId: string,
  projectKey: string,
  cachedFields: readonly BugResolveFieldSpec[] | undefined,
) {
  const [result, setResult] = useState<ResolveFieldState>(() => {
    const cached = resolveFieldCache.get(projectKey);
    if (cached?.bugId === bugId) return cached;
    if (cached) {
      // Field definitions are shared across the project, but current values belong to one issue.
      return { fields: cached.fields.map(({ currentValue: _, ...spec }) => spec) };
    }
    return cachedFields ? { fields: cachedFields } : { fields: [], request: "load" };
  });
  const { request, fields, targetStateName } = result;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the bridge request when this dialog closes or changes projects.
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    function fail(error: string) {
      if (!signal.aborted) setResult({ fields, targetStateName, error });
    }
    void fetchBugResolveFields(bugId, signal, { refresh: request === "refresh" }).then(
      (response) => {
        if (signal.aborted) return;
        if (!response.ok) return fail("");
        const data = { ...response, fields: response.fields ?? [] };
        if (projectKey) resolveFieldCache.set(projectKey, data);
        setResult(data);
      },
      (cause: unknown) => fail(cause instanceof Error ? cause.message : String(cause)),
    );
    return () => controller.abort();
  }, [bugId, projectKey, request, fields, targetStateName]);

  return {
    fields,
    targetStateName,
    loading: Boolean(request),
    error: result.error,
    refresh: () => setResult({ fields, targetStateName, request: "refresh" }),
  };
}

export function useBugDialogData<T>(
  bugId: string,
  load: (id: string, signal: AbortSignal) => Promise<T>,
) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ revision: number; data?: T; error?: string }>();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel stale bridge requests when the dialog refreshes or closes.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void load(bugId, signal).then(
      (data) => {
        if (!signal.aborted) setResult({ revision, data });
      },
      (cause: unknown) => {
        if (!signal.aborted)
          setResult({ revision, error: cause instanceof Error ? cause.message : String(cause) });
      },
    );
    return () => controller.abort();
  }, [bugId, load, revision]);

  return {
    loading: result?.revision !== revision,
    data: result?.data,
    error: result?.error,
    refresh: () => setRevision((current) => current + 1),
  };
}
