import { T, useGT } from "gt-react";
import { PackageIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { DeployTargetSummary } from "./JtaoDeploySyncBar";
import { fetchDeployConfig, saveDeployConfig } from "./api";
import { refreshJtaoOverview } from "./jtaoStore";
import type { DeployRestartMode, DeployTargetConfig, DeployTargetStatus } from "./types";

function TargetSelect<Value extends string>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: Record<Value, string>;
  readonly onChange: (value: Value) => void;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select<Value> value={value} onValueChange={(next) => next && onChange(next)}>
        <SelectTrigger id={id}>
          <SelectValue>{options[value]}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {Object.keys(options).map((key) => (
            <SelectItem key={key} value={key}>
              {options[key as Value]}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function DeployTargetForm({
  formId,
  initial,
  disabled,
  onSave,
}: {
  readonly formId: string;
  readonly initial: DeployTargetConfig | undefined;
  readonly disabled: boolean;
  readonly onSave: (target: DeployTargetConfig) => void;
}) {
  const gt = useGT();
  const [kind, setKind] = useState<DeployTargetConfig["kind"]>(initial?.kind ?? "app");
  const [selectedStrategy, setStrategy] = useState(initial?.detect.strategy);
  const strategy = selectedStrategy ?? (kind === "app" ? "symlink_commit_dir" : "command");
  const [restartMode, setRestartMode] = useState<DeployRestartMode>(
    initial ? initial.actions.restartMode || "none" : "manual_app",
  );

  function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "");
    onSave({
      id: text("id").trim(),
      label: text("label").trim(),
      workspacePath: text("workspacePath").trim(),
      kind,
      detect: {
        strategy,
        path: text("path").trim(),
        command: text("command"),
        processMatch: text("processMatch"),
      },
      actions: {
        installCommand: text("installCommand"),
        restartMode,
        restartCommand: text("restartCommand"),
        timeoutSec: Number(text("timeoutSec")),
      },
    });
  }

  return (
    <form
      id={formId}
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) submit(event.currentTarget);
      }}
    >
      <fieldset disabled={disabled} className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
        <label className="space-y-1.5">
          <T>Target ID</T>
          <Input name="id" required font="mono" defaultValue={initial?.id} placeholder="t3code" />
        </label>
        <label className="space-y-1.5">
          <T>Display name</T>
          <Input name="label" defaultValue={initial?.label} placeholder={gt`Optional`} />
        </label>
        <label className="space-y-1.5 sm:col-span-2">
          <T>Workspace path</T>
          <Input
            name="workspacePath"
            required
            font="mono"
            defaultValue={initial?.workspacePath}
            placeholder="~/src/t3code"
          />
        </label>
        <TargetSelect
          label={gt`Type`}
          value={kind}
          onChange={(next) => {
            setKind(next);
            setStrategy(undefined);
          }}
          options={{ app: gt`App`, binary: gt`Binary`, service: gt`Service` }}
        />
        <TargetSelect
          label={gt`Version detection`}
          value={strategy}
          onChange={setStrategy}
          options={{
            symlink_commit_dir: gt`Symlink to a commit directory`,
            command: gt`Command`,
          }}
        />
        <label className="space-y-1.5">
          <T>Installed path</T>
          <Input
            name="path"
            required={strategy !== "command"}
            font="mono"
            defaultValue={initial?.detect.path}
            placeholder={strategy === "command" ? gt`Optional` : "~/.local/bin/jtao"}
          />
        </label>
        <label className="space-y-1.5">
          <T>Process match</T>
          <Input
            name="processMatch"
            font="mono"
            defaultValue={initial?.detect.processMatch}
            placeholder={gt`Optional`}
          />
        </label>
        <label hidden={strategy !== "command"} className="space-y-1.5 sm:col-span-2">
          <T>Detection command</T>
          <Textarea
            name="command"
            rows={1}
            required={strategy === "command"}
            disabled={strategy !== "command" && strategy !== initial?.detect.strategy}
            defaultValue={initial?.detect.command}
          />
          <span className="block text-xs text-muted-foreground">
            <T>
              This runs automatically. Use a read-only command that prints the installed commit
              hash.
            </T>
          </span>
        </label>
        <label className="space-y-1.5 sm:col-span-2">
          <T>Install command</T>
          <Textarea
            name="installCommand"
            rows={1}
            defaultValue={initial?.actions.installCommand}
            placeholder={gt`Optional`}
          />
        </label>
        <TargetSelect
          label={gt`Restart method`}
          value={restartMode}
          onChange={setRestartMode}
          options={{
            none: gt`None`,
            manual_app: gt`Restart manually`,
            jtao_self: "jtao",
            t3_bridge: "jtao-bridge",
            command: gt`Command`,
          }}
        />
        <label className="space-y-1.5">
          <T>Timeout (seconds)</T>
          <Input
            type="number"
            min={0}
            name="timeoutSec"
            defaultValue={initial?.actions.timeoutSec || ""}
            placeholder="600"
          />
        </label>
        <label hidden={restartMode !== "command"} className="space-y-1.5 sm:col-span-2">
          <T>Restart command</T>
          <Textarea
            name="restartCommand"
            rows={1}
            required={restartMode === "command"}
            disabled={restartMode !== "command" && restartMode !== initial?.actions.restartMode}
            defaultValue={initial?.actions.restartCommand}
          />
        </label>
      </fieldset>
    </form>
  );
}

export function JtaoDeployTargetsDialog({
  targets,
  canOperate,
}: {
  readonly targets: readonly DeployTargetStatus[];
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const formId = useId();
  const request = useRef<AbortController | null>(null);
  const [config, setConfig] = useState<readonly DeployTargetConfig[] | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = gt`Deploy targets`;

  function reset() {
    setError(null);
    setEditing(null);
    setRemoving(null);
  }

  async function load() {
    reset();
    setConfig(null);
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await fetchDeployConfig(controller.signal);
      if (!controller.signal.aborted) setConfig(result.deployTargets);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : gt`Action failed`);
      }
    }
  }

  async function save(next: readonly DeployTargetConfig[]) {
    if (!canOperate || saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await saveDeployConfig(next);
      setConfig(result.deployTargets);
      reset();
      void refreshJtaoOverview();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Action failed`);
    }
    setSaving(false);
  }

  return (
    <Dialog
      onOpenChange={(open, details) => {
        if (saving) details.cancel();
        else if (open) void load();
        else {
          request.current?.abort();
          setConfig(null);
        }
      }}
    >
      <SharedTooltipTrigger
        label={title}
        render={
          <DialogTrigger aria-label={title} render={<Button variant="outline" size="xs" />} />
        }
      >
        <PackageIcon />
        <span className="hidden lg:inline">{title}</span>
      </SharedTooltipTrigger>
      <DialogPopup className="max-w-2xl" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>
            {editing === null ? title : config?.[editing] ? gt`Edit target` : gt`Add target`}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {config === null ? (
            error ? (
              <Button size="sm" variant="outline" onClick={() => void load()}>
                <T>Retry</T>
              </Button>
            ) : (
              <Spinner size="md" />
            )
          ) : editing !== null ? (
            <DeployTargetForm
              formId={formId}
              initial={config[editing]}
              disabled={saving || !canOperate}
              onSave={(draft) => void save(config.toSpliced(editing, 1, draft))}
            />
          ) : config.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No deploy targets configured.</T>
            </p>
          ) : (
            config.map((item, index) => {
              const target = targets.find((entry) => entry.id === item.id);
              const name = item.label || item.id;
              const disabled = saving || target?.syncState === "running";
              const controls = canOperate && (
                <div className="flex items-center gap-1">
                  {removing === item.id ? (
                    <>
                      <Button size="xs" variant="outline" onClick={reset} disabled={saving}>
                        <T>Cancel</T>
                      </Button>
                      <Button
                        size="xs"
                        variant="destructive"
                        disabled={disabled}
                        onClick={() => void save(config.filter((entry) => entry.id !== item.id))}
                      >
                        <T>Confirm removal</T>
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Edit ${{ name }}`}
                        disabled={disabled}
                        onClick={() => {
                          reset();
                          setEditing(index);
                        }}
                      >
                        <PencilIcon />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost-destructive"
                        aria-label={gt`Remove ${{ name }}`}
                        disabled={disabled}
                        onClick={() => {
                          reset();
                          setRemoving(item.id);
                        }}
                      >
                        <Trash2Icon />
                      </Button>
                    </>
                  )}
                </div>
              );
              return (
                <div key={item.id} className="space-y-1.5 rounded-lg border p-3">
                  {target ? (
                    <DeployTargetSummary target={target}>{controls}</DeployTargetSummary>
                  ) : (
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="truncate font-medium">{name}</span>
                      {controls}
                    </div>
                  )}
                  <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
                    {item.workspacePath}
                  </p>
                  {target?.headShortHash && (
                    <p className="text-xs wrap-anywhere">
                      {target.installedShortHash &&
                        target.installedShortHash !== target.headShortHash && (
                          <code>{target.installedShortHash} → </code>
                        )}
                      <code>{target.headShortHash}</code> {target.headSubject}
                    </p>
                  )}
                  {target?.runningDetail && (
                    <p className="text-xs wrap-anywhere text-muted-foreground">
                      {target.runningDetail}
                    </p>
                  )}
                </div>
              );
            })
          )}
        </DialogPanel>
        {error && (
          <div className="max-h-28 overflow-auto px-6 pb-3 wrap-anywhere">
            <Alert variant="error" size="compact">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          </div>
        )}
        {canOperate && config && (
          <DialogFooter>
            {editing === null ? (
              <Button
                size="sm"
                disabled={saving}
                onClick={() => {
                  reset();
                  setEditing(config.length);
                }}
              >
                <PlusIcon />
                {gt`Add target`}
              </Button>
            ) : (
              <>
                <Button size="sm" variant="outline" disabled={saving} onClick={reset}>
                  <T>Cancel</T>
                </Button>
                <Button size="sm" type="submit" form={formId} disabled={saving}>
                  {saving && <Spinner />}
                  <T>Save</T>
                </Button>
              </>
            )}
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}
