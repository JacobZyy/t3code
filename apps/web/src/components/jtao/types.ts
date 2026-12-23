import * as Schema from "effect/Schema";

export type ProgressState =
  | "running"
  | "waiting"
  | "blocked"
  | "merge_pending"
  | "paused"
  | "idle"
  | "done"
  | "cancelled";

export type NodeStatus = "pending" | "active" | "done" | "failed" | "blocked" | "skipped";

export type IsolationMode = "worktree" | "direct" | "readonly";

export type DeliveryMode = "merge_and_push" | "local_only" | "report_only";

export type IntegrationBlockStatus = "conflict" | "dirty-primary" | "blocked";

export type JtaoUnavailableReason =
  | "binary_missing"
  | "ui_subcommand_unsupported"
  | "invalid_external_url"
  | "start_failed";

export interface JtaoBackendStatus {
  readonly available: boolean;
  readonly running: boolean;
  readonly mode: "managed" | "external" | "unavailable";
  readonly binaryPath: string | null;
  readonly backendUrl: string | null;
  readonly reason?: JtaoUnavailableReason | undefined;
  readonly error?: string | undefined;
  readonly hint?: string | undefined;
}

export interface FinishAction {
  readonly id: string;
  readonly label?: string;
  readonly kind:
    | "git_push"
    | "agent_handoff"
    | "open_pr"
    | "deploy_target"
    | "command"
    | "prune_worktrees";
  readonly primary?: boolean;
  readonly provider?: string;
  readonly promptTemplate?: string;
  readonly targetId?: string;
  readonly command?: string;
  readonly previewCommand?: string;
  readonly hasPreview?: boolean;
}

export interface WorkspacePolicy {
  readonly deliveryMode: DeliveryMode;
  readonly finishActions: readonly FinishAction[] | null;
  readonly completionChecklist?: readonly string[];
}

export interface DeliverySummary {
  readonly defaultBranch?: string;
  readonly aheadOfDefaultCount?: number;
  readonly pendingItems?: readonly { readonly workItemId: string; readonly title: string }[] | null;
  readonly branch: string;
  readonly aheadCount: number;
  readonly pendingWorkItemIds: readonly string[] | null;
}

export interface WorkspaceSummary {
  readonly finishActions?: readonly (FinishAction & { readonly localExecutable: boolean })[];
  readonly deliverySummary?: DeliverySummary;
  readonly path: string;
  readonly label: string;
  readonly workItemCount: number;
  readonly error?: string;
}

export interface OverviewCounts {
  readonly total: number;
  readonly running: number;
  readonly waiting: number;
  readonly blocked: number;
  readonly mergePending: number;
  readonly paused: number;
  readonly idle: number;
  readonly done: number;
  readonly cancelled: number;
  readonly archived: number;
}

export interface WorkItemCommit {
  readonly hash: string;
  readonly shortHash: string;
  readonly message?: string;
  readonly branch?: string;
  readonly integrated: boolean;
  readonly pushed: boolean;
}

export interface WorkItemIntegration {
  readonly status: IntegrationBlockStatus;
  readonly summary: string;
  readonly detail: string;
  readonly conflictFiles?: readonly string[];
  readonly dirtyFiles?: readonly string[];
  readonly targetBranch?: string;
  readonly commitHash?: string;
  readonly worktreePath?: string;
}

export interface WorkItemEdge {
  readonly fromNodeId: string;
  readonly toNodeId: string;
}

export interface WorkItemDepProgress {
  readonly workspacePath: string;
  readonly projectPath: string;
  readonly projectLabel: string;
  readonly workItemId: string;
  readonly title?: string;
  readonly require: "done" | "pushed" | string;
  readonly status: string;
  readonly satisfied: boolean;
  readonly failed: boolean;
  readonly pushed: boolean;
  readonly reason?: string;
}

export interface NodeAttempt {
  readonly attempt: number;
  readonly iteration: number;
  readonly phaseState: string;
  readonly outcome?: string;
  readonly failureClass?: string;
  readonly failureLabel?: string;
  readonly elapsedMs: number;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly reason?: string;
}

export interface NodeProgress {
  readonly id: string;
  readonly title: string;
  readonly role: string;
  readonly nodeKind: string;
  readonly status: NodeStatus;
  readonly elapsedMs: number;
  readonly startedAt?: string;
  readonly retryCount: number;
  readonly maxRetries: number;
  readonly summary?: string;
  readonly acceptance?: string;
  readonly verifyCommand?: string;
  readonly lastFailureLabel?: string;
  readonly retryReason?: string;
  readonly attempts?: readonly NodeAttempt[];
}

export interface WorkItemProgress {
  readonly overlapPeers?: readonly {
    readonly workItemId: string;
    readonly files: readonly string[];
  }[];
  readonly mergePreview?: {
    readonly status: "clean" | "conflict";
    readonly primaryHead: string;
    readonly sourceHead: string;
    readonly conflictFiles?: readonly string[];
  };
  readonly standardsSummary?: {
    readonly hard: number;
    readonly judgement: number;
    readonly checkStatus?: NodeStatus;
  };
  readonly reviewVerdict?: "pass" | "changes-requested";
  readonly id: string;
  readonly title: string;
  readonly objective?: string;
  readonly workspacePath: string;
  readonly projectPath: string;
  readonly projectLabel: string;
  readonly originClient?: string;
  readonly originSessionId?: string;
  readonly originTranscriptPath?: string;
  readonly archived?: boolean;
  readonly archivedAt?: string;
  readonly isGitRepo: boolean;
  readonly canPush: boolean;
  readonly primaryBranch?: string;
  readonly primaryAhead?: number;
  readonly workItemStatus: string;
  readonly isolationMode?: IsolationMode;
  readonly deliveryMode?: DeliveryMode;
  readonly deliveryRef?: string;
  readonly state: ProgressState;
  readonly runId?: string;
  readonly mode?: string;
  readonly provider?: string;
  readonly runStatus?: string;
  readonly liveProcess: boolean;
  readonly ownerPid?: number;
  readonly worktreePath?: string;
  readonly logPath?: string;
  readonly currentIteration?: number;
  readonly maxIterations?: number;
  readonly doneNodes: number;
  readonly totalNodes: number;
  readonly activeNodeId?: string;
  readonly activeStartedAt?: string;
  readonly totalElapsedMs: number;
  readonly statusLine: string;
  readonly commit?: WorkItemCommit;
  readonly integration?: WorkItemIntegration;
  readonly integrationNodeId?: string;
  readonly dependsOn?: readonly WorkItemDepProgress[];
  readonly updatedAt: string;
  readonly nodes: readonly NodeProgress[];
  readonly edges?: readonly WorkItemEdge[];
}

export type DeployRestartMode = "none" | "jtao_self" | "t3_bridge" | "command" | "manual_app";

export interface DeployTargetConfig {
  readonly id: string;
  readonly label: string;
  readonly workspacePath: string;
  readonly kind: "app" | "binary" | "service";
  readonly detect: {
    readonly strategy: "symlink_commit_dir" | "command";
    readonly path: string;
    readonly command: string;
    readonly processMatch: string;
  };
  readonly actions: {
    readonly installCommand: string;
    readonly restartMode: DeployRestartMode | "";
    readonly restartCommand: string;
    readonly timeoutSec: number;
  };
}

export interface DeployJob {
  readonly jobId: string;
  readonly action: "install" | "restart";
  readonly status: "running" | "succeeded" | "failed";
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly error?: string;
  readonly logTail: string;
}

export interface DeployTargetStatus extends Pick<
  DeployTargetConfig,
  "id" | "label" | "workspacePath" | "kind"
> {
  readonly syncState: "synced" | "outdated" | "restart_required" | "running" | "failed" | "unknown";
  readonly headCommit: string;
  readonly headShortHash: string;
  readonly headSubject: string;
  readonly headCommittedAt?: string;
  readonly installedCommit: string;
  readonly installedShortHash: string;
  readonly installedAt?: string;
  readonly pendingCommits: readonly {
    readonly hash: string;
    readonly shortHash: string;
    readonly subject: string;
    readonly committedAt: string;
  }[];
  readonly pendingCount: number;
  readonly dirtyWorktree: boolean;
  readonly runningVersionStale: boolean;
  readonly runningDetail: string;
  readonly canInstall: boolean;
  readonly canRestart: boolean;
  readonly restartMode: DeployRestartMode;
  readonly activeJob?: DeployJob;
  readonly error?: string;
}

export interface WorktreeHealth {
  readonly status: "pending" | "unknown" | "ok" | "warning" | "critical";
  readonly refreshing: boolean;
  readonly scannedAt: string;
  readonly freeBytes: number;
  readonly totalBytes: number;
  readonly worktreeBytes: number;
  readonly worktreeCount: number;
  readonly worktrees:
    | readonly { readonly workspacePath: string; readonly path: string; readonly bytes: number }[]
    | null;
  readonly errors?: readonly string[];
}

const JtaoWorktreeSkipItem = Schema.Struct({
  workspacePath: Schema.String,
  path: Schema.optional(Schema.String),
  workItemId: Schema.optional(Schema.String),
  workItemTitle: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  nodeId: Schema.optional(Schema.String),
  reason: Schema.String,
  primaryBranch: Schema.optional(Schema.String),
  integratedBranch: Schema.optional(Schema.String),
  integratedCommit: Schema.optional(Schema.String),
  head: Schema.optional(Schema.String),
  bytes: Schema.optional(Schema.Number),
  ignoredFiles: Schema.optional(Schema.Array(Schema.String)),
  canForceRemove: Schema.Boolean,
});
export type JtaoWorktreeSkipItem = typeof JtaoWorktreeSkipItem.Type;

const JtaoWorktreeSweepError = Schema.Struct({
  workspacePath: Schema.String,
  path: Schema.optional(Schema.String),
  code: Schema.String,
  detail: Schema.String,
});
export type JtaoWorktreeSweepError = typeof JtaoWorktreeSweepError.Type;

export const WorktreePruneResult = Schema.Struct({
  workspaces: Schema.Array(Schema.String),
  candidates: Schema.Array(Schema.String),
  dryRun: Schema.Boolean,
  removed: Schema.Number,
  strippedCount: Schema.Number,
  freedBytes: Schema.Number,
  skipped: Schema.Array(JtaoWorktreeSkipItem),
  errors: Schema.optional(Schema.Array(JtaoWorktreeSweepError)),
});
export type WorktreePruneResult = typeof WorktreePruneResult.Type;

export interface JtaoForceRemoveRequest {
  readonly workspacePath: string;
  readonly workItemId: string;
  readonly runId: string;
  readonly nodeId?: string;
  readonly path: string;
  readonly expectedHead: string;
  readonly confirm: true;
}

export interface JtaoForceRemoveResult {
  readonly removed: number;
  readonly freedBytes: number;
  readonly path: string;
}

export interface OverviewSnapshot {
  readonly worktreeHealth?: WorktreeHealth;
  readonly generatedAt: string;
  readonly workspaces: readonly WorkspaceSummary[];
  readonly deployTargets?: readonly DeployTargetStatus[];
  readonly counts: OverviewCounts;
  readonly items: readonly WorkItemProgress[];
}

export interface WorkItemLogResponse {
  readonly logPath?: string;
  readonly content: string;
  readonly byteSize: number;
  readonly truncated: boolean;
  readonly liveProcess: boolean;
  readonly updatedAt?: string;
}

export interface PushWorktreeResult {
  readonly branch: string;
  readonly alreadyUpToDate?: boolean;
}

export interface ScanResponse {
  readonly discovered: number;
  readonly workspaces: readonly string[];
}

export interface SyncFromT3Response {
  readonly checked: number;
  readonly discovered: number;
  readonly workspaces: readonly string[];
}

export type WorkItemActionKind =
  | "pause"
  | "resume"
  | "retry"
  | "start"
  | "start_now"
  | "cancel"
  | "push"
  | "archive"
  | "unarchive";

export type JtaoFilterKey =
  | "all"
  | "attention"
  | "running"
  | "waiting"
  | "blocked"
  | "merge_pending"
  | "paused"
  | "idle"
  | "to_push"
  | "pushed"
  | "done"
  | "cancelled"
  | "archived";

export type JtaoConnectionState = "idle" | "connecting" | "live" | "unavailable" | "error";
