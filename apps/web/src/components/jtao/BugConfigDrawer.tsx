import { msg, T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  PlusIcon,
  QrCodeIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { randomUUID } from "../../lib/utils";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { isJtaoApiError } from "./api";
import {
  bindBugProject,
  fetchBotRegistrationStatus,
  fetchBugConfig,
  startBotRegistration,
  updateBugConfig,
} from "./bugApi";
import type {
  BotRegistrationStatus,
  BugBridgeConfig,
  BugBridgeHealth,
  BugDeliveryMode,
  BugProjectBindRequest,
  BugProjectBindResult,
  BugProjectConfig,
  BugRepoBranchSwitch,
  BugRepoRole,
} from "./bugTypes";
import { DELIVERY_MODE_LABELS, formatDeliveryModeLabel } from "./format";
import { useEnsureBugStoryProject } from "./useT3JtaoBridge";

const REPO_ROLES = {
  frontend: msg("Frontend"),
  backend: msg("Backend"),
  fullstack: msg("Full stack"),
};

const SYNC_OPTIONS = [
  {
    key: "onlyAssignedToMe",
    defaultChecked: true,
    label: msg("Only sync bugs assigned to me"),
    help: msg("Includes bugs where you’re one of several assignees."),
  },
  {
    key: "groupChatMuted",
    defaultChecked: true,
    label: msg("Mute group chats"),
    help: msg("Update statuses and add comments in Feishu Project without posting to group chats."),
  },
] as const;

const PROJECT_FIELDS = [
  { key: "name", label: msg("Mapping name") },
  { key: "meegleProjectKey", label: msg("Feishu project key") },
  { key: "workspaceRoot", label: msg("Repository path on the host") },
  { key: "targetBranch", label: msg("Target branch") },
  { key: "meegleBugType", label: msg("Feishu bug type") },
  { key: "meegleResolveFieldKey", label: msg("Feishu resolution field key") },
] as const;

const PROJECT_LISTS = [
  { key: "feishuChatIds", label: msg("Project chat IDs") },
  { key: "ownedPaths", label: msg("Owned paths") },
  { key: "apiClientPaths", label: msg("API client paths") },
  { key: "meegleRoleHints", label: msg("Feishu role hints") },
] as const;

type ConfigLoad =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: string }
  | { readonly status: "ready"; readonly config: BugBridgeConfig; readonly refreshError?: string };

type ConfigMutation = "save" | "bind" | null;

type RegistrationState = BotRegistrationStatus | { readonly status: "requesting" };

type RegistrationAttempt = {
  readonly controller: AbortController;
  pollTimer?: number;
};

const REGISTRATION_POLL_MS = 2_000;

function cleanLines(lines: readonly string[]) {
  return lines.map((line) => line.trim()).filter(Boolean);
}

function newMapping(): BugProjectConfig {
  return {
    id: randomUUID(),
    name: "",
    meegleProjectKey: "",
    feishuChatIds: [],
    workspaceRoot: "",
    repoRole: "frontend",
    ownedPaths: [],
    apiClientPaths: [],
    deliveryMode: "merge_and_push",
    meegleBugType: "",
    meegleResolveFieldKey: "",
    enabled: true,
  };
}

function BotStatus({
  enabled,
  health,
}: {
  readonly enabled: boolean;
  readonly health: BugBridgeHealth["lark"] | undefined;
}) {
  const gt = useGT();
  const status = !enabled ? "off" : health?.ready ? "ready" : health?.error ? "error" : "waiting";
  const labels = {
    off: gt`Bot disabled`,
    ready: gt`Bot ready`,
    error: gt`Bot disconnected`,
    waiting: gt`Waiting for the bot`,
  };
  const colors = {
    off: "bg-muted-foreground",
    ready: "bg-success",
    error: "bg-destructive",
    waiting: "bg-warning",
  };
  const appId = health?.hasCredentials ? health.appId : undefined;
  return (
    <div className="space-y-1" role="status">
      <div className="flex items-center gap-2 text-sm">
        <span aria-hidden className={`size-2 rounded-full ${colors[status]}`} />
        {labels[status]}
      </div>
      {appId && (
        <p className="text-xs text-muted-foreground">
          <T>Feishu App ID</T> <code className="wrap-anywhere">{appId}</code>
        </p>
      )}
      {status === "error" && <p className="text-xs text-muted-foreground">{health?.error}</p>}
    </div>
  );
}

function BotRegistrationPanel({
  registration,
  saving,
  onStart,
}: {
  readonly registration: RegistrationState;
  readonly saving: boolean;
  readonly onStart: () => void;
}) {
  const headingId = useId();
  const preparing = registration.status === "requesting" || registration.status === "starting";
  const pending = registration.status === "pending";

  return (
    <section aria-labelledby={headingId} className="grid gap-2 rounded-lg border border-border p-3">
      <h3 id={headingId} className="text-sm font-semibold">
        <T>Create a dedicated Feishu bug bot with a QR code</T>
      </h3>
      <div className="flex flex-wrap items-center gap-2">
        {pending ? (
          <Button
            size="sm-multiline"
            render={<a href={registration.qrUrl} target="_blank" rel="noreferrer" />}
          >
            <T>Open Feishu authorization</T>
            <ArrowUpRightIcon aria-hidden />
          </Button>
        ) : (
          <Button type="button" size="sm" onClick={onStart} disabled={saving || preparing}>
            <QrCodeIcon aria-hidden />
            <T>Create bot</T>
          </Button>
        )}
        <span role="status" className="text-sm text-muted-foreground">
          {preparing && <T>Preparing Feishu authorization…</T>}
          {pending && <T>Waiting for Feishu authorization…</T>}
          {registration.status === "completed" && <T>Feishu bot created</T>}
        </span>
      </div>
      {registration.status === "failed" && (
        <Alert variant="error" size="compact">
          <AlertDescription>{registration.error}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

function QuickBindForm({
  disabled,
  binding,
  onBind,
}: {
  readonly disabled: boolean;
  readonly binding: boolean;
  readonly onBind: (request: BugProjectBindRequest) => Promise<BugProjectBindResult>;
}) {
  const id = useId();
  const [feedback, setFeedback] = useState<{
    readonly variant: "error" | "warning";
    readonly detail: string;
  } | null>(null);
  const [branchWarnings, setBranchWarnings] = useState<readonly BugRepoBranchSwitch[]>([]);

  async function submit(form: HTMLFormElement) {
    const fields = new FormData(form);
    const storyUrl = String(fields.get("storyUrl") ?? "").trim();
    const chatId = String(fields.get("chatId") ?? "").trim();
    setFeedback(null);
    setBranchWarnings([]);
    try {
      const { syncSummary, branchSwitches } = await onBind({
        storyUrl,
        ...(chatId ? { chatId } : {}),
        syncAfterBind: true,
      });
      form.reset();
      setBranchWarnings(branchSwitches?.filter(({ warning }) => warning?.trim()) ?? []);
      const syncError = syncSummary?.errors?.[0];
      if (syncError) setFeedback({ variant: "warning", detail: syncError.error });
    } catch (cause) {
      setFeedback({
        variant: "error",
        detail: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  return (
    <form
      aria-labelledby={id}
      className="grid gap-3 rounded-lg border border-border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) void submit(event.currentTarget);
      }}
    >
      <h3 id={id} className="text-sm font-semibold">
        <T>Quick bind story / group</T>
      </h3>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-story-url`}>
          <T>Story URL</T>
        </Label>
        <Input id={`${id}-story-url`} name="storyUrl" type="url" required disabled={disabled} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-chat-id`}>
          <T>Feishu group chat ID (optional)</T>
        </Label>
        <Input id={`${id}-chat-id`} name="chatId" disabled={disabled} />
      </div>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={disabled} aria-busy={binding}>
          {binding && <Spinner aria-hidden />}
          <T>Bind &amp; sync</T>
        </Button>
      </div>
      {branchWarnings.length > 0 && (
        <Alert variant="warning" size="compact">
          <AlertTitle>
            <T>Story bound with branch switch warnings</T>
          </AlertTitle>
          <AlertDescription>
            <ul className="space-y-1.5 wrap-anywhere">
              {branchWarnings.map(({ name, workspaceRoot, branch, warning }) => (
                <li key={workspaceRoot}>
                  <SharedTooltipTrigger label={workspaceRoot} render={<code />}>
                    {name || workspaceRoot}
                  </SharedTooltipTrigger>
                  {branch && <code> · {branch}</code>}
                  <p>{warning}</p>
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {feedback && (
        <Alert variant={feedback.variant} size="compact">
          <AlertTitle>
            {feedback.variant === "warning" ? (
              <T>Story bound, but bug sync failed</T>
            ) : (
              <T>Could not bind the story</T>
            )}
          </AlertTitle>
          <AlertDescription>{feedback.detail}</AlertDescription>
        </Alert>
      )}
    </form>
  );
}

function ProjectBindingDetails({ project }: { readonly project: BugProjectConfig }) {
  const m = useMessages();
  const { meegleStoryName, meegleStoryId, meegleStoryUrl, boundRepos } = project;
  const storyLabel = meegleStoryName || meegleStoryId || meegleStoryUrl;
  const storyUrl =
    meegleStoryUrl && /^https?:\/\//i.test(meegleStoryUrl) ? meegleStoryUrl : undefined;

  return (
    <>
      {storyLabel && (
        <div className="grid gap-1">
          <p className="text-xs font-medium text-muted-foreground">
            <T>Bound story</T>
          </p>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {storyUrl ? (
              <Button
                variant="outline"
                size="xs-multiline"
                className="max-w-full"
                render={<a href={storyUrl} target="_blank" rel="noreferrer" />}
              >
                <span className="min-w-0 text-start wrap-anywhere">{storyLabel}</span>
                <ArrowUpRightIcon aria-hidden />
              </Button>
            ) : (
              <Badge variant="secondary" className="max-w-full" title={storyLabel}>
                <span className="truncate">{storyLabel}</span>
              </Badge>
            )}
            {meegleStoryName && meegleStoryId && (
              <Badge variant="secondary">#{meegleStoryId}</Badge>
            )}
          </div>
        </div>
      )}
      {boundRepos && boundRepos.length > 0 && (
        <div className="grid gap-1">
          <p className="text-xs font-medium text-muted-foreground">
            <T>Bound repositories</T>
          </p>
          <ul className="divide-y divide-border rounded-md border border-border">
            {boundRepos.map((repo) => (
              <li
                key={`${repo.name}:${repo.gitUrl ?? ""}:${repo.branch ?? ""}`}
                className="flex flex-wrap items-center justify-between gap-1.5 px-2 py-1.5"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                  <span className="font-medium wrap-anywhere">{repo.name}</span>
                  {repo.branch && (
                    <code className="wrap-anywhere text-muted-foreground">{repo.branch}</code>
                  )}
                  {repo.repoRole && (
                    <span className="text-muted-foreground">{m(REPO_ROLES[repo.repoRole])}</span>
                  )}
                </div>
                {repo.workspaceRoot ? (
                  <Badge size="sm" variant="success" title={repo.workspaceRoot}>
                    <T>Local match</T>
                  </Badge>
                ) : (
                  <Badge size="sm" variant="secondary">
                    <T>No local match</T>
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function ProjectMapping({
  project,
  disabled,
  initiallyOpen,
  onChange,
  onRemove,
}: {
  readonly project: BugProjectConfig;
  readonly disabled: boolean;
  readonly initiallyOpen: boolean;
  readonly onChange: (patch: Partial<BugProjectConfig>) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const headerTitle =
    project.meegleStoryName?.trim() ||
    (project.meegleStoryId?.trim() ? `#${project.meegleStoryId.trim()}` : "") ||
    project.name.trim() ||
    gt`New project mapping`;

  return (
    <div className="rounded-lg border border-border">
      <Collapsible defaultOpen={initiallyOpen}>
        <div className="flex flex-wrap items-center justify-between gap-2 p-2">
          <CollapsibleTrigger render={<Button variant="ghost" size="sm-multiline" />}>
            <span className="min-w-0 wrap-anywhere">{headerTitle}</span>
            <ChevronDownIcon aria-hidden />
          </CollapsibleTrigger>
          <Button
            variant="ghost-destructive"
            size="icon-sm"
            aria-label={gt`Remove project mapping`}
            disabled={disabled}
            onClick={onRemove}
          >
            <Trash2Icon aria-hidden />
          </Button>
        </div>
        <CollapsiblePanel>
          <fieldset className="grid min-w-0 gap-3 border-t border-border p-3" disabled={disabled}>
            <ProjectBindingDetails project={project} />
            {PROJECT_FIELDS.map(({ key, label }) => (
              <div key={key} className="grid gap-1.5">
                <Label htmlFor={`${id}-${key}`}>{m(label)}</Label>
                <Input
                  id={`${id}-${key}`}
                  value={project[key] ?? ""}
                  onChange={(event) => onChange({ [key]: event.target.value })}
                />
              </div>
            ))}
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-role`}>
                  <T>Repository role</T>
                </Label>
                <Select<BugRepoRole>
                  value={project.repoRole}
                  disabled={disabled}
                  onValueChange={(repoRole) => {
                    if (repoRole) onChange({ repoRole });
                  }}
                >
                  <SelectTrigger id={`${id}-role`}>
                    <SelectValue>{m(REPO_ROLES[project.repoRole])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="frontend">{m(REPO_ROLES.frontend)}</SelectItem>
                    <SelectItem value="backend">{m(REPO_ROLES.backend)}</SelectItem>
                    <SelectItem value="fullstack">{m(REPO_ROLES.fullstack)}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-delivery`}>
                  <T>Delivery mode</T>
                </Label>
                <Select<BugDeliveryMode>
                  value={project.deliveryMode}
                  disabled={disabled}
                  onValueChange={(deliveryMode) => {
                    if (deliveryMode) onChange({ deliveryMode });
                  }}
                >
                  <SelectTrigger id={`${id}-delivery`}>
                    <SelectValue>{formatDeliveryModeLabel(project.deliveryMode, m)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="merge_and_push">
                      {m(DELIVERY_MODE_LABELS.merge_and_push)}
                    </SelectItem>
                    <SelectItem value="branch_release">
                      {m(DELIVERY_MODE_LABELS.branch_release)}
                    </SelectItem>
                    <SelectItem value="local_only">{m(DELIVERY_MODE_LABELS.local_only)}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>Enter one value per line. Paths are relative to the repository.</T>
            </p>
            {PROJECT_LISTS.map(({ key, label }) => (
              <div key={key} className="grid gap-1.5">
                <Label htmlFor={`${id}-${key}`}>{m(label)}</Label>
                <Textarea
                  id={`${id}-${key}`}
                  size="sm"
                  rows={1}
                  value={project[key]?.join("\n") ?? ""}
                  onChange={(event) => onChange({ [key]: event.target.value.split("\n") })}
                />
              </div>
            ))}
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor={`${id}-enabled`}>
                <T>Mapping enabled</T>
              </Label>
              <Switch
                id={`${id}-enabled`}
                checked={project.enabled}
                disabled={disabled}
                onCheckedChange={(enabled) => onChange({ enabled })}
              />
            </div>
          </fieldset>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function BugConfigForm({
  config,
  health,
  canOperate,
  pending,
  error,
  onSave,
  onBind,
  children,
}: {
  readonly config: BugBridgeConfig;
  readonly health: BugBridgeHealth["lark"] | undefined;
  readonly canOperate: boolean;
  readonly pending: ConfigMutation;
  readonly error: string | null;
  readonly onSave: (patch: Partial<BugBridgeConfig>) => void;
  readonly onBind: (request: BugProjectBindRequest) => Promise<BugProjectBindResult>;
  readonly children: ReactNode;
}) {
  const id = useId();
  const m = useMessages();
  const [draft, setDraft] = useState<Partial<BugBridgeConfig>>({});
  const [draftInterval, setDraftInterval] = useState<string>();
  const [newProjects, setNewProjects] = useState<readonly BugProjectConfig[]>([]);
  const [projectEdits, setProjectEdits] = useState<
    ReadonlyMap<string, Partial<BugProjectConfig> | null>
  >(() => new Map());
  const allowedChatIds = draft.allowedChatIds ?? config.allowedChatIds;
  const projects = [...config.projects, ...newProjects].flatMap((project) => {
    const edit = projectEdits.get(project.id);
    if (edit === null) return [];
    return edit ? [{ ...project, ...edit }] : [project];
  });
  const hasProjectEdits = newProjects.length > 0 || projectEdits.size > 0;
  const hasEdits = Object.keys(draft).length > 0 || draftInterval !== undefined || hasProjectEdits;
  const disabled = !canOperate || pending !== null;

  function editProject(projectId: string, patch: Partial<BugProjectConfig> | null) {
    setProjectEdits((edits) =>
      new Map(edits).set(projectId, patch === null ? null : { ...edits.get(projectId), ...patch }),
    );
  }

  function save() {
    if (disabled || !hasEdits) return;
    onSave({
      ...draft,
      ...(draft.allowedChatIds ? { allowedChatIds: cleanLines(draft.allowedChatIds) } : {}),
      ...(draftInterval !== undefined ? { meeglePollIntervalMinutes: Number(draftInterval) } : {}),
      ...(hasProjectEdits
        ? {
            projects: projects.map((project) => ({
              ...project,
              name: project.name.trim(),
              meegleProjectKey: project.meegleProjectKey.trim(),
              workspaceRoot: project.workspaceRoot.trim(),
              meegleBugType: project.meegleBugType.trim(),
              meegleResolveFieldKey: project.meegleResolveFieldKey.trim(),
              feishuChatIds: cleanLines(project.feishuChatIds),
              ownedPaths: cleanLines(project.ownedPaths),
              apiClientPaths: cleanLines(project.apiClientPaths),
              ...(project.targetBranch !== undefined
                ? { targetBranch: project.targetBranch.trim() }
                : {}),
              ...(project.meegleRoleHints
                ? { meegleRoleHints: cleanLines(project.meegleRoleHints) }
                : {}),
            })),
          }
        : {}),
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-5">
        <div className="rounded-lg border border-border p-3">
          <BotStatus enabled={config.botEnabled} health={health} />
        </div>
        {children}
        {canOperate && (
          <QuickBindForm disabled={disabled} binding={pending === "bind"} onBind={onBind} />
        )}
        <form
          id={id}
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <div className="grid gap-4 rounded-lg border border-border p-3">
            <div className="grid gap-1.5">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={`${id}-interval`}>
                  <T>Meegle auto-sync interval (minutes)</T>
                </Label>
                <div className="w-20 shrink-0">
                  <Input
                    id={`${id}-interval`}
                    type="number"
                    min={0}
                    step={1}
                    required
                    value={draftInterval ?? config.meeglePollIntervalMinutes ?? 20}
                    onChange={(event) => setDraftInterval(event.target.value)}
                    aria-describedby={`${id}-interval-help`}
                    disabled={disabled}
                  />
                </div>
              </div>
              <p id={`${id}-interval-help`} className="text-xs text-muted-foreground">
                <T>Set to 0 for manual sync only. Syncing manually restarts the interval.</T>
              </p>
            </div>
            {SYNC_OPTIONS.map(({ key, defaultChecked, label, help }) => (
              <div key={key} className="grid gap-1.5">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor={`${id}-${key}`}>{m(label)}</Label>
                  <Switch
                    id={`${id}-${key}`}
                    checked={draft[key] ?? config[key] ?? defaultChecked}
                    onCheckedChange={(checked) => setDraft({ ...draft, [key]: checked })}
                    aria-describedby={`${id}-${key}-help`}
                    disabled={disabled}
                  />
                </div>
                <p id={`${id}-${key}-help`} className="text-xs text-muted-foreground">
                  {m(help)}
                </p>
              </div>
            ))}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-chats`}>
              <T>Allowed Feishu chats</T>
            </Label>
            <Textarea
              id={`${id}-chats`}
              value={allowedChatIds.join("\n")}
              onChange={(event) =>
                setDraft({ ...draft, allowedChatIds: event.target.value.split("\n") })
              }
              aria-describedby={`${id}-chats-help`}
              disabled={disabled}
              rows={2}
            />
            <p id={`${id}-chats-help`} className="text-xs text-muted-foreground">
              <T>
                Enter one Feishu chat ID per line. Groups bound to enabled mappings or linked in
                Feishu with <code>@bot /bind</code> are allowed automatically.
              </T>
            </p>
          </div>
          <section className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                <T>Project-to-repository mappings</T>
              </h3>
              {canOperate && (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={disabled}
                  onClick={() => setNewProjects([...newProjects, newMapping()])}
                >
                  <PlusIcon aria-hidden />
                  <T>Add mapping</T>
                </Button>
              )}
            </div>
            {projects.map((project) => (
              <ProjectMapping
                key={project.id}
                project={project}
                initiallyOpen={
                  !(
                    project.meegleStoryName?.trim() ||
                    project.meegleStoryId?.trim() ||
                    project.name.trim()
                  ) || projects.length === 1
                }
                disabled={disabled}
                onChange={(patch) => editProject(project.id, patch)}
                onRemove={() => editProject(project.id, null)}
              />
            ))}
            {projects.length === 0 && (
              <p className="text-sm text-muted-foreground">
                <T>No project mappings</T>
              </p>
            )}
          </section>
        </form>
      </div>
      {canOperate && (
        <footer className="space-y-2 border-t border-border p-4">
          {error && (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex justify-end">
            <Button type="submit" form={id} disabled={disabled || !hasEdits}>
              {pending === "save" && <Spinner />}
              <T>Save settings</T>
            </Button>
          </div>
        </footer>
      )}
    </div>
  );
}

export function BugConfigDrawer({
  health,
  canOperate,
  onSaved,
  quickBind = false,
}: {
  readonly health: BugBridgeHealth["lark"] | undefined;
  readonly canOperate: boolean;
  readonly onSaved: () => void;
  readonly quickBind?: boolean;
}) {
  const gt = useGT();
  const ensureBugStoryProject = useEnsureBugStoryProject();
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<ConfigLoad>({ status: "loading" });
  const [pending, setPending] = useState<ConfigMutation>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [registration, setRegistration] = useState<RegistrationState>({ status: "idle" });
  const activeRegistration = useRef<RegistrationAttempt | null>(null);
  const configRequestId = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel browser registration requests when leaving the bug board
  useEffect(
    () => () => {
      const attempt = activeRegistration.current;
      if (attempt) {
        window.clearTimeout(attempt.pollTimer);
        attempt.controller.abort();
      }
    },
    [],
  );

  async function loadConfig({ background = false } = {}) {
    const requestId = ++configRequestId.current;
    if (!background) setLoad({ status: "loading" });
    try {
      const config = await fetchBugConfig();
      if (requestId === configRequestId.current) setLoad({ status: "ready", config });
    } catch (cause) {
      if (requestId !== configRequestId.current) return;
      const error = cause instanceof Error ? cause.message : String(cause);
      setLoad((current) =>
        current.status === "ready"
          ? { ...current, refreshError: error }
          : { status: "error", error },
      );
    }
  }

  async function beginRegistration() {
    if (!canOperate || pending || activeRegistration.current) return;
    const attempt: RegistrationAttempt = { controller: new AbortController() };
    const { signal } = attempt.controller;
    activeRegistration.current = attempt;
    setRegistration({ status: "requesting" });

    function receiveStatus(status: BotRegistrationStatus) {
      if (signal.aborted) return;
      if (status.status === "idle") {
        throw new Error(gt`The Feishu registration session ended. Start again.`);
      }
      if (status.status === "pending" && new URL(status.qrUrl).protocol !== "https:") {
        throw new Error(gt`Invalid Feishu authorization URL`);
      }
      setRegistration(status);
      if (status.status === "starting" || status.status === "pending") {
        attempt.pollTimer = window.setTimeout(() => void poll(), REGISTRATION_POLL_MS);
        return;
      }
      activeRegistration.current = null;
      if (status.status === "completed") {
        void loadConfig({ background: true });
        onSaved();
      }
    }

    function fail(cause: unknown) {
      receiveStatus({
        status: "failed",
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }

    async function poll() {
      try {
        receiveStatus(await fetchBotRegistrationStatus(signal));
      } catch (cause) {
        fail(cause);
      }
    }

    try {
      receiveStatus(await startBotRegistration(signal));
    } catch (cause) {
      if (!signal.aborted && isJtaoApiError(cause) && cause.status === 409) {
        await poll();
      } else {
        fail(cause);
      }
    }
  }

  async function saveConfig(patch: Partial<BugBridgeConfig>) {
    setSaveError(null);
    setPending("save");
    try {
      await updateBugConfig(patch);
      setOpen(false);
      onSaved();
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : String(cause));
    }
    setPending(null);
  }

  function bindProject(request: BugProjectBindRequest) {
    setPending("bind");
    return bindBugProject(request)
      .then(async (result) => {
        setLoad((current) => {
          if (current.status !== "ready") return current;
          const { config } = current;
          const index = config.projects.findIndex(({ id }) => id === result.project.id);
          const projects =
            index < 0
              ? [...config.projects, result.project]
              : config.projects.toSpliced(index, 1, result.project);
          return { status: "ready", config: { ...config, projects } };
        });
        await ensureBugStoryProject(result.project);
        await loadConfig({ background: true });
        onSaved();
        return result;
      })
      .finally(() => setPending(null));
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setOpen(true);
          setSaveError(null);
          void loadConfig();
        }}
      >
        {quickBind ? (
          <>
            <PlusIcon aria-hidden />
            <T>Bind story</T>
          </>
        ) : (
          <>
            <Settings2Icon aria-hidden />
            <span className="@max-[480px]:sr-only">
              <T>Bug settings</T>
            </span>
          </>
        )}
      </Button>
      <Sheet
        open={open}
        onOpenChange={(next, details) => {
          if (pending) details.cancel();
          else setOpen(next);
        }}
      >
        <SheetPopup showCloseButton={pending === null}>
          <SheetHeader>
            <SheetTitle>
              <T>Bug governance settings</T>
            </SheetTitle>
            <SheetDescription>
              <T>Review bot status and configure allowed chats and repository ownership.</T>
            </SheetDescription>
          </SheetHeader>
          {load.status === "loading" && (
            <div className="px-6 pb-6" role="status" aria-label={gt`Loading settings`}>
              <Spinner />
            </div>
          )}
          {load.status === "error" && (
            <div className="space-y-3 px-6 pb-6">
              <Alert variant="error">
                <AlertDescription>{load.error}</AlertDescription>
              </Alert>
              <Button variant="outline" onClick={() => void loadConfig()}>
                <T>Retry</T>
              </Button>
            </div>
          )}
          {load.status === "ready" && (
            <BugConfigForm
              config={load.config}
              health={health}
              canOperate={canOperate}
              pending={pending}
              error={saveError ?? load.refreshError ?? null}
              onSave={(patch) => void saveConfig(patch)}
              onBind={bindProject}
            >
              {canOperate && (
                <BotRegistrationPanel
                  registration={registration}
                  saving={pending !== null}
                  onStart={() => void beginRegistration()}
                />
              )}
            </BugConfigForm>
          )}
        </SheetPopup>
      </Sheet>
    </>
  );
}
