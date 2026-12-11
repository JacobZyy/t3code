import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowDownToLineIcon,
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleDotIcon,
  CircleIcon,
  ClockIcon,
  CopyIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitForkIcon,
  ListChecksIcon,
  Loader2Icon,
  MessageSquarePlusIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  TerminalIcon,
  UploadIcon,
  XCircleIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";

import { isElectron } from "../../env";
import { cn } from "~/lib/utils";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { JtaoDagCanvas, type DagEdgeItem, type DagNodeItem, type DagTone } from "./JtaoDagCanvas";
import { JtaoWorkItemBugLinks } from "./JtaoWorkItemBugLinks";
import { JtaoStepProgressBar } from "./JtaoStepProgressBar";
import { LiveElapsed } from "./LiveElapsed";
import { fetchWorkItemLog } from "./api";
import {
  INTEGRATION_COPY,
  STATE_META,
  buildRuntimeSummaryText,
  copyTextSafe,
  defaultSelectedNodeId,
  effectiveStateLabel,
  findDownstreamDependents,
  findFocusNode,
  formatAbsoluteTime,
  formatDurationMs,
  formatRelativeTimeZh,
  isMergeAndPushDelivery,
  nodeGateLabel,
  nodeStatusPillClass,
  nodeStatusText,
  resolvePrimaryAction,
  workItemKey,
} from "./format";
import { refreshJtaoOverview } from "./jtaoStore";
import type {
  NodeProgress,
  WorkItemActionKind,
  WorkItemLogResponse,
  WorkItemProgress,
} from "./types";

type DetailTab = "steps" | "log" | "meta";
type StepsViewMode = "list" | "dag";

function nodeTone(status: NodeProgress["status"]): DagTone {
  switch (status) {
    case "done":
      return "done";
    case "active":
      return "active";
    case "blocked":
    case "failed":
      return "blocked";
    default:
      return "pending";
  }
}

function primaryCtaClass(tone: "primary" | "warning" | "destructive" | "info" | "neutral"): string {
  switch (tone) {
    case "primary":
      return "bg-primary text-primary-foreground hover:bg-primary/90 border-transparent";
    case "warning":
      return "bg-warning/16 text-warning-foreground border-warning/35 hover:bg-warning/24";
    case "destructive":
      return "bg-destructive/16 text-destructive-foreground border-destructive/35 hover:bg-destructive/24";
    case "info":
      return "bg-info/16 text-info-foreground border-info/35 hover:bg-info/24";
    default:
      return "bg-secondary text-secondary-foreground border-border hover:bg-secondary/80";
  }
}

function ActionIcon(props: { readonly kind: WorkItemActionKind }) {
  switch (props.kind) {
    case "pause":
      return <PauseIcon className="size-3.5" />;
    case "start_now":
      return <ZapIcon className="size-3.5" />;
    case "retry":
      return <RotateCcwIcon className="size-3.5" />;
    case "push":
      return <UploadIcon className="size-3.5" />;
    default:
      return <PlayIcon className="size-3.5" />;
  }
}

function StepStatusIcon(props: {
  readonly status: NodeProgress["status"];
  readonly awaitingIntegration: boolean;
}) {
  if (props.awaitingIntegration) {
    return <AlertTriangleIcon className="size-4 shrink-0 text-warning-foreground" />;
  }
  switch (props.status) {
    case "done":
      return <CheckCircle2Icon className="size-4 shrink-0 text-success-foreground" />;
    case "active":
      return <CircleDotIcon className="size-4 shrink-0 text-primary" />;
    case "blocked":
    case "failed":
      return <AlertCircleIcon className="size-4 shrink-0 text-destructive-foreground" />;
    case "skipped":
      return <ClockIcon className="size-4 shrink-0 text-muted-foreground/60" />;
    default:
      return <CircleIcon className="size-4 shrink-0 text-muted-foreground/45" />;
  }
}

function MetaField(props: {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean | undefined;
  readonly copyKey?: string | undefined;
  readonly copyValue?: string | undefined;
  readonly copiedKey: string | null;
  readonly onCopy: (key: string, label: string, value: string) => void;
  readonly badge?: ReactNode;
}) {
  const isCopied = props.copyKey !== undefined && props.copiedKey === props.copyKey;
  return (
    <div className="flex items-start justify-between gap-2 rounded-lg border border-border/50 bg-muted/25 px-3 py-2">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
          <span>{props.label}</span>
          {props.badge}
        </div>
        <div
          className={cn(
            "break-all whitespace-pre-wrap text-xs text-foreground/90",
            props.mono !== false && "font-mono",
          )}
        >
          {props.value}
        </div>
      </div>
      {props.copyValue && props.copyKey ? (
        <button
          type="button"
          onClick={() => props.onCopy(props.copyKey!, props.label, props.copyValue!)}
          className={cn(
            "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 text-2xs transition-colors hover:bg-muted",
            isCopied ? "text-success-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
          <span>{isCopied ? "已复制" : "复制"}</span>
        </button>
      ) : null}
    </div>
  );
}

export interface JtaoWorkItemDetailViewProps {
  readonly item: WorkItemProgress;
  readonly allItems: readonly WorkItemProgress[];
  readonly selectedNodeIdFromUrl?: string | undefined;
  readonly busy: boolean;
  readonly onBackToBoard: () => void;
  readonly onSelectItem: (workspacePath: string, workItemId: string) => void;
  readonly onSelectNodeId: (nodeId: string) => void;
  readonly onAction: (item: WorkItemProgress, action: WorkItemActionKind) => void;
  readonly onStartThread: (item: WorkItemProgress, focusNode?: NodeProgress | null) => void;
}

export const JtaoWorkItemDetailView = memo(function JtaoWorkItemDetailView({
  item,
  allItems,
  selectedNodeIdFromUrl,
  busy,
  onBackToBoard,
  onSelectItem,
  onSelectNodeId,
  onAction,
  onStartThread,
}: JtaoWorkItemDetailViewProps) {
  const [activeTab, setActiveTab] = useState<DetailTab>("steps");
  const [stepsView, setStepsView] = useState<StepsViewMode>("list");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [objectiveExpanded, setObjectiveExpanded] = useState(false);
  const [rawIntegrationOpen, setRawIntegrationOpen] = useState(false);
  const [localNodeId, setLocalNodeId] = useState<string | null>(() => defaultSelectedNodeId(item));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const cancelTimerRef = useRef<number | null>(null);

  const [logState, setLogState] = useState<WorkItemLogResponse | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [logQuery, setLogQuery] = useState("");
  const [followLog, setFollowLog] = useState(true);
  const logBoxRef = useRef<HTMLPreElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears active timeout handles when the detail view unmounts
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (cancelTimerRef.current !== null) window.clearTimeout(cancelTimerRef.current);
    };
  }, []);

  const armConfirmCancel = () => {
    setConfirmCancel(true);
    if (cancelTimerRef.current !== null) window.clearTimeout(cancelTimerRef.current);
    cancelTimerRef.current = window.setTimeout(() => setConfirmCancel(false), 4_500);
  };

  const clearConfirmCancel = () => {
    if (cancelTimerRef.current !== null) {
      window.clearTimeout(cancelTimerRef.current);
      cancelTimerRef.current = null;
    }
    setConfirmCancel(false);
  };

  const handleCopy = async (key: string, label: string, value: string) => {
    const ok = await copyTextSafe(value);
    if (!ok) {
      toastManager.add({ type: "error", title: `复制 ${label} 失败` });
      return;
    }
    setCopiedKey(key);
    toastManager.add({ type: "success", title: `已复制 ${label}` });
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1_800);
  };

  const loadLog = async (silent = false) => {
    if (!silent) setLogLoading(true);
    try {
      const res = await fetchWorkItemLog(item.workspacePath, item.id);
      setLogState(res);
      setLogError(null);
      if (!silent) setLogLoading(false);
    } catch (err) {
      setLogError(err instanceof Error ? err.message : "读取日志失败");
      if (!silent) setLogLoading(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the workitem log endpoint while the log tab is active
  useEffect(() => {
    if (activeTab !== "log") return;
    let cancelled = false;
    const fetchLatest = async (showSpinner: boolean) => {
      if (showSpinner) setLogLoading(true);
      try {
        const res = await fetchWorkItemLog(item.workspacePath, item.id);
        if (cancelled) return;
        setLogState(res);
        setLogError(null);
        if (showSpinner) setLogLoading(false);
      } catch (err) {
        if (cancelled) return;
        setLogError(err instanceof Error ? err.message : "读取日志失败");
        if (showSpinner) setLogLoading(false);
      }
    };
    void fetchLatest(true);
    if (!item.liveProcess) {
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setInterval(() => {
      void fetchLatest(false);
    }, 2_500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeTab, item.id, item.liveProcess, item.workspacePath]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the log viewport scrolled to bottom while follow mode is enabled
  useEffect(() => {
    if (
      activeTab !== "log" ||
      !followLog ||
      !logBoxRef.current ||
      logState?.content === undefined
    ) {
      return;
    }
    logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [activeTab, followLog, logState?.content]);

  const effectiveNodeId = selectedNodeIdFromUrl ?? localNodeId;
  const selectedNode: NodeProgress | null = (() => {
    if (item.nodes.length === 0) return null;
    if (effectiveNodeId) {
      const exact = item.nodes.find((n) => n.id === effectiveNodeId);
      if (exact) return exact;
    }
    const fallback = defaultSelectedNodeId(item);
    return (fallback ? item.nodes.find((n) => n.id === fallback) : null) ?? item.nodes[0] ?? null;
  })();

  const allItemsByKey = new Map<string, WorkItemProgress>();
  for (const candidate of allItems) {
    allItemsByKey.set(workItemKey(candidate.workspacePath, candidate.id), candidate);
  }

  const downstream = findDownstreamDependents(item, allItems);

  const dagNodes: DagNodeItem[] = item.nodes.map((node) => {
    const awaitingIntegration =
      item.state === "merge_pending" && node.id === item.integrationNodeId;
    return {
      id: node.id,
      eyebrow: node.id,
      tag: nodeGateLabel(node, item.integrationNodeId) ?? node.role,
      title: node.title,
      meta: nodeStatusText(node, awaitingIntegration),
      tone: awaitingIntegration ? "warning" : nodeTone(node.status),
      badge: node.retryCount > 0 ? `重试 ${node.retryCount}/${node.maxRetries}` : undefined,
      interactive: true,
    };
  });

  const dagEdges: DagEdgeItem[] = (item.edges ?? []).map((e) => ({
    from: e.fromNodeId,
    to: e.toNodeId,
  }));

  const filteredLogText = (() => {
    const raw = logState?.content ?? "";
    if (!raw) return "";
    const trimmed = logQuery.trim().toLowerCase();
    if (!trimmed) {
      return `${logState?.truncated ? "... (已截断，仅展示最近 32 KB 日志)\n" : ""}${raw}`;
    }
    const matched = raw.split("\n").filter((line) => line.toLowerCase().includes(trimmed));
    return matched.length > 0 ? matched.join("\n") : `未找到包含 "${logQuery.trim()}" 的日志行`;
  })();

  const stateMeta = STATE_META[item.state];
  const stateLabel = effectiveStateLabel(item);
  const primaryAction = resolvePrimaryAction(item);
  const mergePending = item.state === "merge_pending";
  const canCancel = item.state !== "done" && item.state !== "cancelled";
  const isTerminal = item.state === "done" || item.state === "cancelled";
  const integration = item.integration;
  const integrationCopy = integration ? INTEGRATION_COPY[integration.status] : null;
  const integrationFiles =
    integration?.conflictFiles && integration.conflictFiles.length > 0
      ? { label: "冲突文件", files: integration.conflictFiles }
      : integration?.dirtyFiles && integration.dirtyFiles.length > 0
        ? { label: "主工作区改动", files: integration.dirtyFiles }
        : null;

  const activeDeps = item.dependsOn ?? [];
  const totalRetries = item.nodes.reduce((sum, n) => sum + n.retryCount, 0);
  const objectiveIsLong =
    (item.objective?.length ?? 0) > 160 || (item.objective?.includes("\n") ?? false);
  const focusNode = findFocusNode(item);
  const activeStepNode = item.nodes.find((n) => n.status === "active") ?? null;
  const blockedStepNode =
    item.nodes.find((n) => n.status === "blocked" || n.status === "failed") ?? focusNode;
  const branchName = item.deliveryRef || item.commit?.branch || item.primaryBranch;
  const mergeAndPush = isMergeAndPushDelivery(item);
  const mergeCommit = mergeAndPush ? item.commit : undefined;
  const commitDelivery = mergeCommit
    ? !mergeCommit.integrated
      ? { label: "待合入", pillClass: "bg-warning/15 text-warning-foreground" }
      : mergeCommit.pushed
        ? { label: "已推送", pillClass: "bg-success/15 text-success-foreground" }
        : {
            label: "待推送",
            metaLabel: "已提交待推送",
            pillClass: "bg-info/15 text-info-foreground",
          }
    : null;

  const selectedNodeGate = selectedNode
    ? nodeGateLabel(selectedNode, item.integrationNodeId)
    : undefined;
  const selectedNodeAwaitingMerge =
    mergePending && selectedNode?.id !== undefined && selectedNode.id === item.integrationNodeId;
  const selectedNodeHasIssues =
    selectedNode !== null &&
    (selectedNode.retryCount > 0 ||
      selectedNode.status === "blocked" ||
      selectedNode.status === "failed" ||
      (selectedNode.attempts?.length ?? 0) > 1);

  const selectStepNode = (nodeId: string) => {
    setLocalNodeId(nodeId);
    onSelectNodeId(nodeId);
  };

  const gitMetaSummary = item.commit
    ? `${branchName || "HEAD"} · ${item.commit.shortHash}${
        commitDelivery ? ` · ${commitDelivery.label}` : ""
      }`
    : item.primaryBranch
      ? `${item.primaryBranch}${item.primaryAhead ? ` (领先 ${item.primaryAhead})` : ""} · 暂无提交`
      : item.isGitRepo
        ? "暂无提交"
        : "非 Git 仓库";

  const nodeInspectorBody = selectedNode ? (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 pb-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h4 className="text-sm leading-snug font-semibold text-foreground">
            {selectedNode.title}
          </h4>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "rounded border px-1.5 py-0.5 text-3xs font-medium",
                nodeStatusPillClass(selectedNode.status, selectedNodeAwaitingMerge),
              )}
            >
              {nodeStatusText(selectedNode, selectedNodeAwaitingMerge)}
            </span>
            <span className="rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
              {selectedNode.role}
            </span>
            {selectedNodeGate ? (
              <span className="rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 font-mono text-3xs font-medium text-warning-foreground">
                {selectedNodeGate}
              </span>
            ) : null}
            <span className="font-mono text-2xs text-muted-foreground">{selectedNode.id}</span>
          </div>
        </div>

        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums text-muted-foreground">
          <ClockIcon className="size-3" />
          <LiveElapsed
            startedAt={selectedNode.startedAt}
            baseElapsedMs={selectedNode.elapsedMs}
            active={selectedNode.status === "active" && item.liveProcess}
            emptyLabel="暂无"
          />
        </span>
      </div>

      {/* Failure & retry timeline surfaced first when present */}
      {selectedNodeHasIssues ? (
        <div
          className={cn(
            "space-y-2 rounded-lg border p-3",
            selectedNode.status === "blocked" || selectedNode.status === "failed"
              ? "border-destructive/35 bg-destructive/6"
              : "border-warning/35 bg-warning/8",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 text-xs font-semibold",
                selectedNode.status === "blocked" || selectedNode.status === "failed"
                  ? "text-destructive-foreground"
                  : "text-warning-foreground",
              )}
            >
              <AlertTriangleIcon className="size-3.5" />
              <span>
                {selectedNode.attempts && selectedNode.attempts.length > 0
                  ? "失败与重试记录"
                  : "阻塞原因"}
              </span>
            </span>
            {selectedNode.retryCount > 0 ? (
              <span className="rounded border border-warning/35 bg-warning/15 px-1.5 py-0.5 font-mono text-3xs font-medium text-warning-foreground">
                重试 {selectedNode.retryCount}/{selectedNode.maxRetries}
              </span>
            ) : null}
          </div>

          {selectedNode.attempts && selectedNode.attempts.length > 0 ? (
            <ol className="relative m-0 space-y-2 border-l border-border/80 pl-3.5">
              {selectedNode.attempts.map((attempt) => {
                const running = attempt.phaseState === "started";
                const success = attempt.outcome === "success";
                return (
                  <li
                    key={`${selectedNode.id}-${attempt.attempt}-${attempt.iteration}`}
                    className="relative list-none rounded-md border border-border/70 bg-card/90 px-2.5 py-2 text-2xs"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "absolute top-2.5 -left-[18.5px] size-2 rounded-full ring-2 ring-card",
                        running ? "bg-primary" : success ? "bg-success" : "bg-destructive",
                      )}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex flex-wrap items-center gap-1.5 font-mono">
                        <span className="font-semibold text-foreground">
                          第 {attempt.attempt} 次
                        </span>
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 text-3xs font-medium",
                            running
                              ? "bg-primary/15 text-primary"
                              : success
                                ? "bg-success/15 text-success-foreground"
                                : "bg-warning/15 text-warning-foreground",
                          )}
                        >
                          {running
                            ? "执行中"
                            : success
                              ? "通过"
                              : attempt.failureLabel || attempt.outcome || attempt.phaseState}
                        </span>
                        {attempt.failureClass && attempt.failureClass !== "none" ? (
                          <span className="text-3xs text-muted-foreground">
                            {attempt.failureClass}
                          </span>
                        ) : null}
                      </span>
                      <span className="font-mono tabular-nums text-muted-foreground">
                        {attempt.elapsedMs > 0
                          ? formatDurationMs(attempt.elapsedMs)
                          : running
                            ? "进行中"
                            : "-"}
                      </span>
                    </div>
                    {attempt.reason ? (
                      <p className="mt-1.5 leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
                        {attempt.reason}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : selectedNode.retryReason || selectedNode.lastFailureLabel ? (
            <p className="leading-relaxed break-words whitespace-pre-wrap text-foreground/90">
              {selectedNode.lastFailureLabel ? `[${selectedNode.lastFailureLabel}] ` : ""}
              {selectedNode.retryReason}
            </p>
          ) : null}
        </div>
      ) : null}

      {selectedNode.summary ? (
        <div className="space-y-1">
          <div className="text-2xs font-medium text-muted-foreground">产出 / 交接摘要</div>
          <div className="rounded-lg border border-border/60 bg-muted/25 p-3 leading-relaxed break-words whitespace-pre-wrap text-foreground/90">
            {selectedNode.summary}
          </div>
        </div>
      ) : null}

      {selectedNode.acceptance ? (
        <div className="space-y-1">
          <div className="text-2xs font-medium text-muted-foreground">验收标准</div>
          <div className="rounded-lg border border-border/60 bg-muted/25 p-3 leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
            {selectedNode.acceptance}
          </div>
        </div>
      ) : null}

      {selectedNode.verifyCommand ? (
        <div className="space-y-1">
          <div className="text-2xs font-medium text-muted-foreground">校验命令 (verifySpec)</div>
          <div className="flex items-start justify-between gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2">
            <code className="min-w-0 flex-1 font-mono text-2xs leading-relaxed break-all text-foreground">
              $ {selectedNode.verifyCommand}
            </code>
            <button
              type="button"
              onClick={() =>
                void handleCopy(
                  `verify-${selectedNode.id}`,
                  "校验命令",
                  selectedNode.verifyCommand!,
                )
              }
              className={cn(
                "inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 text-2xs transition-colors hover:bg-muted",
                copiedKey === `verify-${selectedNode.id}`
                  ? "text-success-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {copiedKey === `verify-${selectedNode.id}` ? (
                <CheckIcon className="size-3" />
              ) : (
                <CopyIcon className="size-3" />
              )}
            </button>
          </div>
        </div>
      ) : null}

      {!selectedNodeHasIssues &&
      !selectedNode.summary &&
      !selectedNode.acceptance &&
      !selectedNode.verifyCommand ? (
        <div className="flex flex-1 items-center justify-center py-8 text-muted-foreground">
          该步骤尚未产生执行摘要或验收命令
        </div>
      ) : null}
    </div>
  ) : (
    <div className="flex flex-1 items-center justify-center p-8 text-xs text-muted-foreground">
      该工单暂无任务步骤
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Sticky 52px Top Action Bar */}
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/70 px-5"
      >
        <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <Button type="button" size="xs" variant="ghost" onClick={onBackToBoard}>
            <ArrowLeftIcon className="size-3.5" />
            <span>看板</span>
          </Button>
          <span className="text-border">/</span>
          <span className="truncate rounded border border-border/80 bg-muted/50 px-1.5 py-0.5 font-mono text-2xs text-foreground/85">
            {item.projectLabel}
          </span>
          <span className="hidden text-border sm:inline">/</span>
          <button
            type="button"
            onClick={() => void handleCopy("heroId", "workItemId", item.id)}
            className={cn(
              "hidden cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-2xs transition-colors hover:bg-muted sm:inline-flex",
              copiedKey === "heroId"
                ? "text-success-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="max-w-52 truncate">{item.id}</span>
            {copiedKey === "heroId" ? (
              <CheckIcon className="size-3 shrink-0" />
            ) : (
              <CopyIcon className="size-2.5 shrink-0 opacity-70" />
            )}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          {confirmCancel ? (
            <div className="flex items-center gap-1 rounded-md border border-destructive/40 bg-destructive/8 p-0.5">
              <Button
                type="button"
                size="xs"
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  clearConfirmCancel();
                  onAction(item, "cancel");
                }}
              >
                {busy ? <Loader2Icon className="size-3 animate-spin" /> : null}
                <span>确认终止</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={clearConfirmCancel}
              >
                取消
              </Button>
            </div>
          ) : (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onStartThread(item, selectedNode)}
              >
                <MessageSquarePlusIcon className="size-3.5" />
                <span>发起会话</span>
              </Button>

              {primaryAction ? (
                <button
                  type="button"
                  disabled={busy || primaryAction.disabled}
                  onClick={() => onAction(item, primaryAction.kind)}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-xs font-medium shadow-2xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                    primaryCtaClass(primaryAction.tone),
                  )}
                >
                  {busy ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : (
                    <ActionIcon kind={primaryAction.kind} />
                  )}
                  <span>{primaryAction.label}</span>
                </button>
              ) : null}

              {canCancel ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-destructive"
                  disabled={busy}
                  onClick={armConfirmCancel}
                >
                  <XCircleIcon className="size-3.5" />
                  <span className="hidden sm:inline">终止</span>
                </Button>
              ) : null}

              <Menu>
                <MenuTrigger
                  render={
                    <Button type="button" size="icon-xs" variant="ghost" aria-label="更多操作" />
                  }
                >
                  <MoreHorizontalIcon className="size-4" />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => void handleCopy("menuId", "workItemId", item.id)}>
                    <MenuItemLabel>复制 workItemId</MenuItemLabel>
                  </MenuItem>
                  <MenuItem
                    onClick={() =>
                      void handleCopy("menuSummary", "运行摘要", buildRuntimeSummaryText(item))
                    }
                  >
                    <MenuItemLabel>复制运行摘要</MenuItemLabel>
                  </MenuItem>
                  {item.commit ? (
                    <MenuItem
                      onClick={() => void handleCopy("menuCommit", "提交哈希", item.commit!.hash)}
                    >
                      <MenuItemLabel>复制完整 Commit Hash</MenuItemLabel>
                    </MenuItem>
                  ) : null}
                  {item.worktreePath ? (
                    <MenuItem
                      onClick={() =>
                        void handleCopy("menuWorktree", "Worktree 路径", item.worktreePath!)
                      }
                    >
                      <MenuItemLabel>复制 Worktree 路径</MenuItemLabel>
                    </MenuItem>
                  ) : null}
                  <MenuSeparator />
                  <MenuItem onClick={() => void refreshJtaoOverview()}>
                    <MenuItemLabel>刷新状态</MenuItemLabel>
                  </MenuItem>
                  {isTerminal ? (
                    <MenuItem
                      disabled={busy}
                      onClick={() => onAction(item, item.archived ? "unarchive" : "archive")}
                    >
                      <MenuItemLabel>
                        <span className="inline-flex items-center gap-1.5">
                          {item.archived ? (
                            <ArchiveRestoreIcon className="size-3.5" />
                          ) : (
                            <ArchiveIcon className="size-3.5" />
                          )}
                          <span>{item.archived ? "取消归档" : "归档工单"}</span>
                        </span>
                      </MenuItemLabel>
                    </MenuItem>
                  ) : null}
                </MenuPopup>
              </Menu>
            </>
          )}
        </div>
      </WorkspacePageHeader>

      {/* Scrollable workspace body */}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-5 py-5">
          <section className="space-y-3" aria-label="工单概览">
            <div className="flex flex-wrap items-start gap-2.5">
              <span
                className={cn(
                  "mt-0.5 inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
                  stateMeta.pillClass,
                )}
              >
                <span className={cn("size-1.5 rounded-full", stateMeta.dotClass)} />
                <span>{stateLabel}</span>
              </span>
              <h1 className="min-w-0 flex-1 text-lg leading-snug font-semibold tracking-tight text-foreground">
                {item.title}
              </h1>
            </div>

            <JtaoWorkItemBugLinks workspacePath={item.workspacePath} workItemId={item.id} />

            {/* Compact Inline Telemetry Bar */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
              <div className="inline-flex items-center gap-2">
                <JtaoStepProgressBar item={item} className="w-24" />
                <span className="font-mono font-medium tabular-nums text-foreground">
                  {item.doneNodes}/{item.totalNodes} 步骤
                </span>
              </div>

              <span className="text-border">·</span>

              <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                <ClockIcon className="size-3" />
                {item.state === "running" && item.activeStartedAt ? (
                  <>
                    <LiveElapsed
                      startedAt={item.activeStartedAt}
                      active={item.liveProcess}
                      className="font-medium text-primary"
                    />
                    {item.totalElapsedMs > 0 ? (
                      <span>/ 累计 {formatDurationMs(item.totalElapsedMs)}</span>
                    ) : null}
                  </>
                ) : (
                  <span>
                    {item.totalElapsedMs > 0
                      ? `耗时 ${formatDurationMs(item.totalElapsedMs)}`
                      : "未计时"}
                  </span>
                )}
              </span>

              {item.maxIterations ? (
                <>
                  <span className="text-border">·</span>
                  <span className="font-mono tabular-nums">
                    iter {item.currentIteration ?? 0}/{item.maxIterations}
                  </span>
                </>
              ) : null}

              {item.mode ? (
                <>
                  <span className="text-border">·</span>
                  <span className="font-mono">
                    {item.mode.toUpperCase()}
                    {item.provider ? ` · ${item.provider}` : ""}
                  </span>
                </>
              ) : null}

              {branchName ? (
                <>
                  <span className="text-border">·</span>
                  <span className="inline-flex items-center gap-1 font-mono">
                    <GitBranchIcon className="size-3" />
                    {branchName}
                  </span>
                </>
              ) : null}

              {totalRetries > 0 ? (
                <>
                  <span className="text-border">·</span>
                  <span className="font-mono text-warning-foreground">累计重试 {totalRetries}</span>
                </>
              ) : null}

              <span className="text-border">·</span>
              <span className="font-mono">更新于 {formatRelativeTimeZh(item.updatedAt)}</span>
            </div>

            {item.objective ? (
              <div className="border-l-2 border-border pl-3 text-sm leading-relaxed text-muted-foreground">
                <p className={cn(!objectiveExpanded && "line-clamp-2", "whitespace-pre-wrap")}>
                  {item.objective}
                </p>
                {objectiveIsLong ? (
                  <button
                    type="button"
                    onClick={() => setObjectiveExpanded((prev) => !prev)}
                    className="mt-1 cursor-pointer text-xs font-medium text-primary/90 hover:text-primary"
                  >
                    {objectiveExpanded ? "收起目标说明" : "展开全部"}
                  </button>
                ) : null}
              </div>
            ) : null}

            {/* Context-Aware Spotlight Card */}
            {integration && integrationCopy ? (
              <div
                role="alert"
                className={cn(
                  "space-y-2.5 rounded-xl border px-4 py-3 text-xs",
                  mergePending
                    ? "border-warning/40 bg-warning/8"
                    : "border-destructive/40 bg-destructive/8",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertTriangleIcon
                      className={cn(
                        "size-4 shrink-0",
                        mergePending ? "text-warning-foreground" : "text-destructive-foreground",
                      )}
                    />
                    <span
                      className={cn(
                        "font-semibold",
                        mergePending ? "text-warning-foreground" : "text-destructive-foreground",
                      )}
                    >
                      {integrationCopy.title}
                    </span>
                    {integration.targetBranch ? (
                      <span className="inline-flex items-center gap-1 rounded border border-border/80 bg-card/80 px-1.5 py-0.5 font-mono text-2xs text-foreground">
                        <GitBranchIcon className="size-3" />
                        {integration.targetBranch}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {integration.worktreePath ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void handleCopy(
                            "alertWorktree",
                            "Worktree 路径",
                            integration.worktreePath!,
                          )
                        }
                      >
                        <CopyIcon className="size-3" />
                        <span>复制 Worktree</span>
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleCopy("alertErr", "合入报错", integration.detail)}
                    >
                      <span>复制报错</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setRawIntegrationOpen((prev) => !prev)}
                    >
                      <span>{rawIntegrationOpen ? "收起原文" : "原始报错"}</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => onStartThread(item, blockedStepNode)}
                    >
                      <MessageSquarePlusIcon className="size-3" />
                      <span>发起排查会话</span>
                    </Button>
                  </div>
                </div>

                <p className="text-foreground/85">{integrationCopy.hint}</p>

                {integrationFiles ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-2xs font-medium text-muted-foreground">
                      {integrationFiles.label}：
                    </span>
                    {integrationFiles.files.map((file) => (
                      <button
                        key={file}
                        type="button"
                        onClick={() => void handleCopy(`file-${file}`, "文件路径", file)}
                        className="cursor-pointer rounded border border-border bg-card px-2 py-0.5 font-mono text-2xs text-foreground transition-colors hover:border-foreground/30"
                      >
                        {file}
                      </button>
                    ))}
                  </div>
                ) : null}

                {rawIntegrationOpen ? (
                  <pre className="max-h-48 overflow-auto rounded-lg border border-border/80 bg-card/95 p-3 font-mono text-2xs leading-relaxed break-all whitespace-pre-wrap text-foreground/85">
                    {integration.detail}
                  </pre>
                ) : null}
              </div>
            ) : item.state === "blocked" && blockedStepNode ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive/8 px-4 py-3 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 font-semibold text-destructive-foreground">
                    <AlertCircleIcon className="size-4 shrink-0" />
                    <span>阻塞步骤：{blockedStepNode.title}</span>
                    {blockedStepNode.lastFailureLabel ? (
                      <span className="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-3xs">
                        {blockedStepNode.lastFailureLabel}
                      </span>
                    ) : null}
                    {blockedStepNode.retryCount > 0 ? (
                      <span className="rounded bg-warning/15 px-1.5 py-0.5 font-mono text-3xs text-warning-foreground">
                        重试 {blockedStepNode.retryCount}/{blockedStepNode.maxRetries}
                      </span>
                    ) : null}
                  </div>
                  {blockedStepNode.retryReason || item.statusLine ? (
                    <p className="line-clamp-2 leading-relaxed text-foreground/85">
                      {blockedStepNode.retryReason || item.statusLine}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onStartThread(item, blockedStepNode)}
                  >
                    <MessageSquarePlusIcon className="size-3" />
                    <span>发起排查会话</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      selectStepNode(blockedStepNode.id);
                      setActiveTab("steps");
                    }}
                  >
                    <span>查看步骤详情</span>
                  </Button>
                </div>
              </div>
            ) : item.state === "running" && activeStepNode ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/6 px-4 py-2.5 text-xs">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <CircleDotIcon className="size-3.5 shrink-0 text-primary" />
                  <span className="shrink-0 font-medium text-primary">当前执行</span>
                  <span className="min-w-0 truncate font-semibold text-foreground">
                    {activeStepNode.title}
                  </span>
                  <span className="rounded border border-border bg-card/80 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                    {activeStepNode.role}
                  </span>
                  <LiveElapsed
                    startedAt={activeStepNode.startedAt}
                    baseElapsedMs={activeStepNode.elapsedMs}
                    active={item.liveProcess}
                    className="font-mono text-2xs tabular-nums text-primary"
                  />
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setActiveTab("log")}
                >
                  <TerminalIcon className="size-3" />
                  <span>查看实时日志</span>
                </Button>
              </div>
            ) : item.state === "waiting" && activeDeps.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-info/25 bg-info/6 px-3.5 py-2.5 text-xs">
                <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-info-foreground">
                  <GitForkIcon className="size-3.5" />
                  前置依赖 ({activeDeps.filter((d) => d.satisfied).length}/{activeDeps.length})
                </span>
                {activeDeps.map((dep) => {
                  const key = workItemKey(dep.workspacePath, dep.workItemId);
                  const exists = allItemsByKey.has(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={!exists}
                      onClick={() => {
                        if (exists) onSelectItem(dep.workspacePath, dep.workItemId);
                      }}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-2xs transition-colors",
                        exists ? "cursor-pointer hover:brightness-95" : "cursor-default opacity-75",
                        dep.satisfied
                          ? "border-success/30 bg-success/10 text-success-foreground"
                          : dep.failed
                            ? "border-destructive/30 bg-destructive/10 text-destructive-foreground"
                            : "border-info/30 bg-card text-foreground",
                      )}
                    >
                      {dep.satisfied ? <CheckCircle2Icon className="size-3" /> : null}
                      <span>
                        {dep.projectLabel}/{dep.title || dep.workItemId}
                      </span>
                      {dep.require === "pushed" ? (
                        <span className="opacity-70">· 需推送</span>
                      ) : null}
                      {exists ? <ArrowUpRightIcon className="size-3 opacity-60" /> : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* Git Delivery spotlight when a commit exists */}
            {item.commit ? (
              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border/75 bg-card/70 px-3.5 py-2.5 text-xs">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  {commitDelivery ? (
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-medium",
                        commitDelivery.pillClass,
                      )}
                    >
                      {commitDelivery.label}
                    </span>
                  ) : null}
                  {item.deliveryRef || item.commit.branch ? (
                    <span className="inline-flex items-center gap-1 font-mono text-2xs text-muted-foreground">
                      <GitBranchIcon className="size-3" />
                      {item.deliveryRef || item.commit.branch}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopy(
                        "heroCommit",
                        `提交哈希 ${item.commit!.shortHash}`,
                        item.commit!.hash,
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-2xs text-foreground hover:border-foreground/30"
                  >
                    <GitCommitHorizontalIcon className="size-3 text-muted-foreground" />
                    <span>{copiedKey === "heroCommit" ? "✓ 已复制" : item.commit.shortHash}</span>
                  </button>
                  {item.commit.message ? (
                    <span className="min-w-0 truncate text-muted-foreground">
                      {item.commit.message}
                    </span>
                  ) : null}
                </div>

                {mergeAndPush && item.canPush && primaryAction?.kind !== "push" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onAction(item, "push")}
                  >
                    <UploadIcon className="size-3" />
                    <span>推送主分支</span>
                  </Button>
                ) : null}
              </div>
            ) : null}
          </section>

          <section className="flex flex-col overflow-hidden rounded-xl border border-border/80 bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-3 py-1.5">
              <div role="tablist" aria-label="工单工作区视图" className="flex items-center gap-1">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "steps"}
                  onClick={() => setActiveTab("steps")}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    activeTab === "steps"
                      ? "bg-card text-foreground shadow-2xs ring-1 ring-border/70"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <ListChecksIcon className="size-3.5" />
                  <span>
                    步骤与验收 ({item.doneNodes}/{item.totalNodes})
                  </span>
                  {totalRetries > 0 || item.state === "blocked" ? (
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        item.state === "blocked" ? "bg-destructive" : "bg-warning",
                      )}
                    />
                  ) : null}
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "log"}
                  onClick={() => setActiveTab("log")}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    activeTab === "log"
                      ? "bg-card text-foreground shadow-2xs ring-1 ring-border/70"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <TerminalIcon className="size-3.5" />
                  <span>实时日志</span>
                  {item.liveProcess ? <span className="size-1.5 rounded-full bg-success" /> : null}
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "meta"}
                  onClick={() => setActiveTab("meta")}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    activeTab === "meta"
                      ? "bg-card text-foreground shadow-2xs ring-1 ring-border/70"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <GitCommitHorizontalIcon className="size-3.5" />
                  <span>交付与运行信息</span>
                  {integration ? (
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        mergePending ? "bg-warning" : "bg-destructive",
                      )}
                    />
                  ) : null}
                </button>
              </div>

              {activeTab === "steps" ? (
                <div
                  role="group"
                  aria-label="步骤展示模式"
                  className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-2xs"
                >
                  <button
                    type="button"
                    onClick={() => setStepsView("list")}
                    className={cn(
                      "cursor-pointer rounded-xs px-2 py-0.5 font-medium transition-colors",
                      stepsView === "list"
                        ? "bg-card text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    步骤清单
                  </button>
                  <button
                    type="button"
                    onClick={() => setStepsView("dag")}
                    className={cn(
                      "cursor-pointer rounded-xs px-2 py-0.5 font-medium transition-colors",
                      stepsView === "dag"
                        ? "bg-card text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    DAG 视图
                  </button>
                </div>
              ) : null}
            </div>

            {/* TAB 1: STEPS & INSPECTOR */}
            {activeTab === "steps" ? (
              stepsView === "list" ? (
                <div className="grid min-h-[26rem] grid-cols-1 md:grid-cols-[minmax(230px,0.85fr)_minmax(0,1.35fr)]">
                  <div className="flex flex-col border-b border-border/60 md:max-h-[34rem] md:overflow-y-auto md:border-r md:border-b-0">
                    {item.nodes.length === 0 ? (
                      <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
                        该工单暂无步骤
                      </div>
                    ) : (
                      <ol className="m-0 divide-y divide-border/40 p-0">
                        {item.nodes.map((node, index) => {
                          const selected = selectedNode?.id === node.id;
                          const awaitingIntegration =
                            mergePending && node.id === item.integrationNodeId;
                          const gate = nodeGateLabel(node, item.integrationNodeId);
                          return (
                            <li key={node.id} className="list-none">
                              <button
                                type="button"
                                onClick={() => selectStepNode(node.id)}
                                className={cn(
                                  "flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-3 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                                  selected ? "bg-primary/10 text-foreground" : "hover:bg-muted/40",
                                )}
                              >
                                <span className="mt-0.5">
                                  <StepStatusIcon
                                    status={node.status}
                                    awaitingIntegration={awaitingIntegration}
                                  />
                                </span>
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="line-clamp-2 text-xs leading-snug font-medium text-foreground">
                                    <span className="mr-1 font-mono text-muted-foreground">
                                      {index + 1}.
                                    </span>
                                    {node.title}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 text-3xs text-muted-foreground">
                                    <span className="rounded border border-border/70 bg-muted/50 px-1 py-0.5 font-mono">
                                      {gate ?? node.role}
                                    </span>
                                    {node.retryCount > 0 ? (
                                      <span className="rounded bg-warning/15 px-1 py-0.5 font-mono font-medium text-warning-foreground">
                                        重试 {node.retryCount}/{node.maxRetries}
                                      </span>
                                    ) : null}
                                    <span className="ml-auto font-mono tabular-nums">
                                      <LiveElapsed
                                        startedAt={node.startedAt}
                                        baseElapsedMs={node.elapsedMs}
                                        active={node.status === "active" && item.liveProcess}
                                        emptyLabel={nodeStatusText(node, awaitingIntegration)}
                                      />
                                    </span>
                                  </div>
                                </div>
                              </button>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </div>

                  <div className="flex min-h-0 flex-col md:max-h-[34rem]">{nodeInspectorBody}</div>
                </div>
              ) : (
                <div className="flex flex-col divide-y divide-border/60">
                  <div className="space-y-2 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                      <span>点击 DAG 节点切换下方验收与重试详情</span>
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="inline-flex items-center gap-1">
                          <span className="size-1.5 rounded-full bg-success" />
                          通过
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="size-1.5 rounded-full bg-primary" />
                          执行中
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="size-1.5 rounded-full bg-muted-foreground/45" />
                          待调度
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="size-1.5 rounded-full bg-destructive" />
                          阻塞
                        </span>
                      </div>
                    </div>
                    <JtaoDagCanvas
                      nodes={dagNodes}
                      edges={dagEdges}
                      selectedId={selectedNode?.id ?? null}
                      nodeWidth={196}
                      nodeHeight={82}
                      highlightConnectedOnHover
                      emptyText="该工单暂无任务节点"
                      onSelect={(nodeId) => selectStepNode(nodeId)}
                    />
                  </div>
                  {nodeInspectorBody}
                </div>
              )
            ) : activeTab === "log" ? (
              /* TAB 2: LIVE LOG */
              <div className="flex min-h-[28rem] flex-col overflow-hidden">
                {item.state === "running" && activeStepNode ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-primary/5 px-3.5 py-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <CircleDotIcon className="size-3.5 text-primary" />
                      <span>当前步骤：{activeStepNode.title}</span>
                    </span>
                    <LiveElapsed
                      startedAt={activeStepNode.startedAt}
                      baseElapsedMs={activeStepNode.elapsedMs}
                      active={item.liveProcess}
                      className="font-mono text-2xs tabular-nums text-primary"
                    />
                  </div>
                ) : null}

                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-3 py-2">
                  <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-2 text-xs">
                    <SearchIcon className="size-3 shrink-0 text-muted-foreground" />
                    <input
                      type="text"
                      value={logQuery}
                      onChange={(event) => setLogQuery(event.currentTarget.value)}
                      placeholder="过滤日志关键词…"
                      aria-label="过滤运行日志"
                      className="min-w-0 flex-1 bg-transparent font-mono text-2xs text-foreground outline-none placeholder:text-muted-foreground/70"
                    />
                    {logQuery ? (
                      <button
                        type="button"
                        onClick={() => setLogQuery("")}
                        className="cursor-pointer text-muted-foreground hover:text-foreground"
                        aria-label="清空日志过滤"
                      >
                        <XIcon className="size-3" />
                      </button>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {logState?.logPath || item.logPath ? (
                      <span className="hidden max-w-52 truncate font-mono text-3xs text-muted-foreground lg:inline">
                        {(logState?.logPath || item.logPath)!.split("/").slice(-2).join("/")}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setFollowLog((prev) => !prev)}
                      className={cn(
                        "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-2xs transition-colors",
                        followLog
                          ? "border-primary/35 bg-primary/10 text-primary"
                          : "border-border bg-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <ArrowDownToLineIcon className="size-3" />
                      <span>跟随</span>
                    </button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={logLoading}
                      onClick={() => void loadLog(false)}
                    >
                      <RefreshCwIcon className={cn("size-3", logLoading && "animate-spin")} />
                    </Button>
                    {logState?.content ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => void handleCopy("logContent", "运行日志", logState.content)}
                      >
                        {copiedKey === "logContent" ? (
                          <CheckIcon className="size-3 text-success-foreground" />
                        ) : (
                          <CopyIcon className="size-3" />
                        )}
                      </Button>
                    ) : null}
                  </div>
                </div>

                {logError ? (
                  <div className="mx-3 mt-2 rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-2xs text-destructive-foreground">
                    {logError}
                  </div>
                ) : null}

                <pre
                  ref={logBoxRef}
                  onScroll={(event) => {
                    const el = event.currentTarget;
                    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
                    if (!nearBottom && followLog) setFollowLog(false);
                  }}
                  className="h-[28rem] overflow-auto bg-muted/30 p-4 font-mono text-2xs leading-relaxed break-all whitespace-pre-wrap text-foreground/85"
                >
                  {filteredLogText
                    ? filteredLogText
                    : logLoading
                      ? "正在加载运行日志…"
                      : "暂无日志输出（任务尚未启动或日志文件为空）。"}
                </pre>
              </div>
            ) : (
              /* TAB 3: DELIVERY & RUNTIME METADATA */
              <div className="space-y-5 p-4 text-xs">
                <section className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
                      <GitCommitHorizontalIcon className="size-3.5 text-muted-foreground" />
                      <span>Git 交付与 Worktree</span>
                    </h3>
                    <span className="font-mono text-2xs text-muted-foreground">
                      {gitMetaSummary}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    {item.commit ? (
                      <>
                        <MetaField
                          label="提交哈希"
                          value={item.commit.hash}
                          copyKey="metaCommitHash"
                          copyValue={item.commit.hash}
                          copiedKey={copiedKey}
                          onCopy={(k, l, v) => void handleCopy(k, l, v)}
                          badge={
                            commitDelivery ? (
                              <span
                                className={cn(
                                  "rounded px-1.5 py-0.5 text-3xs font-medium",
                                  commitDelivery.pillClass,
                                )}
                              >
                                {commitDelivery.metaLabel ?? commitDelivery.label}
                              </span>
                            ) : null
                          }
                        />
                        <MetaField
                          label="目标分支"
                          value={branchName || "-"}
                          copiedKey={copiedKey}
                          onCopy={(k, l, v) => void handleCopy(k, l, v)}
                        />
                        {item.commit.message ? (
                          <div className="md:col-span-2">
                            <MetaField
                              label="Commit Message"
                              value={item.commit.message}
                              mono={false}
                              copyKey="metaCommitMsg"
                              copyValue={item.commit.message}
                              copiedKey={copiedKey}
                              onCopy={(k, l, v) => void handleCopy(k, l, v)}
                            />
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <MetaField
                        label="主分支状态"
                        value={
                          item.primaryBranch
                            ? `${item.primaryBranch}${item.primaryAhead ? `（领先远端 ${item.primaryAhead} 个提交）` : ""}`
                            : item.isGitRepo
                              ? "Git 仓库（尚未生成工单提交）"
                              : "非 Git 仓库"
                        }
                        mono={false}
                        copiedKey={copiedKey}
                        onCopy={(k, l, v) => void handleCopy(k, l, v)}
                      />
                    )}
                    {item.worktreePath ? (
                      <div className="md:col-span-2">
                        <MetaField
                          label="隔离 Worktree 路径"
                          value={item.worktreePath}
                          copyKey="metaWorktree"
                          copyValue={item.worktreePath}
                          copiedKey={copiedKey}
                          onCopy={(k, l, v) => void handleCopy(k, l, v)}
                        />
                      </div>
                    ) : null}
                  </div>
                </section>

                {activeDeps.length > 0 || downstream.length > 0 ? (
                  <section className="space-y-2 border-t border-border/60 pt-4">
                    <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
                      <GitForkIcon className="size-3.5 text-muted-foreground" />
                      <span>上下游工单依赖</span>
                    </h3>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div className="space-y-1.5">
                        <div className="text-2xs font-medium text-muted-foreground">
                          前置依赖 ({activeDeps.length})
                        </div>
                        {activeDeps.length === 0 ? (
                          <div className="rounded-lg bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                            无前置依赖
                          </div>
                        ) : (
                          activeDeps.map((dep) => {
                            const key = workItemKey(dep.workspacePath, dep.workItemId);
                            const exists = allItemsByKey.has(key);
                            return (
                              <button
                                key={key}
                                type="button"
                                disabled={!exists}
                                onClick={() => {
                                  if (exists) onSelectItem(dep.workspacePath, dep.workItemId);
                                }}
                                className={cn(
                                  "flex w-full items-center justify-between gap-2 rounded-lg border border-border/50 bg-muted/25 px-3 py-2 text-left text-xs transition-colors",
                                  exists
                                    ? "cursor-pointer hover:bg-muted/60"
                                    : "cursor-default opacity-70",
                                )}
                              >
                                <span className="min-w-0 truncate">
                                  <span className="font-mono text-2xs text-muted-foreground">
                                    {dep.projectLabel}/
                                  </span>
                                  <span className="font-medium text-foreground">
                                    {dep.title || dep.workItemId}
                                  </span>
                                </span>
                                <span
                                  className={cn(
                                    "shrink-0 rounded px-1.5 py-0.5 text-3xs font-medium",
                                    dep.satisfied
                                      ? "bg-success/15 text-success-foreground"
                                      : dep.failed
                                        ? "bg-destructive/15 text-destructive-foreground"
                                        : "bg-info/15 text-info-foreground",
                                  )}
                                >
                                  {dep.satisfied
                                    ? dep.require === "pushed"
                                      ? "已推送 ✓"
                                      : "已完成 ✓"
                                    : dep.reason || dep.status}
                                </span>
                              </button>
                            );
                          })
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-2xs font-medium text-muted-foreground">
                          下游被依赖 ({downstream.length})
                        </div>
                        {downstream.length === 0 ? (
                          <div className="rounded-lg bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                            暂无其他工单等待此工单
                          </div>
                        ) : (
                          downstream.map(({ item: child, require }) => (
                            <button
                              key={workItemKey(child.workspacePath, child.id)}
                              type="button"
                              onClick={() => onSelectItem(child.workspacePath, child.id)}
                              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/50 bg-muted/25 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/60"
                            >
                              <span className="min-w-0 truncate">
                                <span className="font-mono text-2xs text-muted-foreground">
                                  {child.projectLabel}/
                                </span>
                                <span className="font-medium text-foreground">{child.title}</span>
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1 font-mono text-3xs text-muted-foreground">
                                <span>{require === "pushed" ? "需推送" : "完成后"}</span>
                                <ArrowUpRightIcon className="size-3" />
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  </section>
                ) : null}

                <section className="space-y-2 border-t border-border/60 pt-4">
                  <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
                    <TerminalIcon className="size-3.5 text-muted-foreground" />
                    <span>运行环境与溯源</span>
                  </h3>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    <MetaField
                      label="workItemId"
                      value={item.id}
                      copyKey="metaWorkItemId"
                      copyValue={item.id}
                      copiedKey={copiedKey}
                      onCopy={(k, l, v) => void handleCopy(k, l, v)}
                    />
                    <MetaField
                      label="runId"
                      value={item.runId || "未启动"}
                      copyKey={item.runId ? "metaRunId" : undefined}
                      copyValue={item.runId}
                      copiedKey={copiedKey}
                      onCopy={(k, l, v) => void handleCopy(k, l, v)}
                    />
                    <MetaField
                      label="运行模式与状态"
                      value={
                        item.mode
                          ? `${item.mode.toUpperCase()}${item.provider ? ` · ${item.provider}` : ""}${item.runStatus ? ` (${item.runStatus})` : ""}`
                          : "尚未启动后台运行"
                      }
                      mono={false}
                      copiedKey={copiedKey}
                      onCopy={(k, l, v) => void handleCopy(k, l, v)}
                    />
                    <MetaField
                      label="进程 PID"
                      value={item.ownerPid ? String(item.ownerPid) : "无活跃进程"}
                      copyKey={item.ownerPid ? "metaPid" : undefined}
                      copyValue={item.ownerPid ? String(item.ownerPid) : undefined}
                      copiedKey={copiedKey}
                      onCopy={(k, l, v) => void handleCopy(k, l, v)}
                      badge={
                        item.liveProcess ? (
                          <span className="rounded bg-success/15 px-1.5 py-0.5 text-3xs text-success-foreground">
                            存活
                          </span>
                        ) : null
                      }
                    />
                    <MetaField
                      label="工作区路径"
                      value={item.workspacePath}
                      copyKey="metaWs"
                      copyValue={item.workspacePath}
                      copiedKey={copiedKey}
                      onCopy={(k, l, v) => void handleCopy(k, l, v)}
                    />
                    {item.projectPath && item.projectPath !== item.workspacePath ? (
                      <MetaField
                        label="所属主仓库"
                        value={item.projectPath}
                        copyKey="metaProj"
                        copyValue={item.projectPath}
                        copiedKey={copiedKey}
                        onCopy={(k, l, v) => void handleCopy(k, l, v)}
                      />
                    ) : null}
                    {item.logPath ? (
                      <MetaField
                        label="日志文件路径"
                        value={item.logPath}
                        copyKey="metaLogPath"
                        copyValue={item.logPath}
                        copiedKey={copiedKey}
                        onCopy={(k, l, v) => void handleCopy(k, l, v)}
                      />
                    ) : null}
                    {item.originSessionId ? (
                      <MetaField
                        label="来源会话"
                        value={item.originSessionId}
                        copyKey="metaOriginSession"
                        copyValue={item.originSessionId}
                        copiedKey={copiedKey}
                        onCopy={(k, l, v) => void handleCopy(k, l, v)}
                        badge={
                          item.originClient ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs">
                              {item.originClient}
                            </span>
                          ) : null
                        }
                      />
                    ) : null}
                    {item.originTranscriptPath ? (
                      <MetaField
                        label="原会话记录文件"
                        value={item.originTranscriptPath}
                        copyKey="metaTranscript"
                        copyValue={item.originTranscriptPath}
                        copiedKey={copiedKey}
                        onCopy={(k, l, v) => void handleCopy(k, l, v)}
                      />
                    ) : null}
                    <MetaField
                      label="最后更新时间"
                      value={formatAbsoluteTime(item.updatedAt)}
                      copiedKey={copiedKey}
                      onCopy={(k, l, v) => void handleCopy(k, l, v)}
                    />
                    {item.archivedAt ? (
                      <MetaField
                        label="归档时间"
                        value={formatAbsoluteTime(item.archivedAt)}
                        copiedKey={copiedKey}
                        onCopy={(k, l, v) => void handleCopy(k, l, v)}
                      />
                    ) : null}
                  </div>
                </section>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
});
