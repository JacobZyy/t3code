import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowDownToLineIcon,
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CopyIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitForkIcon,
  Loader2Icon,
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
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { isElectron } from "../../env";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { JtaoDagCanvas, type DagEdgeItem, type DagNodeItem, type DagTone } from "./JtaoDagCanvas";
import { LiveElapsed } from "./LiveElapsed";
import { fetchWorkItemLog } from "./api";
import {
  INTEGRATION_COPY,
  STATE_META,
  buildRuntimeSummaryText,
  defaultSelectedNodeId,
  effectiveStateLabel,
  findDownstreamDependents,
  formatAbsoluteTime,
  formatDurationMs,
  formatRelativeTimeZh,
  nodeGateLabel,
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

async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below.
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

function nodeStatusText(node: NodeProgress, awaitingIntegration: boolean): string {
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

function nodeStatusPillClass(status: NodeProgress["status"], awaitingIntegration: boolean): string {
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

function CollapsibleMetaCard(props: {
  readonly title: string;
  readonly summary: string;
  readonly icon: ReactNode;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(Boolean(props.defaultOpen));
  return (
    <div className="overflow-hidden rounded-xl border border-border/70 bg-card/50">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground/90">
          <span className="text-muted-foreground">{props.icon}</span>
          <span className="shrink-0">{props.title}</span>
          <span className="truncate font-mono text-[11px] font-normal text-muted-foreground">
            {props.summary}
          </span>
        </span>
        <ChevronDownIcon
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
            !open && "-rotate-90",
          )}
        />
      </button>
      {open ? <div className="border-t border-border/60 px-4 py-3">{props.children}</div> : null}
    </div>
  );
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
    <div className="flex items-start justify-between gap-2 rounded-lg bg-muted/35 px-3 py-2">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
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
            "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] transition-colors hover:bg-muted",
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
  readonly onBackToGraph: () => void;
  readonly onSelectItem: (workspacePath: string, workItemId: string) => void;
  readonly onSelectNodeId: (nodeId: string) => void;
  readonly onAction: (item: WorkItemProgress, action: WorkItemActionKind) => void;
}

export const JtaoWorkItemDetailView = memo(function JtaoWorkItemDetailView({
  item,
  allItems,
  selectedNodeIdFromUrl,
  busy,
  onBackToGraph,
  onSelectItem,
  onSelectNodeId,
  onAction,
}: JtaoWorkItemDetailViewProps) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [objectiveExpanded, setObjectiveExpanded] = useState(false);
  const [rawIntegrationOpen, setRawIntegrationOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<"node" | "log">(() => {
    const preferNode =
      item.state === "blocked" ||
      item.state === "merge_pending" ||
      item.nodes.some((n) => n.retryCount > 0);
    return preferNode ? "node" : item.liveProcess ? "log" : "node";
  });
  const [localNodeId, setLocalNodeId] = useState<string | null>(() => defaultSelectedNodeId(item));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [logState, setLogState] = useState<WorkItemLogResponse | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [logQuery, setLogQuery] = useState("");
  const [followLog, setFollowLog] = useState(true);
  const logBoxRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (!confirmCancel) return;
    const timer = window.setTimeout(() => setConfirmCancel(false), 4_500);
    return () => window.clearTimeout(timer);
  }, [confirmCancel]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = useCallback(async (key: string, label: string, value: string) => {
    const ok = await copyTextSafe(value);
    if (!ok) {
      toastManager.add({ type: "error", title: `复制 ${label} 失败` });
      return;
    }
    setCopiedKey(key);
    toastManager.add({ type: "success", title: `已复制 ${label}` });
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1_800);
  }, []);

  const loadLog = useCallback(
    async (silent = false) => {
      if (!silent) setLogLoading(true);
      try {
        const res = await fetchWorkItemLog(item.workspacePath, item.id);
        setLogState(res);
        setLogError(null);
      } catch (err) {
        setLogError(err instanceof Error ? err.message : "读取日志失败");
      } finally {
        if (!silent) setLogLoading(false);
      }
    },
    [item.id, item.workspacePath],
  );

  useEffect(() => {
    let cancelled = false;
    const fetchLatest = async (showSpinner: boolean) => {
      if (showSpinner) setLogLoading(true);
      try {
        const res = await fetchWorkItemLog(item.workspacePath, item.id);
        if (cancelled) return;
        setLogState(res);
        setLogError(null);
      } catch (err) {
        if (cancelled) return;
        setLogError(err instanceof Error ? err.message : "读取日志失败");
      } finally {
        if (!cancelled && showSpinner) setLogLoading(false);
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
  }, [item.id, item.liveProcess, item.workspacePath]);

  useEffect(() => {
    if (!followLog || !logBoxRef.current) return;
    logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [followLog, logState?.content, logQuery]);

  const effectiveNodeId = selectedNodeIdFromUrl ?? localNodeId;
  const selectedNode = useMemo<NodeProgress | null>(() => {
    if (item.nodes.length === 0) return null;
    if (effectiveNodeId) {
      const exact = item.nodes.find((n) => n.id === effectiveNodeId);
      if (exact) return exact;
    }
    const fallback = defaultSelectedNodeId(item);
    return (fallback ? item.nodes.find((n) => n.id === fallback) : null) ?? item.nodes[0] ?? null;
  }, [effectiveNodeId, item]);

  const allItemsByKey = useMemo(() => {
    const map = new Map<string, WorkItemProgress>();
    for (const candidate of allItems) {
      map.set(workItemKey(candidate.workspacePath, candidate.id), candidate);
    }
    return map;
  }, [allItems]);

  const downstream = useMemo(() => findDownstreamDependents(item, allItems), [allItems, item]);

  const dagNodes = useMemo<DagNodeItem[]>(() => {
    return item.nodes.map((node) => {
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
        pulse: node.status === "active" && item.liveProcess,
        interactive: true,
      };
    });
  }, [item.integrationNodeId, item.liveProcess, item.nodes, item.state]);

  const dagEdges = useMemo<DagEdgeItem[]>(() => {
    return (item.edges ?? []).map((e) => ({ from: e.fromNodeId, to: e.toNodeId }));
  }, [item.edges]);

  const filteredLogText = useMemo(() => {
    const raw = logState?.content ?? "";
    if (!raw) return "";
    const trimmed = logQuery.trim().toLowerCase();
    if (!trimmed) {
      return `${logState?.truncated ? "... (已截断，仅展示最近 32 KB 日志)\n" : ""}${raw}`;
    }
    const matched = raw
      .split("\n")
      .filter((line) => line.toLowerCase().includes(trimmed));
    return matched.length > 0 ? matched.join("\n") : `未找到包含 "${logQuery.trim()}" 的日志行`;
  }, [logQuery, logState?.content, logState?.truncated]);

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
  const showTopDeps = activeDeps.length > 0 && item.state !== "done";
  const totalRetries = item.nodes.reduce((sum, n) => sum + n.retryCount, 0);
  const objectiveIsLong = (item.objective?.length ?? 0) > 150 || (item.objective?.includes("\n") ?? false);

  const selectedNodeGate = selectedNode ? nodeGateLabel(selectedNode, item.integrationNodeId) : undefined;
  const selectedNodeAwaitingMerge =
    mergePending && selectedNode?.id !== undefined && selectedNode.id === item.integrationNodeId;
  const selectedNodeHasIssues =
    selectedNode !== null &&
    (selectedNode.retryCount > 0 ||
      selectedNode.status === "blocked" ||
      selectedNode.status === "failed" ||
      (selectedNode.attempts?.length ?? 0) > 1);

  const nodeInspectorBody = selectedNode ? (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 text-xs">
      {/* Node headline */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 pb-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-xs font-semibold text-foreground">
              {selectedNode.id}
            </span>
            <span className="rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {selectedNode.role}
            </span>
            {selectedNodeGate ? (
              <span className="rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-warning-foreground">
                {selectedNodeGate}
              </span>
            ) : null}
            <span
              className={cn(
                "rounded border px-1.5 py-0.5 text-[10px] font-medium",
                nodeStatusPillClass(selectedNode.status, selectedNodeAwaitingMerge),
              )}
            >
              {nodeStatusText(selectedNode, selectedNodeAwaitingMerge)}
            </span>
          </div>
          <h4 className="text-sm leading-snug font-semibold text-foreground">
            {selectedNode.title}
          </h4>
        </div>

        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums text-muted-foreground">
          <ClockIcon className="size-3" />
          <LiveElapsed
            startedAt={selectedNode.startedAt}
            baseElapsedMs={selectedNode.elapsedMs}
            active={selectedNode.status === "active" && item.liveProcess}
            emptyLabel="—"
          />
        </span>
      </div>

      {/* SURFACED FIRST: Failure & retry timeline when present */}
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
                  ? "执行与重试时间线"
                  : "阻塞原因"}
              </span>
            </span>
            {selectedNode.retryCount > 0 ? (
              <span className="rounded border border-warning/35 bg-warning/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-warning-foreground">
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
                    className="relative list-none rounded-md border border-border/70 bg-card/90 px-2.5 py-2 text-[11px]"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "absolute top-2.5 -left-[18.5px] size-2 rounded-full ring-2 ring-card",
                        running
                          ? "bg-primary"
                          : success
                            ? "bg-success"
                            : "bg-destructive",
                      )}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex flex-wrap items-center gap-1.5 font-mono">
                        <span className="font-semibold text-foreground">第 {attempt.attempt} 次</span>
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 text-[10px] font-medium",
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
                          <span className="text-[10px] text-muted-foreground">
                            {attempt.failureClass}
                          </span>
                        ) : null}
                      </span>
                      <span className="font-mono tabular-nums text-muted-foreground">
                        {attempt.elapsedMs > 0
                          ? formatDurationMs(attempt.elapsedMs)
                          : running
                            ? "进行中"
                            : "—"}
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

      {/* Handoff summary */}
      {selectedNode.summary ? (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">交接摘要</div>
          <div className="rounded-lg border border-border/60 bg-muted/30 p-3 leading-relaxed break-words whitespace-pre-wrap text-foreground/90">
            {selectedNode.summary}
          </div>
        </div>
      ) : null}

      {/* Acceptance criteria */}
      {selectedNode.acceptance ? (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">验收标准</div>
          <div className="rounded-lg border border-border/60 bg-muted/30 p-3 leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
            {selectedNode.acceptance}
          </div>
        </div>
      ) : null}

      {/* Verify command */}
      {selectedNode.verifyCommand ? (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">校验命令 (verifySpec)</div>
          <div className="flex items-start justify-between gap-2 rounded-lg border border-border/70 bg-muted/45 px-3 py-2">
            <code className="min-w-0 flex-1 font-mono text-[11px] leading-relaxed break-all text-foreground">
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
                "inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] transition-colors hover:bg-muted",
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
          该节点尚未产生执行摘要或验收命令
        </div>
      ) : null}
    </div>
  ) : (
    <div className="flex flex-1 items-center justify-center p-8 text-xs text-muted-foreground">
      点击上方 DAG 中的任意节点查看验收与重试明细
    </div>
  );

  const liveLogBody = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-3 py-2">
        <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-2 text-xs">
          <SearchIcon className="size-3 shrink-0 text-muted-foreground" />
          <input
            type="text"
            value={logQuery}
            onChange={(event) => setLogQuery(event.currentTarget.value)}
            placeholder="过滤日志关键词…"
            aria-label="过滤运行日志"
            className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/70"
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
          <button
            type="button"
            onClick={() => setFollowLog((prev) => !prev)}
            title={followLog ? "已开启自动滚动到底部" : "点击开启自动滚动到底部"}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-[11px] transition-colors",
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
        <div className="mx-3 mt-2 rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11px] text-destructive-foreground">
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
        className="min-h-64 flex-1 overflow-auto bg-muted/35 p-3.5 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-foreground/85"
      >
        {filteredLogText
          ? filteredLogText
          : logLoading
            ? "正在加载运行日志…"
            : "暂无日志输出（任务尚未启动或日志文件为空）。"}
      </pre>
    </div>
  );

  const gitMetaSummary = item.commit
    ? `${item.commit.branch || item.primaryBranch || "HEAD"} · ${item.commit.shortHash} · ${
        !item.commit.integrated ? "待合入" : item.commit.pushed ? "已推送" : "待推送"
      }`
    : item.primaryBranch
      ? `${item.primaryBranch}${item.primaryAhead ? ` (领先 ${item.primaryAhead})` : ""} · 暂无提交`
      : item.isGitRepo
        ? "暂无提交"
        : "非 Git 仓库";

  const runtimeSummary = [
    item.mode ? `${item.mode.toUpperCase()}${item.provider ? ` · ${item.provider}` : ""}` : "未启动",
    item.ownerPid ? `PID ${item.ownerPid}` : null,
    item.maxIterations ? `iter ${item.currentIteration ?? 0}/${item.maxIterations}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Sticky 52px Top Action Bar */}
      <header
        className={cn(
          "flex h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5",
          "in-[[data-sidebar-state=collapsed]]:pl-[calc(var(--workspace-controls-left)+var(--workspace-titlebar-control-size)+0.75rem)]",
          isElectron && "drag-region",
        )}
      >
        <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={onBackToGraph}
            className="gap-1 px-2 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon className="size-3.5" />
            <span>依赖图</span>
          </Button>
          <span className="text-border">/</span>
          <span className="truncate rounded border border-border/80 bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] text-foreground/80">
            {item.projectLabel}
          </span>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-sm border px-2 py-0.5 text-[11px] font-medium",
              stateMeta.pillClass,
            )}
          >
            <span className="relative inline-flex size-1.5 items-center justify-center">
              {stateMeta.pulse && item.liveProcess ? (
                <span
                  className={cn(
                    "absolute -inset-0.5 rounded-full opacity-75 animate-ping",
                    stateMeta.dotClass,
                  )}
                />
              ) : null}
              <span className={cn("relative size-1.5 rounded-full", stateMeta.dotClass)} />
            </span>
            <span>{stateLabel}</span>
          </span>
          <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground md:inline">
            更新于 {formatRelativeTimeZh(item.updatedAt)}
          </span>
        </div>

        {/* Single prominent primary CTA + guarded secondary controls */}
        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          {confirmCancel ? (
            <div className="flex items-center gap-1 rounded-md border border-destructive/40 bg-destructive/8 p-0.5">
              <Button
                type="button"
                size="xs"
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  setConfirmCancel(false);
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
                onClick={() => setConfirmCancel(false)}
              >
                取消
              </Button>
            </div>
          ) : (
            <>
              {primaryAction ? (
                <button
                  type="button"
                  disabled={busy || primaryAction.disabled}
                  onClick={() => onAction(item, primaryAction.kind)}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-xs font-medium shadow-2xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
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
                  variant="ghost"
                  disabled={busy}
                  className="text-muted-foreground hover:text-destructive-foreground"
                  onClick={() => setConfirmCancel(true)}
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
                      onClick={() =>
                        void handleCopy("menuCommit", "提交哈希", item.commit!.hash)
                      }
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
                      <MenuItemLabel className="flex items-center gap-1.5">
                        {item.archived ? (
                          <ArchiveRestoreIcon className="size-3.5" />
                        ) : (
                          <ArchiveIcon className="size-3.5" />
                        )}
                        <span>{item.archived ? "取消归档" : "归档工单"}</span>
                      </MenuItemLabel>
                    </MenuItem>
                  ) : null}
                </MenuPopup>
              </Menu>
            </>
          )}
        </div>
      </header>

      {/* Scrollable workspace body */}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-5 py-5">
          {/* ============ TIER 1: HERO & DECISION ZONE ============ */}
          <section className="space-y-4" aria-label="核心概览">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h1 className="text-xl leading-tight font-semibold tracking-tight text-foreground">
                  {item.title}
                </h1>
                <button
                  type="button"
                  onClick={() => void handleCopy("heroId", "workItemId", item.id)}
                  title={`点击复制 ${item.id}`}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors hover:bg-muted",
                    copiedKey === "heroId"
                      ? "text-success-foreground"
                      : "text-muted-foreground/80 hover:text-foreground",
                  )}
                >
                  <span>{item.id}</span>
                  {copiedKey === "heroId" ? (
                    <CheckIcon className="size-3" />
                  ) : (
                    <CopyIcon className="size-2.5 opacity-70" />
                  )}
                </button>
              </div>

              {item.objective ? (
                <div className="max-w-4xl text-sm leading-relaxed text-muted-foreground">
                  <p className={cn(!objectiveExpanded && "line-clamp-2", "whitespace-pre-wrap")}>
                    {item.objective}
                  </p>
                  {objectiveIsLong ? (
                    <button
                      type="button"
                      onClick={() => setObjectiveExpanded((prev) => !prev)}
                      className="mt-0.5 cursor-pointer text-xs font-medium text-primary/85 hover:text-primary"
                    >
                      {objectiveExpanded ? "收起目标说明" : "展开全部"}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* 4-Metric KPI Strip */}
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              {/* 1. Node Progress */}
              <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/80 bg-card/75 px-3.5 py-2.5">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>节点进度</span>
                  {totalRetries > 0 ? (
                    <span className="font-mono text-warning-foreground">累计重试 {totalRetries}</span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="font-mono text-base font-semibold tabular-nums text-foreground">
                    {item.doneNodes}
                    <span className="text-xs font-normal text-muted-foreground">
                      /{item.totalNodes}
                    </span>
                  </span>
                  <div className="flex h-1.5 flex-1 items-center gap-0.5">
                    {item.nodes.slice(0, 16).map((n) => (
                      <span
                        key={n.id}
                        title={`${n.id} · ${n.title} (${n.status})`}
                        className={cn(
                          "h-full flex-1 rounded-full",
                          mergePending && n.id === item.integrationNodeId
                            ? "bg-warning"
                            : n.status === "done"
                              ? "bg-success"
                              : n.status === "active"
                                ? item.liveProcess
                                  ? "bg-primary animate-pulse"
                                  : "bg-primary/70"
                                : n.status === "blocked" || n.status === "failed"
                                  ? "bg-destructive"
                                  : "bg-border",
                        )}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* 2. Current Focus */}
              <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border/80 bg-card/75 px-3.5 py-2.5">
                <span className="text-[11px] text-muted-foreground">当前焦点</span>
                <p
                  className={cn("truncate text-xs font-medium", stateMeta.textClass)}
                  title={item.statusLine}
                >
                  {item.statusLine}
                </p>
              </div>

              {/* 3. Elapsed */}
              <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border/80 bg-card/75 px-3.5 py-2.5">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>{item.state === "running" ? "当前节点 / 累计耗时" : "累计耗时"}</span>
                  {item.maxIterations ? (
                    <span className="font-mono tabular-nums">
                      iter {item.currentIteration ?? 0}/{item.maxIterations}
                    </span>
                  ) : null}
                </div>
                <div className="flex items-baseline gap-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                  {item.state === "running" && item.activeStartedAt ? (
                    <>
                      <LiveElapsed
                        startedAt={item.activeStartedAt}
                        active={item.liveProcess}
                        className="text-primary"
                      />
                      {item.totalElapsedMs > 0 ? (
                        <span className="text-[11px] font-normal text-muted-foreground">
                          / {formatDurationMs(item.totalElapsedMs)}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span>{item.totalElapsedMs > 0 ? formatDurationMs(item.totalElapsedMs) : "—"}</span>
                  )}
                </div>
              </div>

              {/* 4. Delivery / Commit */}
              <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border/80 bg-card/75 px-3.5 py-2.5">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>交付状态</span>
                  {item.commit?.branch || item.primaryBranch ? (
                    <span className="max-w-24 truncate font-mono">
                      {item.commit?.branch || item.primaryBranch}
                    </span>
                  ) : null}
                </div>
                {item.commit ? (
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopy(
                        "kpiCommit",
                        `提交哈希 ${item.commit!.shortHash}`,
                        item.commit!.hash,
                      )
                    }
                    title={`点击复制 ${item.commit.hash}${item.commit.message ? `\n${item.commit.message}` : ""}`}
                    className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left"
                  >
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium",
                        !item.commit.integrated
                          ? "bg-warning/15 text-warning-foreground"
                          : item.commit.pushed
                            ? "bg-success/15 text-success-foreground"
                            : "bg-info/15 text-info-foreground",
                      )}
                    >
                      {!item.commit.integrated
                        ? "待合入"
                        : item.commit.pushed
                          ? "已推送"
                          : "待推送"}
                    </span>
                    <span className="truncate font-mono text-xs text-foreground/90">
                      {copiedKey === "kpiCommit" ? "✓ 已复制" : item.commit.shortHash}
                    </span>
                  </button>
                ) : (
                  <span className="text-xs text-muted-foreground">尚未生成提交</span>
                )}
              </div>
            </div>

            {/* CONDITIONAL ALERT 1: Integration Conflict / Dirty Primary */}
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
                      <span className="inline-flex items-center gap-1 rounded border border-border/80 bg-card/80 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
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
                      onClick={() =>
                        void handleCopy("alertErr", "合入报错", integration.detail)
                      }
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
                  </div>
                </div>

                <p className="text-foreground/85">{integrationCopy.hint}</p>

                {integrationFiles ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {integrationFiles.label}：
                    </span>
                    {integrationFiles.files.map((file) => (
                      <button
                        key={file}
                        type="button"
                        onClick={() => void handleCopy(`file-${file}`, "文件路径", file)}
                        title="点击复制文件路径"
                        className="cursor-pointer rounded border border-border bg-card px-2 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:border-foreground/30"
                      >
                        {file}
                      </button>
                    ))}
                  </div>
                ) : null}

                {rawIntegrationOpen ? (
                  <pre className="max-h-48 overflow-auto rounded-lg border border-border/80 bg-card/95 p-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-foreground/85">
                    {integration.detail}
                  </pre>
                ) : null}
              </div>
            ) : null}

            {/* CONDITIONAL ALERT 2: Unsatisfied Upstream Dependencies */}
            {showTopDeps ? (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-info/25 bg-info/6 px-3.5 py-2 text-xs">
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
                      title={dep.reason || dep.status}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors",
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
          </section>

          {/* ============ TIER 2: CORE DEVELOPMENT WORKSPACE ============ */}
          <section className="space-y-4" aria-label="任务执行工作区">
            {/* Full-width horizontal Task DAG */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold tracking-wide text-foreground">
                    任务有向图 (DAG)
                  </h2>
                  <span className="text-[11px] text-muted-foreground">
                    点击节点查看验收标准与重试记录
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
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
                  {mergePending ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="size-1.5 rounded-full bg-warning" />
                      待合入
                    </span>
                  ) : null}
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
                onSelect={(nodeId) => {
                  setLocalNodeId(nodeId);
                  onSelectNodeId(nodeId);
                  setMobileTab("node");
                }}
              />
            </div>

            {/* Narrow screens: Tabbed Node Inspector / Live Log */}
            <div className="flex min-h-[26rem] flex-col overflow-hidden rounded-xl border border-border/80 bg-card xl:hidden">
              <div className="flex shrink-0 items-center gap-1 border-b border-border/70 bg-muted/25 px-3 py-1.5">
                <button
                  type="button"
                  onClick={() => setMobileTab("node")}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    mobileTab === "node"
                      ? "bg-card text-foreground shadow-2xs ring-1 ring-border/70"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>节点详情</span>
                  {selectedNode ? (
                    <span className="font-mono text-[10px] opacity-70">{selectedNode.id}</span>
                  ) : null}
                  {selectedNode && selectedNode.retryCount > 0 ? (
                    <span className="rounded bg-warning/15 px-1 font-mono text-[10px] text-warning-foreground">
                      {selectedNode.retryCount}
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  onClick={() => setMobileTab("log")}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    mobileTab === "log"
                      ? "bg-card text-foreground shadow-2xs ring-1 ring-border/70"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <TerminalIcon className="size-3" />
                  <span>实时日志</span>
                  {item.liveProcess ? (
                    <span className="size-1.5 rounded-full bg-success animate-pulse" />
                  ) : null}
                </button>
              </div>
              {mobileTab === "node" ? nodeInspectorBody : liveLogBody}
            </div>

            {/* Wide desktop screens: Side-by-side Node Inspector + Live Log */}
            <div className="hidden h-[29rem] grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] gap-4 xl:grid">
              <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-card">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/25 px-4 py-2 text-xs">
                  <span className="font-semibold text-foreground">节点验收与重试明细</span>
                  {selectedNode ? (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {selectedNode.id}
                    </span>
                  ) : null}
                </div>
                {nodeInspectorBody}
              </div>

              <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-card">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/25 px-4 py-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                    <TerminalIcon className="size-3.5 text-muted-foreground" />
                    <span>实时运行日志</span>
                    {item.liveProcess ? (
                      <span className="inline-flex items-center gap-1 rounded bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success-foreground">
                        <span className="size-1.5 rounded-full bg-success animate-pulse" />
                        LIVE
                      </span>
                    ) : null}
                  </span>
                  {logState?.logPath || item.logPath ? (
                    <span
                      className="max-w-56 truncate font-mono text-[10px] text-muted-foreground"
                      title={logState?.logPath || item.logPath}
                    >
                      {(logState?.logPath || item.logPath)!.split("/").slice(-2).join("/")}
                    </span>
                  ) : null}
                </div>
                {liveLogBody}
              </div>
            </div>
          </section>

          {/* ============ TIER 3: SECONDARY & TERTIARY METADATA ============ */}
          <section className="space-y-2 pb-4" aria-label="次要信息与运行溯源">
            <div className="px-0.5 text-[11px] font-medium tracking-wide text-muted-foreground">
              次要信息与运行溯源（默认折叠）
            </div>

            <CollapsibleMetaCard
              title="交付与 Git 详情"
              summary={gitMetaSummary}
              icon={<GitCommitHorizontalIcon className="size-3.5" />}
            >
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
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 text-[10px] font-medium",
                            !item.commit.integrated
                              ? "bg-warning/15 text-warning-foreground"
                              : item.commit.pushed
                                ? "bg-success/15 text-success-foreground"
                                : "bg-info/15 text-info-foreground",
                          )}
                        >
                          {!item.commit.integrated
                            ? "待合入"
                            : item.commit.pushed
                              ? "已推送"
                              : "已提交待推送"}
                        </span>
                      }
                    />
                    <MetaField
                      label="目标分支"
                      value={item.commit.branch || item.primaryBranch || "—"}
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
            </CollapsibleMetaCard>

            {activeDeps.length > 0 || downstream.length > 0 ? (
              <CollapsibleMetaCard
                title="上下游工单依赖"
                summary={`上游 ${activeDeps.length} · 下游 ${downstream.length}`}
                icon={<GitForkIcon className="size-3.5" />}
              >
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      前置依赖 ({activeDeps.length})
                    </div>
                    {activeDeps.length === 0 ? (
                      <div className="rounded-lg bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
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
                              "flex w-full items-center justify-between gap-2 rounded-lg bg-muted/35 px-3 py-2 text-left text-xs transition-colors",
                              exists ? "cursor-pointer hover:bg-muted/70" : "cursor-default opacity-70",
                            )}
                          >
                            <span className="min-w-0 truncate">
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {dep.projectLabel}/
                              </span>
                              <span className="font-medium text-foreground">
                                {dep.title || dep.workItemId}
                              </span>
                            </span>
                            <span
                              className={cn(
                                "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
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
                    <div className="text-[11px] font-medium text-muted-foreground">
                      下游被依赖 ({downstream.length})
                    </div>
                    {downstream.length === 0 ? (
                      <div className="rounded-lg bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                        暂无其他工单等待此工单
                      </div>
                    ) : (
                      downstream.map(({ item: child, require }) => (
                        <button
                          key={workItemKey(child.workspacePath, child.id)}
                          type="button"
                          onClick={() => onSelectItem(child.workspacePath, child.id)}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-muted/35 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/70"
                        >
                          <span className="min-w-0 truncate">
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {child.projectLabel}/
                            </span>
                            <span className="font-medium text-foreground">{child.title}</span>
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-muted-foreground">
                            <span>{require === "pushed" ? "需推送" : "完成后"}</span>
                            <ArrowUpRightIcon className="size-3" />
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </CollapsibleMetaCard>
            ) : null}

            <CollapsibleMetaCard
              title="运行环境与溯源"
              summary={runtimeSummary}
              icon={<TerminalIcon className="size-3.5" />}
            >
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
                      <span className="rounded bg-success/15 px-1.5 py-0.5 text-[10px] text-success-foreground">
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
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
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
            </CollapsibleMetaCard>
          </section>
        </div>
      </div>
    </div>
  );
});
