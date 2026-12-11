import type {
  IntegrationBlockStatus,
  JtaoFilterKey,
  NodeProgress,
  OverviewCounts,
  ProgressState,
  WorkItemActionKind,
  WorkItemProgress,
} from "./types";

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

export function formatRelativeTimeZh(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 45) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay}d`;
  const diffMonth = Math.floor(diffDay / 30);
  return `${diffMonth}mo`;
}

export function formatAbsoluteTime(iso: string | undefined): string {
  if (!iso) return "暂无";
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
  readonly label: string;
  readonly shortLabel: string;
  readonly dotClass: string;
  readonly textClass: string;
  readonly pillClass: string;
  readonly pulse: boolean;
}

export const STATE_META: Record<ProgressState, StateMeta> = {
  running: {
    label: "执行中",
    shortLabel: "执行中",
    dotClass: "bg-primary",
    textClass: "text-primary",
    pillClass: "border-primary/30 bg-primary/10 text-primary dark:bg-primary/18",
    pulse: true,
  },
  waiting: {
    label: "等待依赖",
    shortLabel: "等待依赖",
    dotClass: "bg-info",
    textClass: "text-info-foreground",
    pillClass: "border-info/30 bg-info/10 text-info-foreground dark:bg-info/18",
    pulse: true,
  },
  blocked: {
    label: "已阻塞",
    shortLabel: "阻塞",
    dotClass: "bg-destructive",
    textClass: "text-destructive-foreground",
    pillClass:
      "border-destructive/30 bg-destructive/10 text-destructive-foreground dark:bg-destructive/18",
    pulse: false,
  },
  merge_pending: {
    label: "待合入",
    shortLabel: "待合入",
    dotClass: "bg-warning",
    textClass: "text-warning-foreground",
    pillClass: "border-warning/30 bg-warning/10 text-warning-foreground dark:bg-warning/18",
    pulse: false,
  },
  paused: {
    label: "已暂停",
    shortLabel: "已暂停",
    dotClass: "bg-warning/80",
    textClass: "text-warning-foreground",
    pillClass: "border-warning/25 bg-warning/8 text-warning-foreground dark:bg-warning/14",
    pulse: false,
  },
  idle: {
    label: "待开始",
    shortLabel: "待开始",
    dotClass: "bg-muted-foreground/45",
    textClass: "text-muted-foreground",
    pillClass: "border-border bg-muted/60 text-muted-foreground",
    pulse: false,
  },
  done: {
    label: "已完成",
    shortLabel: "已完成",
    dotClass: "bg-success",
    textClass: "text-success-foreground",
    pillClass: "border-success/30 bg-success/10 text-success-foreground dark:bg-success/18",
    pulse: false,
  },
  cancelled: {
    label: "已终止",
    shortLabel: "已终止",
    dotClass: "bg-muted-foreground/35",
    textClass: "text-muted-foreground",
    pillClass: "border-border bg-muted/40 text-muted-foreground",
    pulse: false,
  },
};

export const INTEGRATION_COPY: Record<
  IntegrationBlockStatus,
  { readonly badge: string; readonly title: string; readonly hint: string }
> = {
  conflict: {
    badge: "合入冲突",
    title: "合入阻塞 · Rebase 冲突",
    hint: "Worktree 提交已保留，解决冲突后点击「重试合入」即可合入主分支。",
  },
  "dirty-primary": {
    badge: "主区有改动",
    title: "合入阻塞 · 主工作区存在未提交改动",
    hint: "请先提交或清理主工作区的未提交改动，再点击「重试合入」。",
  },
  blocked: {
    badge: "合入阻塞",
    title: "合入阻塞",
    hint: "Worktree 提交已保留，排查处理后可点击「重试合入」。",
  },
};

export function effectiveStateLabel(item: WorkItemProgress): string {
  if (item.state === "blocked" && item.integration) {
    return INTEGRATION_COPY[item.integration.status]?.badge ?? "合入阻塞";
  }
  return STATE_META[item.state].label;
}

export interface PrimaryActionSpec {
  readonly kind: WorkItemActionKind;
  readonly label: string;
  readonly compactLabel: string;
  readonly tone: "primary" | "warning" | "destructive" | "info" | "neutral";
  readonly disabled?: boolean;
}

export function resolvePrimaryAction(item: WorkItemProgress): PrimaryActionSpec | null {
  switch (item.state) {
    case "running":
      return { kind: "pause", label: "暂停执行", compactLabel: "暂停", tone: "warning" };
    case "waiting":
      return { kind: "start_now", label: "立即执行", compactLabel: "立即", tone: "info" };
    case "paused":
      return { kind: "resume", label: "继续执行", compactLabel: "继续", tone: "primary" };
    case "merge_pending":
      return {
        kind: "retry",
        label: "重试合入",
        compactLabel: "重试合入",
        tone: "warning",
        disabled: item.liveProcess,
      };
    case "blocked":
      return {
        kind: "retry",
        label: item.integration ? "重试合入" : "继续重试",
        compactLabel: "重试",
        tone: "destructive",
      };
    case "idle":
      return { kind: "start", label: "启动执行", compactLabel: "启动", tone: "primary" };
    case "done":
      if (item.canPush && isMergeAndPushDelivery(item)) {
        const ahead = item.primaryAhead && item.primaryAhead > 0 ? ` (${item.primaryAhead})` : "";
        return {
          kind: "push",
          label: `推送主分支${ahead}`,
          compactLabel: "推送",
          tone: "info",
        };
      }
      return null;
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

export function nodeStatusText(node: NodeProgress, awaitingIntegration: boolean): string {
  if (awaitingIntegration) return "待合入";
  switch (node.status) {
    case "done":
      return node.elapsedMs > 0 ? `✓ ${formatDurationMs(node.elapsedMs)}` : "✓ 通过";
    case "active":
      return "执行中";
    case "blocked":
    case "failed":
      return node.lastFailureLabel || "阻塞";
    case "skipped":
      return "已跳过";
    default:
      return "待调度";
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

export function nodeGateLabel(node: NodeProgress, integrationNodeId?: string): string | undefined {
  if (node.id === integrationNodeId) return "合入节点";
  if (node.nodeKind === "merge_gate") return "合并门禁";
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

export type JtaoSidebarGroupKey = "attention" | "active" | "pending" | "completed";

export interface JtaoSidebarGroups {
  readonly attention: WorkItemProgress[];
  readonly active: WorkItemProgress[];
  readonly pending: WorkItemProgress[];
  readonly completed: WorkItemProgress[];
}

export function partitionSidebarItems(items: readonly WorkItemProgress[]): JtaoSidebarGroups {
  const groups: JtaoSidebarGroups = {
    attention: [],
    active: [],
    pending: [],
    completed: [],
  };
  for (const item of items) {
    if (item.state === "blocked" || item.state === "merge_pending") {
      groups.attention.push(item);
    } else if (item.state === "running" || item.state === "waiting") {
      groups.active.push(item);
    } else if (item.state === "paused" || item.state === "idle" || isDoneToPush(item)) {
      groups.pending.push(item);
    } else {
      groups.completed.push(item);
    }
  }
  return groups;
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

export type KanbanColumnId = "queue" | "running" | "attention" | "to_push" | "done" | "archived";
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
  if (isDoneToPush(item)) return "to_push";
  if (item.state === "done" || item.state === "cancelled") return "done";
  return "queue";
}

export function resolveKanbanDropAction(
  item: WorkItemProgress,
  target: KanbanDropTargetId,
): KanbanDropAction | null {
  if (target === resolveKanbanColumn(item)) return null;

  if (item.archived) {
    return target === "done" ? { action: "unarchive", label: "取消归档" } : null;
  }

  if (target === "archive") {
    return item.state === "done" || item.state === "cancelled"
      ? { action: "archive", label: "归档工单" }
      : null;
  }

  if (target === "cancel") {
    return item.state !== "done" && item.state !== "cancelled"
      ? { action: "cancel", label: "终止工单", needsConfirm: true }
      : null;
  }

  if (target === "queue") {
    return item.state === "running" ? { action: "pause", label: "暂停执行" } : null;
  }

  if (target === "running") {
    switch (item.state) {
      case "idle":
        return { action: "start", label: "启动执行" };
      case "paused":
        return { action: "resume", label: "继续执行" };
      case "waiting":
        return { action: "start_now", label: "跳过依赖立即执行" };
      case "merge_pending":
        return { action: "retry", label: "重试合入" };
      case "blocked":
        return { action: "retry", label: "继续重试" };
      default:
        return null;
    }
  }

  if (target === "done") {
    return isDoneToPush(item) ? { action: "push", label: "推送主分支" } : null;
  }

  return null;
}
