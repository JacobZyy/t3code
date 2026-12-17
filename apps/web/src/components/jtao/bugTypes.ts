import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { DeliveryMode } from "./types";

export type BugColumnStatus =
  | "triaging"
  | "fixing"
  | "needs_human"
  | "out_of_scope"
  | "pending_verify"
  | "resolved";

export type BugBoundaryVerdict =
  | "frontend_local"
  | "out_of_scope_backend"
  | "needs_human"
  | "unknown";

export type BugExternalSyncStatus = "not_synced" | "syncing" | "synced" | "sync_failed";

export type BugSourceType = "lark_im" | "meegle" | "manual";

export type BugChannelMode = "lark_cli" | "sdk_ws";

export type BugRepoRole = "frontend" | "backend" | "fullstack";

export type BugDeliveryMode = Exclude<DeliveryMode, "report_only">;

export interface BugBoundRepo {
  readonly name: string;
  readonly workspaceRoot?: string;
  readonly branch?: string;
  readonly repoRole?: BugRepoRole;
  readonly gitUrl?: string;
  readonly state?: string;
}

export interface BugMatchedRepo {
  readonly name: string;
  readonly workspaceRoot?: string;
  readonly branch?: string;
  readonly repoRole?: string;
  readonly reason?: string;
}

export interface BugProjectConfig {
  readonly id: string;
  readonly name: string;
  readonly meegleProjectKey: string;
  readonly feishuChatIds: readonly string[];
  readonly workspaceRoot: string;
  readonly repoRole: BugRepoRole;
  readonly ownedPaths: readonly string[];
  readonly apiClientPaths: readonly string[];
  readonly deliveryMode: BugDeliveryMode;
  readonly meegleBugType: string;
  readonly meegleResolveFieldKey: string;
  readonly meegleRoleHints?: readonly string[];
  readonly meegleSimpleName?: string;
  readonly meegleStoryId?: string;
  readonly meegleStoryName?: string;
  readonly meegleStoryUrl?: string;
  readonly meegleStoryFieldKey?: string;
  readonly storyWorkspaceRoot?: string;
  readonly targetBranch?: string;
  readonly boundRepos?: readonly BugBoundRepo[];
  readonly enabled: boolean;
  readonly archived?: boolean;
}

export interface BugBridgeConfig {
  readonly ownerOpenId: string;
  readonly allowedChatIds: readonly string[];
  readonly channelMode: BugChannelMode;
  readonly botEnabled: boolean;
  readonly autoDispatchFix: boolean;
  readonly meeglePollIntervalMinutes?: number;
  readonly onlyAssignedToMe?: boolean;
  readonly groupChatMuted?: boolean;
  readonly repoResolverCommand?: readonly string[];
  readonly workspaceRoots?: readonly string[];
  readonly projects: readonly BugProjectConfig[];
}

export interface BugBridgeHealth {
  readonly ok: boolean;
  readonly version: string;
  readonly lark: {
    readonly mode: BugChannelMode;
    readonly connected: boolean;
    readonly ready: boolean;
    readonly error: string;
    readonly appId: string;
    readonly hasCredentials: boolean;
  };
  readonly meegle: {
    readonly authenticated: boolean;
    readonly lastSyncAt: string;
    readonly pollIntervalMinutes?: number;
    readonly nextPollAt?: string;
    readonly error: string;
  };
  readonly jtao: {
    readonly available: boolean;
    readonly binaryPath: string;
  };
}

export type BotRegistrationStatus =
  | { readonly status: "idle" | "starting" }
  | { readonly status: "pending"; readonly qrUrl: string; readonly expiresIn?: number }
  | {
      readonly status: "completed";
      readonly appId: string;
      readonly ownerOpenId: string;
      readonly tenantBrand: string;
    }
  | { readonly status: "failed"; readonly error: string };

export interface BugThreadLink {
  readonly bugId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BugWorkItemLink {
  readonly workspacePath: string;
  readonly workItemId: string;
  readonly title: string;
  readonly state: string;
  readonly branch: string;
  readonly commitHash: string;
}

export interface BugCard {
  readonly id: string;
  readonly sourceType: BugSourceType;
  readonly sourceChatId: string;
  readonly sourceMessageId: string;
  readonly projectId?: string;
  readonly meegleProjectKey: string;
  readonly meegleStoryId?: string;
  readonly meegleStoryName?: string;
  readonly meegleWorkItemId: string;
  readonly meegleUrl: string;
  readonly title: string;
  readonly description: string;
  readonly reporter: string;
  readonly assistOnly?: boolean;
  readonly currentOperatorNames?: readonly string[];
  readonly columnStatus: BugColumnStatus;
  readonly boundaryVerdict: BugBoundaryVerdict;
  readonly boundaryReason: string;
  readonly triageSummary: string;
  readonly evidenceRefs: readonly string[];
  readonly handoffDraft: string;
  readonly decisionQuestions: readonly string[];
  readonly verifyGuide: string;
  readonly resolutionReasonDraft: string;
  readonly resolutionReasonFinal: string;
  readonly externalSyncStatus: BugExternalSyncStatus;
  readonly externalSyncError: string;
  readonly workspaceRoot: string;
  readonly matchedRepos?: readonly BugMatchedRepo[];
  readonly linkedThreads?: readonly BugThreadLink[];
  readonly linkedWorkItems: readonly BugWorkItemLink[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type BugCardRecord = BugCard;

export interface BugDisplayField {
  readonly fieldKey: string;
  readonly fieldName: string;
  readonly fieldType?: string;
  readonly valueText: string;
}

export interface BugCommentItem {
  readonly id: string;
  readonly authorName: string;
  readonly createdAt?: string;
  readonly content: string;
}

export type BugMeegleUser =
  | string
  | {
      readonly userKey?: string;
      readonly name?: string;
      readonly email?: string;
      readonly avatarUrl?: string;
    };

export interface BugMeegleDetail {
  readonly workItemId: string;
  readonly projectKey?: string;
  readonly statusKey?: string;
  readonly statusName?: string;
  readonly reporter?: BugMeegleUser;
  readonly operators?: BugMeegleUser[];
  readonly currentOperators?: BugMeegleUser[];
  readonly linkedStoryId?: string | number;
  readonly linkedStoryName?: string;
  readonly cleanDescription?: string;
  readonly imageUrls?: string[];
  readonly displayFields?: BugDisplayField[];
  readonly comments?: BugCommentItem[];
}

export interface BugDetailResponse {
  readonly cached?: boolean;
  readonly fetchedAt?: string;
  readonly ok: boolean;
  readonly card: BugCardRecord;
  readonly detail?: BugMeegleDetail;
  readonly detailError?: string;
}

interface BugCounts {
  readonly assistOnly?: number;
  readonly total: number;
  readonly triaging: number;
  readonly fixing: number;
  readonly needsHuman: number;
  readonly outOfScope: number;
  readonly pendingVerify: number;
  readonly resolved: number;
}

export interface BugOverviewSnapshot {
  readonly generatedAt: string;
  readonly health: BugBridgeHealth;
  readonly counts: BugCounts;
  readonly projects: readonly BugProjectConfig[];
  readonly cards: readonly BugCard[];
  readonly resolveFieldsByProject?: Readonly<Record<string, readonly BugResolveFieldSpec[]>>;
}

export interface BugSyncRequest {
  readonly projectId?: string;
}

export interface BugSyncResult {
  readonly summary: {
    readonly projects: number;
    readonly created: number;
    readonly updated: number;
    readonly unchanged: number;
    readonly errors: readonly { readonly projectId: string; readonly error: string }[];
  };
  readonly snapshot: BugOverviewSnapshot;
}

export interface BugProjectBindRequest {
  readonly chatId?: string;
  readonly storyUrl?: string;
  readonly projectKey?: string;
  readonly storyId?: string;
  readonly workspaceRoot?: string;
  readonly syncAfterBind?: boolean;
}

export interface BugRepoBranchSwitch {
  readonly name: string;
  readonly workspaceRoot: string;
  readonly branch: string;
  readonly previousBranch?: string;
  readonly status: "switched" | "updated" | "up_to_date" | "ahead" | "skipped";
  readonly warning?: string;
}

export interface BugProjectBindResult {
  readonly project: BugProjectConfig;
  readonly branchSwitches?: readonly BugRepoBranchSwitch[];
  readonly syncSummary?: BugSyncResult["summary"];
  readonly message?: string;
}

export interface BugProjectUnbindRequest {
  readonly chatId?: string;
  readonly projectId?: string;
}

export interface BugTriageRequest {
  readonly bugId: string;
  readonly extraContext?: string;
}

export interface BugDispatchFixRequest {
  readonly bugId: string;
  readonly workspaceRoot?: string;
  readonly objectiveOverride?: string;
  readonly deliveryMode?: BugDeliveryMode;
}

export interface BugMoveRequest {
  readonly bugId: string;
  readonly targetColumn: Exclude<BugColumnStatus, "resolved">;
  readonly note?: string;
}

export interface BugFieldOption {
  readonly id: string;
  readonly label: string;
  readonly children?: BugFieldOption[];
}

export interface BugResolveFieldSpec {
  readonly fieldKey: string;
  readonly fieldName: string;
  readonly fieldType: string;
  readonly required?: boolean;
  readonly currentValue?: unknown;
  readonly options?: BugFieldOption[];
}

export interface BugResolveFieldsResponse {
  readonly ok: boolean;
  readonly cached?: boolean;
  readonly bugId: string;
  readonly targetStateKey?: string;
  readonly targetStateName?: string;
  readonly fields: BugResolveFieldSpec[];
}

export interface BugResolveRequest {
  readonly bugId: string;
  readonly resolutionReason: string;
  readonly transitionId?: string;
  readonly fields?: Array<{ readonly fieldKey: string; readonly fieldValue: string }>;
  readonly replyInChat: boolean;
}
