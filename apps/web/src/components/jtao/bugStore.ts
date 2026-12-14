import { useEffect, useState, useSyncExternalStore } from "react";

import { isJtaoApiError } from "./api";
import { fetchBugOverview, streamBugOverview } from "./bugApi";
import type { BugOverviewSnapshot } from "./bugTypes";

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

export function useBugOverview(): BugStoreState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function useBugDialogData<T>(
  bugId: string,
  load: (id: string, signal: AbortSignal) => Promise<T>,
) {
  const [result, setResult] = useState<
    { data: T; error?: never } | { data?: never; error: string }
  >();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch on dialog mount and cancel the bridge request when the card closes.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void load(bugId, signal).then(
      (data) => {
        if (!signal.aborted) setResult({ data });
      },
      (cause: unknown) => {
        if (!signal.aborted)
          setResult({ error: cause instanceof Error ? cause.message : String(cause) });
      },
    );
    return () => controller.abort();
  }, [bugId, load]);

  return { loading: !result, data: result?.data, error: result?.error };
}
