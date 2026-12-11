import { msg, T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, PlusIcon, Settings2Icon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";

import { randomUUID } from "../../lib/utils";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { fetchBugConfig, updateBugConfig } from "./bugApi";
import type {
  BugBridgeConfig,
  BugBridgeHealth,
  BugDeliveryMode,
  BugProjectConfig,
  BugRepoRole,
} from "./bugTypes";

const REPO_ROLES = {
  frontend: msg("Frontend"),
  backend: msg("Backend"),
  fullstack: msg("Full stack"),
};

const DELIVERY_MODES = {
  branch_release: msg("Branch release"),
  merge_and_push: msg("Merge and push"),
  local_only: msg("Local only"),
};

const PROJECT_FIELDS = [
  { key: "name", label: msg("Mapping name") },
  { key: "meegleProjectKey", label: msg("Feishu project key") },
  { key: "workspaceRoot", label: msg("Repository path on the host") },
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
  | { readonly status: "ready"; readonly config: BugBridgeConfig };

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
    deliveryMode: "branch_release",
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
  return (
    <div className="space-y-1" role="status">
      <div className="flex items-center gap-2 text-sm">
        <span aria-hidden className={`size-2 rounded-full ${colors[status]}`} />
        {labels[status]}
      </div>
      {status === "error" && <p className="text-xs text-muted-foreground">{health?.error}</p>}
    </div>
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
  readonly onChange: (project: BugProjectConfig) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();

  return (
    <div className="rounded-lg border border-border">
      <Collapsible defaultOpen={initiallyOpen}>
        <div className="flex flex-wrap items-center justify-between gap-2 p-2">
          <CollapsibleTrigger render={<Button variant="ghost" size="sm-multiline" />}>
            <span className="min-w-0 wrap-anywhere">{project.name || gt`New project mapping`}</span>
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
          <fieldset className="grid gap-3 border-t border-border p-3" disabled={disabled}>
            {PROJECT_FIELDS.map(({ key, label }) => (
              <div key={key} className="grid gap-1.5">
                <Label htmlFor={`${id}-${key}`}>{m(label)}</Label>
                <Input
                  id={`${id}-${key}`}
                  value={project[key]}
                  onChange={(event) => onChange({ ...project, [key]: event.target.value })}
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
                    if (repoRole) onChange({ ...project, repoRole });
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
                    if (deliveryMode) onChange({ ...project, deliveryMode });
                  }}
                >
                  <SelectTrigger id={`${id}-delivery`}>
                    <SelectValue>{m(DELIVERY_MODES[project.deliveryMode])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="branch_release">
                      {m(DELIVERY_MODES.branch_release)}
                    </SelectItem>
                    <SelectItem value="local_only">{m(DELIVERY_MODES.local_only)}</SelectItem>
                    <SelectItem value="merge_and_push">
                      {m(DELIVERY_MODES.merge_and_push)}
                    </SelectItem>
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
                  onChange={(event) =>
                    onChange({ ...project, [key]: event.target.value.split("\n") })
                  }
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
                onCheckedChange={(enabled) => onChange({ ...project, enabled })}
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
  saving,
  error,
  onSave,
}: {
  readonly config: BugBridgeConfig;
  readonly health: BugBridgeHealth["lark"] | undefined;
  readonly canOperate: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onSave: (patch: Partial<BugBridgeConfig>) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(config);
  const disabled = !canOperate || saving;

  function save() {
    if (disabled || draft === config) return;
    onSave({
      ...(draft.allowedChatIds !== config.allowedChatIds
        ? { allowedChatIds: cleanLines(draft.allowedChatIds) }
        : {}),
      ...(draft.projects !== config.projects
        ? {
            projects: draft.projects.map((project) => ({
              ...project,
              name: project.name.trim(),
              meegleProjectKey: project.meegleProjectKey.trim(),
              workspaceRoot: project.workspaceRoot.trim(),
              meegleBugType: project.meegleBugType.trim(),
              meegleResolveFieldKey: project.meegleResolveFieldKey.trim(),
              feishuChatIds: cleanLines(project.feishuChatIds),
              ownedPaths: cleanLines(project.ownedPaths),
              apiClientPaths: cleanLines(project.apiClientPaths),
              ...(project.meegleRoleHints
                ? { meegleRoleHints: cleanLines(project.meegleRoleHints) }
                : {}),
            })),
          }
        : {}),
    });
  }

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-5">
        <div className="rounded-lg border border-border p-3">
          <BotStatus enabled={config.botEnabled} health={health} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-chats`}>
            <T>Allowed Feishu chats</T>
          </Label>
          <Textarea
            id={`${id}-chats`}
            value={draft.allowedChatIds.join("\n")}
            onChange={(event) =>
              setDraft({ ...draft, allowedChatIds: event.target.value.split("\n") })
            }
            aria-describedby={`${id}-chats-help`}
            disabled={disabled}
            rows={2}
          />
          <p id={`${id}-chats-help`} className="text-xs text-muted-foreground">
            <T>Enter one Feishu chat ID per line.</T>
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
                disabled={saving}
                onClick={() => setDraft({ ...draft, projects: [...draft.projects, newMapping()] })}
              >
                <PlusIcon aria-hidden />
                <T>Add mapping</T>
              </Button>
            )}
          </div>
          {draft.projects.map((project) => (
            <ProjectMapping
              key={project.id}
              project={project}
              initiallyOpen={!project.name || draft.projects.length === 1}
              disabled={disabled}
              onChange={(updated) =>
                setDraft({
                  ...draft,
                  projects: draft.projects.map((current) =>
                    current.id === updated.id ? updated : current,
                  ),
                })
              }
              onRemove={() =>
                setDraft({
                  ...draft,
                  projects: draft.projects.filter((current) => current.id !== project.id),
                })
              }
            />
          ))}
          {draft.projects.length === 0 && (
            <p className="text-sm text-muted-foreground">
              <T>No project mappings</T>
            </p>
          )}
        </section>
      </div>
      {canOperate && (
        <footer className="space-y-2 border-t border-border p-4">
          {error && (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex justify-end">
            <Button type="submit" disabled={disabled || draft === config}>
              {saving && <Spinner />}
              <T>Save settings</T>
            </Button>
          </div>
        </footer>
      )}
    </form>
  );
}

export function BugConfigDrawer({
  health,
  canOperate,
  onSaved,
}: {
  readonly health: BugBridgeHealth["lark"] | undefined;
  readonly canOperate: boolean;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<ConfigLoad>({ status: "loading" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  async function loadConfig() {
    const loading: ConfigLoad = { status: "loading" };
    setLoad(loading);
    try {
      const config = await fetchBugConfig();
      setLoad((current) => (current === loading ? { status: "ready", config } : current));
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      setLoad((current) => (current === loading ? { status: "error", error } : current));
    }
  }

  async function saveConfig(patch: Partial<BugBridgeConfig>) {
    setSaveError(null);
    setSaving(true);
    try {
      await updateBugConfig(patch);
      setOpen(false);
      onSaved();
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : String(cause));
    }
    setSaving(false);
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
        <Settings2Icon aria-hidden />
        <T>Bug settings</T>
      </Button>
      <Sheet
        open={open}
        onOpenChange={(next, details) => {
          if (saving) details.cancel();
          else setOpen(next);
        }}
      >
        <SheetPopup showCloseButton={!saving}>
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
              saving={saving}
              error={saveError}
              onSave={(patch) => void saveConfig(patch)}
            />
          )}
        </SheetPopup>
      </Sheet>
    </>
  );
}
