import { msg, type Msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import { formatRelativeElapsed, relativeTimeElapsedMs } from "../../timestampFormat";
import type {
  DeliveryMode,
  WorkspaceSummary,
  PendingReleaseBranch,
  FinishAction,
  IntegrationBlockStatus,
  JtaoFilterKey,
  NodeProgress,
  NodeStatus,
  OverviewCounts,
  ProgressState,
  WorkItemActionKind,
  WorkItemProgress,
} from "./types";

export function primaryDeliveryAction<A extends FinishAction>(actions: readonly A[]) {
  const delivery = actions.filter((a) => a.kind !== "command" && a.kind !== "prune_worktrees");
  return delivery.findLast((a) => a.primary) ?? delivery[0];
}

export function deliveryCommitCount(workspace: WorkspaceSummary) {
  const summary = workspace.deliverySummary;
  const ahead = summary?.aheadCount ?? 0;
  return primaryDeliveryAction(workspace.finishActions ?? [])?.kind === "open_pr"
    ? Math.max(ahead, summary?.aheadOfDefaultCount ?? 0)
    : ahead;
}

export function renderDeliveryPrompt(
  template: string,
  workspace: WorkspaceSummary,
  release?: PendingReleaseBranch,
) {
  const summary = workspace.deliverySummary;
  const branch = release?.branch || summary?.branch || "";
  const values: Record<string, string> = {
    workspacePath: workspace.path,
    project: workspace.label,
    branch,
    defaultBranch: summary?.defaultBranch ?? "",
    aheadOfDefaultCount: String(summary?.aheadOfDefaultCount ?? 0),
    aheadCount: String(summary?.aheadCount ?? 0),
    workItemIds:
      (summary?.pendingWorkItemIds?.length
        ? summary.pendingWorkItemIds
        : summary?.pendingItems?.map((item) => item.workItemId)
      )?.join(", ") ?? "",
    workItemId: release?.workItemId ?? "",
    commitHash: release?.commitHash ?? "",
    title: release?.title ?? "",
  };
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (token, key: string) =>
    Object.hasOwn(values, key) ? values[key]! : token,
  );
}

export const EMPTY_OVERVIEW_COUNTS: OverviewCounts = {
  total: 0,
  running: 0,
  waiting: 0,
  blocked: 0,
  mergePending: 0,
  paused: 0,
  idle: 0,
  done: 0,
  cancelled: 0,
  archived: 0,
};

export function workItemKey(workspacePath: string, workItemId: string): string {
  return `${workspacePath}::${workItemId}`;
}

export const DELIVERY_MODE_LABELS = {
  merge_and_push: msg("Merge and push"),
  branch_release: msg("Branch release"),
  local_only: msg("Local only"),
  report_only: msg("Report only"),
} satisfies Record<DeliveryMode, string>;

const CHECK_LABELS = {
  pending: msg("Check pending"),
  active: msg("Check running"),
  done: msg("Check passed"),
  failed: msg("Check failed"),
  blocked: msg("Check blocked"),
  skipped: msg("Check skipped"),
} satisfies Record<NodeStatus, string>;

export function formatQualityBadges(
  { standardsSummary, reviewVerdict }: WorkItemProgress,
  resolve: MessageResolver = m,
) {
  const badges: { label: string; variant: "success" | "warning" | "secondary" | "error" }[] = [];
  if (reviewVerdict === "pass") {
    badges.push({ label: resolve(msg("Review passed")), variant: "success" });
  } else if (reviewVerdict === "changes-requested") {
    badges.push({ label: resolve(msg("Changes requested")), variant: "warning" });
  }
  if (standardsSummary) {
    const { hard, judgement, checkStatus } = standardsSummary;
    if (checkStatus) {
      badges.push({
        label: resolve(CHECK_LABELS[checkStatus]),
        variant: checkStatus === "failed" || checkStatus === "blocked" ? "error" : "secondary",
      });
    }
    if (hard || judgement || !checkStatus) {
      badges.push({
        label: resolve(msg`Standards · blocking ${{ hard }} · judgement ${{ judgement }}`),
        variant: hard ? "error" : "secondary",
      });
    }
  }
  return badges;
}

export function formatDeliveryModeLabel(
  mode: DeliveryMode | undefined,
  resolve: MessageResolver = m,
): string {
  return resolve(DELIVERY_MODE_LABELS[mode ?? "merge_and_push"]);
}

export function isMergeAndPushDelivery(item: WorkItemProgress): boolean {
  return (item.deliveryMode ?? "merge_and_push") === "merge_and_push";
}

export function isDoneToPush(item: WorkItemProgress): boolean {
  if (item.state !== "done" || !isMergeAndPushDelivery(item)) return false;
  return item.canPush || Boolean(item.commit?.integrated && !item.commit.pushed);
}

export function isDonePushed(item: WorkItemProgress): boolean {
  return item.state === "done" && Boolean(item.commit?.pushed);
}

export const JTAO_FILTER_LABELS = {
  all: msg("All active"),
  attention: msg({ context: "jtao work item status" })`Needs intervention`,
  running: msg({ context: "jtao work item status" })`Running`,
  waiting: msg("Waiting for dependencies"),
  blocked: msg("Blocked"),
  merge_pending: msg("Awaiting merge"),
  to_push: msg("Awaiting push"),
  paused: msg("Paused"),
  idle: msg("Not started"),
  done: msg("Completed"),
  pushed: msg("Pushed"),
  cancelled: msg("Cancelled"),
  archived: msg("Archived"),
} satisfies Record<JtaoFilterKey, string | Msg>;

export function matchesJtaoFilter(item: WorkItemProgress, filter: JtaoFilterKey): boolean {
  if (filter === "archived") return Boolean(item.archived);
  if (item.archived) return false;
  switch (filter) {
    case "all":
      return true;
    case "attention":
      return item.state === "blocked" || item.state === "merge_pending";
    case "to_push":
      return isDoneToPush(item);
    case "pushed":
      return isDonePushed(item);
    case "done":
      return item.state === "done";
    default:
      return item.state === filter;
  }
}

export function matchesJtaoSearch(item: WorkItemProgress, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  return (
    item.title.toLowerCase().includes(query) ||
    item.id.toLowerCase().includes(query) ||
    item.projectLabel.toLowerCase().includes(query) ||
    item.statusLine.toLowerCase().includes(query) ||
    (item.objective?.toLowerCase().includes(query) ?? false) ||
    (item.commit?.shortHash.toLowerCase().includes(query) ?? false)
  );
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function formatShortRelativeTime(iso: string, resolve: MessageResolver): string {
  const elapsed = relativeTimeElapsedMs(iso);
  if (elapsed === null) return "";
  const count = Math.floor(elapsed / (30 * 86_400_000));
  return count > 0
    ? resolve(msg({ context: "months, abbreviated" })`${{ count }}mo`)
    : formatRelativeElapsed(elapsed, resolve).value;
}

export function formatAbsoluteTime(iso: string | undefined, resolve: MessageResolver): string {
  if (!iso) return resolve(msg("Unavailable"));
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString();
}

export function computeLiveElapsedMs(
  startedAt: string | undefined,
  baseElapsedMs = 0,
  active = false,
  nowMs = Date.now(),
): number {
  const base = Number.isFinite(baseElapsedMs) && baseElapsedMs > 0 ? baseElapsedMs : 0;
  if (!active || !startedAt) return base;
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return base;
  return base + Math.max(0, nowMs - start);
}

export interface StateMeta {
  // jtao status lines and the follow-up prompt use the original wording regardless of UI locale.
  readonly statusLine: string;
  readonly label: string;
  readonly dotClass: string;
  readonly textClass: string;
  readonly pillClass: string;
  readonly pulse: boolean;
}

export const STATE_META: Record<ProgressState, StateMeta> = {
  running: {
    statusLine: "执行中",
    label: msg("Running"),
    dotClass: "bg-primary",
    textClass: "text-primary",
    pillClass: "border-primary/30 bg-primary/10 text-primary dark:bg-primary/18",
    pulse: true,
  },
  waiting: {
    statusLine: "等待依赖",
    label: msg("Waiting for dependencies"),
    dotClass: "bg-info",
    textClass: "text-info-foreground",
    pillClass: "border-info/30 bg-info/10 text-info-foreground dark:bg-info/18",
    pulse: true,
  },
  blocked: {
    statusLine: "已阻塞",
    label: msg("Blocked"),
    dotClass: "bg-destructive",
    textClass: "text-destructive-foreground",
    pillClass:
      "border-destructive/30 bg-destructive/10 text-destructive-foreground dark:bg-destructive/18",
    pulse: false,
  },
  merge_pending: {
    statusLine: "待合入",
    label: msg("Awaiting merge"),
    dotClass: "bg-warning",
    textClass: "text-warning-foreground",
    pillClass: "border-warning/30 bg-warning/10 text-warning-foreground dark:bg-warning/18",
    pulse: false,
  },
  paused: {
    statusLine: "已暂停",
    label: msg("Paused"),
    dotClass: "bg-warning/80",
    textClass: "text-warning-foreground",
    pillClass: "border-warning/25 bg-warning/8 text-warning-foreground dark:bg-warning/14",
    pulse: false,
  },
  idle: {
    statusLine: "待开始",
    label: msg("Not started"),
    dotClass: "bg-muted-foreground/45",
    textClass: "text-muted-foreground",
    pillClass: "border-border bg-muted/60 text-muted-foreground",
    pulse: false,
  },
  done: {
    statusLine: "已完成",
    label: msg("Completed"),
    dotClass: "bg-success",
    textClass: "text-success-foreground",
    pillClass: "border-success/30 bg-success/10 text-success-foreground dark:bg-success/18",
    pulse: false,
  },
  cancelled: {
    statusLine: "已终止",
    label: msg("Cancelled"),
    dotClass: "bg-muted-foreground/35",
    textClass: "text-muted-foreground",
    pillClass: "border-border bg-muted/40 text-muted-foreground",
    pulse: false,
  },
};

export const INTEGRATION_COPY: Record<
  IntegrationBlockStatus,
  {
    readonly statusLine: string;
    readonly label: string;
    readonly title: string;
    readonly hint: string;
  }
> = {
  conflict: {
    statusLine: "合入冲突",
    label: msg("Merge conflict"),
    title: msg("Merge blocked · Rebase conflict"),
    hint: msg(
      "Your worktree commits are safe. Resolve the conflicts, then select “Retry merge” to merge into the primary branch.",
    ),
  },
  "dirty-primary": {
    statusLine: "主区有改动",
    label: msg("Primary worktree has changes"),
    title: msg("Merge blocked · Uncommitted changes in the primary worktree"),
    hint: msg("Commit or stash the changes in the primary worktree, then select “Retry merge”."),
  },
  blocked: {
    statusLine: "合入阻塞",
    label: msg("Merge blocked"),
    title: msg("Merge blocked"),
    hint: msg("Your worktree commits are safe. Resolve the issue, then select “Retry merge”."),
  },
};

export function effectiveStateLabel(item: WorkItemProgress, resolve?: MessageResolver): string {
  const state =
    item.state === "blocked" && item.integration
      ? (INTEGRATION_COPY[item.integration.status] ?? INTEGRATION_COPY.blocked)
      : STATE_META[item.state];
  return resolve ? resolve(state.label) : state.statusLine;
}

export interface PrimaryActionSpec {
  readonly kind: WorkItemActionKind;
  readonly label: string;
  readonly compactLabel: string;
  readonly tone: "primary" | "warning" | "destructive" | "info" | "neutral";
  readonly disabled?: boolean;
}

export function resolvePrimaryAction(
  item: WorkItemProgress,
  resolve: MessageResolver = m,
): PrimaryActionSpec | null {
  switch (item.state) {
    case "running":
      return {
        kind: "pause",
        label: resolve(msg("Pause run")),
        compactLabel: resolve(msg("Pause")),
        tone: "warning",
      };
    case "waiting":
      return {
        kind: "start_now",
        label: resolve(msg("Run now")),
        compactLabel: resolve(msg("Run now")),
        tone: "info",
      };
    case "paused":
      return {
        kind: "resume",
        label: resolve(msg("Resume run")),
        compactLabel: resolve(msg("Resume")),
        tone: "primary",
      };
    case "merge_pending":
      return {
        kind: "retry",
        label: resolve(msg("Retry merge")),
        compactLabel: resolve(msg("Retry merge")),
        tone: "warning",
        disabled: item.liveProcess,
      };
    case "blocked":
      return {
        kind: "retry",
        label: item.integration ? resolve(msg("Retry merge")) : resolve(msg("Retry run")),
        compactLabel: resolve(msg("Retry")),
        tone: "destructive",
      };
    case "idle":
      return {
        kind: "start",
        label: resolve(msg("Start run")),
        compactLabel: resolve(msg("Start")),
        tone: "primary",
      };
    default:
      return null;
  }
}

export const ACTION_SUCCESS_LABELS: Record<WorkItemActionKind, string> = {
  pause: "已发送暂停信号",
  resume: "已继续后台执行",
  retry: "已重新拉起节点",
  start: "已启动后台执行",
  start_now: "已跳过依赖等待，立即启动",
  cancel: "已标记终止，不再执行",
  push: "已推送主分支",
  archive: "已归档工单",
  unarchive: "已取消归档",
};

export function defaultSelectedNodeId(item: WorkItemProgress): string | null {
  if (item.state === "merge_pending" && item.integrationNodeId) {
    return item.integrationNodeId;
  }
  const active = item.nodes.find((n) => n.status === "active");
  if (active) return active.id;
  const blocked = item.nodes.find((n) => n.status === "blocked" || n.status === "failed");
  if (blocked) return blocked.id;
  const retried = item.nodes.find((n) => n.retryCount > 0);
  if (retried) return retried.id;
  return item.nodes[0]?.id ?? null;
}

export function findFocusNode(item: WorkItemProgress): NodeProgress | null {
  const id = defaultSelectedNodeId(item);
  if (!id) return null;
  return item.nodes.find((n) => n.id === id) ?? item.nodes[0] ?? null;
}

export function nodeStatusText(
  node: NodeProgress,
  awaitingIntegration: boolean,
  resolve?: MessageResolver,
): string {
  if (awaitingIntegration) return resolve?.(msg("Awaiting merge")) ?? "待合入";
  switch (node.status) {
    case "done":
      return node.elapsedMs > 0
        ? `✓ ${formatDurationMs(node.elapsedMs)}`
        : (resolve?.(msg("✓ Passed")) ?? "✓ 通过");
    case "active":
      return resolve?.(msg("Running")) ?? "执行中";
    case "blocked":
    case "failed":
      return node.lastFailureLabel || (resolve?.(msg("Blocked")) ?? "阻塞");
    case "skipped":
      return resolve?.(msg("Skipped")) ?? "已跳过";
    default:
      return resolve?.(msg("Awaiting scheduling")) ?? "待调度";
  }
}

export function nodeStatusPillClass(
  status: NodeProgress["status"],
  awaitingIntegration: boolean,
): string {
  if (awaitingIntegration) {
    return "border-warning/35 bg-warning/12 text-warning-foreground";
  }
  switch (status) {
    case "done":
      return "border-success/30 bg-success/10 text-success-foreground";
    case "active":
      return "border-primary/35 bg-primary/12 text-primary";
    case "blocked":
    case "failed":
      return "border-destructive/35 bg-destructive/12 text-destructive-foreground";
    default:
      return "border-border bg-muted/60 text-muted-foreground";
  }
}

export async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand when clipboard API is blocked.
    }
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function nodeGateLabel(
  node: NodeProgress,
  integrationNodeId: string | undefined,
  resolve: MessageResolver,
): string | undefined {
  if (node.id === integrationNodeId) return resolve(msg("Integration step"));
  if (node.nodeKind === "merge_gate") return resolve(msg("Merge gate"));
  return undefined;
}

export function findDownstreamDependents(
  target: WorkItemProgress,
  allItems: readonly WorkItemProgress[],
): Array<{ readonly item: WorkItemProgress; readonly require: string }> {
  const targetKey = workItemKey(target.workspacePath, target.id);
  const result: Array<{ readonly item: WorkItemProgress; readonly require: string }> = [];
  for (const candidate of allItems) {
    if (candidate.archived) continue;
    const match = candidate.dependsOn?.find(
      (dep) => workItemKey(dep.workspacePath, dep.workItemId) === targetKey,
    );
    if (match) {
      result.push({ item: candidate, require: match.require });
    }
  }
  return result;
}

export function buildRuntimeSummaryText(item: WorkItemProgress): string {
  const lines = [
    `title: ${item.title}`,
    `project: ${item.projectLabel} (${item.projectPath || item.workspacePath})`,
    `workItemId: ${item.id}`,
    `state: ${item.state} (${item.doneNodes}/${item.totalNodes})`,
    `runId: ${item.runId || "-"}`,
    `pid: ${item.ownerPid ? String(item.ownerPid) : "-"}`,
  ];
  if (!isMergeAndPushDelivery(item)) {
    lines.push(`deliveryMode: ${item.deliveryMode}`);
  }
  if (item.commit) {
    lines.push(
      `commit: ${item.commit.hash} (${item.commit.pushed ? "pushed" : item.commit.integrated ? "integrated" : "pending"})`,
    );
  }
  if (item.originSessionId) {
    lines.push(`originSession: ${item.originClient || "session"}:${item.originSessionId}`);
  }
  return lines.join("\n");
}

export function resolveRailIndicatorTone(
  counts: OverviewCounts,
): "blocked" | "warning" | "running" | "waiting" | null {
  if (counts.blocked > 0) return "blocked";
  if (counts.mergePending > 0) return "warning";
  if (counts.running > 0) return "running";
  if (counts.waiting > 0) return "waiting";
  return null;
}

export function computeFilterCounts(
  items: readonly WorkItemProgress[],
): Record<JtaoFilterKey, number> {
  const counts: Record<JtaoFilterKey, number> = {
    all: 0,
    attention: 0,
    running: 0,
    waiting: 0,
    blocked: 0,
    merge_pending: 0,
    paused: 0,
    idle: 0,
    to_push: 0,
    pushed: 0,
    done: 0,
    cancelled: 0,
    archived: 0,
  };
  for (const item of items) {
    if (item.archived) {
      counts.archived++;
      continue;
    }
    counts.all++;
    counts[item.state]++;
    if (item.state === "blocked" || item.state === "merge_pending") {
      counts.attention++;
    }
    if (item.state === "done") {
      if (isDoneToPush(item)) counts.to_push++;
      else if (isDonePushed(item)) counts.pushed++;
    }
  }
  return counts;
}

export type KanbanColumnId = "queue" | "running" | "attention" | "done" | "archived";
export type KanbanDropTargetId = KanbanColumnId | "archive" | "cancel";

export interface KanbanDropAction {
  readonly action: WorkItemActionKind;
  readonly label: string;
  readonly needsConfirm?: boolean;
}

export function resolveKanbanColumn(item: WorkItemProgress): KanbanColumnId {
  if (item.archived) return "archived";
  if (item.state === "running") return "running";
  if (item.state === "blocked" || item.state === "merge_pending") return "attention";
  if (item.state === "done" || item.state === "cancelled") return "done";
  return "queue";
}

export function resolveKanbanDropAction(
  item: WorkItemProgress,
  target: KanbanDropTargetId,
): KanbanDropAction | null {
  if (target === resolveKanbanColumn(item)) return null;

  if (item.archived) {
    return target === "done" ? { action: "unarchive", label: msg("Unarchive") } : null;
  }

  if (target === "archive") {
    return item.state === "done" || item.state === "cancelled"
      ? { action: "archive", label: msg("Archive work item") }
      : null;
  }

  if (target === "cancel") {
    return item.state !== "done" && item.state !== "cancelled"
      ? { action: "cancel", label: msg("Cancel work item"), needsConfirm: true }
      : null;
  }

  if (target === "queue") {
    return item.state === "running" ? { action: "pause", label: msg("Pause run") } : null;
  }

  if (target === "running") {
    switch (item.state) {
      case "idle":
        return { action: "start", label: msg("Start run") };
      case "paused":
        return { action: "resume", label: msg("Resume run") };
      case "waiting":
        return { action: "start_now", label: msg("Skip dependencies and run now") };
      case "merge_pending":
        return { action: "retry", label: msg("Retry merge") };
      case "blocked":
        return { action: "retry", label: msg("Retry run") };
      default:
        return null;
    }
  }

  return null;
}
