import { primaryDeliveryAction } from "./format";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { saveWorkspacePolicy } from "./api";
import { refreshJtaoOverview, useWorkspacePolicy } from "./jtaoStore";
import type { FinishAction, WorkspacePolicy } from "./types";

export function JtaoWorkspacePolicyForm({ workspacePath }: { readonly workspacePath: string }) {
  const { policy, error } = useWorkspacePolicy(workspacePath);
  const gt = useGT();
  if (error) return <p role="alert">{error}</p>;
  if (!policy) return <p>{gt`Loading…`}</p>;
  return <PolicyEditor workspacePath={workspacePath} policy={policy} />;
}

function newActionId(actions: readonly FinishAction[], prefix: string) {
  let id = prefix;
  for (let i = 2; actions.some((a) => a.id === id); i++) id = prefix + "-" + i;
  return id;
}

function presetMode(kind: FinishAction["kind"]) {
  if (kind === "deploy_target") return "local_only";
  return "merge_and_push";
}

function invalidAction(action: FinishAction) {
  if (action.kind === "agent_handoff")
    return !action.promptTemplate?.trim() || !action.provider?.trim();
  return action.kind === "deploy_target" && !action.targetId?.trim();
}

function PolicyEditor({
  workspacePath,
  policy,
}: {
  readonly workspacePath: string;
  readonly policy: WorkspacePolicy;
}) {
  const gt = useGT();
  const [edited, setEdited] = useState<readonly FinishAction[]>();
  const actions = edited ?? policy.finishActions ?? [];

  const primary = primaryDeliveryAction(actions);
  const [draft, setDraft] = useState<FinishAction>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const current = draft ?? primary;
  const selectedKind =
    current?.kind ??
    (
      {
        branch_release: "open_pr",
        merge_and_push: "git_push",
        local_only: undefined,
        report_only: undefined,
      } as const
    )[policy.deliveryMode];
  const presets = [
    ["git_push", gt`Pure push`],
    ["agent_handoff", gt`Agent release (Codex)`],
    ["open_pr", gt`PR mode`],
    ["deploy_target", gt`Local install`],
  ] as const;
  function change(action: FinishAction) {
    setDraft(action);
    setSaved(false);
    setError(undefined);
  }
  function editCommands(next: readonly FinishAction[]) {
    setEdited(next);
    setSaved(false);
    setError(undefined);
  }
  async function save() {
    if ((!draft && !edited) || saving) return;
    setSaving(true);
    try {
      await saveWorkspacePolicy(workspacePath, {
        deliveryMode: draft ? presetMode(draft.kind) : policy.deliveryMode,
        finishActions: draft
          ? [
              draft,
              ...actions.filter((a) => a.id !== draft.id).map((a) => ({ ...a, primary: false })),
            ]
          : actions,
      });
      setSaved(true);
      await refreshJtaoOverview();
    } catch (cause) {
      setError(String(cause));
    }
    setSaving(false);
  }
  return (
    <div className="space-y-3 text-sm">
      <p className="wrap-anywhere font-mono text-xs text-muted-foreground">{workspacePath}</p>
      <div className="flex flex-wrap gap-2">
        {presets.map(([kind, label]) => (
          <Button
            key={kind}
            size="sm"
            variant={selectedKind === kind ? "default" : "outline"}
            aria-pressed={selectedKind === kind}
            disabled={saving}
            onClick={() =>
              change({
                id: primary?.id ?? newActionId(actions, "delivery"),
                kind,
                primary: true,
                ...(kind === "agent_handoff"
                  ? {
                      provider: "codex",
                      promptTemplate: gt`Release the pending commits on {{branch}} in {{workspacePath}} and report the result.`,
                    }
                  : {}),
                ...(kind === "deploy_target"
                  ? { targetId: actions.find((a) => a.kind === kind)?.targetId ?? "" }
                  : {}),
              })
            }
          >
            {label}
          </Button>
        ))}
      </div>
      {current?.kind === "agent_handoff" && (
        <>
          <label>
            {gt`Provider`}
            <Input
              disabled={saving}
              value={current.provider ?? "codex"}
              onChange={(e) => change({ ...current, provider: e.target.value })}
            />
          </label>
          <label>
            {gt`Prompt template`}
            <Textarea
              disabled={saving}
              value={current.promptTemplate ?? ""}
              onChange={(e) => change({ ...current, promptTemplate: e.target.value })}
            />
          </label>
          <p className="font-mono text-xs text-muted-foreground">
            {"{{workspacePath}} · {{branch}} · {{aheadCount}} · {{workItemIds}}"}
          </p>
        </>
      )}
      {current?.kind === "deploy_target" && (
        <label>
          {gt`Deploy target ID`}
          <Input
            disabled={saving}
            value={current.targetId ?? ""}
            onChange={(e) => change({ ...current, targetId: e.target.value })}
          />
        </label>
      )}
      <CustomCommands actions={actions} saving={saving} editCommands={editCommands} />
      <Button
        size="sm"
        disabled={
          saving ||
          saved ||
          (!draft && !edited) ||
          (draft && invalidAction(draft)) ||
          actions.some(
            (a) => a.kind === "command" && (!a.command?.trim() || !(a.label ?? a.id).trim()),
          )
        }
        onClick={() => void save()}
      >
        {saved ? gt`Saved` : gt`Save`}
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function CustomCommands({
  actions,
  saving,
  editCommands,
}: {
  readonly actions: readonly FinishAction[];
  readonly saving: boolean;
  readonly editCommands: (actions: readonly FinishAction[]) => void;
}) {
  const gt = useGT();
  const commands = actions.filter((a) => a.kind === "command");
  return (
    <details>
      <summary className="cursor-pointer">{gt`Custom commands`}</summary>
      <div className="mt-2 space-y-3">
        {commands.map((command) => (
          <fieldset key={command.id} disabled={saving} className="space-y-2 rounded-md border p-3">
            {(
              [
                ["label", gt`Label`],
                ["previewCommand", gt`Preview command (optional)`],
                ["command", gt`Command`],
              ] as const
            ).map(([field, label]) => {
              const Control = field === "label" ? Input : Textarea;
              return (
                <label key={field} className="block">
                  {label}
                  <Control
                    value={command[field] ?? (field === "label" ? command.id : "")}
                    onChange={(event) => {
                      const value = event.target.value;
                      const next = field === "previewCommand" && !value.trim() ? undefined : value;
                      editCommands(
                        actions.map((a) =>
                          a === command
                            ? {
                                ...a,
                                [field]: next,
                              }
                            : a,
                        ),
                      );
                    }}
                  />
                </label>
              );
            })}
            <Button
              size="xs"
              variant="outline"
              onClick={() => editCommands(actions.filter((a) => a !== command))}
            >{gt`Remove command`}</Button>
          </fieldset>
        ))}
        <Button
          size="sm"
          variant="outline"
          disabled={saving}
          onClick={() =>
            editCommands([
              ...actions,
              { id: newActionId(actions, "command"), kind: "command", label: "", command: "" },
            ])
          }
        >{gt`Add command`}</Button>
      </div>
    </details>
  );
}
