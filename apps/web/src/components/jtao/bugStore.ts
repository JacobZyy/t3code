import { useEffect, useState, useSyncExternalStore } from "react";

import { isJtaoApiError } from "./api";
import {
  fetchBugDetail,
  fetchBugOverview,
  fetchBugResolveFields,
  streamBugOverview,
} from "./bugApi";
import type {
  BugDetailResponse,
  BugOverviewSnapshot,
  BugCard,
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
const bugDetailCache = new Map<string, BugDetailResponse>();
export const directBugImages = new Set<string>();
let cacheGeneration = 0;
function clearBugCaches() {
  cacheGeneration++;
  bugDetailCache.clear();
  directBugImages.clear();
}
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
    clearBugCaches();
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
    clearBugCaches();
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

// Match jtao-bridge's IdentifyResolveTextFields before sending only unfinished extras.
function additionalFields(fields: readonly BugResolveFieldSpec[]) {
  const keys = new Set<string>();
  const textFields: { key: string; name: string }[] = [];
  for (const field of fields) {
    if (!field?.fieldKey?.trim() || keys.has(field.fieldKey) || !field.fieldType) return;
    keys.add(field.fieldKey);
    if (field.fieldType === "multi-text") {
      textFields.push({ key: field.fieldKey, name: field.fieldName + " " + field.fieldKey });
    }
    if (
      field.required !== false &&
      ["tree-select", "select", "radio"].includes(field.fieldType) &&
      !field.options?.length
    )
      return;
  }

  function uniqueKey(primary: RegExp, fallback: RegExp) {
    const preferred = textFields.filter(({ name }) => primary.test(name));
    const matches = preferred.length
      ? preferred
      : textFields.filter(({ name }) => fallback.test(name));
    return matches.length === 1 ? matches[0]?.key : undefined;
  }

  const causeKey = uniqueKey(
    /缺陷产生原因|缺陷原因|bug原因|(^|[^a-z])root[ _-]*cause([^a-z]|$)/i,
    /原因/,
  );
  const solutionKey = uniqueKey(/解决方案|处理方案|(^|[^a-z])solution([^a-z]|$)/i, /方案/);
  if (!causeKey || !solutionKey || causeKey === solutionKey) return;
  return fields.filter(
    (field) =>
      field.required !== false && field.fieldKey !== causeKey && field.fieldKey !== solutionKey,
  );
}

interface ResolveFieldState {
  readonly fields: readonly BugResolveFieldSpec[];
  readonly targetStateName?: string | undefined;
  readonly loading?: boolean;
  readonly error?: string;
}

export function useBugResolveFields({ id, meegleWorkItemId, meegleProjectKey }: BugCard) {
  const initial: ResolveFieldState =
    meegleWorkItemId && !meegleProjectKey
      ? { fields: [], error: "" }
      : { fields: [], loading: Boolean(meegleWorkItemId) };
  const [result, setResult] = useState(initial);
  const { loading } = result;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel issue-specific discovery when the dialog closes.
  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetchBugResolveFields(id, signal)
      .then((response) => {
        if (signal.aborted) return;
        const fields =
          response.ok && response.bugId === id && Array.isArray(response.fields)
            ? additionalFields(response.fields)
            : undefined;
        setResult(
          fields
            ? { fields, targetStateName: response.targetStateName }
            : { fields: [], error: "" },
        );
      })
      .catch((cause: unknown) => {
        if (!signal.aborted)
          setResult({ fields: [], error: cause instanceof Error ? cause.message : String(cause) });
      });
    return () => controller.abort();
  }, [id, loading]);

  return {
    ...result,
    refresh: () => setResult(initial),
  };
}

interface DetailState {
  bugId: string;
  detail: BugDetailResponse | undefined;
  request?: "load" | "refresh";
  error?: string;
}

function initialDetail(bugId: string): DetailState {
  const detail = bugDetailCache.get(bugId);
  return { bugId, detail, request: detail ? "refresh" : "load" };
}

export function useBugDetail(bugId: string) {
  const [result, setResult] = useState(() => initialDetail(bugId));
  if (result.bugId !== bugId) setResult(initialDetail(bugId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel bridge reads when switching bugs or closing the dialog.
  useEffect(() => {
    const { detail, request } = result;
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const generation = cacheGeneration;
    function fail(message: string) {
      if (signal.aborted || generation !== cacheGeneration) return;
      setResult({ bugId, detail, error: message });
    }
    void fetchBugDetail(bugId, { signal, refresh: request === "refresh" }).then(
      (response) => {
        if (signal.aborted || generation !== cacheGeneration) return;
        if (!response.ok || (detail?.detail && response.detailError && !response.detail)) {
          fail(response.detailError ?? "");
          return;
        }
        if (response.detail) bugDetailCache.set(bugId, response);
        if (request === "load" && response.cached) {
          setResult({ bugId, detail: response, request: "refresh" });
        } else {
          setResult({ bugId, detail: response });
        }
      },
      (cause: unknown) => {
        if (signal.aborted || generation !== cacheGeneration) return;
        const message = cause instanceof Error ? cause.message : String(cause);
        if (isJtaoApiError(cause) && (cause.status === 401 || cause.status === 403)) {
          clearBugCaches();
          setResult({ bugId, detail: undefined, error: message });
        } else fail(message);
      },
    );
    return () => controller.abort();
  }, [bugId, result]);

  const { detail, request, error } = result;

  return {
    detail,
    loading: Boolean(request && !detail),
    refreshing: Boolean(request && detail),
    error,
    refresh: () =>
      setResult((current) =>
        current.bugId === bugId ? { bugId, detail: current.detail, request: "refresh" } : current,
      ),
  };
}
