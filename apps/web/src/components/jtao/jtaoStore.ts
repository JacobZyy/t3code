import { msg } from "gt-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { m } from "../../i18n/messages";
import {
  fetchJtaoOverview,
  fetchWorktreeHealth,
  fetchWorkspacePolicy,
  fetchJtaoStatus,
  isJtaoApiError,
  performWorkItemAction,
  restartJtaoBackend,
  scanJtaoWorkspaces,
  streamJtaoOverview,
  syncJtaoWorkspacesFromT3,
} from "./api";
import { ACTION_SUCCESS_LABELS, workItemKey } from "./format";
import type {
  JtaoBackendStatus,
  JtaoConnectionState,
  OverviewSnapshot,
  WorktreeHealth,
  PushWorktreeResult,
  ScanResponse,
  SyncFromT3Response,
  WorkItemActionKind,
  WorkItemProgress,
  WorkspacePolicy,
} from "./types";

const EVER_CONNECTED_STORAGE_KEY = "t3code:jtao:ever-activated";
const RECONNECT_MIN_MS = 1_500;
const RECONNECT_MAX_MS = 15_000;

export interface JtaoStoreState {
  readonly snapshot: OverviewSnapshot | null;
  readonly backendStatus: JtaoBackendStatus | null;
  readonly connection: JtaoConnectionState;
  readonly error: string | null;
  readonly busyKeys: ReadonlySet<string>;
  readonly scanning: boolean;
  readonly syncingFromT3: boolean;
  readonly restarting: boolean;
}

let state: JtaoStoreState = {
  snapshot: null,
  backendStatus: null,
  connection: "idle",
  error: null,
  busyKeys: new Set(),
  scanning: false,
  syncingFromT3: false,
  restarting: false,
};

const listeners = new Set<() => void>();
let streamController: AbortController | null = null;
let reconnectTimer: number | null = null;
let reconnectDelayMs = RECONNECT_MIN_MS;
let eagerHolders = 0;
let passiveProbeStarted = false;
let autoSyncedFromT3 = false;
let everStartedStream = false;

function publish(next: Partial<JtaoStoreState>) {
  state = { ...state, ...next };
  for (const listener of listeners) {
    listener();
  }
}

function readEverActivated(): boolean {
  try {
    return (
      typeof localStorage !== "undefined" &&
      localStorage.getItem(EVER_CONNECTED_STORAGE_KEY) === "1"
    );
  } catch {
    return false;
  }
}

function markEverActivated(): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(EVER_CONNECTED_STORAGE_KEY, "1");
    }
  } catch {}
}

function clearReconnectTimer() {
  if (reconnectTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function isHardUnavailable(status: JtaoBackendStatus | undefined): boolean {
  if (!status || status.available) return false;
  return (
    status.reason === "binary_missing" ||
    status.reason === "ui_subcommand_unsupported" ||
    status.reason === "invalid_external_url"
  );
}

function scheduleReconnect() {
  if (typeof window === "undefined") return;
  if (eagerHolders === 0 && !everStartedStream) return;
  clearReconnectTimer();
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(Math.round(reconnectDelayMs * 1.6), RECONNECT_MAX_MS);
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    startOverviewStream();
  }, delay);
}

function maybeAutoSyncFromT3(snapshot: OverviewSnapshot) {
  if (autoSyncedFromT3) return;
  autoSyncedFromT3 = true;
  if (snapshot.workspaces.length > 0) return;
  void syncJtaoWorkspacesFromT3()
    .then((res) => {
      if (res.discovered > 0) {
        return refreshJtaoOverview();
      }
      return undefined;
    })
    .catch(() => {
      // Non-fatal: user can still trigger sync or scan manually.
    });
}

function startOverviewStream(): void {
  if (typeof window === "undefined") return;
  if (streamController !== null) return;
  clearReconnectTimer();

  everStartedStream = true;
  const controller = new AbortController();
  streamController = controller;
  publish({
    connection: state.snapshot ? state.connection : "connecting",
    error: null,
  });

  void streamJtaoOverview({
    signal: controller.signal,
    onOpen: () => {
      if (streamController !== controller) return;
      reconnectDelayMs = RECONNECT_MIN_MS;
      markEverActivated();
      publish({
        connection: "live",
        error: null,
        backendStatus: state.backendStatus
          ? { ...state.backendStatus, available: true, running: true }
          : { available: true, running: true, mode: "managed", binaryPath: null, backendUrl: null },
      });
    },
    onSnapshot: (snapshot) => {
      if (streamController !== controller) return;
      publish({
        snapshot,
        connection: "live",
        error: null,
      });
      maybeAutoSyncFromT3(snapshot);
    },
  })
    .then(() => {
      if (streamController !== controller) return;
      streamController = null;
      if (controller.signal.aborted) return;
      publish({ connection: "error" });
      scheduleReconnect();
    })
    .catch((err: unknown) => {
      if (streamController !== controller) return;
      streamController = null;
      if (controller.signal.aborted) return;
      if (isJtaoApiError(err) && err.backendStatus) {
        const unavailable = isHardUnavailable(err.backendStatus);
        publish({
          backendStatus: err.backendStatus,
          connection: unavailable ? "unavailable" : "error",
          error: err.message,
        });
        if (!unavailable) scheduleReconnect();
        return;
      }
      publish({
        connection: "error",
        error:
          err instanceof Error ? err.message : m(msg("Failed to connect to the jtao service.")),
      });
      scheduleReconnect();
    });
}

function stopOverviewStream(): void {
  clearReconnectTimer();
  if (streamController) {
    const prev = streamController;
    streamController = null;
    prev.abort();
  }
}

export async function refreshJtaoOverview(): Promise<OverviewSnapshot | null> {
  try {
    const snapshot = await fetchJtaoOverview();
    publish({
      snapshot,
      connection: streamController
        ? "live"
        : state.connection === "idle"
          ? "live"
          : state.connection,
      error: null,
    });
    return snapshot;
  } catch (err) {
    if (isJtaoApiError(err) && err.backendStatus) {
      publish({
        backendStatus: err.backendStatus,
        connection: isHardUnavailable(err.backendStatus) ? "unavailable" : "error",
        error: err.message,
      });
      return null;
    }
    publish({
      error: err instanceof Error ? err.message : m(msg("Failed to refresh work items.")),
    });
    return null;
  }
}

export async function retryJtaoConnection(): Promise<void> {
  publish({ restarting: true, error: null });
  stopOverviewStream();
  reconnectDelayMs = RECONNECT_MIN_MS;
  try {
    const status = await restartJtaoBackend();
    publish({ backendStatus: status, restarting: false });
    if (status.available && status.running) {
      startOverviewStream();
    } else {
      publish({
        connection: isHardUnavailable(status) ? "unavailable" : "error",
        error: status.error ?? m(msg("The jtao service is unavailable.")),
      });
    }
  } catch (err) {
    if (isJtaoApiError(err) && err.backendStatus) {
      publish({
        backendStatus: err.backendStatus,
        connection: isHardUnavailable(err.backendStatus) ? "unavailable" : "error",
        error: err.message,
        restarting: false,
      });
      return;
    }
    publish({
      connection: "error",
      error: err instanceof Error ? err.message : m(msg("Failed to restart the jtao service.")),
      restarting: false,
    });
  }
}

export async function runJtaoWorkItemAction(
  item: WorkItemProgress,
  action: WorkItemActionKind,
): Promise<string> {
  const key = workItemKey(item.workspacePath, item.id);
  const nextBusy = new Set(state.busyKeys);
  nextBusy.add(key);
  publish({ busyKeys: nextBusy });
  try {
    const result = await performWorkItemAction(item, action);
    await refreshJtaoOverview();
    if (action === "push") {
      const pushRes = result as PushWorktreeResult;
      return pushRes.alreadyUpToDate
        ? `${item.projectLabel} · ${pushRes.branch} 远端已是最新`
        : `${item.projectLabel} · 已推送分支 ${pushRes.branch}`;
    }
    if (action === "retry" && (item.state === "merge_pending" || item.integration)) {
      return `${item.projectLabel} · 已重新发起合入`;
    }
    return `${item.projectLabel} · ${ACTION_SUCCESS_LABELS[action]}`;
  } finally {
    const cleared = new Set(state.busyKeys);
    cleared.delete(key);
    publish({ busyKeys: cleared });
  }
}

export async function runJtaoScan(rootDir: string, maxDepth?: number): Promise<ScanResponse> {
  publish({ scanning: true });
  try {
    const res = await scanJtaoWorkspaces(rootDir, maxDepth);
    await refreshJtaoOverview();
    return res;
  } finally {
    publish({ scanning: false });
  }
}

export async function runJtaoSyncFromT3(): Promise<SyncFromT3Response> {
  publish({ syncingFromT3: true });
  try {
    const res = await syncJtaoWorkspacesFromT3();
    await refreshJtaoOverview();
    return res;
  } finally {
    publish({ syncingFromT3: false });
  }
}

function triggerPassiveProbe() {
  if (passiveProbeStarted || typeof window === "undefined") return;
  passiveProbeStarted = true;
  const shouldAutoAttach = readEverActivated();
  const delay = shouldAutoAttach ? 800 : 2_000;
  window.setTimeout(() => {
    if (streamController !== null || eagerHolders > 0) return;
    void fetchJtaoStatus({ start: false })
      .then((status) => {
        publish({
          backendStatus: status,
          ...(isHardUnavailable(status) ? { connection: "unavailable" } : {}),
        });
        if (status.running || (shouldAutoAttach && status.available)) {
          startOverviewStream();
        }
      })
      .catch(() => {
        // Ignore silent probe errors before the user opens the jtao workspace.
      });
  }, delay);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): JtaoStoreState {
  return state;
}

export function useWorkspacePolicy(workspacePath: string) {
  const [policy, setPolicy] = useState<WorkspacePolicy>();
  const [error, setError] = useState<string>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load local policy from the primary Jtao server.
  useEffect(() => {
    const controller = new AbortController();
    void fetchWorkspacePolicy(workspacePath, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setPolicy(result);
      },
      (cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      },
    );
    return () => controller.abort();
  }, [workspacePath]);
  return { policy, error };
}

export function useWorkspaceActions(path: string) {
  return useSyncExternalStore(
    subscribe,
    () => getSnapshot().snapshot?.workspaces?.find((ws) => ws.path === path)?.finishActions,
  );
}

export function useJtaoOverview(options?: { readonly eager?: boolean }): JtaoStoreState {
  const eager = options?.eager ?? false;
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers eager consumers with the jtao stream and probes the service for passive consumers
  useEffect(() => {
    if (eager) {
      eagerHolders += 1;
      if (state.connection !== "unavailable") {
        startOverviewStream();
      }
      return () => {
        eagerHolders = Math.max(0, eagerHolders - 1);
      };
    }
    triggerPassiveProbe();
    return undefined;
  }, [eager]);

  return current;
}

export function useWorktreeHealth(open: boolean, busy: boolean, snapshot?: WorktreeHealth) {
  const [report, setReport] = useState<WorktreeHealth>();
  const [error, setError] = useState<string>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The server returns a cached snapshot while scanning asynchronously.
  useEffect(() => {
    if (!open || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const next = await fetchWorktreeHealth(controller.signal);
        if (controller.signal.aborted) return;
        setError(undefined);
        setReport(next);
        if (next.refreshing) timer = setTimeout(refresh, 3000);
      } catch (cause) {
        if (!controller.signal.aborted) setError(String(cause));
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [open, busy]);
  const health =
    report && (!snapshot || Date.parse(report.scannedAt) > Date.parse(snapshot.scannedAt))
      ? report
      : snapshot;
  return { health, error };
}
